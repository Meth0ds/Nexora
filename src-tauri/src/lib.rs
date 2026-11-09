pub mod domain;
pub mod exports;
#[cfg(feature = "desktop")]
mod printing;
pub mod store;

#[cfg(feature = "desktop")]
mod desktop {
    use super::{domain::*, store::*};
    use std::path::PathBuf;
    use tauri::{Emitter, Manager, State};
    use tokio::sync::{Mutex, OnceCell};
    pub struct AppState {
        store: OnceCell<std::sync::Arc<Mutex<Store>>>,
        data_dir: PathBuf,
        updating: std::sync::atomic::AtomicBool,
        startup: Mutex<()>,
        restore_candidate: Mutex<Option<PreparedRestore>>,
    }
    impl AppState {
        fn writable(&self) -> Result<()> {
            if self.updating.load(std::sync::atomic::Ordering::SeqCst) {
                Err("La actualización está instalándose. Espera a que termine antes de modificar el libro.".into())
            } else {
                Ok(())
            }
        }
        async fn store(&self) -> Result<std::sync::Arc<Mutex<Store>>> {
            if let Some(store) = self.store.get() {
                return Ok(store.clone());
            }
            let _startup = self.startup.lock().await;
            let path = self.data_dir.clone();
            self.store
                .get_or_try_init(|| async move {
                    let started = std::time::Instant::now();
                    let opened = tauri::async_runtime::spawn_blocking(move || {
                        tauri::async_runtime::block_on(Store::open(path))
                    })
                    .await
                    .map_err(|e| e.to_string())??;
                    let _ = std::fs::write(
                        opened.data_dir.join("startup.log"),
                        format!(
                            "{} · Base de datos abierta en {} ms\n",
                            chrono::Utc::now().to_rfc3339(),
                            started.elapsed().as_millis()
                        ),
                    );
                    Ok::<_, String>(std::sync::Arc::new(Mutex::new(opened)))
                })
                .await
                .cloned()
        }
    }
    #[tauri::command]
    pub async fn get_book(state: State<'_, AppState>, query: Query) -> Result<BookView> {
        state.store().await?.lock().await.view(query).await
    }
    #[tauri::command]
    pub async fn mutate(state: State<'_, AppState>, action: Action) -> Result<String> {
        let shared = state.store().await?;
        let mut store = shared.lock().await;
        state.writable()?;
        store.mutate(action).await
    }
    #[tauri::command]
    pub async fn mutate_and_get_book(
        state: State<'_, AppState>,
        action: Action,
        query: Query,
    ) -> Result<BookView> {
        let shared = state.store().await?;
        let mut store = shared.lock().await;
        state.writable()?;
        store.mutate_and_view(action, query).await
    }
    #[tauri::command]
    pub async fn prepare_update(state: State<'_, AppState>) -> Result<String> {
        if state
            .updating
            .swap(true, std::sync::atomic::Ordering::SeqCst)
        {
            return Err("Ya hay una instalación en curso.".into());
        }
        let result: Result<String> = async {
            let shared = state.store().await?;
            let mut store = shared.lock().await;
            let directory = store.data_dir.join("recovery");
            if store.settings().await?.is_none() {
                return Ok(String::new());
            }
            Ok(store.backup(directory, false).await?.path)
        }
        .await;
        if result.is_err() {
            state
                .updating
                .store(false, std::sync::atomic::Ordering::SeqCst);
        }
        result
    }
    #[tauri::command]
    pub fn finish_update(state: State<'_, AppState>) {
        state
            .updating
            .store(false, std::sync::atomic::Ordering::SeqCst);
    }
    #[tauri::command]
    pub fn restart_app(app: tauri::AppHandle) -> Result<()> {
        #[cfg(target_os = "macos")]
        {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let bundle = exe
                .parent()
                .and_then(|p| p.parent())
                .and_then(|p| p.parent())
                .ok_or("No se ha podido localizar la aplicación instalada.")?;
            let pid = std::process::id();
            let path = bundle.to_string_lossy().replace('\'', r"'\''");
            std::process::Command::new("/bin/sh")
                .arg("-c")
                .arg(format!(
                    "while kill -0 {pid} 2>/dev/null; do sleep 0.2; done; /usr/bin/open -n '{path}'"
                ))
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        app.exit(0);
        Ok(())
    }
    #[tauri::command]
    pub async fn update_event(
        state: State<'_, AppState>,
        event: String,
        detail: String,
    ) -> Result<()> {
        use std::io::Write;
        if ![
            "checking",
            "available",
            "current",
            "check_failed",
            "download_started",
            "download_verified",
            "download_failed",
            "backup_started",
            "install_started",
            "install_failed",
        ]
        .contains(&event.as_str())
        {
            return Err("Evento de actualización inválido.".into());
        }
        let directory = &state.data_dir;
        std::fs::create_dir_all(directory).map_err(|e| e.to_string())?;
        let path = directory.join("updates.log");
        if std::fs::metadata(&path).is_ok_and(|m| m.len() > 512_000) {
            let _ = std::fs::rename(&path, directory.join("updates.previous.log"));
        }
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .create(true)
            .open(path)
            .map_err(|e| e.to_string())?;
        let detail = detail
            .replace(['\r', '\n'], " ")
            .chars()
            .take(1000)
            .collect::<String>();
        writeln!(
            file,
            "{} | {} | {}",
            chrono::Utc::now().to_rfc3339(),
            event,
            detail
        )
        .map_err(|e| e.to_string())
    }
    #[tauri::command]
    pub async fn recover_book(state: State<'_, AppState>, token: String) -> Result<()> {
        let startup = state.startup.lock().await;
        if state.store.get().is_some() {
            return Err("El libro ya está abierto. Utiliza Restaurar copia desde Ajustes.".into());
        }
        let mut prepared = state.restore_candidate.lock().await;
        let candidate = PreparedRestore::take(&mut prepared, &token)?;
        drop(prepared);
        Store::recover_prepared(&state.data_dir, &candidate)?;
        drop(startup);
        state
            .store()
            .await?
            .lock()
            .await
            .record_startup_recovery()
            .await
    }
    #[tauri::command]
    pub async fn history(
        state: State<'_, AppState>,
        id: Option<String>,
        before: Option<i64>,
    ) -> Result<Vec<Audit>> {
        state
            .store()
            .await?
            .lock()
            .await
            .history_page(id, before)
            .await
    }
    #[tauri::command]
    pub async fn report_preferences(
        state: State<'_, AppState>,
    ) -> Result<Option<ReportPreferences>> {
        state.store().await?.lock().await.report_preferences().await
    }
    #[tauri::command]
    pub async fn create_backup(
        state: State<'_, AppState>,
        directory: String,
    ) -> Result<BackupInfo> {
        state
            .store()
            .await?
            .lock()
            .await
            .backup(PathBuf::from(directory), false)
            .await
    }
    #[tauri::command]
    pub async fn inspect_backup(
        state: State<'_, AppState>,
        path: String,
    ) -> Result<RestorePreview> {
        let mut prepared = state.restore_candidate.lock().await;
        *prepared = None;
        let candidate = PreparedRestore::new(&state.data_dir, &PathBuf::from(path)).await?;
        let preview = candidate.preview();
        *prepared = Some(candidate);
        Ok(preview)
    }
    #[tauri::command]
    pub async fn restore_backup(state: State<'_, AppState>, token: String) -> Result<()> {
        let shared = state.store().await?;
        let mut store = shared.lock().await;
        state.writable()?;
        let mut prepared = state.restore_candidate.lock().await;
        let candidate = PreparedRestore::take(&mut prepared, &token)?;
        drop(prepared);
        store.restore_prepared(&candidate).await
    }
    #[tauri::command]
    pub async fn default_backup_dir(state: State<'_, AppState>) -> Result<String> {
        Ok(state.data_dir.join("backups").to_string_lossy().into())
    }
    #[tauri::command]
    pub async fn report_snapshot(
        state: State<'_, AppState>,
        query: Query,
        ids: Option<Vec<String>>,
        report_kind: String,
    ) -> Result<BookView> {
        state
            .store()
            .await?
            .lock()
            .await
            .report(query, ids, &report_kind)
            .await
    }
    #[tauri::command]
    pub async fn write_export(path: String, format: String, bytes: Vec<u8>) -> Result<()> {
        super::exports::write_export_as(PathBuf::from(path), &format, bytes).await
    }
    #[tauri::command]
    pub async fn print_pdf(app: tauri::AppHandle, bytes: Vec<u8>) -> Result<bool> {
        #[cfg(target_os = "macos")]
        {
            let (sender, receiver) = tokio::sync::oneshot::channel();
            app.run_on_main_thread(move || {
                let _ = sender.send(super::printing::print_pdf(
                    std::path::Path::new(""),
                    &bytes,
                    0,
                ));
            })
            .map_err(|e| format!("No se ha podido abrir la impresión: {e}"))?;
            receiver
                .await
                .map_err(|_| "La impresión se ha cerrado antes de completarse.".to_string())?
        }
        #[cfg(not(target_os = "macos"))]
        {
            let resource = app.path().resource_dir().map_err(|e| e.to_string())?;
            #[cfg(target_os = "windows")]
            let owner = app
                .get_webview_window("main")
                .and_then(|w| w.hwnd().ok())
                .map_or(0, |hwnd| hwnd.0 as usize);
            #[cfg(not(target_os = "windows"))]
            let owner = 0;
            tauri::async_runtime::spawn_blocking(move || {
                super::printing::print_pdf(&resource, &bytes, owner)
            })
            .await
            .map_err(|e| e.to_string())?
        }
    }
    #[tauri::command]
    pub fn update_configured(app: tauri::AppHandle) -> bool {
        app.config().plugins.0.get("updater").is_some_and(|v| {
            v.get("endpoints")
                .and_then(|v| v.as_array())
                .is_some_and(|v| !v.is_empty())
        })
    }
    fn show_main_window(app: &tauri::AppHandle) {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
    #[cfg(target_os = "macos")]
    fn install_macos_menu(app: &tauri::App) -> tauri::Result<()> {
        use tauri::menu::{MenuBuilder, MenuItem, SubmenuBuilder};

        let handle = app.handle();
        let about = MenuItem::with_id(handle, "about", "Acerca de Nexora", true, None::<&str>)?;
        let settings =
            MenuItem::with_id(handle, "settings", "Ajustes…", true, Some("CmdOrCtrl+,"))?;
        let app_menu = SubmenuBuilder::new(handle, "Nexora")
            .item(&about)
            .item(&settings)
            .separator()
            .hide_with_text("Ocultar Nexora")
            .hide_others_with_text("Ocultar otros")
            .show_all_with_text("Mostrar todos")
            .separator()
            .quit_with_text("Salir de Nexora")
            .build()?;
        let edit_menu = SubmenuBuilder::new(handle, "Edición")
            .undo_with_text("Deshacer")
            .redo_with_text("Rehacer")
            .separator()
            .cut_with_text("Cortar")
            .copy_with_text("Copiar")
            .paste_with_text("Pegar")
            .select_all_with_text("Seleccionar todo")
            .build()?;
        let menu = MenuBuilder::new(handle)
            .item(&app_menu)
            .item(&edit_menu)
            .build()?;
        app.set_menu(menu)?;
        Ok(())
    }
    pub fn run() {
        let context = tauri::generate_context!();
        let has_updater = context.config().plugins.0.contains_key("updater");
        let mut builder = tauri::Builder::default()
            .plugin(tauri_plugin_single_instance::init(|app, _, _| {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }))
            .plugin(tauri_plugin_dialog::init());
        if has_updater {
            builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
        }
        let app = builder
            .setup(|app| {
                let data_dir = app.path().app_data_dir()?;
                app.manage(AppState {
                    store: OnceCell::new(),
                    data_dir,
                    updating: std::sync::atomic::AtomicBool::new(false),
                    startup: Mutex::new(()),
                    restore_candidate: Mutex::new(None),
                });
                #[cfg(target_os = "macos")]
                {
                    install_macos_menu(app)?;
                    if let Some(window) = app.get_webview_window("main") {
                        let window_for_close = window.clone();
                        window.on_window_event(move |event| {
                            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                                api.prevent_close();
                                let _ = window_for_close.hide();
                            }
                        });
                    }
                }
                Ok(())
            })
            .on_menu_event(|app, event| match event.id().as_ref() {
                "settings" => {
                    show_main_window(app);
                    let _ = app.emit("nexora:settings", ());
                }
                "about" => {
                    show_main_window(app);
                    let _ = app.emit("nexora:about", ());
                }
                _ => {}
            })
            .invoke_handler(tauri::generate_handler![
                get_book,
                mutate,
                prepare_update,
                finish_update,
                restart_app,
                update_event,
                mutate_and_get_book,
                recover_book,
                history,
                report_preferences,
                create_backup,
                inspect_backup,
                restore_backup,
                default_backup_dir,
                report_snapshot,
                write_export,
                print_pdf,
                update_configured
            ])
            .build(context)
            .expect("No se ha podido iniciar Nexora. Conserva tus datos y revisa el registro.");
        app.run(|app_handle, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_main_window(app_handle);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app_handle, event);
        });
    }
}
#[cfg(feature = "desktop")]
pub use desktop::run;

mod backups;
mod book;
mod documents;
mod updates;

use super::{
    domain::Result,
    store::{PreparedRestore, Store},
};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, Manager};
use tokio::sync::{Mutex, OnceCell};
pub struct AppState {
    store: OnceCell<std::sync::Arc<Mutex<Store>>>,
    data_dir: PathBuf,
    updating: AtomicBool,
    startup: Mutex<()>,
    first_query_logged: AtomicBool,
    restore_candidate: Mutex<Option<PreparedRestore>>,
}
impl AppState {
    fn writable(&self) -> Result<()> {
        if self.updating.load(Ordering::SeqCst) {
            Err("NEXORA_UPDATE_IN_PROGRESS:La actualización está instalándose. Espera a que termine antes de modificar el libro.".into())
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
                let (opened, timings) = tauri::async_runtime::spawn_blocking(move || {
                    tauri::async_runtime::block_on(Store::open_measured(path))
                        .map_err(|e| format!("NEXORA_INVALID_DATA:{e}"))
                })
                .await
                .map_err(|e| e.to_string())??;
                let _ = tokio::fs::write(
                    opened.data_dir.join("startup.log"),
                    format!(
                        "{} · SQLite: {} µs · Migraciones: {} µs · Validación: {} µs\n",
                        chrono::Utc::now().to_rfc3339(),
                        timings.sqlite_us,
                        timings.migrations_us,
                        timings.validation_us,
                    ),
                )
                .await;
                Ok::<_, String>(std::sync::Arc::new(Mutex::new(opened)))
            })
            .await
            .cloned()
    }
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
    let settings = MenuItem::with_id(handle, "settings", "Ajustes…", true, Some("CmdOrCtrl+,"))?;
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
            show_main_window(app);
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
                updating: AtomicBool::new(false),
                startup: Mutex::new(()),
                first_query_logged: AtomicBool::new(false),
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
            book::get_book,
            book::mutate,
            updates::prepare_update,
            updates::finish_update,
            updates::restart_app,
            updates::update_event,
            book::mutate_and_get_book,
            backups::recover_book,
            book::history,
            book::report_preferences,
            backups::create_backup,
            backups::inspect_backup,
            backups::restore_backup,
            backups::default_backup_dir,
            book::report_snapshot,
            documents::write_export,
            documents::write_export_binary,
            documents::print_pdf,
            documents::print_pdf_binary,
            updates::update_configured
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

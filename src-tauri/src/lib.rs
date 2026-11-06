pub mod domain;
#[cfg(feature = "desktop")]
mod printing;
pub mod store;

#[cfg(feature = "desktop")]
mod desktop {
    use super::{domain::*, store::*};
    use std::path::PathBuf;
    use tauri::{Manager, State};
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    use tokio::sync::Mutex;
    pub struct AppState(pub Mutex<Store>);
    #[tauri::command]
    pub async fn get_book(state: State<'_, AppState>, query: Query) -> Result<BookView> {
        state.0.lock().await.view(query).await
    }
    #[tauri::command]
    pub async fn mutate(state: State<'_, AppState>, action: Action) -> Result<String> {
        state.0.lock().await.mutate(action).await
    }
    #[tauri::command]
    pub async fn history(state: State<'_, AppState>, id: Option<String>) -> Result<Vec<Audit>> {
        state.0.lock().await.history(id).await
    }
    #[tauri::command]
    pub async fn report_preferences(
        state: State<'_, AppState>,
    ) -> Result<Option<ReportPreferences>> {
        state.0.lock().await.report_preferences().await
    }
    #[tauri::command]
    pub async fn create_backup(
        state: State<'_, AppState>,
        directory: String,
    ) -> Result<BackupInfo> {
        state
            .0
            .lock()
            .await
            .backup(PathBuf::from(directory), false)
            .await
    }
    #[tauri::command]
    pub async fn inspect_backup(path: String) -> Result<BackupInfo> {
        Store::inspect(&PathBuf::from(path)).await
    }
    #[tauri::command]
    pub async fn restore_backup(state: State<'_, AppState>, path: String) -> Result<()> {
        state.0.lock().await.restore(PathBuf::from(path)).await
    }
    #[tauri::command]
    pub async fn default_backup_dir(state: State<'_, AppState>) -> Result<String> {
        Ok(state
            .0
            .lock()
            .await
            .data_dir
            .join("backups")
            .to_string_lossy()
            .into())
    }
    #[tauri::command]
    pub async fn report_snapshot(
        state: State<'_, AppState>,
        query: Query,
        ids: Option<Vec<String>>,
        report_kind: String,
    ) -> Result<BookView> {
        state.0.lock().await.report(query, ids, &report_kind).await
    }
    #[tauri::command]
    pub async fn write_export(path: String, bytes: Vec<u8>) -> Result<()> {
        let target = PathBuf::from(&path);
        if !matches!(
            target.extension().and_then(|s| s.to_str()),
            Some("pdf" | "xlsx" | "csv")
        ) {
            return Err("Selecciona un archivo PDF, XLSX o CSV.".into());
        }
        let temp = target.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        tokio::fs::write(&temp, &bytes)
            .await
            .map_err(|e| format!("No se ha guardado el archivo: {e}"))?;
        if let Err(e) = tokio::fs::rename(&temp, &target).await {
            let _ = tokio::fs::remove_file(&temp).await;
            return Err(format!("No se ha guardado el archivo: {e}"));
        }
        Ok(())
    }
    #[tauri::command]
    pub async fn print_pdf(app: tauri::AppHandle, bytes: Vec<u8>) -> Result<bool> {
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
    #[tauri::command]
    pub fn update_configured(app: tauri::AppHandle) -> bool {
        app.config().plugins.0.get("updater").is_some_and(|v| {
            v.get("endpoints")
                .and_then(|v| v.as_array())
                .is_some_and(|v| !v.is_empty())
        })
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
        builder
            .setup(|app| {
                let data_dir=app.path().app_data_dir()?;
                let store=match tauri::async_runtime::block_on(Store::open(data_dir.clone())) {
                    Ok(store)=>store,
                    Err(error)=>{
                        let recover=app.dialog().message("No se ha podido abrir tu libro. ¿Quieres seleccionar una copia de seguridad para recuperarlo? Se conservarán los archivos anteriores.").title("Recuperar el libro de Nexora").kind(MessageDialogKind::Warning).buttons(MessageDialogButtons::YesNo).blocking_show();
                        if !recover{return Err(std::io::Error::other(error).into());}
                        let selected=app.dialog().file().add_filter("Copia de Nexora",&["sqlite"]).blocking_pick_file().ok_or_else(||std::io::Error::other("Recuperación cancelada."))?.into_path()?;
                        let recovered=tauri::async_runtime::block_on(async {
                            Store::recover_unopened(&data_dir,&selected).await?;
                            let mut store=Store::open(data_dir).await?;
                            store.record_startup_recovery().await?;
                            Ok::<Store,String>(store)
                        });
                        match recovered {Ok(store)=>store,Err(e)=>{app.dialog().message(format!("No se ha completado la recuperación. {e}")).title("Nexora").kind(MessageDialogKind::Error).blocking_show();return Err(std::io::Error::other(e).into());}}
                    }
                };
                app.manage(AppState(Mutex::new(store)));
                Ok(())
            })
            .invoke_handler(tauri::generate_handler![get_book,mutate,history,report_preferences,create_backup,inspect_backup,restore_backup,default_backup_dir,report_snapshot,write_export,print_pdf,update_configured])
            .run(context)
            .expect("No se ha podido iniciar Nexora. Conserva tus datos y revisa el registro de Windows.");
    }
}
#[cfg(feature = "desktop")]
pub use desktop::run;

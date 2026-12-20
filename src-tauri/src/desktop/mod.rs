mod backups;
mod book;
mod book_reports;
mod book_workflows;
mod book_attachments;
mod book_imports;
mod book_catalog;
mod book_jobs;
mod documents;
mod idle_lock;
mod legacy_backups;
#[cfg(all(feature="commercial-licenses",feature="license-pilot"))]
compile_error!("Choose a single licensing system");
#[cfg_attr(feature="commercial-licenses",path="commercial_access.rs")]
mod licensing;
mod protection;
mod security_audit;
mod system_lock;
mod updates;

use super::{
    domain::Result,
    store::{PreparedRestore, Store},
};
use crate::security;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, Manager};
use tokio::sync::{MappedMutexGuard, Mutex};
pub struct AppState {
    catalog_root: PathBuf,
    store: Mutex<Option<Store>>,
    security: protection::Security,
    data_dir: std::sync::RwLock<PathBuf>,
    updating: AtomicBool,
    first_query_logged: AtomicBool,
    book_jobs: book_jobs::BookJobs,
    restore_candidate: Mutex<Option<PreparedRestore>>,
    imported_book_code: Mutex<Option<(String, zeroize::Zeroizing<String>)>>,
    legacy_backups: Mutex<legacy_backups::VerifiedCopies>,
    backup_mirror: Mutex<()>,
    licensing: licensing::Licensing,
}
impl AppState {
    fn data_dir(&self) -> PathBuf {
        self.data_dir.read().unwrap_or_else(|error| error.into_inner()).clone()
    }

    fn set_data_dir(&self, directory: PathBuf) {
        *self.data_dir.write().unwrap_or_else(|error| error.into_inner()) = directory;
    }

    fn writable(&self) -> Result<()> {
        if self.updating.load(Ordering::SeqCst) {
            Err("NEXORA_UPDATE_IN_PROGRESS:La actualización está instalándose. Espera a que termine antes de modificar el libro.".into())
        } else {
            Ok(())
        }
    }

    fn admit_book_job(&self, session: Option<uuid::Uuid>) -> Result<uuid::Uuid> {
        if self.updating.load(Ordering::SeqCst) {
            return Err(book_jobs::CANCELLED.into());
        }
        self.security.admit_webview(session)
    }
    async fn store(&self) -> Result<MappedMutexGuard<'_, Store>> {
        self.open_store(None, false).await
    }

    async fn store_for(&self, session: Option<uuid::Uuid>) -> Result<MappedMutexGuard<'_, Store>> {
        self.open_store(session, true).await
    }

    async fn open_store(
        &self,
        session: Option<uuid::Uuid>,
        from_webview: bool,
    ) -> Result<MappedMutexGuard<'_, Store>> {
        let admit = || {
            if from_webview {
                self.security.admit_webview(session)
            } else {
                self.security.admit()
            }
        };
        let admitted = admit()?;
        let mut slot = self.store.lock().await;
        if admit()? != admitted {
            return Err(security::LOCKED.into());
        }
        if slot.is_none() {
            let directory = self.data_dir();
            let allow_create = book_catalog::Catalog::can_initialize_primary(&self.catalog_root, &directory)?;
            let opened = Self::open_plain_book(&directory, allow_create).await?;
            *slot = Some(opened);
        }
        Ok(tokio::sync::MutexGuard::map(slot, |slot| {
            slot.as_mut().unwrap()
        }))
    }

    async fn open_plain_book(directory: &std::path::Path, allow_create: bool) -> Result<Store> {
            let (mut opened, timings) =
                Store::open_plain_measured(directory.to_path_buf(), allow_create)
                    .await
                    .map_err(|error| {
                        if error.starts_with("NEXORA_") {
                            error
                        } else {
                            format!("NEXORA_INVALID_DATA:{error}")
                        }
                    })?;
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
            if let Some(generation) = security::Generation::load(directory)? {
                generation.cleanup(directory)?;
                security::Generation::finish_pending(directory)?;
            }
            opened.enable_durable_backups().await;
        Ok(opened)
    }

}
fn show_main_window(app: &tauri::AppHandle) {
    if app
        .try_state::<AppState>()
        .is_some_and(|state| state.security.closing.load(Ordering::SeqCst))
    {
        return;
    }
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
    let lock = MenuItem::with_id(handle, "lock-book", "Bloquear libro", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "nexora-quit", "Salir de Nexora", true, Some("CmdOrCtrl+Q"))?;
    let mut app_menu = SubmenuBuilder::new(handle, "Nexora").item(&about);
    if updates::update_configured(handle.clone()) {
        let updates = MenuItem::with_id(app, "updates", "Buscar actualizaciones…", true, None::<&str>)?;
        app_menu = app_menu.item(&updates);
    }
    let app_menu = app_menu
        .item(&settings)
        .item(&lock)
        .separator()
        .hide_with_text("Ocultar Nexora")
        .hide_others_with_text("Ocultar otros")
        .show_all_with_text("Mostrar todos")
        .separator()
        .item(&quit)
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
    assert_eq!(
        cfg!(feature = "commercial-licenses"),
        context.config().identifier == "com.nexora.cashbook.commercial",
        "Nexora Comercial requiere su propio identificador de aplicación"
    );
    // Commercial builds need a separate signed update feed before enabling updates.
    let has_updater = updates::plugin_enabled(context.config());
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init());
    if has_updater {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }
    let app = builder
        .manage(updates::coordinator::Coordinator::default())
        .setup(|app| {
            let root = app.path().app_data_dir()?;
            let (data_dir, book_alias) = match book_catalog::Catalog::startup_book(&root) {
                Ok(book) => book,
                Err(error) => {
                    eprintln!("El catálogo de libros requiere revisión: {error}");
                    // Book commands have no state available until a book is selected.
                    app.manage(book_catalog::recovery::RecoveryLock::default());
                    return Ok(());
                }
            };
            app.manage(AppState {
                catalog_root: root.clone(),
                security: protection::Security::new(&data_dir, book_alias),
                #[cfg(any(feature="commercial-licenses",feature="license-pilot"))]
                licensing: licensing::Licensing::new(&app.config().identifier, root),
                #[cfg(not(any(feature="commercial-licenses",feature="license-pilot")))]
                licensing: licensing::Licensing,
                store: Mutex::new(None),
                data_dir: std::sync::RwLock::new(data_dir),
                updating: AtomicBool::new(false),
                first_query_logged: AtomicBool::new(false),
                book_jobs: Default::default(),
                restore_candidate: Mutex::new(None),
                imported_book_code: Mutex::new(None),
                legacy_backups: Mutex::default(),
                backup_mirror: Mutex::new(()),
            });
            #[cfg(any(feature="commercial-licenses",feature="license-pilot"))]
            tauri::async_runtime::spawn(licensing::monitor(app.handle().clone()));
            tauri::async_runtime::spawn(backups::monitor_backups(app.handle().clone()));
            tauri::async_runtime::spawn(protection::monitor_idle_lock(app.handle().clone()));
            system_lock::install(app.handle());
            tauri::async_runtime::spawn(protection::monitor_system_lock(app.handle().clone()));
            #[cfg(target_os = "macos")]
            {
                install_macos_menu(app)?;
            }
            if let Some(window) = app.get_webview_window("main") {
                let window_for_close = window.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let window = window_for_close.clone();
                        let app = window.app_handle().clone();
                        #[cfg(not(target_os = "macos"))]
                        if updates::intercept_exit(&app) { return; }
                        #[cfg(target_os = "macos")]
                        if updates::installing(&app) { return; }
                        let state = app.state::<AppState>();
                        if state.security.closing.swap(true, Ordering::SeqCst) {
                            return;
                        }
                        let _ = window.hide();
                        tauri::async_runtime::spawn(async move {
                            let state = app.state::<AppState>();
                            let _ = protection::lock(&state, &app, true).await;
                            state.security.closing.store(false, Ordering::SeqCst);
                            #[cfg(not(target_os = "macos"))]
                            let _ = window.destroy();
                        });
                    }
                });
            }
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "updates" => {
                show_main_window(app);
                let _ = app.emit("nexora:updates", ());
            }
            "nexora-quit" => {
                if !updates::intercept_exit(app) { app.exit(0); }
            }
            "settings" => {
                show_main_window(app);
                let _ = app.emit("nexora:settings", ());
            }
            "lock-book" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let Some(state) = app.try_state::<AppState>() else { return };
                    if let Err(error) = protection::lock(&state, &app, false).await {
                        let message = crate::CommandError::from(error).message;
                        let _ = app.emit("nexora:security-error", message);
                    }
                });
            }
            "about" => {
                show_main_window(app);
                let _ = app.emit("nexora:about", ());
            }
            _ => {}
        })
        .invoke_handler(book_catalog::recovery::guard(tauri::generate_handler![
            licensing::license_status,
            licensing::license_activate,
            licensing::license_refresh,
            licensing::license_deactivate,
            licensing::license_transfer_code,
            protection::security_status,
            protection::security_new_code,
            protection::security_unlock,
            protection::security_lock,
            protection::security_activity,
            protection::security_set_auto_lock,
            protection::security_change,
            protection::security_initialize_book,
            protection::security_cancel,
            security_audit::security_history,
            backups::discard_backup_preview,
            book::get_book,
            book::open_ledger,
            book::cancel_book_job,
            book::ledger_page,
            book::ledger_entry,
            book::pending_allocations,
            book::update_ledger_selection,
            book::review_ledger_selection,
            book::mutate_and_open_ledger,
            book_workflows::day_review,
            book_workflows::preview_correction,
            book_workflows::correction_links,
            book_workflows::review_items,
            book_workflows::book_control,
            book_workflows::operations,
            book_workflows::recycle_list,
            book_workflows::saved_queries,
            book_workflows::compare_periods,
            book_workflows::recurrences,
            book_attachments::movement_attachments,
            book_attachments::attachment_bytes,
            book_attachments::export_attachment,
            book_imports::import_sheet,
            book_imports::preview_import,
            book_imports::commit_import,
            book_imports::import_batches,
            book_catalog::book_catalog,
            book_catalog::recovery::inspect_book_catalog,
            book_catalog::recovery::restore_book_catalog,
            book_catalog::new_book_recovery_code,
            book_catalog::change_book,
            book_workflows::cash_count_snapshot,
            book_workflows::cash_count_history,
            book_workflows::possible_duplicate,
            book_workflows::movement_templates,
            book::mutate,
            updates::coordinator::check_release,
            updates::coordinator::restore_release,
            updates::coordinator::confirm_update,
            updates::coordinator::update_history,
            updates::coordinator::download_release,
            updates::coordinator::stop_download,
            updates::coordinator::discard_release,
            updates::coordinator::schedule_update,
            updates::coordinator::install_release,
            updates::prepare_update,
            updates::finish_update,
            updates::restart_app,
            updates::update_event,
            book::mutate_and_get_book,
            backups::recover_book,
            book_workflows::history,
            book_workflows::history_order,
            book_workflows::preview_history_recovery,
            book_reports::report_preferences,
            book_reports::named_reports,
            book_reports::monthly_budget,
            backups::create_backup,
            legacy_backups::find_legacy_backups,
            legacy_backups::encrypt_legacy_backup,
            legacy_backups::trash_legacy_backup,
            backups::inspect_backup,
            backups::restore_backup,
            backups::default_backup_dir,
            backups::retry_book_backup,
            backups::recent_book_backups,
            book_reports::report_snapshot,
            book_reports::prepare_report_pages,
            book_reports::report_page,
            book_reports::release_report_pages,
            documents::write_export,
            documents::write_export_binary,
            documents::begin_stream_export,
            documents::write_csv_block,
            documents::begin_xlsx_sheet,
            documents::write_xlsx_rows,
            documents::finish_stream_export,
            documents::write_encrypted_pdf,
            documents::print_pdf,
            documents::print_pdf_binary,
            updates::update_configured
        ]))
        .build(context)
        .expect("No se ha podido iniciar Nexora. Conserva tus datos y revisa el registro.");
    app.run(|app_handle, event| {
        #[cfg(feature = "license-pilot")]
        if matches!(event, tauri::RunEvent::Exit) {
            if let Some(state) = app_handle.try_state::<AppState>() {
                state.licensing.checkpoint_on_exit();
            }
        }
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            show_main_window(app_handle);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app_handle, event);
    });
}

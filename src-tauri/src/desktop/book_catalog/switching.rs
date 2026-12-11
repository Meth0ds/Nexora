use super::{recovery, AppState, BookAlias, Catalog, CatalogAction};
use crate::{
    desktop::protection,
    domain::Result,
    security::Generation,
    store::{PreparedRestore, Store},
};
use std::{path::Path, sync::atomic::Ordering};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

pub(super) async fn change_book(
    app: &AppHandle,
    state: &AppState,
    action: CatalogAction,
) -> Result<()> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    if state.security.closing.load(Ordering::SeqCst) {
        return Err("Nexora está cerrando el libro.".into());
    }
    if !matches!(action, CatalogAction::Open { .. }) {
        state.licensing.admit_edit(app).await?;
    }
    if state.updating.swap(true, Ordering::SeqCst) {
        return Err("Hay otra operación en curso. Espera a que termine.".into());
    }
    let _reservation =
        crate::desktop::updates::UpdatePreparation::from_reservation(&state.updating);
    let _transition = state
        .security
        .exclusive
        .try_lock()
        .map_err(|_| crate::security::BUSY)?;
    let mut catalog = Catalog::load(&root)?;
    let (target, created) = match action {
        CatalogAction::Open { id } => {
            if id == catalog.active {
                return Ok(());
            }
            catalog.check_location(&root, id)?;
            (id, None)
        }
        CatalogAction::Recover { id } => {
            state.licensing.require_edit()?;
            recovery::register_candidate(&root, &mut catalog, id)?;
            (id, None)
        }
        action => {
            state.licensing.require_edit()?;
            let (alias, import) = match action {
                CatalogAction::Create { alias } => (alias, None),
                CatalogAction::Import {
                    alias,
                    token,
                    password,
                    recovery_confirmation,
                } => (alias, Some((token, password, recovery_confirmation))),
                CatalogAction::Open { .. } | CatalogAction::Recover { .. } => unreachable!(),
            };
            let alias = alias.trim();
            if alias.is_empty() || alias.chars().count() > 80 || alias.chars().any(char::is_control)
            {
                return Err("Introduce un nombre de hasta 80 caracteres.".into());
            }
            if catalog
                .books
                .iter()
                .any(|book| book.alias.to_lowercase() == alias.to_lowercase())
            {
                return Err("Ya hay un libro con ese nombre.".into());
            }
            let id = Uuid::new_v4();
            let location = Catalog::location(&root, id);
            std::fs::create_dir_all(location.parent().unwrap())
                .map_err(crate::security::io_error)?;
            let staging = tempfile::tempdir_in(location.parent().unwrap())
                .map_err(crate::security::io_error)?;
            if let Some((token, password, confirmation)) = import {
                // The checked copy stays available if staging or catalog
                // publication fails and the user tries the import again.
                let pending = state.restore_candidate.lock().await;
                let candidate = PreparedRestore::checked(&pending, &token)?;
                if candidate.is_encrypted() {
                    let code = state
                        .imported_book_code
                        .lock()
                        .await
                        .as_ref()
                        .filter(|(candidate, _)| candidate == &token)
                        .map(|(_, code)| code.clone())
                        .ok_or("Genera una clave de emergencia para el libro nuevo.")?;
                    let confirmation =
                        confirmation.ok_or("Confirma la nueva clave de emergencia.")?;
                    crate::security::confirm_recovery(&code, &confirmation)?;
                    let password = password.ok_or("Indica la contraseña del libro nuevo.")?;
                    let (envelope, key) = tokio::task::spawn_blocking(move || {
                        crate::security::Envelope::new(&password, &code)
                    })
                    .await
                    .map_err(|error| error.to_string())??;
                    let generation = Generation::new(Some(envelope));
                    let mut store =
                        Store::stage_recovery(staging.path(), candidate, &generation, key).await?;
                    store.new_workbook_identity().await?;
                    store
                        .set_restored_backup_dir(location.join("backups").to_string_lossy().into())
                        .await?;
                    store.verify_generation().await?;
                    store.close().await?;
                    generation.publish(staging.path())?;
                } else {
                    let mut store = Store::open(staging.path().to_path_buf()).await?;
                    store.import_new_book(candidate, &location).await?;
                    store.close().await?;
                }
            }
            std::fs::rename(staging.path(), &location).map_err(crate::security::io_error)?;
            if let Err(error) = crate::security::sync_directory(location.parent().unwrap()) {
                discard_unpublished_book(&location);
                return Err(crate::security::io_error(error));
            }
            catalog.books.push(BookAlias {
                id,
                alias: alias.into(),
            });
            (id, Some(location))
        }
    };
    let directory = Catalog::location(&root, target);
    let alias = catalog
        .books
        .iter()
        .find(|book| book.id == target && (!target.is_nil() || book.alias != "Libro principal"))
        .map(|book| book.alias.clone());
    let next = async {
        if created.is_none() {
            recovery::check_candidate(&root, target)?;
        }
        let snapshot = protection::Security::prepare_book(&directory, alias)?;
        let prepared = if snapshot.is_plain() {
            Some(AppState::open_plain_book(&directory, created.is_some()).await?)
        } else {
            None
        };
        Ok::<_, String>((snapshot, prepared))
    }
    .await;
    let (snapshot, prepared) = match next {
        Ok(next) => next,
        Err(error) => {
            if let Some(location) = created {
                discard_unpublished_book(&location);
            }
            return Err(error);
        }
    };
    let mut slot = state.store.lock().await;
    // The current book remains open until the target is ready and the
    // catalog has been durably published.
    if let Err(error) = catalog.select_book(&root, target, &state.security.closing) {
        if let Some(store) = prepared {
            let _ = store.close().await;
        }
        if let Some(location) = created {
            discard_unpublished_book(&location);
        }
        return Err(error);
    }
    let previous = slot.take();
    if let Some(store) = previous {
        if let Err(error) = store.close().await {
            eprintln!("No se ha podido cerrar SQLite durante el cambio de libro: {error}");
        }
    }
    state.legacy_backups.lock().await.clear();
    *state.restore_candidate.lock().await = None;
    *state.imported_book_code.lock().await = None;
    state.set_data_dir(directory);
    state.first_query_logged.store(false, Ordering::SeqCst);
    *slot = prepared;
    state.security.activate_book(app, snapshot);
    Ok(())
}

fn discard_unpublished_book(path: &Path) {
    if let Err(error) = std::fs::remove_dir_all(path) {
        eprintln!("No se ha podido retirar el libro sin publicar: {error}");
    }
}

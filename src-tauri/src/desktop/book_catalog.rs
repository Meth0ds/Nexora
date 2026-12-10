use super::{protection, AppState};
use crate::{
    domain::Result,
    security::Generation,
    store::{PreparedRestore, Store},
    CommandError, CommandResult,
};
use serde::{Deserialize, Serialize};
use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;
use zeroize::Zeroizing;

const CATALOG: &str = "book-catalog.json";

#[derive(Clone, Serialize, Deserialize)]
struct BookAlias {
    id: Uuid,
    alias: String,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Catalog {
    active: Uuid,
    books: Vec<BookAlias>,
}

impl Catalog {
    pub(super) fn load(root: &Path) -> Result<Self> {
        let value: Self = match std::fs::read(root.join(CATALOG)) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| error.to_string())?,
            Err(error) if error.kind() == ErrorKind::NotFound => Self {
                active: Uuid::nil(),
                books: vec![BookAlias {
                    id: Uuid::nil(),
                    alias: "Libro principal".into(),
                }],
            },
            Err(error) => return Err(crate::security::io_error(error)),
        };
        let unique: std::collections::HashSet<_> = value.books.iter().map(|book| book.id).collect();
        if unique.len() != value.books.len()
            || !unique.contains(&value.active)
            || !unique.contains(&Uuid::nil())
        {
            return Err("El catálogo de libros no es válido.".into());
        }
        Ok(value)
    }

    fn location(root: &Path, id: Uuid) -> PathBuf {
        if id.is_nil() {
            root.to_path_buf()
        } else {
            root.join("books").join(id.to_string())
        }
    }

    pub(super) fn data_dir(&self, root: &Path) -> PathBuf {
        Self::location(root, self.active)
    }

    fn save(&self, root: &Path) -> Result<()> {
        let bytes = serde_json::to_vec(self).map_err(|error| error.to_string())?;
        crate::security::replace(root, &root.join(CATALOG), &bytes)
    }

    fn select_for_restart(
        &mut self,
        root: &Path,
        target: Uuid,
        closing: &AtomicBool,
    ) -> Result<()> {
        if closing.swap(true, Ordering::SeqCst) {
            return Err("Nexora está cerrando el libro.".into());
        }
        let previous = std::mem::replace(&mut self.active, target);
        if let Err(error) = self.save(root) {
            if !error.starts_with("NEXORA_WRITE_COMMITTED:") {
                self.active = previous;
                closing.store(false, Ordering::SeqCst);
                return Err(error);
            }
        }
        Ok(())
    }
}

#[tauri::command]
pub(super) fn book_catalog(app: AppHandle) -> CommandResult<Catalog> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|error| CommandError::from(error.to_string()))?;
    Catalog::load(&root).map_err(CommandError::from)
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(super) enum CatalogAction {
    Open {
        id: Uuid,
    },
    Create {
        alias: String,
    },
    Import {
        alias: String,
        token: String,
        password: Option<Zeroizing<String>>,
        recovery_confirmation: Option<Zeroizing<String>>,
    },
}

#[tauri::command]
pub(super) async fn new_book_recovery_code(
    app: AppHandle,
    state: State<'_, AppState>,
    token: String,
) -> CommandResult<Zeroizing<String>> {
    let result: Result<_> = async {
        state.licensing.admit_edit(&app).await?;
        state.writable()?;
        let candidate = state.restore_candidate.lock().await;
        if !candidate
            .as_ref()
            .is_some_and(|candidate| candidate.matches_encrypted_token(&token))
        {
            return Err("Vuelve a comprobar la copia cifrada.".into());
        }
        let code = crate::security::recovery_code()?;
        *state.imported_book_code.lock().await = Some((token, code.clone()));
        Ok(code)
    }
    .await;
    result.map_err(CommandError::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        domain::{default_boxes, Query, Settings},
        store::Action,
    };

    #[test]
    fn catalog_keeps_the_legacy_directory_and_recovers_the_active_alias() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let mut catalog = Catalog::load(root).unwrap();
        assert_eq!(catalog.data_dir(root), root);
        let active = Uuid::new_v4();
        let destination = Catalog::location(root, active);
        std::fs::create_dir_all(&destination).unwrap();
        catalog.books.push(BookAlias {
            id: active,
            alias: "Café de Málaga".into(),
        });
        catalog.active = active;
        catalog.save(root).unwrap();
        let reopened = Catalog::load(root).unwrap();
        assert_eq!(reopened.data_dir(root), destination);
        assert_eq!(reopened.books[1].alias, "Café de Málaga");
        assert_eq!(Catalog::location(root, Uuid::nil()), root);
    }

    #[test]
    fn failed_catalog_write_releases_the_current_session_for_retry() {
        let root = tempfile::tempdir().unwrap();
        let mut catalog = Catalog::load(root.path()).unwrap();
        let target = Uuid::new_v4();
        catalog.books.push(BookAlias {
            id: target,
            alias: "Segundo libro".into(),
        });
        let closing = AtomicBool::new(false);
        // A directory at the catalog path prevents publishing the replacement.
        std::fs::create_dir(root.path().join(CATALOG)).unwrap();
        assert!(catalog
            .select_for_restart(root.path(), target, &closing)
            .is_err());
        assert!(!closing.load(Ordering::SeqCst));
        assert_eq!(catalog.active, Uuid::nil());
        std::fs::remove_dir(root.path().join(CATALOG)).unwrap();
        catalog
            .select_for_restart(root.path(), target, &closing)
            .unwrap();
        assert!(closing.load(Ordering::SeqCst));
        assert_eq!(Catalog::load(root.path()).unwrap().active, target);
    }

    #[tokio::test]
    async fn a_foreign_copy_cannot_replace_the_active_book_and_can_be_imported() {
        let root = tempfile::tempdir().unwrap();
        let old_dir = root.path().join("principal");
        let new_dir = root.path().join("nuevo");
        let init = async |location: &Path, business: &str| {
            let mut store = Store::open(location.into()).await.unwrap();
            store
                .mutate(Action::Initialize {
                    settings: Settings {
                        business: business.into(),
                        opening_date: "2026-11-01".into(),
                        opening_cents: "100".into(),
                        backup_dir: location.join("backups").to_string_lossy().into(),
                        retention: 2,
                        check_updates: false,
                    },
                    boxes: default_boxes(),
                    confirm_zero: false,
                })
                .await
                .unwrap();
            store
        };
        let mut active = init(&old_dir, "Activo").await;
        let mut source = init(&root.path().join("origen"), "Origen").await;
        let source_id = source.view(Query::default()).await.unwrap().book_id;
        let copy = source
            .backup(root.path().join("copias"), false)
            .await
            .unwrap();
        let candidate = PreparedRestore::new(&old_dir, Path::new(&copy.path))
            .await
            .unwrap();
        assert!(active
            .check_restore_target(&candidate)
            .await
            .unwrap_err()
            .starts_with("NEXORA_OTHER_BOOK:"));
        let mut new_book = Store::open(new_dir.clone()).await.unwrap();
        new_book
            .import_new_book(&candidate, &new_dir)
            .await
            .unwrap();
        let restored = new_book.view(Query::default()).await.unwrap();
        assert_ne!(restored.book_id, source_id);
        assert_eq!(
            restored.settings.unwrap().backup_dir,
            new_dir.join("backups").to_string_lossy()
        );
        assert_eq!(active.settings().await.unwrap().unwrap().business, "Activo");
    }
}

#[tauri::command]
pub(super) async fn change_book(
    app: AppHandle,
    state: State<'_, AppState>,
    action: CatalogAction,
) -> CommandResult<()> {
    let result: Result<()> = async {
        let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
        if state.security.closing.load(Ordering::SeqCst) {
            return Err("Nexora está cerrando el libro.".into());
        }
        if !matches!(action, CatalogAction::Open { .. }) {
            state.licensing.admit_edit(&app).await?;
        }
        if state.updating.swap(true, Ordering::SeqCst) {
            return Err("Hay otra operación en curso. Espera a que termine.".into());
        }
        let _reservation = super::updates::UpdatePreparation::from_reservation(&state.updating);
        let mut catalog = Catalog::load(&root)?;
        let (target, created) = match action {
            CatalogAction::Open { id } => {
                if id == catalog.active {
                    return Ok(());
                }
                if !catalog.books.iter().any(|entry| entry.id == id) {
                    return Err("El libro no existe.".into());
                }
                if !Catalog::location(&root, id).is_dir() {
                    return Err("No se encuentra la carpeta del libro.".into());
                }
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
                    CatalogAction::Open { .. } => unreachable!(),
                };
                let alias = alias.trim();
                if alias.is_empty()
                    || alias.chars().count() > 80
                    || alias.chars().any(char::is_control)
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
                            Store::stage_recovery(staging.path(), candidate, &generation, key)
                                .await?;
                        store.new_workbook_identity().await?;
                        store
                            .set_restored_backup_dir(
                                location.join("backups").to_string_lossy().into(),
                            )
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
        // Keep the current session usable if persisting the new selection fails.
        // Once the catalog changes, finish the restart even if closing reports
        // an error, since the next process will open the selected book.
        if let Err(error) = catalog.select_for_restart(&root, target, &state.security.closing) {
            if let Some(location) = created {
                discard_unpublished_book(&location);
            }
            return Err(error);
        }
        if let Err(error) = protection::lock(&state, &app, true).await {
            eprintln!("No se ha podido cerrar el libro antes del reinicio: {error}");
        }
        if let Some(store) = state.store.lock().await.take() {
            if let Err(error) = store.close().await {
                eprintln!("No se ha podido cerrar SQLite antes del reinicio: {error}");
            }
        }
        state.legacy_backups.lock().await.clear();
        *state.restore_candidate.lock().await = None;
        *state.imported_book_code.lock().await = None;
        app.request_restart();
        Ok(())
    }
    .await;
    result.map_err(CommandError::from)
}

fn discard_unpublished_book(path: &Path) {
    if let Err(error) = std::fs::remove_dir_all(path) {
        eprintln!("No se ha podido retirar el libro sin publicar: {error}");
    }
}

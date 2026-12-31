use super::AppState;
use crate::error_code::ErrorCode;
use crate::{domain::Result, CommandError, CommandResult};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;
use zeroize::Zeroizing;

pub(super) mod recovery;
pub(super) mod removal;
mod switching;

const CATALOG: &str = "book-catalog.json";
const SNAPSHOT: &str = "book-catalog-verified.json";
pub(super) const RECOVERY_REQUIRED: &str =
    "NEXORA_CATALOG_RECOVERY:Revisa el catálogo para volver a abrir tus libros.";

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

#[derive(Serialize, Deserialize)]
struct CatalogSnapshot {
    sha256: String,
    catalog: Catalog,
}

fn catalog_digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

impl Catalog {
    fn legacy() -> Self {
        Self {
            active: Uuid::nil(),
            books: vec![BookAlias {
                id: Uuid::nil(),
                alias: "Libro principal".into(),
            }],
        }
    }

    fn decode(bytes: &[u8]) -> Result<Self> {
        let value: Self =
            serde_json::from_slice(bytes).map_err(|_| "El catálogo de libros no es válido.")?;
        let unique: std::collections::HashSet<_> = value.books.iter().map(|book| book.id).collect();
        if unique.len() != value.books.len() || !unique.contains(&value.active) {
            return Err("El catálogo de libros no es válido.".into());
        }
        Ok(value)
    }

    pub(super) fn load(root: &Path) -> Result<Self> {
        if let Some(bytes) = read_catalog(root, CATALOG)? {
            return Self::decode(&bytes);
        }
        if read_catalog(root, SNAPSHOT)?.is_some() || !recovery::discover(root)?.is_empty() {
            return Err(RECOVERY_REQUIRED.into());
        }
        Ok(Self::legacy())
    }

    pub(super) fn can_initialize_primary(root: &Path, directory: &Path) -> Result<bool> {
        Ok(directory == root && read_catalog(root, CATALOG)?.is_none())
    }

    pub(super) fn startup_book(root: &Path) -> Result<(PathBuf, Option<String>)> {
        std::fs::create_dir_all(root).map_err(crate::security::io_error)?;
        let catalog = Self::load(root)?;
        if let Err(error) = removal::settle(root, &catalog) {
            eprintln!("No se pudo completar un cambio en los libros eliminados: {error}");
        }
        catalog.check_location(root, catalog.active)?;
        let directory = catalog.data_dir(root);
        let alias = catalog
            .books
            .into_iter()
            .find(|book| {
                book.id == catalog.active && (!book.id.is_nil() || book.alias != "Libro principal")
            })
            .map(|book| book.alias);
        Ok((directory, alias))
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
        if read_catalog(root, SNAPSHOT).is_ok_and(|bytes| bytes.is_none()) {
            if let Ok(Some(previous)) = read_catalog(root, CATALOG) {
                if Self::decode(&previous).is_ok() {
                    if let Err(error) = Self::save_snapshot(root, &previous) {
                        eprintln!("No se pudo conservar la copia previa del catálogo: {error}");
                    }
                }
            }
        }
        let bytes = serde_json::to_vec(self).map_err(|error| error.to_string())?;
        // A visible replacement with uncertain durability keeps the previous snapshot.
        crate::security::replace(root, &root.join(CATALOG), &bytes)?;
        if let Err(error) = Self::save_snapshot(root, &bytes) {
            eprintln!("No se pudo actualizar la copia del catálogo: {error}");
        }
        Ok(())
    }

    fn save_snapshot(root: &Path, bytes: &[u8]) -> Result<()> {
        let catalog = Self::decode(bytes)?;
        let canonical = serde_json::to_vec(&catalog).map_err(|error| error.to_string())?;
        let snapshot = CatalogSnapshot {
            sha256: catalog_digest(&canonical),
            catalog,
        };
        let payload = serde_json::to_vec(&snapshot).map_err(|error| error.to_string())?;
        crate::security::replace(root, &root.join(SNAPSHOT), &payload)?;
        let saved =
            read_catalog(root, SNAPSHOT)?.ok_or("No se encuentra la copia del catálogo.")?;
        Self::decode_snapshot(&saved)?;
        if saved != payload {
            return Err("La copia del catálogo no coincide con los datos guardados.".into());
        }
        Ok(())
    }

    fn decode_snapshot(payload: &[u8]) -> Result<Self> {
        let snapshot: CatalogSnapshot =
            serde_json::from_slice(payload).map_err(|_| "La copia del catálogo no es válida.")?;
        let bytes = serde_json::to_vec(&snapshot.catalog).map_err(|error| error.to_string())?;
        if snapshot.sha256 != catalog_digest(&bytes) {
            return Err("La copia del catálogo no supera la comprobación de integridad.".into());
        }
        Self::decode(&bytes)
    }

    fn check_location(&self, root: &Path, id: Uuid) -> Result<()> {
        if !self.books.iter().any(|book| book.id == id) {
            return Err("El libro no existe.".into());
        }
        Self::check_directory(root, id)
    }

    fn check_directory(root: &Path, id: Uuid) -> Result<()> {
        std::fs::read_dir(Self::location(root, id))
            .map(|_| ())
            .map_err(|error| match error.kind() {
                ErrorKind::NotFound | ErrorKind::NotADirectory => {
                    "No se encuentra la carpeta del libro.".into()
                }
                _ => "No se puede acceder a la carpeta del libro. Revisa sus permisos.".into(),
            })
    }

    fn select_book(&mut self, root: &Path, target: Uuid, closing: &AtomicBool) -> Result<()> {
        if closing.swap(true, Ordering::SeqCst) {
            return Err("Nexora está cerrando el libro.".into());
        }
        let previous = std::mem::replace(&mut self.active, target);
        if let Err(error) = self.save(root) {
            if !ErrorCode::WriteCommitted.is(&error) {
                self.active = previous;
                closing.store(false, Ordering::SeqCst);
                return Err(error);
            }
        }
        Ok(())
    }
}

fn read_catalog(root: &Path, name: &str) -> Result<Option<Vec<u8>>> {
    match std::fs::read(root.join(name)) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(crate::security::io_error(error)),
    }
}

#[derive(Serialize)]
struct CatalogBook {
    #[serde(flatten)]
    book: BookAlias,
    issue: Option<String>,
}

#[derive(Serialize)]
pub(super) struct CatalogView {
    active: Uuid,
    books: Vec<CatalogBook>,
    candidates: Vec<recovery::Candidate>,
    scan_issue: Option<String>,
    deleted: usize,
}

#[tauri::command]
pub(super) fn book_catalog(app: AppHandle) -> CommandResult<CatalogView> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|error| CommandError::from(error.to_string()))?;
    let catalog = Catalog::load(&root).map_err(CommandError::from)?;
    let (candidates, scan_issue) = match recovery::discover(&root) {
        Ok(ids) => (recovery::unlisted(&root, &catalog, ids), None),
        Err(error) => (vec![], Some(CommandError::from(error).message)),
    };
    let deleted = removal::deleted(&root, &catalog).map_or(0, |ids| ids.len());
    Ok(CatalogView {
        active: catalog.active,
        deleted,
        books: catalog
            .books
            .into_iter()
            .map(|book| CatalogBook {
                issue: Catalog::check_directory(&root, book.id).err(),
                book,
            })
            .collect(),
        candidates,
        scan_issue,
    })
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(super) enum CatalogAction {
    Open {
        id: Uuid,
    },
    Recover {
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
    use crate::store::{PreparedRestore, Store};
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
        assert!(catalog.select_book(root.path(), target, &closing).is_err());
        assert!(!closing.load(Ordering::SeqCst));
        assert_eq!(catalog.active, Uuid::nil());
        std::fs::remove_dir(root.path().join(CATALOG)).unwrap();
        catalog.select_book(root.path(), target, &closing).unwrap();
        assert!(closing.load(Ordering::SeqCst));
        assert_eq!(Catalog::load(root.path()).unwrap().active, target);
    }

    #[tokio::test]
    async fn v164_upgrades_only_the_selected_book_and_keeps_catalog_and_backups() {
        let profile = tempfile::tempdir().unwrap();
        let root = profile.path();
        let mut catalog = Catalog::load(root).unwrap();
        let secondary = Uuid::new_v4();
        let folder = Catalog::location(root, secondary);
        std::fs::create_dir_all(&folder).unwrap();
        Store::seed_v164_book(root, "Principal").await;
        Store::seed_v164_book(&folder, "Sucursal").await;
        catalog.books.push(BookAlias {
            id: secondary,
            alias: "Sucursal".into(),
        });
        let file = |dir: &Path| std::fs::read(dir.join("nexora.sqlite")).unwrap();
        let mut untouched = file(root);
        let mut snapshots = Vec::new();
        for (active, name, other) in [
            (secondary, "Sucursal", root),
            (Uuid::nil(), "Principal", folder.as_path()),
            (secondary, "Sucursal", root),
        ] {
            catalog.active = active;
            catalog.save(root).unwrap();
            let before = std::fs::read(root.join(CATALOG)).unwrap();
            let (directory, _) = Catalog::startup_book(root).unwrap();
            let allow_create = Catalog::can_initialize_primary(root, &directory).unwrap();
            assert!(!allow_create);
            let mut store = AppState::open_plain_book(&directory, allow_create)
                .await
                .unwrap();
            assert_eq!(store.settings().await.unwrap().unwrap().business, name);
            assert_eq!(
                store
                    .view(Query::default())
                    .await
                    .unwrap()
                    .totals
                    .closing_cents,
                "48050"
            );
            store.close().await.unwrap();
            assert_eq!(file(other), untouched);
            assert_eq!(std::fs::read(root.join(CATALOG)).unwrap(), before);
            // The desktop also enables regular durable backups on startup.
            let mut snapshots_for_book = Store::recent_backups(&directory)
                .into_iter()
                .filter(|copy| copy.before_migration);
            let path = PathBuf::from(snapshots_for_book.next().unwrap().path);
            assert!(snapshots_for_book.next().is_none());
            assert!(path.starts_with(directory.join("recovery")));
            snapshots.push((path.clone(), std::fs::read(path).unwrap()));
            for (file, original) in &snapshots {
                assert_eq!(&std::fs::read(file).unwrap(), original);
            }
            untouched = file(&directory);
        }
    }

    #[tokio::test]
    async fn a_registered_book_with_a_missing_or_empty_database_is_never_initialized() {
        let profile = tempfile::tempdir().unwrap();
        let root = profile.path();
        let mut catalog = Catalog::load(root).unwrap();
        assert!(Catalog::can_initialize_primary(root, root).unwrap());
        let main = AppState::open_plain_book(root, true).await.unwrap();
        main.close().await.unwrap();
        let main_file = root.join("nexora.sqlite");
        let main_before = std::fs::read(&main_file).unwrap();

        let active = Uuid::new_v4();
        let folder = Catalog::location(root, active);
        std::fs::create_dir_all(&folder).unwrap();
        catalog.books.push(BookAlias {
            id: active,
            alias: "Secundario".into(),
        });
        catalog.active = active;
        catalog.save(root).unwrap();
        let (directory, _) = Catalog::startup_book(root).unwrap();
        let allow_create = Catalog::can_initialize_primary(root, &directory).unwrap();
        assert!(!allow_create);
        let database = folder.join("nexora.sqlite");
        assert!(AppState::open_plain_book(&directory, allow_create)
            .await
            .is_err());
        assert!(!database.exists());

        std::fs::write(&database, []).unwrap();
        assert!(AppState::open_plain_book(&directory, allow_create)
            .await
            .is_err());
        assert_eq!(std::fs::metadata(database).unwrap().len(), 0);
        assert_eq!(Catalog::load(root).unwrap().active, active);
        assert_eq!(std::fs::read(main_file).unwrap(), main_before);
        assert!(!Catalog::can_initialize_primary(root, root).unwrap());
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
    switching::change_book(&app, &state, action)
        .await
        .map_err(CommandError::from)
}

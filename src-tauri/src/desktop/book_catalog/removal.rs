//! Deleted books keep every file until the user removes them for good.
//!
//! A record next to the stored files names each deleted book. The catalog
//! decides where a book belongs: listed books live in their usual place and
//! recorded books that are not listed live in `deleted-books`. An interrupted
//! change is completed from that rule, and no step overwrites a file.
use super::{Catalog, CATALOG};
use crate::{
    desktop::{protection, AppState},
    domain::Result,
    error_code::ErrorCode,
    security::{self, Generation},
    CommandError, CommandResult,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::atomic::Ordering,
};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;
use zeroize::Zeroizing;

const FOLDER: &str = "deleted-books";
const PURGE: &str = "purge-";
const PENDING_CREDENTIAL: &str =
    "NEXORA_CREDENTIAL_REQUIRED:Introduce la contraseña o la clave de emergencia del libro.";

#[derive(Clone, Serialize, Deserialize)]
struct Record {
    id: Uuid,
    alias: String,
    deleted_at: String,
}

#[derive(Debug, Serialize)]
pub(in crate::desktop) struct BookSummary {
    id: Uuid,
    alias: String,
    deleted_at: Option<String>,
    modified_at: Option<String>,
    bytes: u64,
    protected: bool,
}

fn exists(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(security::io_error(error)),
    }
}

fn folder(root: &Path) -> PathBuf {
    root.join(FOLDER)
}

fn stored(root: &Path, id: Uuid) -> PathBuf {
    folder(root).join(id.to_string())
}

fn record_path(root: &Path, id: Uuid) -> PathBuf {
    folder(root).join(format!("{id}.json"))
}

/// The first book shares its folder with the application, so only its own
/// files may move. Everything else there belongs to Nexora or to other books.
fn owned(name: &str) -> bool {
    const SUFFIXES: [&str; 4] = ["", "-wal", "-shm", "-journal"];
    let database = |base: &str| {
        name.strip_prefix(base)
            .is_some_and(|suffix| SUFFIXES.contains(&suffix))
    };
    let generation = name
        .strip_prefix("book-")
        .and_then(|name| name.split_once(".sqlite"))
        .is_some_and(|(id, suffix)| Uuid::parse_str(id).is_ok() && SUFFIXES.contains(&suffix));
    generation
        || database("nexora.sqlite")
        || database("security-audit.sqlite")
        || matches!(
            name,
            "book-protection.json"
                | "book-protection-pending.json"
                | "backup-status.json"
                | "durable-backup-status.json"
                | "backup-writer.json"
                | "restore-local-backup.json"
                | "startup-recovery.json"
                | "idle-lock.json"
                | "startup.log"
                | "recovery"
                | "recent-backups"
                | "backups"
        )
}

fn owned_names(directory: &Path) -> Result<Vec<std::ffi::OsString>> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(security::io_error(error)),
    };
    let mut names = Vec::new();
    for entry in entries {
        let name = entry.map_err(security::io_error)?.file_name();
        if name.to_str().is_some_and(owned) {
            names.push(name);
        }
    }
    names.sort_unstable();
    Ok(names)
}

fn move_new(source: &Path, target: &Path) -> Result<()> {
    if exists(target)? {
        return Err(
            "Ya hay archivos de un libro en el destino. No se ha sustituido ninguno.".into(),
        );
    }
    fs::rename(source, target).map_err(security::io_error)
}

/// Moves a whole book. Repeating it after an interruption moves what is left.
fn relocate(id: Uuid, from: &Path, to: &Path) -> Result<()> {
    if id.is_nil() {
        let names = owned_names(from)?;
        for name in &names {
            if exists(&to.join(name))? {
                return Err(
                    "Ya hay archivos de un libro en el destino. No se ha sustituido ninguno."
                        .into(),
                );
            }
        }
        fs::create_dir_all(to).map_err(security::io_error)?;
        for name in &names {
            move_new(&from.join(name), &to.join(name))?;
        }
    } else if exists(from)? {
        fs::create_dir_all(to.parent().unwrap()).map_err(security::io_error)?;
        move_new(from, to)?;
        security::sync_directory(from.parent().unwrap()).map_err(security::io_error)?;
    }
    let target = if id.is_nil() {
        to
    } else {
        to.parent().unwrap()
    };
    security::sync_directory(target).map_err(security::io_error)
}

fn hide(root: &Path, id: Uuid) -> Result<()> {
    relocate(id, &Catalog::location(root, id), &stored(root, id))
}

fn bring_back(root: &Path, id: Uuid) -> Result<()> {
    let stored = stored(root, id);
    relocate(id, &stored, &Catalog::location(root, id))?;
    if id.is_nil() && exists(&stored)? {
        // Only the empty shell of the first book is left.
        fs::remove_dir(&stored).map_err(security::io_error)?;
    }
    Ok(())
}

fn read_record(root: &Path, id: Uuid) -> Result<Option<Record>> {
    match fs::read(record_path(root, id)) {
        Ok(bytes) => Ok(Some(
            serde_json::from_slice::<Record>(&bytes)
                .ok()
                .filter(|record| record.id == id)
                // The files matter more than their label.
                .unwrap_or_else(|| Record {
                    id,
                    alias: format!("Libro {id}"),
                    deleted_at: String::new(),
                }),
        )),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(security::io_error(error)),
    }
}

fn write_record(root: &Path, record: &Record) -> Result<()> {
    fs::create_dir_all(folder(root)).map_err(security::io_error)?;
    let bytes = serde_json::to_vec(record).map_err(|error| error.to_string())?;
    security::replace(&folder(root), &record_path(root, record.id), &bytes)
}

fn forget_record(root: &Path, id: Uuid) -> Result<()> {
    match fs::remove_file(record_path(root, id)) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(security::io_error(error)),
        _ => security::sync_directory(&folder(root)).map_err(security::io_error),
    }
}

pub(super) fn recorded(root: &Path) -> Result<Vec<Uuid>> {
    let entries = match fs::read_dir(folder(root)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(security::io_error(error)),
    };
    let mut ids = Vec::new();
    for entry in entries {
        let name = entry.map_err(security::io_error)?.file_name();
        if let Some(id) = name
            .to_str()
            .and_then(|name| name.strip_suffix(".json"))
            .and_then(|name| Uuid::parse_str(name).ok())
        {
            ids.push(id);
        }
    }
    ids.sort_unstable();
    Ok(ids)
}

fn is_listed(catalog: &Catalog, id: Uuid) -> bool {
    catalog.books.iter().any(|book| book.id == id)
}

/// Books that can still be recovered.
pub(super) fn deleted(root: &Path, catalog: &Catalog) -> Result<Vec<Uuid>> {
    Ok(recorded(root)?
        .into_iter()
        .filter(|id| !is_listed(catalog, *id))
        .collect())
}

fn finish_purges(root: &Path) -> Result<()> {
    let entries = match fs::read_dir(folder(root)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(security::io_error(error)),
    };
    for entry in entries {
        let entry = entry.map_err(security::io_error)?;
        let name = entry.file_name();
        let Some(id) = name
            .to_str()
            .and_then(|name| name.strip_prefix(PURGE))
            .and_then(|name| Uuid::parse_str(name).ok())
        else {
            continue;
        };
        forget_record(root, id)?;
        // A symbolic link is unlinked; its target is never followed.
        let result = if entry.file_type().map_err(security::io_error)?.is_dir() {
            fs::remove_dir_all(entry.path())
        } else {
            fs::remove_file(entry.path())
        };
        result.map_err(security::io_error)?;
    }
    Ok(())
}

/// Puts one recorded book where the catalog says it belongs.
fn settle_book(root: &Path, catalog: &Catalog, id: Uuid) -> Result<()> {
    if read_record(root, id)?.is_none() {
        Ok(())
    } else if is_listed(catalog, id) {
        bring_back(root, id)?;
        forget_record(root, id)
    } else {
        hide(root, id)
    }
}

/// Completes whatever an unexpected exit left half done.
pub(super) fn settle(root: &Path, catalog: &Catalog) -> Result<()> {
    if !exists(&root.join(CATALOG))? {
        return Ok(());
    }
    let mut first = finish_purges(root).err();
    for id in recorded(root)? {
        if let Err(error) = settle_book(root, catalog, id) {
            first.get_or_insert(error);
        }
    }
    first.map_or(Ok(()), Err)
}

fn save(catalog: &Catalog, root: &Path) -> Result<()> {
    match catalog.save(root) {
        Err(error) if !ErrorCode::WriteCommitted.is(&error) => Err(error),
        _ => Ok(()),
    }
}

pub(super) fn delete(root: &Path, id: Uuid) -> Result<()> {
    let mut catalog = Catalog::load(root)?;
    settle_book(root, &catalog, id)?;
    if catalog.active == id {
        return Err("Abre otro libro antes de eliminar este.".into());
    }
    catalog.check_location(root, id)?;
    if exists(&stored(root, id))? {
        return Err("Ya hay un libro eliminado en esa ubicación.".into());
    }
    let position = catalog.books.iter().position(|book| book.id == id).unwrap();
    let book = catalog.books.remove(position);
    write_record(
        root,
        &Record {
            id,
            alias: book.alias.clone(),
            deleted_at: chrono::Utc::now().to_rfc3339(),
        },
    )
    .or_else(|error| {
        if ErrorCode::WriteCommitted.is(&error) {
            Ok(())
        } else {
            Err(error)
        }
    })?;
    if let Err(error) = save(&catalog, root) {
        let _ = forget_record(root, id);
        return Err(error);
    }
    if let Err(error) = hide(root, id) {
        // The list goes back first: it is what decides where the files belong.
        catalog.books.insert(position, book);
        if save(&catalog, root).is_ok() {
            if let Err(issue) = settle(root, &catalog) {
                eprintln!("La eliminación cancelada se completará al reiniciar: {issue}");
            }
        }
        return Err(error);
    }
    Ok(())
}

pub(super) fn restore(root: &Path, id: Uuid) -> Result<String> {
    let mut catalog = Catalog::load(root)?;
    settle_book(root, &catalog, id)?;
    let record = read_record(root, id)?
        .filter(|_| !is_listed(&catalog, id))
        .ok_or("El libro ya no está entre los eliminados. Actualiza la lista.")?;
    if !exists(&stored(root, id))? {
        return Err("No se encuentra la carpeta del libro eliminado.".into());
    }
    let mut alias = record.alias.clone();
    let mut suffix = 2;
    while catalog
        .books
        .iter()
        .any(|book| book.alias.to_lowercase() == alias.to_lowercase())
    {
        alias = format!("{} ({suffix})", record.alias);
        suffix += 1;
    }
    bring_back(root, id)?;
    let book = super::BookAlias {
        id,
        alias: alias.clone(),
    };
    if id.is_nil() {
        catalog.books.insert(0, book);
    } else {
        catalog.books.push(book);
    }
    if let Err(error) = save(&catalog, root) {
        if let Err(issue) = hide(root, id) {
            eprintln!("El libro volverá a Eliminados al reiniciar: {issue}");
        }
        return Err(error);
    }
    if let Err(issue) = forget_record(root, id) {
        eprintln!("La ficha del libro recuperado se retirará al reiniciar: {issue}");
    }
    Ok(alias)
}

fn envelope(root: &Path, id: Uuid) -> Option<security::Envelope> {
    Generation::load(&stored(root, id)).ok()??.envelope
}

/// The caller has already checked the credential of a protected book.
pub(super) fn purge(root: &Path, id: Uuid, confirmation: &str) -> Result<()> {
    let catalog = Catalog::load(root)?;
    settle_book(root, &catalog, id)?;
    let record = read_record(root, id)?
        .filter(|_| !is_listed(&catalog, id))
        .ok_or("El libro ya no está entre los eliminados. Actualiza la lista.")?;
    if confirmation.trim() != record.alias.trim() {
        return Err("El nombre escrito no coincide con el del libro.".into());
    }
    let stored = stored(root, id);
    if exists(&stored)? {
        // From this rename on, the removal completes even after a power cut.
        move_new(&stored, &folder(root).join(format!("{PURGE}{id}")))?;
        security::sync_directory(&folder(root)).map_err(security::io_error)?;
    }
    forget_record(root, id)?;
    finish_purges(root).map_err(|_| {
        "El libro ya no se puede recuperar, pero quedan archivos por borrar. Nexora lo terminará al reiniciar.".into()
    })
}

fn size(path: &Path) -> u64 {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return 0;
    };
    if !metadata.is_dir() {
        return metadata.len();
    }
    fs::read_dir(path).map_or(0, |entries| {
        entries.flatten().map(|entry| size(&entry.path())).sum()
    })
}

fn summary(directory: &Path, id: Uuid, alias: String, deleted_at: Option<String>) -> BookSummary {
    let names = owned_names(directory).unwrap_or_default();
    let modified = names
        .iter()
        .filter(|name| {
            name.to_str()
                .is_some_and(|name| name.starts_with("nexora.sqlite") || name.starts_with("book-"))
        })
        .filter_map(|name| fs::metadata(directory.join(name)).ok()?.modified().ok())
        .max();
    BookSummary {
        id,
        alias,
        deleted_at: deleted_at.filter(|value| !value.is_empty()),
        modified_at: modified.map(|time| chrono::DateTime::<chrono::Utc>::from(time).to_rfc3339()),
        bytes: if id.is_nil() {
            names.iter().map(|name| size(&directory.join(name))).sum()
        } else {
            size(directory)
        },
        protected: Generation::load(directory)
            .ok()
            .flatten()
            .is_some_and(|generation| generation.envelope.is_some()),
    }
}

fn summaries(root: &Path) -> Result<Vec<BookSummary>> {
    let catalog = Catalog::load(root)?;
    let mut books = Vec::new();
    for id in deleted(root, &catalog)? {
        if let Some(record) = read_record(root, id)? {
            books.push(summary(
                &stored(root, id),
                id,
                record.alias,
                Some(record.deleted_at),
            ));
        }
    }
    books.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
    Ok(books)
}

async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|error| error.to_string())?
}

/// Runs a change to the catalog while no other operation can touch any book.
async fn exclusively<T: Send + 'static>(
    app: &AppHandle,
    state: &AppState,
    session: Option<Uuid>,
    credential: Option<(Uuid, Option<Zeroizing<String>>, bool)>,
    task: impl FnOnce(&Path) -> Result<T> + Send + 'static,
) -> Result<T> {
    state.security.admit_webview(session)?;
    state.licensing.admit_edit(app).await?;
    if state.updating.swap(true, Ordering::SeqCst) {
        return Err("Hay otra operación en curso. Espera a que termine.".into());
    }
    let _reservation =
        crate::desktop::updates::UpdatePreparation::from_reservation(&state.updating);
    let _transition = state
        .security
        .exclusive
        .try_lock()
        .map_err(|_| security::BUSY)?;
    state.security.admit_webview(session)?;
    state.licensing.require_edit()?;
    let root = state.catalog_root.clone();
    if let Some((id, secret, recovery)) = credential {
        if let Some(envelope) = envelope(&root, id) {
            state.security.check_delay()?;
            let secret = secret
                .filter(|secret| !secret.is_empty())
                .ok_or(PENDING_CREDENTIAL)?;
            let key = protection::unlock_key(envelope, secret, recovery).await;
            state.security.result_of_credential(&key);
            key?;
        }
    }
    blocking(move || task(&root)).await
}

fn catalog_root(app: &AppHandle) -> Result<PathBuf> {
    app.path().app_data_dir().map_err(|error| error.to_string())
}

#[tauri::command]
pub(in crate::desktop) async fn deleted_books(app: AppHandle) -> CommandResult<Vec<BookSummary>> {
    let root = catalog_root(&app).map_err(CommandError::from)?;
    blocking(move || summaries(&root))
        .await
        .map_err(CommandError::from)
}

#[tauri::command]
pub(in crate::desktop) async fn book_summary(
    app: AppHandle,
    id: Uuid,
) -> CommandResult<BookSummary> {
    let root = catalog_root(&app).map_err(CommandError::from)?;
    blocking(move || {
        let catalog = Catalog::load(&root)?;
        catalog.check_location(&root, id)?;
        let alias = catalog
            .books
            .iter()
            .find(|book| book.id == id)
            .map(|book| book.alias.clone())
            .ok_or("El libro no existe.")?;
        Ok(summary(&Catalog::location(&root, id), id, alias, None))
    })
    .await
    .map_err(CommandError::from)
}

#[tauri::command]
pub(in crate::desktop) async fn delete_book(
    app: AppHandle,
    state: State<'_, AppState>,
    session: Option<Uuid>,
    id: Uuid,
) -> CommandResult<()> {
    exclusively(&app, &state, session, None, move |root| delete(root, id))
        .await
        .map_err(CommandError::from)
}

#[tauri::command]
pub(in crate::desktop) async fn restore_deleted_book(
    app: AppHandle,
    state: State<'_, AppState>,
    session: Option<Uuid>,
    id: Uuid,
) -> CommandResult<String> {
    exclusively(&app, &state, session, None, move |root| restore(root, id))
        .await
        .map_err(CommandError::from)
}

#[tauri::command]
pub(in crate::desktop) async fn purge_deleted_book(
    app: AppHandle,
    state: State<'_, AppState>,
    session: Option<Uuid>,
    id: Uuid,
    confirmation: String,
    credential: Option<Zeroizing<String>>,
    recovery: Option<bool>,
) -> CommandResult<()> {
    exclusively(
        &app,
        &state,
        session,
        Some((id, credential, recovery.unwrap_or(false))),
        move |root| purge(root, id, &confirmation),
    )
    .await
    .map_err(CommandError::from)
}

#[cfg(test)]
mod tests {
    use super::super::{recovery, BookAlias};
    use super::*;
    use crate::{desktop::AppState, domain::Query};
    use std::collections::BTreeMap;

    /// Every file of the profile and its content, by relative path.
    fn files(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
        fn walk(base: &Path, path: &Path, found: &mut BTreeMap<PathBuf, Vec<u8>>) {
            for entry in fs::read_dir(path).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    walk(base, &path, found);
                } else {
                    found.insert(
                        path.strip_prefix(base).unwrap().into(),
                        fs::read(&path).unwrap(),
                    );
                }
            }
        }
        let mut found = BTreeMap::new();
        walk(root, root, &mut found);
        found.retain(|path, _| !path.to_string_lossy().starts_with("book-catalog"));
        found
    }

    fn add_book(root: &Path, catalog: &mut Catalog, alias: &str) -> Uuid {
        let id = Uuid::new_v4();
        let place = Catalog::location(root, id);
        fs::create_dir_all(place.join("backups")).unwrap();
        fs::write(place.join("nexora.sqlite"), alias).unwrap();
        fs::write(place.join("backups/copia.sqlite"), "copia").unwrap();
        catalog.books.push(BookAlias {
            id,
            alias: alias.into(),
        });
        id
    }

    /// A first book in the shared folder and an open second one.
    fn profile() -> (tempfile::TempDir, Uuid, Uuid) {
        let profile = tempfile::tempdir().unwrap();
        let root = profile.path();
        fs::create_dir_all(root.join("recent-backups/adjuntos")).unwrap();
        fs::create_dir_all(root.join("updater-v1")).unwrap();
        for (name, text) in [
            ("nexora.sqlite", "principal"),
            ("nexora.sqlite-wal", "diario"),
            ("recent-backups/adjuntos/a.adjunto", "ticket"),
            ("updates.log", "app"),
            ("security.log", "app"),
            ("updater-v1/release.json", "app"),
        ] {
            fs::write(root.join(name), text).unwrap();
        }
        let mut catalog = Catalog::legacy();
        let open = add_book(root, &mut catalog, "Abierto");
        let other = add_book(root, &mut catalog, "Tienda");
        catalog.active = open;
        catalog.save(root).unwrap();
        (profile, open, other)
    }

    #[test]
    fn a_deleted_book_leaves_the_list_and_comes_back_untouched() {
        let (profile, _, other) = profile();
        let root = profile.path();
        for id in [other, Uuid::nil()] {
            let before = files(root);
            let order = Catalog::load(root).unwrap().books.len();
            delete(root, id).unwrap();
            let catalog = Catalog::load(root).unwrap();
            assert!(!is_listed(&catalog, id));
            assert_eq!(deleted(root, &catalog).unwrap(), [id]);
            assert!(
                recovery::unlisted(root, &catalog, recovery::discover(root).unwrap()).is_empty()
            );
            // The application's own files stay where they were.
            assert_eq!(fs::read(root.join("updates.log")).unwrap(), b"app");
            assert!(root.join("updater-v1/release.json").exists());
            assert!(!Catalog::location(root, id).join("nexora.sqlite").exists());
            assert_eq!(files(root).len(), before.len() + 1);

            restore(root, id).unwrap();
            let catalog = Catalog::load(root).unwrap();
            assert_eq!(catalog.books.len(), order);
            assert!(catalog.books[0].id.is_nil());
            assert_eq!(files(root), before);
        }
    }

    #[test]
    fn the_open_book_and_unknown_books_cannot_be_deleted() {
        let (profile, open, _) = profile();
        let before = files(profile.path());
        assert!(delete(profile.path(), open)
            .unwrap_err()
            .contains("Abre otro libro"));
        assert!(delete(profile.path(), Uuid::new_v4()).is_err());
        assert!(restore(profile.path(), open).is_err());
        assert!(purge(profile.path(), open, "Abierto").is_err());
        assert_eq!(files(profile.path()), before);
    }

    #[test]
    fn only_the_exact_name_removes_a_deleted_book_for_good() {
        let (profile, _, other) = profile();
        let root = profile.path();
        let mut expected = files(root);
        // A listed book is never removed, even with its name.
        assert!(purge(root, other, "Tienda").is_err());
        assert_eq!(files(root), expected);
        delete(root, other).unwrap();
        let hidden = files(root);
        for wrong in ["", "tienda", "Tienda 2"] {
            assert!(purge(root, other, wrong).unwrap_err().contains("nombre"));
        }
        assert_eq!(files(root), hidden);
        purge(root, other, " Tienda ").unwrap();
        expected.retain(|path, _| !path.starts_with(Path::new("books").join(other.to_string())));
        assert_eq!(files(root), expected);
        assert!(restore(root, other).is_err());
        assert!(!is_listed(&Catalog::load(root).unwrap(), other));
    }

    #[test]
    fn an_interruption_at_any_point_is_completed_without_losing_files() {
        for id in [None, Some(Uuid::nil())] {
            let (profile, _, other) = profile();
            let root = profile.path();
            let id = id.unwrap_or(other);
            let before = files(root);
            let mut catalog = Catalog::load(root).unwrap();
            let record = Record {
                id,
                alias: "Tienda".into(),
                deleted_at: String::new(),
            };
            // Closed after the record: the book is still listed and stays.
            write_record(root, &record).unwrap();
            Catalog::startup_book(root).unwrap();
            assert_eq!(files(root), before);

            // Closed after the list was saved and with one file moved.
            write_record(root, &record).unwrap();
            catalog.books.retain(|book| book.id != id);
            catalog.save(root).unwrap();
            if id.is_nil() {
                fs::create_dir_all(stored(root, id)).unwrap();
                fs::rename(
                    root.join("nexora.sqlite"),
                    stored(root, id).join("nexora.sqlite"),
                )
                .unwrap();
            }
            Catalog::startup_book(root).unwrap();
            assert!(!Catalog::location(root, id).join("nexora.sqlite").exists());
            assert_eq!(files(root).len(), before.len() + 1);

            // Closed while it was being recovered, before the list changed.
            bring_back(root, id).unwrap();
            Catalog::startup_book(root).unwrap();
            assert_eq!(deleted(root, &Catalog::load(root).unwrap()).unwrap(), [id]);
            restore(root, id).unwrap();
            assert_eq!(files(root), before);

            // Closed in the middle of the permanent removal.
            delete(root, id).unwrap();
            fs::rename(stored(root, id), folder(root).join(format!("{PURGE}{id}"))).unwrap();
            Catalog::startup_book(root).unwrap();
            assert_eq!(fs::read_dir(folder(root)).unwrap().count(), 0);
        }
    }

    #[test]
    fn nothing_is_overwritten_when_the_place_is_taken() {
        let (profile, _, other) = profile();
        let root = profile.path();
        delete(root, Uuid::nil()).unwrap();
        fs::write(root.join("nexora.sqlite"), "otro").unwrap();
        let before = files(root);
        assert!(restore(root, Uuid::nil()).is_err());
        assert_eq!(files(root), before);
        // Neither opening Nexora nor the other books depend on settling it.
        delete(root, other).unwrap();
        restore(root, other).unwrap();
        assert!(Catalog::startup_book(root).is_ok());
        assert_eq!(files(root), before);
    }

    #[test]
    fn a_failed_catalog_write_keeps_the_book() {
        let (profile, _, other) = profile();
        let root = profile.path();
        let before = files(root);
        // The stored place is taken, so the files cannot move.
        fs::create_dir_all(stored(root, other)).unwrap();
        assert!(delete(root, other).is_err());
        assert!(is_listed(&Catalog::load(root).unwrap(), other));
        assert_eq!(files(root), before);
    }

    #[test]
    fn a_recovered_book_takes_a_free_name() {
        let (profile, _, other) = profile();
        let root = profile.path();
        delete(root, other).unwrap();
        let mut catalog = Catalog::load(root).unwrap();
        add_book(root, &mut catalog, "TIENDA");
        catalog.save(root).unwrap();
        assert_eq!(restore(root, other).unwrap(), "Tienda (2)");
    }

    #[tokio::test]
    async fn a_real_first_book_reopens_after_being_recovered() {
        let profile = tempfile::tempdir().unwrap();
        let root = profile.path();
        AppState::open_plain_book(root, true)
            .await
            .unwrap()
            .close()
            .await
            .unwrap();
        let mut catalog = Catalog::legacy();
        catalog.active = add_book(root, &mut catalog, "Abierto");
        catalog.save(root).unwrap();
        let expected = fs::read(root.join("nexora.sqlite")).unwrap();
        delete(root, Uuid::nil()).unwrap();
        let summary = summaries(root).unwrap().remove(0);
        assert_eq!(summary.alias, "Libro principal");
        assert!(summary.bytes > 0 && summary.modified_at.is_some() && !summary.protected);
        assert!(!Catalog::can_initialize_primary(root, root).unwrap());
        restore(root, Uuid::nil()).unwrap();
        assert_eq!(fs::read(root.join("nexora.sqlite")).unwrap(), expected);
        let mut store = AppState::open_plain_book(root, false).await.unwrap();
        store.view(Query::default()).await.unwrap();
        store.close().await.unwrap();
    }

    #[test]
    fn a_protected_book_asks_for_its_credential() {
        let (profile, _, other) = profile();
        let root = profile.path();
        let password = "Contraseña de pruebas segura";
        let (lock, _) =
            security::Envelope::new(password, &security::recovery_code().unwrap()).unwrap();
        let generation = Generation::new(Some(lock));
        let place = Catalog::location(root, other);
        fs::write(generation.path(&place), "cifrado").unwrap();
        generation.publish(&place).unwrap();
        delete(root, other).unwrap();
        assert!(summaries(root).unwrap()[0].protected);
        let lock = envelope(root, other).unwrap();
        assert!(lock.unlock("otra contraseña cualquiera", false).is_err());
        assert!(lock.unlock(password, false).is_ok());
    }
}

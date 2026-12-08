use super::AppState;
use crate::{
    domain::Result,
    security,
    store::{PreparedRestore, Store},
    CommandError, CommandResult,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
};
use tauri::State;
use uuid::Uuid;

const CHANGED: &str =
    "NEXORA_LEGACY_BACKUP_CHANGED:La copia original o la cifrada ha cambiado. Crea y verifica otra copia cifrada antes de retirar el original.";
const NOT_A_BACKUP: &str = "Selecciona un archivo de copia SQLite de Nexora.";
const PROTECTION_REQUIRED: &str = "Activa el cifrado del libro para proteger las copias antiguas.";

#[derive(Serialize)]
pub(super) struct Candidate {
    path: String,
    modified: String,
}

#[derive(Serialize)]
pub(super) struct Verified {
    path: String,
    token: Uuid,
}

pub(super) type VerifiedCopies = HashMap<Uuid, Verification>;

#[derive(Clone)]
pub(super) struct Verification {
    session: Uuid,
    source: PathBuf,
    destination: PathBuf,
    original_hash: [u8; 32],
    encrypted_hash: [u8; 32],
}

fn plain_file(path: &Path) -> bool {
    if !path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("sqlite") || ext.eq_ignore_ascii_case("nexora"))
        || !fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_file())
    {
        return false;
    }
    let mut header = [0; 16];
    File::open(path)
        .and_then(|mut file| file.read_exact(&mut header))
        .is_ok()
        && &header == b"SQLite format 3\0"
}

fn backup_location(path: &Path, data_dir: &Path) -> bool {
    !path.starts_with(data_dir) || path.starts_with(data_dir.join("backups"))
}

fn standalone(path: &Path) -> Result<()> {
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut sidecar = path.as_os_str().to_os_string();
        sidecar.push(suffix);
        match fs::symlink_metadata(sidecar) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(security::io_error(error)),
            Ok(_) => return Err(
                "La base tiene un diario de SQLite. Ciérrala en la aplicación que la está usando y vuelve a comprobarla.".into(),
            ),
        }
    }
    Ok(())
}

fn file_hash(path: &Path) -> Result<[u8; 32]> {
    if !fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_file()) {
        return Err(CHANGED.into());
    }
    let mut file = File::open(path).map_err(security::io_error)?;
    security::content_hash(&mut file)
}

fn move_to_trash(path: &Path) -> Result<()> {
    let context = trash::TrashContext::new();
    #[cfg(target_os = "macos")]
    let context = {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        let mut context = context;
        context.set_delete_method(DeleteMethod::NsFileManager);
        context
    };
    context
        .delete(path)
        .map_err(|_| "El sistema no ha podido mover el original a la papelera.".to_owned())
}

fn init_source(path: &Path, data_dir: &Path) -> Result<PathBuf> {
    if !plain_file(path) {
        return Err(NOT_A_BACKUP.into());
    }
    let path = path.canonicalize().map_err(security::io_error)?;
    if !backup_location(&path, data_dir) {
        return Err(
            "Selecciona una carpeta de copias fuera de los datos internos de Nexora.".into(),
        );
    }
    standalone(&path)?;
    Ok(path)
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| "No se ha podido completar la comprobación de la copia.")?
}

#[tauri::command]
pub(super) async fn find_legacy_backups(
    state: State<'_, AppState>,
    directory: String,
    session: Option<Uuid>,
) -> CommandResult<Vec<Candidate>> {
    let result: Result<_> = async {
        let admitted = state.security.admit_webview(session)?;
        if !state.security.snapshot().protected {
            return Err(PROTECTION_REQUIRED.into());
        }
        let data_dir = state.data_dir.clone();
        let paths = blocking(move || {
            let data_dir = data_dir.canonicalize().map_err(security::io_error)?;
            let directory = PathBuf::from(directory)
                .canonicalize()
                .map_err(security::io_error)?;
            if !backup_location(&directory, &data_dir) {
                return Err(
                    "Selecciona tu carpeta de copias, fuera de los datos internos de Nexora."
                        .into(),
                );
            }
            let mut candidates = Vec::new();
            for entry in fs::read_dir(directory).map_err(security::io_error)? {
                let entry = entry.map_err(security::io_error)?;
                let path = entry.path();
                if path.to_str().is_some() && plain_file(&path) {
                    if let Ok(modified) = entry.metadata().and_then(|meta| meta.modified()) {
                        candidates.push((path, chrono::DateTime::<chrono::Utc>::from(modified)));
                    }
                }
            }
            candidates.sort_unstable_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            Ok(candidates)
        })
        .await?;
        let mut copies = Vec::new();
        for (path, modified) in paths {
            if state.security.admit_webview(session)? != admitted {
                return Err(security::LOCKED.into());
            }
            if Store::matches_legacy_backup(&path).await {
                copies.push(Candidate {
                    path: path.to_string_lossy().into(),
                    modified: modified.to_rfc3339(),
                });
            }
        }
        if state.security.admit_webview(session)? != admitted {
            return Err(security::LOCKED.into());
        }
        Ok(copies)
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub(super) async fn encrypt_legacy_backup(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
    session: Option<Uuid>,
) -> CommandResult<Verified> {
    use tauri::Manager;

    let result: Result<_> = async {
        let admitted = state.security.admit_webview(session)?;
        if !state.security.snapshot().protected {
            return Err(PROTECTION_REQUIRED.into());
        }
        state.writable()?;
        let data_dir = state.data_dir.clone();
        let (source, original_hash) = blocking(move || {
            let data_dir = data_dir.canonicalize().map_err(security::io_error)?;
            let source = init_source(Path::new(&path), &data_dir)?;
            let hash = file_hash(&source)?;
            Ok((source, hash))
        })
        .await?;
        if !Store::matches_legacy_backup(&source).await {
            return Err(NOT_A_BACKUP.into());
        }
        let store = state.store_for(session).await?;
        let protection = store.protection().ok_or(PROTECTION_REQUIRED)?;
        let candidate = PreparedRestore::with_credentials(
            &state.data_dir,
            &source,
            None,
            Some(&protection.key),
        )
        .await?;
        let (snapshot, envelope) = candidate.take_encrypted_snapshot(protection)?;
        drop(store);
        let original = source.clone();
        blocking(move || {
            standalone(&original)?;
            if file_hash(&original)? != original_hash {
                return Err(CHANGED.into());
            }
            Ok(())
        })
        .await?;
        let token = Uuid::new_v4();
        let destination = source.with_file_name(format!("nexora-cifrada-{token}.nexora"));
        let protected_path = destination.clone();
        if state.security.admit_webview(session)? != admitted {
            return Err(security::LOCKED.into());
        }
        let verified = blocking(move || {
            security::prepare_verified_backup(snapshot, protected_path, &envelope)
        })
        .await?;
        let _store = state.store_for(session).await?;
        state.writable()?;
        let encrypted_hash = blocking(move || {
            let state = app.state::<AppState>();
            state.security.admit_webview(Some(admitted))?;
            state.writable()?;
            verified.publish()
        })
        .await?;
        let mut copies = state.legacy_backups.lock().await;
        if state.security.admit_webview(session)? != admitted {
            return Err(security::LOCKED.into());
        }
        copies.retain(|_, proof| proof.session == admitted && proof.source != source);
        let path = destination.to_string_lossy().into();
        copies.insert(
            token,
            Verification {
                session: admitted,
                source,
                destination,
                original_hash,
                encrypted_hash,
            },
        );
        Ok(Verified { path, token })
    }
    .await;
    result.map_err(CommandError::from)
}

impl Verification {
    fn check_paths(&self) -> Result<()> {
        standalone(&self.source)?;
        if self.source.canonicalize().ok().as_ref() != Some(&self.source)
            || self.destination.canonicalize().ok().as_ref() != Some(&self.destination)
        {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    fn check(&self) -> Result<()> {
        self.check_paths()?;
        if file_hash(&self.destination)? != self.encrypted_hash
            || file_hash(&self.source)? != self.original_hash
        {
            return Err(CHANGED.into());
        }
        Ok(())
    }
}

#[tauri::command]
pub(super) async fn trash_legacy_backup(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    token: Uuid,
    session: Option<Uuid>,
) -> CommandResult<()> {
    use tauri::Manager;

    let result: Result<()> = async {
        let admitted = state.security.admit_webview(session)?;
        state.writable()?;
        let proof = state
            .legacy_backups
            .lock()
            .await
            .remove(&token)
            .filter(|proof| proof.session == admitted)
            .ok_or(CHANGED)?;
        let (proof, checked) = blocking(move || {
            let checked = proof.check();
            Ok((proof, checked))
        })
        .await?;
        let result = async {
            checked?;
            let _store = state.store_for(session).await?;
            state.writable()?;
            let verified = proof.clone();
            blocking(move || {
                let state = app.state::<AppState>();
                if state.security.admit_webview(session)? != admitted {
                    return Err(security::LOCKED.into());
                }
                state.writable()?;
                verified.check_paths()?;
                move_to_trash(&verified.source)
            })
            .await
        }
        .await;
        if result.as_ref().is_err_and(|error| error != CHANGED)
            && state.security.admit_webview(session).ok() == Some(admitted)
        {
            state.legacy_backups.lock().await.insert(token, proof);
        }
        result
    }
    .await;
    result.map_err(CommandError::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_copies_must_still_match_before_original_can_be_retired() {
        let folder = tempfile::tempdir().unwrap();
        let directory = folder.path().canonicalize().unwrap();
        let source = directory.join("original.sqlite");
        let destination = directory.join("copy.nexora");
        fs::write(&source, b"legacy database fixture").unwrap();
        fs::write(&destination, b"encrypted package fixture").unwrap();
        let proof = Verification {
            session: Uuid::new_v4(),
            original_hash: file_hash(&source).unwrap(),
            encrypted_hash: file_hash(&destination).unwrap(),
            source: source.clone(),
            destination: destination.clone(),
        };
        proof.check().unwrap();
        fs::write(&source, b"a replacement file").unwrap();
        assert_eq!(proof.check().unwrap_err(), CHANGED);
        fs::write(&source, b"legacy database fixture").unwrap();
        fs::write(directory.join("original.sqlite-wal"), b"new data").unwrap();
        assert!(proof.check().unwrap_err().contains("diario de SQLite"));
        fs::remove_file(directory.join("original.sqlite-wal")).unwrap();
        fs::remove_file(destination).unwrap();
        assert_eq!(proof.check().unwrap_err(), CHANGED);
        assert!(source.is_file());
    }
}

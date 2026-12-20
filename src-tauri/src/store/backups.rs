use super::{
    err, invalid_book_data,
    protection::{
        attach, export_database, import_plain_backup, open_connection, snapshot_to, verify_cipher,
    },
    Store, StoreTransaction, BOOK_FILES,
};
use crate::domain::*;
#[cfg(feature = "desktop")]
use crate::security::Envelope;
use crate::security::{self, Key};
use chrono::{Local, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{
    migrate::{Migrate, Migrator},
    Connection, SqliteConnection,
};
use std::path::{Path, PathBuf};
use uuid::Uuid;

const RECOVERY_INTENT: &str = "startup-recovery.json";
const MIGRATION_BACKUP_PREFIX: &str = "nexora-previa-migracion-";

pub(super) fn is_migration_backup(path: &Path) -> bool {
    matches!(path.extension().and_then(|value| value.to_str()), Some("sqlite" | "nexora"))
        && path.file_stem().and_then(|value| value.to_str())
            .and_then(|stem| stem.strip_prefix(MIGRATION_BACKUP_PREFIX))
            .is_some_and(|id| Uuid::parse_str(id).is_ok())
}

pub(super) async fn prepare_backup_directory(directory: &Path) -> Result<()> {
    tokio::fs::create_dir_all(directory).await.map_err(err)?;
    let probe = tempfile::NamedTempFile::new_in(directory).map_err(err)?;
    probe.close().map_err(err)
}

#[derive(Clone, Serialize, Deserialize)]
pub struct BackupInfo {
    pub path: String,
    pub created_at: String,
    pub business: String,
    pub entries: i64,
    pub opening_date: String,
    #[serde(default)]
    pub book_id: Option<Uuid>,
}

#[derive(Serialize)]
pub struct RestorePreview {
    rehearsal: serde_json::Value,
    #[serde(flatten)]
    info: BackupInfo,
    token: String,
    encrypted: bool,
}

pub struct PreparedRestore {
    rehearsal: serde_json::Value,
    directory: tempfile::TempDir,
    info: BackupInfo,
    token: String,
    key: Option<Key>,
    encrypted: bool,
    #[cfg(feature = "desktop")]
    envelope: Option<Envelope>,
}

impl PreparedRestore {
    #[cfg(feature = "desktop")]
    pub(crate) fn book_id(&self) -> Option<Uuid> {
        self.info.book_id
    }
    #[cfg(feature = "desktop")]
    pub(crate) fn take_encrypted_snapshot(
        self,
        protection: &super::Protection,
    ) -> Result<(tempfile::TempDir, Envelope)> {
        if self.encrypted || self.key.as_ref() != Some(&protection.key) {
            return Err(security::DAMAGED.into());
        }
        Ok((self.directory, protection.envelope.clone()))
    }

    #[cfg(feature = "desktop")]
    pub(crate) fn is_encrypted(&self) -> bool {
        self.encrypted
    }

    pub async fn new(data_dir: &Path, source: &Path) -> Result<Self> {
        Self::with_credentials(data_dir, source, None, None).await
    }

    pub(crate) async fn with_credentials(
        data_dir: &Path,
        source: &Path,
        credential: Option<(zeroize::Zeroizing<String>, bool)>,
        destination_key: Option<&Key>,
    ) -> Result<Self> {
        let input_path = source.to_path_buf();
        let (file, envelope, created_at) = tokio::task::spawn_blocking(move || {
            if !std::fs::metadata(&input_path)
                .map_err(security::io_error)?
                .is_file()
            {
                return Err("Selecciona un archivo de copia de Nexora.".to_owned());
            }
            let mut options = std::fs::OpenOptions::new();
            options.read(true);
            #[cfg(target_os = "macos")]
            {
                use std::os::unix::fs::OpenOptionsExt;
                // Open without waiting on a special file if the path changes after the check.
                options.custom_flags(libc::O_NONBLOCK);
            }
            let mut file = options.open(&input_path).map_err(security::io_error)?;
            let metadata = file.metadata().map_err(security::io_error)?;
            if !metadata.is_file() {
                return Err("Selecciona un archivo de copia de Nexora.".to_owned());
            }
            let envelope = security::read_backup(&mut file)?;
            let created_at = envelope
                .as_ref()
                .map(|_| metadata.modified())
                .transpose()
                .map_err(security::io_error)?
                .map(|modified| chrono::DateTime::<Utc>::from(modified).to_rfc3339());
            Ok((file, envelope, created_at))
        })
        .await
        .map_err(err)??;
        std::fs::create_dir_all(data_dir).map_err(security::io_error)?;
        let directory = tempfile::Builder::new()
            .prefix(".nexora-restore-")
            .tempdir_in(data_dir)
            .map_err(security::io_error)?;
        let snapshot = directory.path().join("snapshot.sqlite");
        let encrypted = envelope.is_some();
        let key = if let Some(envelope) = envelope.clone() {
            let (secret, recovery) = credential.ok_or(security::CREDENTIAL_REQUIRED)?;
            let key = tokio::task::spawn_blocking(move || envelope.unlock(&secret, recovery))
                .await
                .map_err(|_| security::DAMAGED)??;
            let mut input = tokio::fs::File::from_std(file);
            let mut output = tokio::fs::File::create(&snapshot)
                .await
                .map_err(security::io_error)?;
            tokio::io::copy(&mut input, &mut output)
                .await
                .map_err(security::io_error)?;
            output.sync_all().await.map_err(security::io_error)?;
            Some(key)
        } else {
            drop(file);
            if let Some(key) = destination_key {
                import_plain_backup(source, &snapshot, key).await?;
            } else {
                let mut conn = Store::open_backup(source).await?;
                let copied = copy_sqlite(&mut conn, &snapshot).await;
                let closed = conn.close().await.map_err(err);
                copied.and(closed)?;
            }
            destination_key.cloned()
        };
        let migrator = sqlx::migrate!("./migrations");
        let mut info = Store::upgrade_and_inspect_copy(&snapshot, &migrator, key.as_ref())
            .await
            .map_err(|error| {
                if key.is_some() {
                    security::storage_error(error)
                } else {
                    error
                }
            })?;
        info.path = source.to_string_lossy().into();
        info.created_at = match created_at {
            Some(created_at) => created_at,
            None => Store::backup_date(source)?,
        };
        // Only inspect the frozen, upgraded snapshot. No summary is written to
        // backup-status.json, and the original file is never opened for writing.
        let rehearsal = Self::rehearse(&snapshot, key.as_ref()).await?;
        Ok(Self {
            rehearsal,
            directory,
            info,
            token: Uuid::new_v4().to_string(),
            key,
            encrypted,
            #[cfg(feature = "desktop")]
            envelope,
        })
    }

    #[cfg(feature = "desktop")]
    pub(crate) fn backup_protection(&self) -> Option<(Envelope, Key)> {
        Some((self.envelope.clone()?, self.key.clone()?))
    }

    pub(crate) async fn export_to(&self, path: &Path, key: Option<&Key>) -> Result<()> {
        let mut source =
            open_connection(&self.snapshot(), self.key.as_ref(), false, false, false).await?;
        let exported = export_database(&mut source, path, key).await;
        let closed = source.close().await.map_err(err);
        exported.and(closed)
    }

    async fn rehearse(path: &Path, key: Option<&Key>) -> Result<serde_json::Value> {
        use futures_util::TryStreamExt;
        use sha2::{Digest, Sha256};
        let mut db = open_connection(path, key, false, true, false).await?;
        let (active, closed, review, opening): (i64, i64, i64, String) = sqlx::query_as(
            "SELECT (SELECT count(*) FROM journal_entries WHERE voided=0),
                    (SELECT count(*) FROM day_closures WHERE status='closed'),
                    (SELECT count(*) FROM day_closures WHERE status='review'),
                    value->>'$.opening_cents' FROM settings WHERE id=1",
        )
        .fetch_one(&mut db)
        .await
        .map_err(err)?;
        let mut balance = i128::from(amount(&opening, true)?);
        let mut amounts=sqlx::query_scalar::<_,i64>(
            "SELECT CASE WHEN kind IN ('expense','other_outgoing','adjustment_negative') THEN -cents ELSE cents END
             FROM journal_entries WHERE voided=0"
        ).fetch(&mut db);
        while let Some(cents) = amounts.try_next().await.map_err(err)? {
            balance += i128::from(cents);
        }
        drop(amounts);
        let mut files = sqlx::query_as::<_, (i64, String, Vec<u8>)>(
            "SELECT size,digest,content FROM movement_attachments",
        )
        .fetch(&mut db);
        let mut attachments = 0;
        while let Some((size, digest, bytes)) = files.try_next().await.map_err(err)? {
            let bytes = zeroize::Zeroizing::new(bytes);
            if size != bytes.len() as i64 || format!("{:x}", Sha256::digest(&*bytes)) != digest {
                return Err(
                    "NEXORA_INVALID_DATA:Un adjunto de la copia no coincide con su registro."
                        .into(),
                );
            }
            attachments += 1;
        }
        drop(files);
        db.close().await.map_err(err)?;
        Ok(
            serde_json::json!({"active":active,"closed":closed,"review":review,"attachments":attachments,"balance":balance.to_string()}),
        )
    }

    pub fn preview(&self) -> RestorePreview {
        RestorePreview {
            rehearsal: self.rehearsal.clone(),
            info: self.info.clone(),
            token: self.token.clone(),
            encrypted: self.encrypted,
        }
    }

    pub(crate) fn audit_source(&self) -> String {
        let name = Path::new(&self.info.path).file_name().unwrap_or_default();
        serde_json::json!({
            "source": name.to_string_lossy(),
            "copy_created_at": self.info.created_at,
        })
        .to_string()
    }

    pub(crate) fn checked<'a>(candidate: &'a Option<Self>, token: &str) -> Result<&'a Self> {
        candidate
            .as_ref()
            .filter(|candidate| candidate.token == token)
            .ok_or_else(|| "Vuelve a comprobar la copia antes de restaurarla.".into())
    }

    pub fn take(candidate: &mut Option<Self>, token: &str) -> Result<Self> {
        Self::checked(candidate, token)?;
        Ok(candidate.take().unwrap())
    }

    #[cfg(feature = "desktop")]
    pub(crate) fn matches_encrypted_token(&self, token: &str) -> bool {
        self.encrypted && self.token == token
    }

    fn snapshot(&self) -> PathBuf {
        self.directory.path().join("snapshot.sqlite")
    }
}

async fn copy_sqlite(conn: &mut SqliteConnection, snapshot: &Path) -> Result<()> {
    sqlx::query("VACUUM main INTO ?")
        .bind(snapshot.to_string_lossy().as_ref())
        .execute(conn)
        .await
        .map_err(err)?;
    Ok(())
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct BackupStatus {
    pub(super) last_backup: Option<String>,
    pub(super) auto_day: Option<String>,
    pub(super) backup_error: Option<String>,
}

pub(super) fn has_legacy_recovery_evidence(data_dir: &Path) -> bool {
    let last_backup = std::fs::read(data_dir.join("backup-status.json"))
        .ok()
        .is_some_and(|bytes| {
            serde_json::from_slice::<BackupStatus>(&bytes)
                .is_ok_and(|status| status.last_backup.is_some())
                || serde_json::from_slice::<(String, String)>(&bytes).is_ok()
        });
    last_backup
        || std::fs::metadata(data_dir.join("nexora.sqlite-wal"))
            .is_ok_and(|info| info.is_file() && info.len() > 32)
        || std::fs::read_dir(data_dir.join("recovery")).is_ok_and(|files| {
            files.flatten().any(|file| {
                let name = file.file_name();
                let name = name.to_string_lossy();
                (is_migration_backup(&file.path()) || name.starts_with("nexora-internal-"))
                    && file.file_type().is_ok_and(|kind| kind.is_file())
            })
        })
}

async fn sync_snapshot_file(path: &Path) -> Result<()> {
    let path = path.to_owned();
    tokio::task::spawn_blocking(move || {
        let file = std::fs::OpenOptions::new()
            .write(true)
            .open(path)
            .map_err(err)?;
        security::sync_file_durable(&file).map_err(err)
    })
    .await
    .map_err(err)?
}

pub(super) fn write_status<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    use std::io::Write;
    let mut temporary = tempfile::NamedTempFile::new_in(path.parent().unwrap()).map_err(err)?;
    serde_json::to_writer(&mut temporary, value).map_err(err)?;
    temporary.flush().map_err(err)?;
    temporary.as_file().sync_all().map_err(err)?;
    temporary.persist(path).map_err(err)?;
    Ok(())
}

#[derive(Debug, Serialize)]
pub struct BackupTimings {
    pub snapshot_us: u128,
    pub verification_us: u128,
}

// A restored book keeps its identity, but two installations may then diverge.
pub(super) fn backup_writer(directory: &Path) -> Result<Uuid> {
    let path = directory.join("backup-writer.json");
    match std::fs::read(&path) {
        Ok(bytes) => return serde_json::from_slice(&bytes).map_err(err),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(err(error)),
    }
    let id = Uuid::new_v4();
    let mut file = tempfile::NamedTempFile::new_in(directory).map_err(err)?;
    serde_json::to_writer(file.as_file_mut(), &id).map_err(err)?;
    file.as_file().sync_all().map_err(err)?;
    match file.persist_noclobber(&path) {
        Ok(_) => Ok(id),
        Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
            serde_json::from_slice(&std::fs::read(path).map_err(err)?).map_err(err)
        }
        Err(error) => Err(err(error)),
    }
}

pub(super) fn backup_paths(destination: &Path, prefix: &str) -> Vec<PathBuf> {
    let Ok(directory) = std::fs::read_dir(destination) else {
        return Vec::new();
    };
    let mut paths: Vec<_> = directory
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            let name = path.file_name()?.to_str()?;
            (name.starts_with(prefix) && matches!(path.extension()?.to_str()?, "sqlite" | "nexora"))
                .then_some(path)
        })
        .collect();
    paths.sort_unstable();
    paths
}

pub(super) async fn prune_backups(
    destination: PathBuf,
    prefix: String,
    retention: usize,
    latest: PathBuf,
) {
    // Deletion is best effort and never targets user-created manual snapshots.
    let _ = tokio::task::spawn_blocking(move || {
        let paths = backup_paths(&destination, &prefix);
        let remove = paths.len().saturating_sub(retention);
        for path in paths
            .into_iter()
            .filter(|path| *path != latest)
            .take(remove)
        {
            let _ = std::fs::remove_file(path);
        }
    })
    .await;
}

impl Store {
    #[cfg(feature = "desktop")]
    pub(crate) async fn matches_legacy_backup(path: &Path) -> bool {
        use sqlx::{sqlite::SqliteConnectOptions, ConnectOptions};

        let Ok(mut connection) = SqliteConnectOptions::new()
            .filename(path)
            .read_only(true)
            .immutable(true)
            .pragma("trusted_schema", "OFF")
            .disable_statement_logging()
            .connect()
            .await
        else {
            return false;
        };
        let checksum = sqlx::query_scalar::<_, Vec<u8>>(
            "SELECT checksum FROM _sqlx_migrations WHERE version=1 AND success=1",
        )
        .fetch_optional(&mut connection)
        .await;
        let _ = connection.close().await;
        checksum.ok().flatten().is_some_and(|checksum| {
            sqlx::migrate!("./migrations")
                .iter()
                .any(|migration| migration.version == 1 && migration.checksum.as_ref() == checksum)
        })
    }

    #[cfg(feature = "desktop")]
    pub(crate) async fn guard_plain_startup_recovery(
        data_dir: &Path,
        generation: Option<&security::Generation>,
        store: Option<&mut Self>,
    ) -> Result<()> {
        let checked = if let Some(store) = store {
            store.validate_book().await
        } else {
            let path = generation.map_or_else(
                || data_dir.join(BOOK_FILES[0]),
                |generation| generation.path(data_dir),
            );
            match std::fs::metadata(&path) {
                Ok(metadata) if metadata.is_file() => Self::inspect(&path).await.map(|_| ()),
                Ok(_) => return Err("NEXORA_SECURITY_IO:La ruta del libro no apunta a un archivo. Revisa la carpeta de datos.".into()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(error) => return Err(security::io_error(error)),
            }
        };
        match checked {
            Ok(()) => {
                Err("El libro está en buen estado. Utiliza Restaurar copia desde Ajustes.".into())
            }
            Err(error) if security::confirms_book_damage(&error) => Ok(()),
            Err(error) => Err(security::recovery_read_error(error)),
        }
    }

    pub async fn recover_unopened(data_dir: &Path, source: &Path) -> Result<()> {
        Self::recover_startup(data_dir, PreparedRestore::new(data_dir, source).await?).await
    }

    pub(crate) async fn recover_startup(
        data_dir: &Path,
        mut candidate: PreparedRestore,
    ) -> Result<()> {
        let stage = tempfile::tempdir_in(candidate.directory.path()).map_err(security::io_error)?;
        let staged_book = stage.path().join("nexora.sqlite");
        candidate.export_to(&staged_book, None).await?;
        let mut store = Store::open(stage.path().to_path_buf()).await?;
        store
            .record_startup_recovery(candidate.audit_source())
            .await?;
        store.close().await?;
        tokio::fs::rename(
            staged_book,
            candidate.directory.path().join("legacy.sqlite"),
        )
        .await
        .map_err(security::io_error)?;
        candidate.key = None;
        let directory = data_dir.to_path_buf();
        tokio::task::spawn_blocking(move || Self::recover_prepared(&directory, &candidate))
            .await
            .map_err(err)?
    }

    pub fn recover_prepared(data_dir: &Path, candidate: &PreparedRestore) -> Result<()> {
        if crate::security::Generation::load(data_dir)?.is_some() {
            return Err(security::LOCKED.into());
        }
        Self::resume_startup_recovery(data_dir)?;
        if candidate.key.is_some() {
            return Err(security::LOCKED.into());
        }
        let id = Uuid::new_v4();
        let recovery = data_dir.join("recovery");
        let rescue = recovery.join(format!("previo-arranque-{id}"));
        std::fs::create_dir_all(&rescue).map_err(err)?;
        let staged = rescue.join("candidate.sqlite");
        let legacy = candidate.directory.path().join("legacy.sqlite");
        std::fs::copy(
            if legacy.is_file() {
                legacy
            } else {
                candidate.snapshot()
            },
            &staged,
        )
        .map_err(err)?;
        std::fs::OpenOptions::new()
            .write(true)
            .open(&staged)
            .and_then(|file| security::sync_file_durable(&file))
            .and_then(|_| security::sync_directory(&rescue))
            .and_then(|_| security::sync_directory(&recovery))
            .map_err(err)?;
        security::replace(
            data_dir,
            &data_dir.join(RECOVERY_INTENT),
            &serde_json::to_vec(&id).map_err(err)?,
        )
        .map_err(|error| {
            if error.starts_with("NEXORA_WRITE_COMMITTED:") {
                // Only the intent is visible. The book has not been installed.
                "No se pudo confirmar el registro de recuperación. Reinicia Nexora para comprobar el estado del libro.".into()
            } else {
                error
            }
        })?;
        let install = (|| -> Result<()> {
            for name in BOOK_FILES {
                let original = data_dir.join(name);
                if original.try_exists().map_err(err)? {
                    security::move_file(&original, &rescue.join(name))?;
                }
            }
            // Confirm the rescue names are durable before publishing the replacement.
            security::sync_directory(&rescue).map_err(err)?;
            security::sync_directory(data_dir).map_err(err)?;
            security::move_file(&staged, &data_dir.join(BOOK_FILES[0]))
        })();
        if let Err(error) = install {
            Self::resume_startup_recovery(data_dir)?;
            return Err(error);
        }
        Self::resume_startup_recovery(data_dir).map_err(|_| {
            "NEXORA_WRITE_COMMITTED:El libro se recuperó. Reinicia Nexora para completar la recuperación.".into()
        })
    }

    pub(super) fn resume_startup_recovery(data_dir: &Path) -> Result<()> {
        let intent = data_dir.join(RECOVERY_INTENT);
        let bytes = match std::fs::read(&intent) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(err(e)),
        };
        let id: Uuid = serde_json::from_slice(&bytes).map_err(err)?;
        let rescue = data_dir
            .join("recovery")
            .join(format!("previo-arranque-{id}"));
        let staged = rescue.join("candidate.sqlite");
        if staged.try_exists().map_err(err)? {
            for name in BOOK_FILES {
                let preserved = rescue.join(name);
                if preserved.try_exists().map_err(err)? {
                    security::move_file(&preserved, &data_dir.join(name))?;
                }
            }
            security::sync_directory(data_dir).map_err(err)?;
            security::sync_directory(&rescue).map_err(err)?;
            // Remove the intent first so interruption during cleanup cannot be mistaken for a commit.
            std::fs::remove_file(&intent).map_err(err)?;
            security::sync_directory(data_dir).map_err(err)?;
            let _ = std::fs::remove_file(staged);
            return Ok(());
        }
        if !data_dir.join(BOOK_FILES[0]).is_file() {
            return Err("La recuperación quedó incompleta. Selecciona una copia comprobada antes de abrir el libro.".into());
        }
        security::sync_directory(data_dir).map_err(err)?;
        security::sync_directory(&rescue).map_err(err)?;
        // Completing a startup rescue must never import another computer's backup path.
        security::replace(
            data_dir,
            &data_dir.join("restore-local-backup.json"),
            &serde_json::to_vec(&data_dir.join("backups")).map_err(err)?,
        )?;
        match std::fs::remove_file(data_dir.join("backup-status.json")) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(err(error)),
        }
        security::sync_directory(data_dir).map_err(err)?;
        std::fs::remove_file(intent).map_err(err)?;
        security::sync_directory(data_dir).map_err(err)
    }
    pub(crate) async fn set_restored_backup_dir(&mut self, destination: String) -> Result<()> {
        let mut settings = self
            .settings()
            .await?
            .ok_or("La copia no contiene ajustes.")?;
        if settings.backup_dir != destination {
            let old = settings.backup_dir.clone();
            settings.backup_dir = destination;
            sqlx::query("UPDATE settings SET value=? WHERE id=1")
                .bind(serde_json::to_string(&settings).map_err(err)?)
                .execute(&mut self.conn)
                .await
                .map_err(err)?;
            self.audit(
                None,
                "carpeta de copias restaurada",
                Some(serde_json::json!({"backup_dir":old}).to_string()),
                Some(serde_json::json!({"backup_dir":settings.backup_dir}).to_string()),
            )
            .await?;
        }
        Ok(())
    }
    /// Preserve the current SQLite image even if its domain data is invalid.
    /// Unlike a user backup this is a rescue artifact, never advertised as valid.
    pub async fn recovery_backup(&mut self) -> Result<PathBuf> {
        let destination = self.data_dir.join("recovery");
        tokio::fs::create_dir_all(&destination).await.map_err(err)?;
        let path = destination.join(format!(
            "nexora-internal-{}-{}.{}",
            Local::now().format("%Y%m%d-%H%M%S"),
            Uuid::new_v4(),
            if self.protection.is_some() {
                "nexora"
            } else {
                "sqlite"
            }
        ));
        snapshot_to(&mut self.conn, &path, self.protection.as_ref()).await?;
        sync_snapshot_file(&path).await?;
        security::sync_directory(&destination).map_err(err)?;
        prune_backups(destination, "nexora-internal-".into(), 30, path.clone()).await;
        Ok(path)
    }
    pub async fn record_startup_recovery(&mut self, source: String) -> Result<()> {
        let mut transaction = StoreTransaction::begin(self).await?;
        transaction
            .audit(None, "recuperación al iniciar", None, Some(source))
            .await?;
        transaction.stamp_backup_revision().await?;
        transaction.commit().await
    }
    pub(super) async fn auto_backup(&mut self) -> Result<()> {
        if self.auto_day.as_deref() == Some(&Local::now().format("%Y-%m-%d").to_string()) {
            return Ok(());
        }
        if let Some(s) = self.settings().await? {
            if let Err(e) = self.backup(PathBuf::from(&s.backup_dir), true).await {
                self.backup_error = Some(e.clone());
                self.persist_backup_status();
                return Err(format!("La copia automática ha fallado. No se ha guardado el cambio. Revisa la carpeta en Ajustes. {e}"));
            }
        }
        Ok(())
    }
    pub(super) fn persist_backup_status(&mut self) {
        self.backup_status_warning = write_status(
            &self.data_dir.join("backup-status.json"),
            &BackupStatus {
                last_backup: self.last_backup.clone(),
                auto_day: self.auto_day.clone(),
                backup_error: self.backup_error.clone(),
            },
        )
        .err()
        .map(|error| {
            format!("Nexora no pudo guardar el estado de las copias. Los archivos ya creados siguen disponibles. {error}")
        });
    }
    pub(crate) fn reset_backup_after_restore(&mut self) {
        self.auto_day = None;
        self.clear_backup_error();
    }

    pub(super) fn clear_backup_error(&mut self) {
        self.backup_error = None;
        self.persist_backup_status();
    }
    pub(crate) async fn book_identity(conn: &mut SqliteConnection) -> Result<Uuid> {
        let bytes: Vec<u8> = sqlx::query_scalar("SELECT identity FROM book_identity WHERE id=1")
            .fetch_one(conn)
            .await
            .map_err(err)?;
        Uuid::from_slice(&bytes).map_err(err)
    }

    pub async fn backup(&mut self, destination: PathBuf, automatic: bool) -> Result<BackupInfo> {
        self.backup_measured(destination, automatic)
            .await
            .map(|(info, _)| info)
    }

    pub async fn backup_measured(
        &mut self,
        destination: PathBuf,
        automatic: bool,
    ) -> Result<(BackupInfo, BackupTimings)> {
        let s = self
            .settings()
            .await?
            .ok_or("Configura el libro antes de crear una copia.")?;
        tokio::fs::create_dir_all(&destination).await.map_err(err)?;
        let prefix = if automatic {
            format!(
                "nexora-libro-{}-auto-{}-",
                Self::book_identity(&mut self.conn).await?,
                backup_writer(&self.data_dir)?
            )
        } else {
            "nexora-manual-".to_owned()
        };
        let timestamp = if automatic {
            Utc::now().format("%Y%m%d-%H%M%S%f").to_string()
        } else {
            Local::now().format("%Y%m%d-%H%M%S").to_string()
        };
        let path = destination.join(format!(
            "{prefix}{timestamp}-{}.{}",
            Uuid::new_v4(),
            if self.protection.is_some() {
                "nexora"
            } else {
                "sqlite"
            }
        ));
        let (info, timings) = self.verified_snapshot(&path).await?;
        self.last_backup = Some(info.created_at.clone());
        if automatic || destination == Path::new(&s.backup_dir) {
            self.backup_error = None;
        }
        if automatic {
            let day = Local::now().format("%Y-%m-%d").to_string();
            self.auto_day = Some(day.clone());
            prune_backups(destination, prefix, s.retention, path.clone()).await;
        } else {
            self.record_manual_backup(&info).await;
        }
        self.persist_backup_status();
        Ok((info, timings))
    }

    pub(super) async fn verified_snapshot(
        &mut self,
        path: &Path,
    ) -> Result<(BackupInfo, BackupTimings)> {
        let parent = path.parent().ok_or("Elige una carpeta para la copia.")?;
        tokio::fs::create_dir_all(parent).await.map_err(err)?;
        let stage = tempfile::Builder::new()
            .prefix(".nexora-backup-")
            .tempdir_in(parent)
            .map_err(err)?;
        let temporary = stage.path().join("snapshot.sqlite");
        let snapshot_started = std::time::Instant::now();
        let key = self.protection.as_ref().map(|p| &p.key);
        if key.is_some() {
            export_database(&mut self.conn, &temporary, key).await?;
        } else {
            copy_sqlite(&mut self.conn, &temporary).await?;
        }
        let snapshot_us = snapshot_started.elapsed().as_micros();
        let verification_started = std::time::Instant::now();
        let mut info =
            Self::upgrade_and_inspect_copy(&temporary, &sqlx::migrate!("./migrations"), key)
                .await?;
        let verification_us = verification_started.elapsed().as_micros();
        if let Some(protection) = &self.protection {
            let output = path.to_path_buf();
            let envelope = protection.envelope.clone();
            tokio::task::spawn_blocking(move || security::pack_backup(stage, &output, &envelope))
                .await
                .map_err(err)??;
        } else {
            sync_snapshot_file(&temporary).await?;
            tokio::fs::rename(&temporary, path).await.map_err(err)?;
            security::sync_directory(parent).map_err(err)?;
        }
        info.path = path.to_string_lossy().into();
        Ok((
            info,
            BackupTimings {
                snapshot_us,
                verification_us,
            },
        ))
    }

    #[cfg(feature = "desktop")]
    pub(crate) async fn protect_update(&mut self, id: Uuid) -> Result<Uuid> {
        let book = Self::book_identity(&mut self.conn).await?;
        Self::preserve_before_migration(
            &self.data_dir,
            &mut self.conn,
            self.protection.as_ref(),
            &sqlx::migrate!("./migrations"),
            Some(id),
        )
        .await?;
        Ok(book)
    }

    pub(super) async fn preserve_before_migration(
        directory: &Path,
        conn: &mut SqliteConnection,
        protection: Option<&super::Protection>,
        migrator: &Migrator,
        attempt: Option<Uuid>,
    ) -> Result<()> {
        let recovery = directory.join("recovery");
        tokio::fs::create_dir_all(&recovery).await.map_err(err)?;
        let stage = tempfile::Builder::new()
            .prefix(".nexora-backup-")
            .tempdir_in(&recovery)
            .map_err(err)?;
        let sqlite = stage.path().join("snapshot.sqlite");
        let key = protection.map(|protection| &protection.key);
        if key.is_some() {
            export_database(conn, &sqlite, key).await?;
        } else {
            copy_sqlite(conn, &sqlite).await?;
        }
        let mut snapshot = open_connection(&sqlite, key, false, true, false).await?;
        if key.is_some() {
            verify_cipher(&mut snapshot).await?;
        }
        Self::copy_needs_migration(&mut snapshot, migrator).await?;
        if sqlx::query("PRAGMA foreign_key_check")
            .fetch_optional(&mut snapshot)
            .await
            .map_err(err)?
            .is_some()
        {
            return Err(security::DAMAGED.into());
        }
        // Rehearse on an independent, equally protected copy. Never run DDL on the recovery image.
        let trial = stage.path().join("trial.sqlite");
        let baseline = super::migrations::Baseline::capture(conn).await?;
        baseline.verify(&mut snapshot).await?;
        snapshot.close().await.map_err(err)?;
        if attempt.is_none() {
            tokio::fs::copy(&sqlite, &trial).await.map_err(err)?;
            let mut rehearsal = open_connection(&trial, key, false, false, false).await?;
            migrator
                .run_direct(None, &mut rehearsal, false)
                .await
                .map_err(|e| format!("No se ha podido migrar el libro en la prueba previa. {e}"))?;
            baseline.verify(&mut rehearsal).await?;
            rehearsal.close().await.map_err(err)?;
            tokio::fs::remove_file(trial).await.map_err(err)?;
        }
        let id = attempt.unwrap_or_else(Uuid::new_v4);
        if let Some(protection) = protection {
            let envelope = protection.envelope.clone();
            let target = recovery.join(format!("{MIGRATION_BACKUP_PREFIX}{id}.nexora"));
            tokio::task::spawn_blocking(move || security::pack_backup(stage, &target, &envelope))
                .await
                .map_err(err)??;
        } else {
            let target = recovery.join(format!("{MIGRATION_BACKUP_PREFIX}{id}.sqlite"));
            sync_snapshot_file(&sqlite).await?;
            security::move_file(&sqlite, &target)?;
            security::sync_directory(&recovery).map_err(err)?;
        }
        security::sync_directory(directory).map_err(err)
    }

    async fn open_backup(path: &Path) -> Result<SqliteConnection> {
        if !path.is_file() {
            return Err("No se encuentra el archivo de copia.".into());
        }
        open_connection(path, None, false, true, false).await
    }
    fn backup_date(path: &Path) -> Result<String> {
        std::fs::metadata(path)
            .and_then(|m| m.modified())
            .map(|modified| chrono::DateTime::<Utc>::from(modified).to_rfc3339())
            .map_err(err)
    }
    pub async fn inspect(path: &Path) -> Result<BackupInfo> {
        Self::inspect_with_migrator(path, &sqlx::migrate!("./migrations")).await
    }

    async fn inspect_with_migrator(path: &Path, migrator: &Migrator) -> Result<BackupInfo> {
        let mut conn = Self::open_backup(path).await?;
        if !Self::copy_needs_migration(&mut conn, migrator).await? {
            return Self::inspect_copy_data(path, conn).await;
        }
        let directory = tempfile::tempdir().map_err(err)?;
        let snapshot = directory.path().join("snapshot.sqlite");
        copy_sqlite(&mut conn, &snapshot).await?;
        conn.close().await.map_err(err)?;
        let mut info = Self::upgrade_and_inspect_copy(&snapshot, migrator, None).await?;
        info.path = path.to_string_lossy().into();
        info.created_at = Self::backup_date(path)?;
        Ok(info)
    }

    async fn upgrade_and_inspect_copy(
        path: &Path,
        migrator: &Migrator,
        key: Option<&Key>,
    ) -> Result<BackupInfo> {
        let mut source = open_connection(path, key, false, true, false).await?;
        if key.is_some() {
            verify_cipher(&mut source).await?;
        }
        if !Self::copy_needs_migration(&mut source, migrator).await? {
            return Self::inspect_copy_data(path, source).await;
        }
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut source).await.map_err(err)?;
        source.close().await.map_err(err)?;
        let mut upgraded = open_connection(path, key, false, false, false).await?;
        migrator
            .run_direct(None, &mut upgraded, false)
            .await
            .map_err(err)?;
        if Self::copy_needs_migration(&mut upgraded, migrator).await? {
            return Err("La copia no se ha podido migrar por completo.".into());
        }
        let mut info = Self::inspect_copy_data(path, upgraded).await?;
        if version < 2 { info.book_id = None; }
        Ok(info)
    }

    async fn copy_needs_migration(
        conn: &mut SqliteConnection,
        migrator: &Migrator,
    ) -> Result<bool> {
        let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&mut *conn)
            .await
            .map_err(err)?;
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut *conn)
            .await
            .map_err(err)?;
        if migrator
            .iter()
            .map(|m| m.version)
            .max()
            .is_some_and(|latest| version > latest)
        {
            return Err(security::FORMAT.into());
        }
        if integrity != "ok" || version < 1 {
            return Err(security::DAMAGED.into());
        }
        let applied = conn
            .list_applied_migrations("_sqlx_migrations")
            .await
            .map_err(err)?;
        let known: Vec<_> = migrator
            .iter()
            .filter(|migration| !migration.migration_type.is_down_migration())
            .collect();
        if conn
            .dirty_version("_sqlx_migrations")
            .await
            .map_err(err)?
            .is_some()
            || applied.last().map(|migration| migration.version) != Some(version)
            || applied.len() > known.len()
            || applied.iter().zip(&known).any(|(recorded, migration)| {
                recorded.version != migration.version || recorded.checksum != migration.checksum
            })
        {
            return Err("La copia tiene un esquema de Nexora incompatible.".into());
        }
        Ok(applied.len() < known.len())
    }

    async fn inspect_copy_data(path: &Path, conn: SqliteConnection) -> Result<BackupInfo> {
        let mut probe = Self {
            conn,
            protection: None,
            book_path: path.to_path_buf(),
            data_dir: PathBuf::new(),
            last_backup: None,
            backup_error: None,
            backup_status_warning: None,
            auto_day: None,
            durability: None,
            suggestions: Default::default(),
            opening_cache: Default::default(),
            ledger: Default::default(),
            report_preference_changes: 0,
            report_spool: None,
            selection: Default::default(),
        };
        let result: Result<BackupInfo> = async {
            if !sqlx::query("PRAGMA foreign_key_check")
                .fetch_all(&mut probe.conn)
                .await
                .map_err(err)?
                .is_empty()
            {
                return Err("NEXORA_INVALID_DATA:La copia contiene referencias inválidas.".into());
            }
            let settings = probe
                .settings()
                .await?
                .ok_or("NEXORA_INVALID_DATA:La copia no contiene ajustes.")?;
            let book_id = Self::book_identity(&mut probe.conn).await?;
            validate_settings(&settings).map_err(invalid_book_data)?;
            let boxes = probe.boxes().await?;
            validate_boxes(&boxes).map_err(invalid_book_data)?;
            probe.category_settings().await?;
            probe.report_preferences().await?;
            probe.validate_report_collections().await.map_err(invalid_book_data)?;
            probe.book_alerts().await?;
            probe.projections(true).await.map_err(invalid_book_data)?;
            for template in probe.movement_templates().await? {
                template
                    .draft
                    .validate(&boxes, false)
                    .map_err(invalid_book_data)?;
            }
            let entries = probe.validate_entries(&settings, &boxes).await?;
            Ok(BackupInfo {
                path: path.to_string_lossy().into(),
                created_at: Self::backup_date(path)?,
                business: settings.business,
                entries,
                opening_date: settings.opening_date,
                book_id: Some(book_id),
            })
        }
        .await;
        // Windows cannot rename the verified file while SQLite still holds it.
        let close = probe.close().await;
        let info = result?;
        close?;
        Ok(info)
    }
    pub async fn restore(&mut self, path: PathBuf) -> Result<()> {
        let candidate = PreparedRestore::new(&self.data_dir, &path).await?;
        self.restore_prepared(&candidate).await
    }

    #[cfg(feature = "desktop")]
    pub(crate) async fn check_restore_target(&mut self, candidate: &PreparedRestore) -> Result<()> {
        if let Some(id) = candidate.book_id() {
            if self.settings().await?.is_some() && id != Self::book_identity(&mut self.conn).await? {
                return Err("NEXORA_OTHER_BOOK:La copia pertenece a otro libro. Impórtala desde el selector de libros.".into());
            }
        }
        Ok(())
    }
    pub async fn restore_prepared(&mut self, candidate: &PreparedRestore) -> Result<()> {
        let path = candidate.snapshot();
        let local_backup_dir = self
            .settings()
            .await
            .ok()
            .flatten()
            .map(|s| s.backup_dir)
            .filter(|path| !path.trim().is_empty())
            .unwrap_or_else(|| self.data_dir.join("backups").to_string_lossy().into());
        self.recovery_backup().await?;
        // Use a dedicated connection for the attachment so the live book
        // never retains a lock on the checked copy.
        let mut restore = Self {
            conn: open_connection(
                &self.book_path,
                self.protection.as_ref().map(|p| &p.key),
                false,
                false,
                true,
            )
            .await?,
            protection: self.protection.clone(),
            book_path: self.book_path.clone(),
            data_dir: self.data_dir.clone(),
            last_backup: self.last_backup.clone(),
            backup_error: self.backup_error.clone(),
            backup_status_warning: self.backup_status_warning.clone(),
            auto_day: self.auto_day.clone(),
            durability: None,
            suggestions: Default::default(),
            opening_cache: Default::default(),
            ledger: Default::default(),
            report_preference_changes: 0,
            report_spool: None,
            selection: Default::default(),
        };
        let restored = restore
            .apply_prepared_restore(&path, candidate, local_backup_dir)
            .await;
        // SQLite releases its worker asynchronously on drop. Wait for it before
        // the candidate's temporary directory is deleted, including on failure.
        let _ = restore.close().await;
        restored?;
        self.reset_backup_after_restore();
        self.protect_current_revision().await;
        Ok(())
    }

    #[cfg(feature = "desktop")]
    pub(crate) async fn new_workbook_identity(&mut self) -> Result<()> {
        sqlx::query("UPDATE book_identity SET identity=? WHERE id=1")
            .bind(Uuid::new_v4().as_bytes().to_vec()).execute(&mut self.conn).await.map_err(err)?;
        Ok(())
    }

    #[cfg(feature = "desktop")]
    pub(crate) async fn import_new_book(&mut self, candidate: &PreparedRestore, location: &Path) -> Result<()> {
        let destination = location.join("backups").to_string_lossy().into_owned();
        self.apply_prepared_restore(&candidate.snapshot(), candidate, destination).await?;
        self.new_workbook_identity().await
    }

    async fn apply_prepared_restore(
        &mut self,
        path: &Path,
        candidate: &PreparedRestore,
        local_backup_dir: String,
    ) -> Result<()> {
        attach(&mut self.conn, path, "recovery", candidate.key.as_ref()).await?;
        let mut transaction = StoreTransaction::begin(self).await?;
        let legacy_identity = if candidate.info.book_id.is_none() {
            Some(Self::book_identity(&mut transaction.conn).await?)
        } else { None };
        for table in [
            "import_members",
            "import_batches",
            "recurrence_history",
            "recurring_movements",
            "movement_attachments",
            "workflow_operations",
            "saved_queries",
            "movement_compensations",
            "day_closures",
            "day_access_attempts",
            "day_access_log",
            "cash_counts",
            "movement_templates",
            "entry_allocations",
            "entry_box_members",
            "journal_entries",
            "cash_boxes",
            "settings",
            "audit_events",
            "recycle_items",
            "recycle_policy",
            "book_alerts",
            "category_settings",
            "report_profiles",
            "report_collections",
            "book_identity",
        ] {
            sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM main.{table}")))
                .execute(&mut transaction.conn)
                .await
                .map_err(err)?;
        }
        for table in [
            "settings",
            "cash_boxes",
            "journal_entries",
            "cash_counts",
            "movement_compensations",
            "movement_attachments",
            "recurring_movements",
            "recurrence_history",
            "import_batches",
            "import_members",
            "day_closures",
            "day_access_attempts",
            "day_access_log",
            "saved_queries",
            "workflow_operations",
            "movement_templates",
            "entry_box_members",
            "entry_allocations",
            "audit_events",
            "recycle_items",
            "recycle_policy",
            "book_alerts",
            "category_settings",
            "report_profiles",
            "report_collections",
            "book_identity",
        ] {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "INSERT INTO main.{table} SELECT * FROM recovery.{table}"
            )))
            .execute(&mut transaction.conn)
            .await
            .map_err(err)?;
        }
        transaction
            .set_restored_backup_dir(local_backup_dir)
            .await?;
        if let Some(identity) = legacy_identity {
            sqlx::query("UPDATE book_identity SET identity=? WHERE id=1")
                .bind(identity.as_bytes().as_slice()).execute(&mut transaction.conn).await.map_err(err)?;
        }
        transaction
            .audit(None, "restauración", None, Some(candidate.audit_source()))
            .await?;
        transaction.stamp_backup_revision().await?;
        transaction.commit().await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(feature = "desktop")]
    #[tokio::test]
    async fn legacy_copy_round_trip_verifies_encryption_and_preserves_original() {
        use std::fs;

        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("data");
        let copies = root.path().join("Copias con ñ");
        let mut store = Store::open(directory.clone()).await.unwrap();
        store
            .mutate(super::super::Action::Initialize {
                settings: Settings {
                    business: "Libro histórico".into(),
                    opening_date: "2026-01-01".into(),
                    opening_cents: "100".into(),
                    backup_dir: copies.to_string_lossy().into(),
                    retention: 2,
                    check_updates: false,
                },
                boxes: default_boxes(),
                confirm_zero: false,
            })
            .await
            .unwrap();
        let backup = store.backup(copies.clone(), false).await.unwrap();
        let original = PathBuf::from(&backup.path);
        assert!(Store::matches_legacy_backup(&original).await);
        let plaintext = fs::read(&original).unwrap();
        let password = "Contraseña de prueba de Nexora";
        let (envelope, key) = Envelope::new(password, &security::recovery_code().unwrap()).unwrap();
        let protection = super::super::Protection::new(envelope, key);
        let prepare = || {
            PreparedRestore::with_credentials(&directory, &original, None, Some(&protection.key))
        };
        let encrypted = copies.join("Verificación local.nexora");
        let (snapshot, envelope) = prepare()
            .await
            .unwrap()
            .take_encrypted_snapshot(&protection)
            .unwrap();
        let verified =
            security::prepare_verified_backup(snapshot, encrypted.clone(), &envelope).unwrap();
        assert!(!encrypted.exists());
        let hash = verified.publish().unwrap();
        let mut file = fs::File::open(&encrypted).unwrap();
        assert_eq!(security::content_hash(&mut file).unwrap(), hash);
        drop(file);
        assert!(!Store::matches_legacy_backup(&encrypted).await);
        let (snapshot, envelope) = prepare()
            .await
            .unwrap()
            .take_encrypted_snapshot(&protection)
            .unwrap();
        assert!(
            security::prepare_verified_backup(snapshot, encrypted.clone(), &envelope)
                .unwrap()
                .publish()
                .is_err()
        );
        let restored = PreparedRestore::with_credentials(
            &directory,
            &encrypted,
            Some((zeroize::Zeroizing::new(password.to_owned()), false)),
            None,
        )
        .await
        .unwrap();
        assert!(restored.is_encrypted());
        assert_eq!(restored.info.business, backup.business);
        assert_eq!(restored.info.entries, backup.entries);
        assert_eq!(fs::read(original).unwrap(), plaintext);
    }

    #[cfg(feature = "desktop")]
    #[tokio::test]
    async fn startup_recovery_cannot_replace_a_healthy_book_even_before_it_is_opened() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        Store::guard_plain_startup_recovery(&data, None, None)
            .await
            .unwrap();
        let mut store = Store::open(data.clone()).await.unwrap();
        store
            .mutate(super::super::Action::Initialize {
                settings: Settings {
                    business: "Libro protegido contra sustitución".into(),
                    opening_date: "2026-11-01".into(),
                    opening_cents: "100".into(),
                    backup_dir: root.path().join("copies").to_string_lossy().into(),
                    retention: 2,
                    check_updates: false,
                },
                boxes: default_boxes(),
                confirm_zero: false,
            })
            .await
            .unwrap();
        assert!(
            Store::guard_plain_startup_recovery(&data, None, Some(&mut store))
                .await
                .is_err()
        );
        store.close().await.unwrap();
        assert!(Store::guard_plain_startup_recovery(&data, None, None)
            .await
            .is_err());
        let generation = security::Generation::new(None);
        std::fs::rename(data.join(BOOK_FILES[0]), generation.path(&data)).unwrap();
        assert!(
            Store::guard_plain_startup_recovery(&data, Some(&generation), None)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    #[cfg(feature = "desktop")]
    async fn startup_recovery_requires_damage_rather_than_an_unavailable_book() {
        let directory = tempfile::tempdir().unwrap();
        let data = directory.path();
        let path = data.join(BOOK_FILES[0]);
        let mut connection = open_connection(&path, None, true, false, false)
            .await
            .unwrap();
        sqlx::query("BEGIN EXCLUSIVE")
            .execute(&mut connection)
            .await
            .unwrap();
        let busy = Store::guard_plain_startup_recovery(data, None, None)
            .await
            .unwrap_err();
        assert!(busy.contains("Otro proceso"), "{busy}");
        sqlx::query("ROLLBACK; PRAGMA user_version=99999999")
            .execute(&mut connection)
            .await
            .unwrap();
        connection.close().await.unwrap();
        let future = Store::guard_plain_startup_recovery(data, None, None)
            .await
            .unwrap_err();
        assert_eq!(future, security::FORMAT);
        std::fs::write(&path, b"Nexora synthetic invalid book image").unwrap();
        Store::guard_plain_startup_recovery(data, None, None)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn restore_preview_rejects_a_directory_without_creating_a_snapshot() {
        let directory = tempfile::tempdir().unwrap();
        let staging = directory.path().join("data");
        let result = PreparedRestore::new(&staging, directory.path()).await;
        assert_eq!(
            result.err().as_deref(),
            Some("Selecciona un archivo de copia de Nexora.")
        );
        assert!(!staging.exists());
    }

    #[tokio::test]
    async fn a_plain_copy_can_be_previewed_encrypted_and_restored_into_a_plain_book() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let destination = root.path().join("copies");
        let mut store = Store::open(data.clone()).await.unwrap();
        store
            .mutate(super::super::Action::Initialize {
                settings: Settings {
                    business: "Prueba temporal".into(),
                    opening_date: "2026-11-01".into(),
                    opening_cents: "100".into(),
                    backup_dir: destination.to_string_lossy().into(),
                    retention: 2,
                    check_updates: false,
                },
                boxes: default_boxes(),
                confirm_zero: false,
            })
            .await
            .unwrap();
        let copy = store.backup(destination.clone(), true).await.unwrap();
        let ephemeral = security::random::<32>().unwrap();
        let candidate =
            PreparedRestore::with_credentials(&data, Path::new(&copy.path), None, Some(&ephemeral))
                .await
                .unwrap();
        let snapshot = candidate.snapshot();
        assert!(!std::fs::read(&snapshot)
            .unwrap()
            .starts_with(b"SQLite format 3\0"));
        assert!(!candidate.preview().encrypted);
        store.restore_prepared(&candidate).await.unwrap();
        assert!(store.auto_day.is_none());
        assert_eq!(
            store.settings().await.unwrap().unwrap().business,
            "Prueba temporal"
        );
        assert!(std::fs::read(&store.book_path)
            .unwrap()
            .starts_with(b"SQLite format 3\0"));
        drop(candidate);
        assert!(!snapshot.exists());
    }

    #[tokio::test]
    async fn an_older_copy_is_migrated_only_in_a_temporary_snapshot() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::open(root.path().join("data")).await.unwrap();
        store
            .mutate(super::super::Action::Initialize {
                settings: Settings {
                    business: "Libro anterior".into(),
                    opening_date: "2026-11-01".into(),
                    opening_cents: "100".into(),
                    backup_dir: root.path().join("backups").to_string_lossy().into(),
                    retention: 2,
                    check_updates: false,
                },
                boxes: default_boxes(),
                confirm_zero: false,
            })
            .await
            .unwrap();
        let copy = store
            .backup(root.path().join("backups"), false)
            .await
            .unwrap();
        let path = PathBuf::from(&copy.path);
        let original = std::fs::read(&path).unwrap();

        let migrations = tempfile::tempdir().unwrap();
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
        for file in std::fs::read_dir(source).unwrap() {
            let file = file.unwrap();
            if file.path().extension().is_some_and(|ext| ext == "sql") {
                std::fs::copy(file.path(), migrations.path().join(file.file_name())).unwrap();
            }
        }
        let installed = sqlx::migrate!("./migrations");
        let next = installed.iter().map(|migration| migration.version).max().unwrap() + 1;
        std::fs::write(
            migrations.path().join(format!("{next:04}_example.sql")),
            format!("CREATE TABLE test_only (id INTEGER); PRAGMA user_version = {next};"),
        ).unwrap();
        let newer = Migrator::new(migrations.path()).await.unwrap();
        let inspected = Store::inspect_with_migrator(&path, &newer).await.unwrap();
        assert_eq!(inspected.path, copy.path);
        assert_eq!(inspected.business, "Libro anterior");
        assert_eq!(std::fs::read(&path).unwrap(), original);

        let stage = root.path().join("stage.sqlite");
        std::fs::copy(&path, &stage).unwrap();
        Store::upgrade_and_inspect_copy(&stage, &newer, None)
            .await
            .unwrap();
        assert!(Store::inspect(&stage).await.is_err());
        assert!(Store::inspect(&path).await.is_ok());
    }

    #[test]
    fn startup_recovery_resumes_at_each_rename_boundary() {
        for moved in 0..=BOOK_FILES.len() + 1 {
            let root = tempfile::tempdir().unwrap();
            let data = root.path();
            let id = Uuid::new_v4();
            let rescue = data.join("recovery").join(format!("previo-arranque-{id}"));
            std::fs::create_dir_all(&rescue).unwrap();
            write_status(&data.join(RECOVERY_INTENT), &id).unwrap();
            for name in BOOK_FILES {
                std::fs::write(data.join(name), name.as_bytes()).unwrap();
            }
            let stage = rescue.join("candidate.sqlite");
            std::fs::write(&stage, b"restored").unwrap();
            for name in BOOK_FILES.iter().take(moved) {
                std::fs::rename(data.join(name), rescue.join(name)).unwrap();
            }
            let installed = moved > BOOK_FILES.len();
            if installed {
                std::fs::rename(&stage, data.join(BOOK_FILES[0])).unwrap();
            }
            Store::resume_startup_recovery(data).unwrap();
            Store::resume_startup_recovery(data).unwrap();
            assert!(!data.join(RECOVERY_INTENT).exists());
            assert!(!stage.exists());
            if installed {
                assert_eq!(
                    std::fs::read(data.join(BOOK_FILES[0])).unwrap(),
                    b"restored"
                );
                assert!(data.join("restore-local-backup.json").is_file());
            }
            for name in BOOK_FILES {
                let root = if installed { &rescue } else { data };
                assert_eq!(std::fs::read(root.join(name)).unwrap(), name.as_bytes());
            }
        }
    }

    #[tokio::test]
    async fn internal_retention_never_deletes_manual_copies() {
        let directory = tempfile::tempdir().unwrap();
        for n in 0..35 {
            std::fs::write(
                directory
                    .path()
                    .join(format!("nexora-internal-{n:03}.sqlite")),
                b"preserved",
            )
            .unwrap();
        }
        let manual = directory.path().join("nexora-manual-000.sqlite");
        std::fs::write(&manual, b"manual").unwrap();
        prune_backups(
            directory.path().to_owned(),
            "nexora-internal-".into(),
            30,
            directory.path().join("nexora-internal-034.sqlite"),
        )
        .await;
        assert!(manual.is_file());
        assert!(!directory.path().join("nexora-internal-004.sqlite").exists());
        assert!(directory.path().join("nexora-internal-005.sqlite").exists());
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 31);
    }
}

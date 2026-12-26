use super::{
    attachment_vault::{self, Vault},
    err, invalid_book_data,
    protection::{
        attach, export_database, import_plain_backup, open_connection, snapshot_to, verify_cipher,
    },
    Store, StoreTransaction, BOOK_FILES,
};
use crate::domain::*;
use crate::error_code::ErrorCode;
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

mod inspect;
mod prepared;
mod restore;
mod startup;

const RECOVERY_INTENT: &str = "startup-recovery.json";
const MIGRATION_BACKUP_PREFIX: &str = "nexora-previa-migracion-";

pub(super) fn is_migration_backup(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|value| value.to_str()),
        Some("sqlite" | "nexora")
    ) && path
        .file_stem()
        .and_then(|value| value.to_str())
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
        let (info, timings) = self.verified_snapshot(&path, false).await?;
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
        share_receipts: bool,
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
        let shared = if share_receipts && attachment_vault::has_receipts(&mut self.conn).await? {
            Some(Vault::new(parent, key).store(&mut self.conn).await?)
        } else {
            None
        };
        if shared.is_some() {
            attachment_vault::export_shared(&self.book_path, &temporary, key).await?;
        } else if key.is_some() {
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
        if let Some(names) = shared {
            attachment_vault::write_list(path, &names)?;
        }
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
}

#[cfg(test)]
mod tests;

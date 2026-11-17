use super::{err, Store, StoreTransaction, BOOK_FILES};
use crate::domain::*;
use chrono::{Local, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{
    migrate::{Migrate, Migrator},
    sqlite::SqliteConnectOptions,
    Connection, SqliteConnection,
};
use std::path::{Path, PathBuf};
use uuid::Uuid;

const RECOVERY_INTENT: &str = "startup-recovery.json";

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
}

#[derive(Serialize)]
pub struct RestorePreview {
    #[serde(flatten)]
    info: BackupInfo,
    token: String,
}

pub struct PreparedRestore {
    directory: tempfile::TempDir,
    info: BackupInfo,
    token: String,
}

impl PreparedRestore {
    pub async fn new(data_dir: &Path, source: &Path) -> Result<Self> {
        std::fs::create_dir_all(data_dir).map_err(err)?;
        let directory = tempfile::tempdir_in(data_dir).map_err(err)?;
        let snapshot = directory.path().join("snapshot.sqlite");
        let mut conn = Store::open_backup(source).await?;
        copy_sqlite(&mut conn, &snapshot).await?;
        conn.close().await.map_err(err)?;
        let migrator = sqlx::migrate!("./migrations");
        let mut info = Store::upgrade_and_inspect_copy(&snapshot, &migrator).await?;
        info.path = source.to_string_lossy().into();
        info.created_at = Store::backup_date(source)?;
        Ok(Self {
            directory,
            info,
            token: Uuid::new_v4().to_string(),
        })
    }

    pub fn preview(&self) -> RestorePreview {
        RestorePreview {
            info: self.info.clone(),
            token: self.token.clone(),
        }
    }

    pub fn take(candidate: &mut Option<Self>, token: &str) -> Result<Self> {
        if candidate
            .as_ref()
            .is_some_and(|candidate| candidate.token == token)
        {
            Ok(candidate.take().unwrap())
        } else {
            Err("Vuelve a comprobar la copia antes de restaurarla.".into())
        }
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

async fn prune_backups(destination: PathBuf, prefix: &'static str, retention: usize) {
    // Deletion is best effort and never targets user-created manual snapshots.
    let _ = tokio::task::spawn_blocking(move || {
        if let Ok(directory) = std::fs::read_dir(destination) {
            let mut paths: Vec<_> = directory
                .filter_map(|p| p.ok())
                .filter(|p| {
                    p.file_name().to_string_lossy().starts_with(prefix)
                        && p.path().extension().is_some_and(|x| x == "sqlite")
                })
                .collect();
            paths.sort_by_key(|p| p.file_name());
            let remove = paths.len().saturating_sub(retention);
            for path in paths.into_iter().take(remove) {
                let _ = std::fs::remove_file(path.path());
            }
        }
    })
    .await;
}

impl Store {
    pub async fn recover_unopened(data_dir: &Path, source: &Path) -> Result<()> {
        let candidate = PreparedRestore::new(data_dir, source).await?;
        let data_dir = data_dir.to_owned();
        tokio::task::spawn_blocking(move || Self::recover_prepared(&data_dir, &candidate))
            .await
            .map_err(err)?
    }

    pub fn recover_prepared(data_dir: &Path, candidate: &PreparedRestore) -> Result<()> {
        Self::resume_startup_recovery(data_dir)?;
        let id = Uuid::new_v4();
        let rescue = data_dir
            .join("recovery")
            .join(format!("previo-arranque-{id}"));
        std::fs::create_dir_all(&rescue).map_err(err)?;
        let staged = rescue.join("candidate.sqlite");
        std::fs::copy(candidate.snapshot(), &staged).map_err(err)?;
        std::fs::OpenOptions::new()
            .write(true)
            .open(&staged)
            .and_then(|file| file.sync_all())
            .map_err(err)?;
        write_status(&data_dir.join(RECOVERY_INTENT), &id)?;
        let result = (|| -> std::io::Result<()> {
            for name in BOOK_FILES {
                let original = data_dir.join(name);
                if original.try_exists()? {
                    std::fs::rename(original, rescue.join(name))?;
                }
            }
            std::fs::rename(staged, data_dir.join(BOOK_FILES[0]))
        })();
        Self::resume_startup_recovery(data_dir)?;
        result.map_err(err)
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
                    std::fs::rename(preserved, data_dir.join(name)).map_err(err)?;
                }
            }
            // Remove the intent first so interruption during cleanup cannot be mistaken for a commit.
            std::fs::remove_file(&intent).map_err(err)?;
            let _ = std::fs::remove_file(staged);
            return Ok(());
        }
        if !data_dir.join(BOOK_FILES[0]).is_file() {
            return Err("La recuperación quedó incompleta. Selecciona una copia comprobada antes de abrir el libro.".into());
        }
        // Completing a startup rescue must never import another computer's backup path.
        write_status(
            &data_dir.join("restore-local-backup.json"),
            &data_dir.join("backups"),
        )?;
        let _ = std::fs::remove_file(data_dir.join("backup-status.json"));
        std::fs::remove_file(intent).map_err(err)
    }
    pub(super) async fn set_restored_backup_dir(&mut self, destination: String) -> Result<()> {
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
            "nexora-internal-{}-{}.sqlite",
            Local::now().format("%Y%m%d-%H%M%S"),
            Uuid::new_v4()
        ));
        sqlx::query("VACUUM main INTO ?")
            .bind(path.to_string_lossy().as_ref())
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        let file = tokio::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .await
            .map_err(err)?;
        file.sync_all().await.map_err(err)?;
        prune_backups(destination, "nexora-internal-", 30).await;
        Ok(path)
    }
    pub async fn record_startup_recovery(&mut self) -> Result<()> {
        self.audit(None, "recuperación al iniciar", None, None)
            .await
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
    pub(super) fn clear_backup_error(&mut self) {
        self.backup_error = None;
        self.persist_backup_status();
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
            "nexora-auto"
        } else {
            "nexora-manual"
        };
        let path = destination.join(format!(
            "{prefix}-{}-{}.sqlite",
            Local::now().format("%Y%m%d-%H%M%S"),
            Uuid::new_v4()
        ));
        let stage = tempfile::Builder::new()
            .prefix(".nexora-backup-")
            .tempdir_in(&destination)
            .map_err(err)?;
        let temporary = stage.path().join("backup.sqlite");
        let snapshot_started = std::time::Instant::now();
        sqlx::query("VACUUM main INTO ?")
            .bind(temporary.to_string_lossy().as_ref())
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        let snapshot_us = snapshot_started.elapsed().as_micros();
        let verification_started = std::time::Instant::now();
        let mut info = Self::inspect(&temporary).await?;
        let verification_us = verification_started.elapsed().as_micros();
        tokio::fs::OpenOptions::new()
            .write(true)
            .open(&temporary)
            .await
            .map_err(err)?
            .sync_all()
            .await
            .map_err(err)?;
        tokio::fs::rename(&temporary, &path).await.map_err(err)?;
        info.path = path.to_string_lossy().into();
        self.last_backup = Some(info.created_at.clone());
        if automatic || destination == Path::new(&s.backup_dir) {
            self.backup_error = None;
        }
        if automatic {
            let day = Local::now().format("%Y-%m-%d").to_string();
            self.auto_day = Some(day.clone());
            prune_backups(destination, "nexora-auto-", s.retention).await;
        }
        self.persist_backup_status();
        Ok((
            info,
            BackupTimings {
                snapshot_us,
                verification_us,
            },
        ))
    }
    async fn open_backup(path: &Path) -> Result<SqliteConnection> {
        if !path.is_file() {
            return Err("No se encuentra el archivo de copia.".into());
        }
        let options = SqliteConnectOptions::new()
            .filename(path)
            .read_only(true)
            .busy_timeout(std::time::Duration::from_secs(3))
            .foreign_keys(true);
        SqliteConnection::connect_with(&options).await.map_err(|_| {
            "No se puede abrir la copia. Selecciona una copia SQLite de Nexora.".to_string()
        })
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
        let mut info = Self::upgrade_and_inspect_copy(&snapshot, migrator).await?;
        info.path = path.to_string_lossy().into();
        info.created_at = Self::backup_date(path)?;
        Ok(info)
    }

    async fn upgrade_and_inspect_copy(path: &Path, migrator: &Migrator) -> Result<BackupInfo> {
        let mut source = Self::open_backup(path).await?;
        if !Self::copy_needs_migration(&mut source, migrator).await? {
            return Self::inspect_copy_data(path, source).await;
        }
        source.close().await.map_err(err)?;
        let options = SqliteConnectOptions::new()
            .filename(path)
            .foreign_keys(true);
        let mut upgraded = SqliteConnection::connect_with(&options)
            .await
            .map_err(err)?;
        migrator.run_direct(&mut upgraded).await.map_err(err)?;
        if Self::copy_needs_migration(&mut upgraded, migrator).await? {
            return Err("La copia no se ha podido migrar por completo.".into());
        }
        Self::inspect_copy_data(path, upgraded).await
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
        if integrity != "ok" || version < 1 {
            return Err("La copia está dañada o pertenece a una versión incompatible.".into());
        }
        let applied = conn
            .list_applied_migrations()
            .await
            .map_err(|_| "La copia carece del historial de migraciones de Nexora.")?;
        let known: Vec<_> = migrator
            .iter()
            .filter(|migration| !migration.migration_type.is_down_migration())
            .collect();
        if conn.dirty_version().await.map_err(err)?.is_some()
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

    async fn inspect_copy_data(path: &Path, mut conn: SqliteConnection) -> Result<BackupInfo> {
        if !sqlx::query("PRAGMA foreign_key_check")
            .fetch_all(&mut conn)
            .await
            .map_err(err)?
            .is_empty()
        {
            return Err("La copia contiene referencias inválidas.".into());
        }
        let value: String = sqlx::query_scalar("SELECT value FROM settings WHERE id=1")
            .fetch_one(&mut conn)
            .await
            .map_err(err)?;
        let settings: Settings = serde_json::from_str(&value).map_err(err)?;
        validate_settings(&settings)?;
        // Validate complete domain data, not just the SQLite file structure.
        let mut probe = Self {
            conn,
            data_dir: PathBuf::new(),
            last_backup: None,
            backup_error: None,
            backup_status_warning: None,
            auto_day: None,
        };
        let entries = probe.entries().await?;
        let boxes = probe.boxes().await?;
        validate_boxes(&boxes)?;
        probe.report_preferences().await?;
        validate_book_entries(&settings, &boxes, &entries)?;
        let count = entries.len() as i64;
        Ok(BackupInfo {
            path: path.to_string_lossy().into(),
            created_at: Self::backup_date(path)?,
            business: settings.business,
            entries: count,
            opening_date: settings.opening_date,
        })
    }
    pub async fn restore(&mut self, path: PathBuf) -> Result<()> {
        let candidate = PreparedRestore::new(&self.data_dir, &path).await?;
        self.restore_prepared(&candidate).await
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
        // The attachment belongs to a connection used only for this restore.
        // Dropping it also releases the attachment after errors or cancellation.
        let mut restore = Self {
            conn: Self::connect_book(&self.data_dir.join(BOOK_FILES[0]), false).await?,
            data_dir: self.data_dir.clone(),
            last_backup: self.last_backup.clone(),
            backup_error: self.backup_error.clone(),
            backup_status_warning: self.backup_status_warning.clone(),
            auto_day: self.auto_day.clone(),
        };
        sqlx::query("ATTACH DATABASE ? AS recovery")
            .bind(path.to_string_lossy().as_ref())
            .execute(&mut restore.conn)
            .await
            .map_err(err)?;
        let mut transaction = StoreTransaction::begin(&mut restore).await?;
        for table in [
            "entry_allocations",
            "entry_box_members",
            "journal_entries",
            "cash_boxes",
            "settings",
            "audit_events",
            "report_profiles",
        ] {
            sqlx::query(&format!("DELETE FROM main.{table}"))
                .execute(&mut transaction.conn)
                .await
                .map_err(err)?;
        }
        for table in [
            "settings",
            "cash_boxes",
            "journal_entries",
            "entry_box_members",
            "entry_allocations",
            "audit_events",
            "report_profiles",
        ] {
            sqlx::query(&format!(
                "INSERT INTO main.{table} SELECT * FROM recovery.{table}"
            ))
            .execute(&mut transaction.conn)
            .await
            .map_err(err)?;
        }
        transaction
            .set_restored_backup_dir(local_backup_dir)
            .await?;
        let source = Path::new(&candidate.info.path)
            .file_name()
            .unwrap_or_default();
        transaction
            .audit(
                None,
                "restauración",
                None,
                Some(serde_json::json!({"source":source.to_string_lossy()}).to_string()),
            )
            .await?;
        transaction.commit().await?;
        self.auto_day = None;
        self.clear_backup_error();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
        std::fs::write(
            migrations.path().join("0001_initial.sql"),
            include_str!("../../migrations/0001_initial.sql"),
        )
        .unwrap();
        std::fs::write(
            migrations.path().join("0002_example.sql"),
            "CREATE TABLE test_only (id INTEGER); PRAGMA user_version = 2;",
        )
        .unwrap();
        let newer = Migrator::new(migrations.path()).await.unwrap();
        let inspected = Store::inspect_with_migrator(&path, &newer).await.unwrap();
        assert_eq!(inspected.path, copy.path);
        assert_eq!(inspected.business, "Libro anterior");
        assert_eq!(std::fs::read(&path).unwrap(), original);

        let stage = root.path().join("stage.sqlite");
        std::fs::copy(&path, &stage).unwrap();
        Store::upgrade_and_inspect_copy(&stage, &newer)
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
        prune_backups(directory.path().to_owned(), "nexora-internal-", 30).await;
        assert!(manual.is_file());
        assert!(!directory.path().join("nexora-internal-004.sqlite").exists());
        assert!(directory.path().join("nexora-internal-005.sqlite").exists());
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 31);
    }
}

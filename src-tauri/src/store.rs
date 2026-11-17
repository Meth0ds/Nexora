use crate::domain::*;
use chrono::{Local, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode},
    Connection, Row, SqliteConnection, TransactionManager,
};
use std::path::{Path, PathBuf};
use uuid::Uuid;

const BOOK_FILES: [&str; 3] = ["nexora.sqlite", "nexora.sqlite-wal", "nexora.sqlite-shm"];
const RECOVERY_INTENT: &str = "startup-recovery.json";

fn err(e: impl std::fmt::Display) -> String {
    format!("No se ha guardado la operación: {e}")
}
fn now() -> String {
    Utc::now().to_rfc3339()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    SaveReportPreferences {
        preferences: ReportPreferences,
    },
    Initialize {
        settings: Settings,
        boxes: Vec<CashBox>,
        confirm_zero: bool,
    },
    SaveSettings {
        settings: Settings,
    },
    SaveBox {
        cash_box: CashBox,
    },
    SaveEntry {
        entry: Entry,
        before_id: Option<String>,
        after_id: Option<String>,
    },
    VoidEntry {
        id: String,
        version: i64,
        voided: bool,
    },
    MoveEntry {
        id: String,
        version: i64,
        before_id: Option<String>,
        after_id: Option<String>,
    },
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReportPreferences {
    pub kind: String,
    pub paper: String,
    pub landscape: bool,
    pub corporate: bool,
    pub notes: bool,
    pub breakdown: bool,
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
        sqlx::query("VACUUM main INTO ?")
            .bind(snapshot.to_string_lossy().as_ref())
            .execute(&mut conn)
            .await
            .map_err(err)?;
        conn.close().await.map_err(err)?;
        let mut info = Store::inspect(&snapshot).await?;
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

#[derive(Default, Serialize, Deserialize)]
struct BackupStatus {
    last_backup: Option<String>,
    auto_day: Option<String>,
    backup_error: Option<String>,
}

fn write_status<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    use std::io::Write;
    let mut temporary = tempfile::NamedTempFile::new_in(path.parent().unwrap()).map_err(err)?;
    serde_json::to_writer(&mut temporary, value).map_err(err)?;
    temporary.flush().map_err(err)?;
    temporary.as_file().sync_all().map_err(err)?;
    temporary.persist(path).map_err(err)?;
    Ok(())
}

pub struct Store {
    pub conn: SqliteConnection,
    pub data_dir: PathBuf,
    pub last_backup: Option<String>,
    pub backup_error: Option<String>,
    auto_day: Option<String>,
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

/// SQLx queues a rollback on drop, including when an async operation is cancelled.
struct StoreTransaction<'a> {
    store: &'a mut Store,
    active: bool,
    backup_state: (Option<String>, Option<String>, Option<String>),
}
impl<'a> StoreTransaction<'a> {
    async fn begin(store: &'a mut Store) -> Result<Self> {
        sqlx::sqlite::SqliteTransactionManager::begin(
            &mut store.conn,
            Some("BEGIN IMMEDIATE".into()),
        )
        .await
        .map_err(err)?;
        let backup_state = (
            store.last_backup.clone(),
            store.auto_day.clone(),
            store.backup_error.clone(),
        );
        Ok(Self {
            store,
            active: true,
            backup_state,
        })
    }
    async fn commit(mut self) -> Result<()> {
        sqlx::sqlite::SqliteTransactionManager::commit(&mut self.store.conn)
            .await
            .map_err(err)?;
        self.active = false;
        Ok(())
    }
}
impl std::ops::Deref for StoreTransaction<'_> {
    type Target = Store;
    fn deref(&self) -> &Store {
        self.store
    }
}
impl std::ops::DerefMut for StoreTransaction<'_> {
    fn deref_mut(&mut self) -> &mut Store {
        self.store
    }
}
impl Drop for StoreTransaction<'_> {
    fn drop(&mut self) {
        if self.active {
            sqlx::sqlite::SqliteTransactionManager::start_rollback(&mut self.store.conn);
            self.store.last_backup = self.backup_state.0.take();
            self.store.auto_day = self.backup_state.1.take();
            self.store.backup_error = self.backup_state.2.take();
            self.store.persist_backup_status();
        }
    }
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

    fn resume_startup_recovery(data_dir: &Path) -> Result<()> {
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
    pub async fn open(data_dir: PathBuf) -> Result<Self> {
        std::fs::create_dir_all(&data_dir).map_err(err)?;
        Self::resume_startup_recovery(&data_dir)?;
        let path = data_dir.join("nexora.sqlite");
        // Preserve the pre-migration database before SQLx changes its schema.
        let options = SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true)
            .busy_timeout(std::time::Duration::from_secs(3))
            .foreign_keys(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(sqlx::sqlite::SqliteSynchronous::Full);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .map_err(err)?;
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut conn)
            .await
            .map_err(err)?;
        if version > 1 {
            return Err("Este libro pertenece a una versión más reciente de Nexora. Instala esa versión para abrirlo.".into());
        }
        if version > 0 {
            let pending: bool = sqlx::query_scalar(
                "SELECT NOT EXISTS(SELECT 1 FROM sqlite_master WHERE name='_sqlx_migrations')",
            )
            .fetch_one(&mut conn)
            .await
            .map_err(err)?;
            if pending {
                return Err(
                    "La estructura del libro no es compatible. Restaura una copia válida.".into(),
                );
            }
        }
        let migrator = sqlx::migrate!("./migrations");
        if version > 0 {
            let applied: i64 = sqlx::query_scalar(
                "SELECT COALESCE(MAX(version),0) FROM _sqlx_migrations WHERE success=1",
            )
            .fetch_one(&mut conn)
            .await
            .map_err(err)?;
            if migrator.iter().any(|m| m.version > applied) {
                let recovery = data_dir.join("recovery");
                std::fs::create_dir_all(&recovery).map_err(err)?;
                let target =
                    recovery.join(format!("nexora-previa-migracion-{}.sqlite", Uuid::new_v4()));
                sqlx::query("VACUUM main INTO ?")
                    .bind(target.to_string_lossy().as_ref())
                    .execute(&mut conn)
                    .await
                    .map_err(err)?;
            }
        }
        migrator.run(&mut conn).await.map_err(|e| {
            format!("No se ha podido migrar el libro. Se ha detenido la apertura: {e}")
        })?;
        let status = data_dir.join("backup-status.json");
        let previous = std::fs::read(status)
            .ok()
            .and_then(|bytes| {
                serde_json::from_slice::<BackupStatus>(&bytes)
                    .ok()
                    .or_else(|| {
                        let (last_backup, auto_day) =
                            serde_json::from_slice::<(String, String)>(&bytes).ok()?;
                        Some(BackupStatus {
                            last_backup: Some(last_backup),
                            auto_day: Some(auto_day),
                            backup_error: None,
                        })
                    })
            })
            .unwrap_or_default();
        let mut store = Self {
            conn,
            data_dir,
            last_backup: previous.last_backup,
            auto_day: previous.auto_day,
            backup_error: previous.backup_error,
        };
        let local_backup_marker = store.data_dir.join("restore-local-backup.json");
        if local_backup_marker.is_file() {
            let destination: PathBuf =
                serde_json::from_slice(&std::fs::read(&local_backup_marker).map_err(err)?)
                    .map_err(err)?;
            let mut transaction = StoreTransaction::begin(&mut store).await?;
            transaction
                .set_restored_backup_dir(destination.to_string_lossy().into())
                .await?;
            transaction.commit().await?;
            std::fs::remove_file(local_backup_marker).map_err(err)?;
        }
        // Fail before the desktop caches this Store. A readable but logically broken
        // SQLite file must still be recoverable through the startup recovery flow.
        store.validate_book().await?;
        Ok(store)
    }
    pub async fn validate_book(&mut self) -> Result<()> {
        if let Some(settings) = self.settings().await? {
            validate_settings(&settings)?;
            let boxes = self.boxes().await?;
            validate_boxes(&boxes)?;
            let entries = self.entries().await?;
            for entry in &entries {
                validate_entry(entry, &settings, &boxes, Some(entry))?;
            }
            validate_total(&settings, &entries)?;
        }
        Ok(())
    }
    async fn set_restored_backup_dir(&mut self, destination: String) -> Result<()> {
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
    pub async fn settings(&mut self) -> Result<Option<Settings>> {
        let value: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE id=1")
            .fetch_optional(&mut self.conn)
            .await
            .map_err(err)?;
        value
            .map(|s| serde_json::from_str(&s).map_err(err))
            .transpose()
    }
    pub async fn record_startup_recovery(&mut self) -> Result<()> {
        self.audit(None, "recuperación al iniciar", None, None)
            .await
    }
    pub async fn boxes(&mut self) -> Result<Vec<CashBox>> {
        Ok(
            sqlx::query("SELECT id,name,active FROM cash_boxes ORDER BY (id GLOB '*[^0-9]*'), CAST(id AS INTEGER), rowid")
                .fetch_all(&mut self.conn)
                .await
                .map_err(err)?
                .iter()
                .map(|r| CashBox {
                    id: r.get("id"),
                    name: r.get("name"),
                    active: r.get("active"),
                })
                .collect(),
        )
    }
    pub async fn entries(&mut self) -> Result<Vec<Entry>> {
        self.read_entries(None, None, None).await
    }
    async fn read_entries(
        &mut self,
        from: Option<&str>,
        to: Option<&str>,
        id: Option<&str>,
    ) -> Result<Vec<Entry>> {
        // Explicit range predicates let SQLite use journal_date_position; an OR
        // around each optional bound would force a scan even for a single month.
        let predicate = if id.is_some() {
            "e.id=?3 AND e.date>=?1 AND e.date<=?2"
        } else {
            "e.date>=?1 AND e.date<=?2 AND ?3 IS NULL"
        };
        let (from, to) = (from.unwrap_or(""), to.unwrap_or("9999-12-31"));
        let rows = sqlx::query(&format!(
            "SELECT e.* FROM journal_entries e WHERE {predicate} ORDER BY e.date,e.position,e.id"
        ))
        .bind(from)
        .bind(to)
        .bind(id)
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?;
        let members = sqlx::query(&format!(
            "SELECT m.entry_id,m.box_id FROM entry_box_members m \
             JOIN cash_boxes b ON b.id=m.box_id JOIN journal_entries e ON e.id=m.entry_id \
             WHERE {predicate} ORDER BY (b.id GLOB '*[^0-9]*'), CAST(b.id AS INTEGER), b.rowid"
        ))
        .bind(from)
        .bind(to)
        .bind(id)
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?;
        let allocations = sqlx::query(&format!(
            "SELECT a.entry_id,a.box_id,a.cents FROM entry_allocations a \
             JOIN cash_boxes b ON b.id=a.box_id JOIN journal_entries e ON e.id=a.entry_id \
             WHERE {predicate} ORDER BY (b.id GLOB '*[^0-9]*'), CAST(b.id AS INTEGER), b.rowid"
        ))
        .bind(from)
        .bind(to)
        .bind(id)
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?;
        let mut member_map = std::collections::HashMap::<String, Vec<String>>::new();
        for m in members {
            member_map
                .entry(m.get("entry_id"))
                .or_default()
                .push(m.get("box_id"));
        }
        let mut allocation_map = std::collections::HashMap::<String, Vec<Allocation>>::new();
        for a in allocations {
            allocation_map
                .entry(a.get("entry_id"))
                .or_default()
                .push(Allocation {
                    box_id: a.get("box_id"),
                    cents: a.get::<i64, _>("cents").to_string(),
                });
        }
        rows.iter()
            .map(|r| {
                let id: String = r.get("id");
                let kind: String = r.get("kind");
                Ok(Entry {
                    boxes: member_map.remove(&id).unwrap_or_default(),
                    allocations: allocation_map.remove(&id).unwrap_or_default(),
                    id,
                    date: r.get("date"),
                    position: r.get("position"),
                    kind: serde_json::from_value(serde_json::Value::String(kind)).map_err(err)?,
                    concept: r.get("concept"),
                    cents: r.get::<i64, _>("cents").to_string(),
                    category: r.get("category"),
                    notes: r.get("notes"),
                    allocated: r.get("allocated"),
                    voided: r.get("voided"),
                    version: r.get("version"),
                    created_at: r.get("created_at"),
                    updated_at: r.get("updated_at"),
                })
            })
            .collect()
    }
    pub async fn view(&mut self, q: Query) -> Result<BookView> {
        validate_query(&q)?;
        let settings = self.settings().await?;
        let boxes = self.boxes().await?;
        let mut prior = settings
            .as_ref()
            .map(|s| amount(&s.opening_cents, true))
            .transpose()?
            .unwrap_or(0);
        if !q.from.is_empty() {
            // Aggregate the prefix in SQLite so large histories do not cross the
            // SQLx boundary row by row. Preserve the checked chronological path
            // for an extreme signed subtotal that overflows without its opening.
            let subtotal = sqlx::query_scalar::<_,Option<i64>>("SELECT SUM(CASE WHEN kind IN ('expense','other_outgoing','adjustment_negative') THEN -cents ELSE cents END) FROM journal_entries WHERE date<? AND voided=0")
                .bind(&q.from).fetch_one(&mut self.conn).await;
            match subtotal {
                Ok(value) => {
                    prior = prior
                        .checked_add(value.unwrap_or(0))
                        .ok_or("saldo: Se ha superado el límite de cálculo del libro.")?
                }
                Err(e) if e.to_string().contains("integer overflow") => {
                    let rows = sqlx::query("SELECT cents,kind FROM journal_entries WHERE date<? AND voided=0 ORDER BY date,position,id")
                        .bind(&q.from).fetch_all(&mut self.conn).await.map_err(err)?;
                    for row in rows {
                        let kind: Kind =
                            serde_json::from_value(serde_json::Value::String(row.get("kind")))
                                .map_err(err)?;
                        prior = prior
                            .checked_add(row.get::<i64, _>("cents") * kind.sign())
                            .ok_or("saldo: Se ha superado el límite de cálculo del libro.")?;
                    }
                }
                Err(e) => return Err(err(e)),
            }
        }
        let entries = self
            .read_entries(
                (!q.from.is_empty()).then_some(q.from.as_str()),
                (!q.to.is_empty()).then_some(q.to.as_str()),
                None,
            )
            .await?;
        let mut view = build_view_seeded(
            settings,
            boxes,
            entries,
            q,
            self.last_backup.clone(),
            self.backup_error.clone(),
            Some(prior),
        )?;
        view.categories = sqlx::query_scalar(
            "SELECT DISTINCT category FROM journal_entries WHERE category<>'' ORDER BY category",
        )
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?;
        view.concepts = sqlx::query_scalar("SELECT concept FROM (SELECT concept,date,position,id,ROW_NUMBER() OVER(PARTITION BY concept ORDER BY date DESC,position DESC,id DESC) AS rank FROM journal_entries) WHERE rank=1 ORDER BY date DESC,position DESC,id DESC LIMIT 200")
            .fetch_all(&mut self.conn).await.map_err(err)?;
        Ok(view)
    }
    pub async fn mutate_and_view(&mut self, action: Action, query: Query) -> Result<BookView> {
        validate_query(&query)?;
        let saved_date = match &action {
            Action::SaveEntry { entry, .. } => Some(entry.date.clone()),
            _ => None,
        };
        let id = self.mutate(action).await?;
        let mut view = self
            .view(query)
            .await
            .map_err(|e| format!("NEXORA_WRITE_COMMITTED:{e}"))?;
        if let Some(date) = saved_date {
            let balance_for = |rows: &[EntryView]| {
                rows.iter()
                    .find(|row| row.entry.id == id)
                    .map(|row| row.balance_cents.clone())
            };
            view.saved_balance_cents = balance_for(&view.entries);
            if view.saved_balance_cents.is_none() {
                if let Ok(day) = self
                    .view(Query {
                        from: date.clone(),
                        to: date,
                        ..Default::default()
                    })
                    .await
                {
                    view.saved_balance_cents = balance_for(&day.entries);
                }
            }
        }
        view.saved_id = Some(id);
        Ok(view)
    }
    async fn audit(
        &mut self,
        entry_id: Option<&str>,
        action: &str,
        before: Option<String>,
        after: Option<String>,
    ) -> Result<()> {
        sqlx::query("INSERT INTO audit_events(entry_id,occurred_at,action,before_json,after_json) VALUES(?,?,?,?,?)").bind(entry_id).bind(now()).bind(action).bind(before).bind(after).execute(&mut self.conn).await.map_err(err)?;
        Ok(())
    }
    pub async fn history(&mut self, id: Option<String>) -> Result<Vec<Audit>> {
        self.history_page(id, None).await
    }
    pub async fn history_page(
        &mut self,
        id: Option<String>,
        before: Option<i64>,
    ) -> Result<Vec<Audit>> {
        let rows = sqlx::query("SELECT * FROM audit_events WHERE (?1 IS NULL OR entry_id=?1) AND (?2 IS NULL OR id<?2) ORDER BY id DESC LIMIT 100")
            .bind(&id).bind(before).fetch_all(&mut self.conn).await.map_err(err)?;
        Ok(rows
            .iter()
            .map(|r| Audit {
                id: r.get("id"),
                entry_id: r.get("entry_id"),
                occurred_at: r.get("occurred_at"),
                action: r.get("action"),
                before_json: r.get("before_json"),
                after_json: r.get("after_json"),
            })
            .collect())
    }
    async fn auto_backup(&mut self) -> Result<()> {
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
    fn persist_backup_status(&self) {
        let _ = write_status(
            &self.data_dir.join("backup-status.json"),
            &BackupStatus {
                last_backup: self.last_backup.clone(),
                auto_day: self.auto_day.clone(),
                backup_error: self.backup_error.clone(),
            },
        );
    }
    fn clear_backup_error(&mut self) {
        self.backup_error = None;
        self.persist_backup_status();
    }
    pub async fn mutate(&mut self, action: Action) -> Result<String> {
        // Changing backup destination must remain possible when the old disk is unavailable.
        if let Action::SaveSettings { settings } = &action {
            validate_settings(settings)?;
            if let Some(old) = self.settings().await? {
                // Only accounting-relevant changes need a fresh snapshot. Preferences
                // such as check_updates must remain editable when the backup disk is offline.
                if old.business != settings.business
                    || old.opening_date != settings.opening_date
                    || old.opening_cents != settings.opening_cents
                    || old.backup_dir != settings.backup_dir
                    || old.retention != settings.retention
                {
                    tokio::fs::create_dir_all(&settings.backup_dir)
                        .await
                        .map_err(err)?;
                    // Check the proposed destination before committing its configuration.
                    let probe =
                        tempfile::NamedTempFile::new_in(&settings.backup_dir).map_err(err)?;
                    drop(probe);
                    self.recovery_backup().await?;
                }
            }
        } else if !matches!(&action, Action::SaveReportPreferences { .. }) {
            self.auto_backup().await?;
        }
        let mut transaction = StoreTransaction::begin(self).await?;
        let id = transaction.apply(action).await?;
        if let Some(settings) = transaction.settings().await? {
            // Only the amounts are needed here, not notes and allocation payloads.
            let rows = sqlx::query(
                "SELECT cents,kind FROM journal_entries WHERE voided=0 ORDER BY date,position,id",
            )
            .fetch_all(&mut transaction.conn)
            .await
            .map_err(err)?;
            let mut balance = amount(&settings.opening_cents, true)?;
            for row in rows {
                let kind: Kind = serde_json::from_value(serde_json::Value::String(row.get("kind")))
                    .map_err(err)?;
                balance = balance
                    .checked_add(row.get::<i64, _>("cents") * kind.sign())
                    .ok_or("saldo: Se ha superado el límite de cálculo del libro.")?;
            }
        }
        transaction.commit().await?;
        Ok(id)
    }
    async fn apply(&mut self, action: Action) -> Result<String> {
        match action {
            Action::SaveReportPreferences { preferences } => {
                self.settings()
                    .await?
                    .ok_or("Primero configura el libro.")?;
                if ![
                    "detailed", "daily", "monthly", "boxes", "outgoing", "income", "custom",
                ]
                .contains(&preferences.kind.as_str())
                    || !["A4", "A3"].contains(&preferences.paper.as_str())
                {
                    return Err("Preferencias de informe inválidas.".into());
                }
                let old = self.report_preferences().await?;
                if old.as_ref() == Some(&preferences) {
                    return Ok("report_preferences".into());
                }
                let before = old
                    .map(|p| serde_json::to_string(&p))
                    .transpose()
                    .map_err(err)?;
                let value = serde_json::to_string(&preferences).map_err(err)?;
                sqlx::query("INSERT INTO report_profiles(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value").bind(&value).execute(&mut self.conn).await.map_err(err)?;
                self.audit(None, "preferencias de informe", before, Some(value))
                    .await?;
                Ok("report_preferences".into())
            }
            Action::Initialize {
                mut settings,
                boxes,
                confirm_zero,
            } => {
                if self.settings().await?.is_some() {
                    return Err("El libro ya está configurado.".into());
                }
                settings.business = settings.business.trim().into();
                validate_settings(&settings)?;
                if amount(&settings.opening_cents, true)? == 0 && !confirm_zero {
                    return Err("apertura: Confirma que empiezas con cero euros.".into());
                }
                if boxes.len() != 5 {
                    return Err("Confirma las cinco cajas iniciales.".into());
                }
                validate_boxes(&boxes)?;
                tokio::fs::create_dir_all(&settings.backup_dir)
                    .await
                    .map_err(err)?;
                for b in boxes {
                    sqlx::query("INSERT INTO cash_boxes(id,name,active) VALUES(?,?,?)")
                        .bind(b.id)
                        .bind(b.name.trim())
                        .bind(b.active)
                        .execute(&mut self.conn)
                        .await
                        .map_err(err)?;
                }
                let json = serde_json::to_string(&settings).map_err(err)?;
                sqlx::query("INSERT INTO settings(id,value) VALUES(1,?)")
                    .bind(&json)
                    .execute(&mut self.conn)
                    .await
                    .map_err(err)?;
                self.audit(None, "apertura", None, Some(json)).await?;
                Ok("settings".into())
            }
            Action::SaveSettings { mut settings } => {
                let old = self
                    .settings()
                    .await?
                    .ok_or("Primero configura el libro.")?;
                settings.business = settings.business.trim().into();
                validate_settings(&settings)?;
                let too_early: bool =
                    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM journal_entries WHERE date<?)")
                        .bind(&settings.opening_date)
                        .fetch_one(&mut self.conn)
                        .await
                        .map_err(err)?;
                if too_early {
                    return Err(
                        "fecha: La apertura no puede ser posterior a movimientos existentes."
                            .into(),
                    );
                }
                // Snapshot current database before modifying any accounting settings.
                // A consistent backup was created before BEGIN IMMEDIATE.
                let json = serde_json::to_string(&settings).map_err(err)?;
                sqlx::query("UPDATE settings SET value=? WHERE id=1")
                    .bind(&json)
                    .execute(&mut self.conn)
                    .await
                    .map_err(err)?;
                self.audit(
                    None,
                    "ajustes",
                    Some(serde_json::to_string(&old).map_err(err)?),
                    Some(json),
                )
                .await?;
                if old.backup_dir != settings.backup_dir {
                    self.auto_day = None;
                    self.clear_backup_error();
                }
                Ok("settings".into())
            }
            Action::SaveBox { mut cash_box } => {
                self.settings()
                    .await?
                    .ok_or("Primero configura el libro.")?;
                cash_box.name = cash_box.name.trim().into();
                let boxes = self.boxes().await?;
                let old = boxes.iter().find(|b| b.id == cash_box.id);
                if old.is_none() {
                    cash_box.id = Uuid::new_v4().to_string();
                }
                let mut next: Vec<_> = boxes
                    .iter()
                    .filter(|b| b.id != cash_box.id)
                    .cloned()
                    .collect();
                next.push(cash_box.clone());
                validate_boxes(&next)?;
                sqlx::query("INSERT INTO cash_boxes(id,name,active) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,active=excluded.active").bind(&cash_box.id).bind(&cash_box.name).bind(cash_box.active).execute(&mut self.conn).await.map_err(err)?;
                self.audit(
                    None,
                    "caja",
                    old.map(serde_json::to_string).transpose().map_err(err)?,
                    Some(serde_json::to_string(&cash_box).map_err(err)?),
                )
                .await?;
                Ok(cash_box.id)
            }
            Action::SaveEntry {
                mut entry,
                before_id,
                after_id,
            } => {
                let settings = self
                    .settings()
                    .await?
                    .ok_or("Primero configura el libro.")?;
                let entries = self.read_entries(None, None, Some(&entry.id)).await?;
                let old = entries.iter().find(|e| e.id == entry.id);
                if !entry.id.is_empty() && old.is_none() {
                    return Err("No se encuentra el movimiento original.".into());
                }
                if old.is_some_and(|e| e.version != entry.version) {
                    return Err(
                        "NEXORA_CONFLICT:El movimiento ha cambiado. Vuelve a abrirlo antes de guardar.".into(),
                    );
                }
                if old.is_some_and(|e| e.voided) {
                    return Err("Recupera el movimiento anulado antes de editarlo.".into());
                }
                entry.concept = entry.concept.trim().into();
                entry.category = entry.category.trim().into();
                validate_entry(&entry, &settings, &self.boxes().await?, old)?;
                entry.id = old
                    .map(|e| e.id.clone())
                    .unwrap_or_else(|| Uuid::new_v4().to_string());
                entry.version = old.map(|e| e.version + 1).unwrap_or(1);
                entry.created_at = old.map(|e| e.created_at.clone()).unwrap_or_else(now);
                entry.updated_at = now();
                entry.voided = false;
                entry.position = if let Some(e) = old.filter(|e| e.date == entry.date) {
                    e.position
                } else {
                    sqlx::query_scalar::<_, i64>(
                        "SELECT COALESCE(MAX(position),0)+1 FROM journal_entries WHERE date=?",
                    )
                    .bind(&entry.date)
                    .fetch_one(&mut self.conn)
                    .await
                    .map_err(err)?
                };
                sqlx::query("INSERT INTO journal_entries(id,date,position,kind,concept,cents,category,notes,allocated,voided,version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET date=excluded.date,position=excluded.position,kind=excluded.kind,concept=excluded.concept,cents=excluded.cents,category=excluded.category,notes=excluded.notes,allocated=excluded.allocated,version=excluded.version,updated_at=excluded.updated_at")
                    .bind(&entry.id).bind(&entry.date).bind(entry.position).bind(entry.kind.as_str()).bind(&entry.concept).bind(amount(&entry.cents,false)?).bind(&entry.category).bind(&entry.notes).bind(entry.allocated).bind(false).bind(entry.version).bind(&entry.created_at).bind(&entry.updated_at).execute(&mut self.conn).await.map_err(err)?;
                sqlx::query("DELETE FROM entry_box_members WHERE entry_id=?")
                    .bind(&entry.id)
                    .execute(&mut self.conn)
                    .await
                    .map_err(err)?;
                for b in &entry.boxes {
                    sqlx::query("INSERT INTO entry_box_members(entry_id,box_id) VALUES(?,?)")
                        .bind(&entry.id)
                        .bind(b)
                        .execute(&mut self.conn)
                        .await
                        .map_err(err)?;
                }
                for a in &entry.allocations {
                    sqlx::query(
                        "INSERT INTO entry_allocations(entry_id,box_id,cents) VALUES(?,?,?)",
                    )
                    .bind(&entry.id)
                    .bind(&a.box_id)
                    .bind(amount(&a.cents, false)?)
                    .execute(&mut self.conn)
                    .await
                    .map_err(err)?;
                }
                if before_id.is_some() || after_id.is_some() {
                    self.reorder(&entry.id, &entry.date, before_id, after_id)
                        .await?;
                }
                let saved = self
                    .read_entries(None, None, Some(&entry.id))
                    .await?
                    .into_iter()
                    .find(|e| e.id == entry.id)
                    .ok_or("No se encuentra el movimiento guardado.")?;
                self.audit(
                    Some(&entry.id),
                    if old.is_some() {
                        "edición"
                    } else {
                        "creación"
                    },
                    old.map(serde_json::to_string).transpose().map_err(err)?,
                    Some(serde_json::to_string(&saved).map_err(err)?),
                )
                .await?;
                Ok(entry.id)
            }
            Action::VoidEntry {
                id,
                version,
                voided,
            } => {
                let entries = self.read_entries(None, None, Some(&id)).await?;
                let old = entries
                    .iter()
                    .find(|e| e.id == id)
                    .ok_or("No se encuentra el movimiento.")?;
                if old.version != version {
                    return Err(
                        "NEXORA_CONFLICT:El movimiento ha cambiado. Actualiza el libro.".into(),
                    );
                }
                if old.voided == voided {
                    return Err("El movimiento ya tiene ese estado.".into());
                }
                sqlx::query(
                    "UPDATE journal_entries SET voided=?,version=version+1,updated_at=? WHERE id=?",
                )
                .bind(voided)
                .bind(now())
                .bind(&id)
                .execute(&mut self.conn)
                .await
                .map_err(err)?;
                let mut updated = old.clone();
                updated.voided = voided;
                updated.version += 1;
                updated.updated_at = now();
                self.audit(
                    Some(&id),
                    if voided {
                        "anulación"
                    } else {
                        "recuperación"
                    },
                    Some(serde_json::to_string(old).map_err(err)?),
                    Some(serde_json::to_string(&updated).map_err(err)?),
                )
                .await?;
                Ok(id)
            }
            Action::MoveEntry {
                id,
                version,
                before_id,
                after_id,
            } => {
                let entries = self.read_entries(None, None, Some(&id)).await?;
                let old = entries
                    .iter()
                    .find(|e| e.id == id)
                    .ok_or("No se encuentra el movimiento.")?;
                if old.version != version || old.voided {
                    return Err(
                        "NEXORA_CONFLICT:El movimiento ha cambiado o está anulado. Actualiza el libro.".into(),
                    );
                }
                self.reorder(&id, &old.date, before_id, after_id).await?;
                Ok(id)
            }
        }
    }
    async fn reorder(
        &mut self,
        id: &str,
        date: &str,
        before_id: Option<String>,
        after_id: Option<String>,
    ) -> Result<()> {
        if before_id.is_some() && after_id.is_some() {
            return Err("Elige una sola posición de destino.".into());
        }
        let all = self.read_entries(Some(date), Some(date), None).await?;
        let entry = all
            .iter()
            .find(|e| e.id == id)
            .ok_or("No existe el movimiento.")?;
        let mut day: Vec<_> = all
            .iter()
            .filter(|e| e.date == date && e.id != id)
            .cloned()
            .collect();
        let at = if let Some(target) = before_id {
            day.iter()
                .position(|e| e.id == target)
                .ok_or("La posición de destino no pertenece al día.")?
        } else if let Some(target) = after_id {
            day.iter()
                .position(|e| e.id == target)
                .ok_or("La posición de destino no pertenece al día.")?
                + 1
        } else {
            day.len()
        };
        day.insert(at, entry.clone());
        for (index, e) in day.iter().enumerate() {
            let pos = index as i64 + 1;
            if pos != e.position {
                // Una fila anulada solo puede recuperarse; reordenar no debe invalidar
                // la versión que conserva la acción de deshacer.
                let delta = if e.voided { 0 } else { 1 };
                sqlx::query("UPDATE journal_entries SET position=?,version=version+?,updated_at=? WHERE id=?").bind(pos).bind(delta).bind(now()).bind(&e.id).execute(&mut self.conn).await.map_err(err)?;
                let mut updated = e.clone();
                updated.position = pos;
                updated.version += delta;
                updated.updated_at = now();
                self.audit(
                    Some(&e.id),
                    "orden",
                    Some(serde_json::to_string(e).map_err(err)?),
                    Some(serde_json::to_string(&updated).map_err(err)?),
                )
                .await?;
            }
        }
        Ok(())
    }
    pub async fn backup(&mut self, destination: PathBuf, automatic: bool) -> Result<BackupInfo> {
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
        sqlx::query("VACUUM main INTO ?")
            .bind(path.to_string_lossy().as_ref())
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        let info = Self::inspect(&path).await?;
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
        Ok(info)
    }
    pub async fn report(
        &mut self,
        q: Query,
        ids: Option<Vec<String>>,
        report_kind: &str,
    ) -> Result<BookView> {
        let selection: Option<std::collections::HashSet<_>> =
            ids.map(|ids| ids.into_iter().collect());
        let include_voided = q.include_voided || selection.is_some();
        let base = self
            .view(if selection.is_some() {
                Query {
                    include_voided,
                    ..Default::default()
                }
            } else {
                q.clone()
            })
            .await?;
        let settings = base.settings.clone();
        let boxes = base.boxes.clone();
        let mut selected: Vec<_> = base
            .entries
            .iter()
            .filter(|e| {
                selection
                    .as_ref()
                    .is_none_or(|ids| ids.contains(&e.entry.id))
            })
            .map(|e| e.entry.clone())
            .collect();
        selected.retain(|e| match report_kind {
            "outgoing" => matches!(e.kind, Kind::Expense | Kind::OtherOutgoing),
            "income" => matches!(e.kind, Kind::Collection | Kind::OtherIncome),
            "boxes" => e.kind == Kind::Collection,
            _ => true,
        });
        let mut result = build_view(
            settings,
            boxes,
            selected,
            if selection.is_some() {
                Query {
                    include_voided,
                    ..Query::default()
                }
            } else {
                Query {
                    show_empty: false,
                    ..q.clone()
                }
            },
            self.last_backup.clone(),
            self.backup_error.clone(),
        )?;
        let original_balances: std::collections::HashMap<_, _> = base
            .entries
            .iter()
            .map(|row| (row.entry.id.as_str(), &row.balance_cents))
            .collect();
        for row in &mut result.entries {
            if let Some(real) = original_balances.get(row.entry.id.as_str()) {
                row.balance_cents = (*real).clone();
            }
        }
        let mut result_days: std::collections::HashMap<_, _> = std::mem::take(&mut result.days)
            .into_iter()
            .map(|day| (day.date.clone(), day))
            .collect();
        for real in base.days {
            if let Some(mut day) = result_days.remove(&real.date) {
                day.opening_cents = real.opening_cents;
                day.closing_cents = real.closing_cents;
                result.days.push(day);
            } else if selection.is_none() && q.show_empty {
                result.days.push(Day {
                    count: 0,
                    income_cents: "0".into(),
                    outgoing_cents: "0".into(),
                    adjustment_cents: "0".into(),
                    ..real
                });
            }
        }
        if selection.is_none() {
            result.totals.opening_cents = base.totals.opening_cents;
            result.totals.closing_cents = base.totals.closing_cents;
        }
        let mut monthly = std::collections::BTreeMap::<String, (i64, i64, i64)>::new();
        for day in &result.days {
            let values = monthly.entry(day.date[..7].into()).or_default();
            values.0 += day.income_cents.parse::<i64>().map_err(err)?;
            values.1 += day.outgoing_cents.parse::<i64>().map_err(err)?;
            values.2 += day.adjustment_cents.parse::<i64>().map_err(err)?;
        }
        result.months = monthly
            .into_iter()
            .map(|(month, (i, o, a))| MonthTotal {
                month,
                income_cents: i.to_string(),
                outgoing_cents: o.to_string(),
                adjustment_cents: a.to_string(),
            })
            .collect();
        result.query = q;
        Ok(result)
    }
    pub async fn report_preferences(&mut self) -> Result<Option<ReportPreferences>> {
        let value: Option<String> =
            sqlx::query_scalar("SELECT value FROM report_profiles WHERE id=1")
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?;
        value
            .map(|v| serde_json::from_str(&v).map_err(err))
            .transpose()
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
        use sqlx::migrate::Migrate;
        let mut conn = Self::open_backup(path).await?;
        let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&mut conn)
            .await
            .map_err(err)?;
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut conn)
            .await
            .map_err(err)?;
        if integrity != "ok" || version != 1 {
            return Err("La copia está dañada o pertenece a una versión incompatible.".into());
        }
        let applied = conn
            .list_applied_migrations()
            .await
            .map_err(|_| "La copia carece del historial de migraciones de Nexora.")?;
        let migrator = sqlx::migrate!("./migrations");
        if conn.dirty_version().await.map_err(err)?.is_some()
            || applied.len() != migrator.iter().count()
            || migrator.iter().any(|migration| {
                !applied.iter().any(|applied| {
                    applied.version == migration.version && applied.checksum == migration.checksum
                })
            })
        {
            return Err("La copia tiene un esquema de Nexora incompatible.".into());
        }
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
            auto_day: None,
        };
        let entries = probe.entries().await?;
        let boxes = probe.boxes().await?;
        validate_boxes(&boxes)?;
        probe.report_preferences().await?;
        for e in &entries {
            validate_entry(e, &settings, &boxes, Some(e))?;
        }
        validate_total(&settings, &entries)?;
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
        sqlx::query("ATTACH DATABASE ? AS recovery")
            .bind(path.to_string_lossy().as_ref())
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        let result: Result<()> = async {
            let mut transaction = StoreTransaction::begin(self).await?;
            for table in ["entry_allocations","entry_box_members","journal_entries","cash_boxes","settings","audit_events","report_profiles"] {
                sqlx::query(&format!("DELETE FROM main.{table}")).execute(&mut transaction.conn).await.map_err(err)?;
            }
            for table in ["settings","cash_boxes","journal_entries","entry_box_members","entry_allocations","audit_events","report_profiles"] {
                sqlx::query(&format!("INSERT INTO main.{table} SELECT * FROM recovery.{table}")).execute(&mut transaction.conn).await.map_err(err)?;
            }
            transaction.set_restored_backup_dir(local_backup_dir).await?;
            transaction.audit(None,"restauración",None,Some(serde_json::json!({"source":Path::new(&candidate.info.path).file_name().unwrap_or_default().to_string_lossy()}).to_string())).await?;
            transaction.commit().await
        }.await;
        let detach = sqlx::query("DETACH DATABASE recovery")
            .execute(&mut self.conn)
            .await
            .map_err(err);
        result?;
        self.auto_day = None;
        self.clear_backup_error();
        if detach.is_err() {
            // The restoration is already committed. Release any cached recovery statements and retry cleanup.
            let _ = self.conn.clear_cached_statements().await;
            let _ = sqlx::query("DETACH DATABASE recovery")
                .execute(&mut self.conn)
                .await;
        }
        Ok(())
    }
}

#[cfg(test)]
mod transaction_tests {
    use super::*;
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
    #[tokio::test]
    async fn dropped_transaction_rolls_back_before_the_connection_is_reused() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path().to_owned()).await.unwrap();
        {
            let mut transaction = StoreTransaction::begin(&mut store).await.unwrap();
            sqlx::query("INSERT INTO cash_boxes(id,name,active) VALUES('temporary','Temporary',1)")
                .execute(&mut transaction.conn)
                .await
                .unwrap();
        }
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cash_boxes")
            .fetch_one(&mut store.conn)
            .await
            .unwrap();
        assert_eq!(count, 0);
        let transaction = StoreTransaction::begin(&mut store).await.unwrap();
        transaction.commit().await.unwrap();
    }
}

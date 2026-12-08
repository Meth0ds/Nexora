mod backups;
mod cash_counts;
mod durability;
mod history;
mod movement_templates;
mod protection;
use crate::security::{self, Generation, Key};
pub(crate) use protection::Protection;
mod writes;

use backups::BackupStatus;
pub use backups::{BackupInfo, BackupTimings, PreparedRestore, RestorePreview};
pub use cash_counts::{CashCountDraft, CashCountPage, CashCountSnapshot, CashDenomination};
pub use durability::{BackupHealth, RecentBackup};
pub use movement_templates::{MovementTemplate, MovementTemplateDraft};

use crate::domain::*;
use chrono::Utc;
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use sqlx::{AssertSqlSafe, Row, SqlSafeStr, SqliteConnection};
use sqlx_core::transaction::TransactionManager;
use std::path::PathBuf;
use uuid::Uuid;

const BOOK_FILES: [&str; 3] = ["nexora.sqlite", "nexora.sqlite-wal", "nexora.sqlite-shm"];
fn err(e: impl std::fmt::Display) -> String {
    format!("No se ha guardado la operación: {e}")
}
fn invalid_book_data(error: impl std::fmt::Display) -> String {
    format!("NEXORA_INVALID_DATA:{error}")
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
    CompleteAllocation {
        id: String,
        version: i64,
        allocations: Vec<Allocation>,
    },
    RecordCashCount {
        draft: CashCountDraft,
    },
    SaveMovementTemplate {
        id: Option<Uuid>,
        version: Option<i64>,
        draft: MovementTemplateDraft,
    },
    DeleteMovementTemplate {
        id: Uuid,
        version: i64,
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
    RecoverHistory {
        request: HistoryRecoveryRequest,
    },
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReportKind {
    Detailed,
    Daily,
    Monthly,
    Boxes,
    Outgoing,
    Income,
    Custom,
}

impl std::str::FromStr for ReportKind {
    type Err = String;
    fn from_str(value: &str) -> Result<Self> {
        use serde::de::value::{Error, StrDeserializer};
        Self::deserialize(StrDeserializer::<Error>::new(value))
            .map_err(|_| "Tipo de informe desconocido.".into())
    }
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
#[derive(Debug, Serialize)]
pub struct BookOpenTimings {
    pub sqlite_us: u128,
    pub migrations_us: u128,
    pub validation_us: u128,
}

pub struct Store {
    pub conn: SqliteConnection,
    protection: Option<Protection>,
    book_path: PathBuf,
    pub data_dir: PathBuf,
    pub last_backup: Option<String>,
    pub backup_error: Option<String>,
    backup_status_warning: Option<String>,
    auto_day: Option<String>,
    durability: Option<durability::Durability>,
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
            Some("BEGIN IMMEDIATE".into_sql_str()),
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
    pub async fn open(data_dir: PathBuf) -> Result<Self> {
        Self::open_measured(data_dir).await.map(|(store, _)| store)
    }

    pub async fn open_measured(data_dir: PathBuf) -> Result<(Self, BookOpenTimings)> {
        let generation = Generation::load(&data_dir)?;
        if generation.as_ref().is_some_and(|g| g.envelope.is_some()) {
            return Err(security::LOCKED.into());
        }
        Self::open_generation(data_dir, generation.as_ref(), None).await
    }

    pub(crate) async fn open_generation(
        data_dir: PathBuf,
        generation: Option<&Generation>,
        key: Option<Key>,
    ) -> Result<(Self, BookOpenTimings)> {
        let start = std::time::Instant::now();
        std::fs::create_dir_all(&data_dir).map_err(err)?;
        let (book_path, protection) = if let Some(generation) = generation {
            let protection = match (&generation.envelope, key) {
                (Some(envelope), Some(key)) => Some(Protection::new(envelope.clone(), key)),
                (Some(_), None) => return Err(security::LOCKED.into()),
                (None, Some(_)) => return Err(security::DAMAGED.into()),
                (None, None) => None,
            };
            let path = generation.path(&data_dir);
            if !path.try_exists().map_err(security::io_error)? {
                return Err(security::DAMAGED.into());
            }
            (path, protection)
        } else {
            Self::resume_startup_recovery(&data_dir)?;
            let path = data_dir.join(BOOK_FILES[0]);
            let missing_or_empty = match std::fs::metadata(&path) {
                Ok(metadata) => metadata.len() == 0,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
                Err(error) => return Err(security::io_error(error)),
            };
            if missing_or_empty && Self::has_backup_recovery_evidence(&data_dir) {
                return Err("NEXORA_INVALID_DATA:Falta el archivo del libro o está vacío. Elige una copia reciente para recuperarlo.".into());
            }
            (path, None)
        };
        let mut conn = protection::open_connection(
            &book_path,
            protection.as_ref().map(|p| &p.key),
            generation.is_none(),
            false,
            true,
        )
        .await?;
        let sqlite_us = start.elapsed().as_micros();
        let migrations_started = std::time::Instant::now();
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut conn)
            .await
            .map_err(err)?;
        let migrator = sqlx::migrate!("./migrations");
        let latest = migrator
            .iter()
            .rev()
            .find(|migration| !migration.migration_type.is_down_migration())
            .map_or(0, |migration| migration.version);
        if version > latest {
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
                let target = recovery.join(format!(
                    "nexora-previa-migracion-{}.{}",
                    Uuid::new_v4(),
                    if protection.is_some() {
                        "nexora"
                    } else {
                        "sqlite"
                    },
                ));
                protection::snapshot_to(&mut conn, &target, protection.as_ref()).await?;
            }
        }
        migrator
            .run_direct(None, &mut conn, false)
            .await
            .map_err(|e| {
                format!("No se ha podido migrar el libro. Se ha detenido la apertura: {e}")
            })?;
        let migrations_us = migrations_started.elapsed().as_micros();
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
            book_path,
            protection,
            data_dir,
            last_backup: previous.last_backup,
            auto_day: previous.auto_day,
            backup_error: previous.backup_error,
            backup_status_warning: None,
            durability: None,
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
        let validation_started = std::time::Instant::now();
        store.validate_book().await?;
        let validation_us = validation_started.elapsed().as_micros();
        Ok((
            store,
            BookOpenTimings {
                sqlite_us,
                migrations_us,
                validation_us,
            },
        ))
    }
    pub async fn validate_book(&mut self) -> Result<()> {
        if let Some(settings) = self.settings().await? {
            validate_settings(&settings).map_err(invalid_book_data)?;
            let boxes = self.boxes().await?;
            validate_boxes(&boxes).map_err(invalid_book_data)?;
            let entries = self.entries().await?;
            validate_book_entries(&settings, &boxes, &entries).map_err(invalid_book_data)?;
        } else {
            let has_history: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM journal_entries)
                    OR EXISTS(SELECT 1 FROM cash_boxes)
                    OR EXISTS(SELECT 1 FROM audit_events)
                    OR EXISTS(SELECT 1 FROM backup_revision)",
            )
            .fetch_one(&mut self.conn)
            .await
            .map_err(err)?;
            if has_history {
                return Err("NEXORA_INVALID_DATA:El libro contiene datos, pero faltan sus ajustes. Recupera una copia válida.".into());
            }
        }
        Ok(())
    }
    pub async fn settings(&mut self) -> Result<Option<Settings>> {
        let value: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE id=1")
            .fetch_optional(&mut self.conn)
            .await
            .map_err(err)?;
        value
            .map(|s| serde_json::from_str(&s).map_err(invalid_book_data))
            .transpose()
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
        self.read_entries_matching(predicate, from, to, id).await
    }

    async fn read_entries_matching(
        &mut self,
        predicate: &'static str,
        from: Option<&str>,
        to: Option<&str>,
        parameter: Option<&str>,
    ) -> Result<Vec<Entry>> {
        let (from, to) = (from.unwrap_or(""), to.unwrap_or("9999-12-31"));
        let rows = sqlx::query(AssertSqlSafe(format!(
            "SELECT e.* FROM journal_entries e WHERE {predicate} ORDER BY e.date,e.position,e.id"
        )))
        .bind(from)
        .bind(to)
        .bind(parameter)
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?;
        let members = sqlx::query(AssertSqlSafe(format!(
            "SELECT m.entry_id,m.box_id FROM entry_box_members m \
             JOIN cash_boxes b ON b.id=m.box_id JOIN journal_entries e ON e.id=m.entry_id \
             WHERE {predicate} ORDER BY (b.id GLOB '*[^0-9]*'), CAST(b.id AS INTEGER), b.rowid"
        )))
        .bind(from)
        .bind(to)
        .bind(parameter)
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?;
        let allocations = sqlx::query(AssertSqlSafe(format!(
            "SELECT a.entry_id,a.box_id,a.cents FROM entry_allocations a \
             JOIN cash_boxes b ON b.id=a.box_id JOIN journal_entries e ON e.id=a.entry_id \
             WHERE {predicate} ORDER BY (b.id GLOB '*[^0-9]*'), CAST(b.id AS INTEGER), b.rowid"
        )))
        .bind(from)
        .bind(to)
        .bind(parameter)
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
        view.backup_status_warning = self.backup_status_warning.clone();
        view.backup_health = self.backup_health();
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
        self.write_audit(entry_id, action, before, after, None, None)
            .await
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
        Ok(rows.iter().map(Audit::from_row).collect())
    }
    pub async fn report(
        &mut self,
        q: Query,
        ids: Option<Vec<String>>,
        report_kind: &str,
    ) -> Result<BookView> {
        self.report_with_kind(q, ids, report_kind.parse()?).await
    }

    pub async fn report_with_kind(
        &mut self,
        q: Query,
        ids: Option<Vec<String>>,
        report_kind: ReportKind,
    ) -> Result<BookView> {
        if let Some(ids) = ids {
            return self.report_selection(q, ids, report_kind).await;
        }
        let mut base = self.view(q.clone()).await?;
        let mut original_balances = std::collections::HashMap::new();
        let entries = std::mem::take(&mut base.entries)
            .into_iter()
            .filter(|row| Self::matches_report_kind(&row.entry, report_kind))
            .map(|row| {
                original_balances.insert(row.entry.id.clone(), row.balance_cents);
                row.entry
            })
            .collect();
        let mut result = build_view(
            base.settings,
            base.boxes,
            entries,
            Query {
                show_empty: false,
                ..q.clone()
            },
            self.last_backup.clone(),
            self.backup_error.clone(),
        )?;
        for row in &mut result.entries {
            if let Some(real) = original_balances.remove(&row.entry.id) {
                row.balance_cents = real;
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
            } else if q.show_empty {
                result.days.push(Day {
                    count: 0,
                    income_cents: "0".into(),
                    outgoing_cents: "0".into(),
                    adjustment_cents: "0".into(),
                    ..real
                });
            }
        }
        result.totals.opening_cents = base.totals.opening_cents;
        result.totals.closing_cents = base.totals.closing_cents;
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
    fn matches_report_kind(entry: &Entry, report_kind: ReportKind) -> bool {
        match report_kind {
            ReportKind::Outgoing => matches!(entry.kind, Kind::Expense | Kind::OtherOutgoing),
            ReportKind::Income => matches!(entry.kind, Kind::Collection | Kind::OtherIncome),
            ReportKind::Boxes => entry.kind == Kind::Collection,
            ReportKind::Detailed | ReportKind::Daily | ReportKind::Monthly | ReportKind::Custom => {
                true
            }
        }
    }

    async fn report_selection(
        &mut self,
        query: Query,
        ids: Vec<String>,
        report_kind: ReportKind,
    ) -> Result<BookView> {
        let ids = serde_json::to_string(&ids).map_err(err)?;
        let mut entries = self
            .read_entries_matching(
                "e.id IN (SELECT value FROM json_each(?3)) AND e.date>=?1 AND e.date<=?2",
                None,
                None,
                Some(&ids),
            )
            .await?;
        entries.retain(|entry| Self::matches_report_kind(entry, report_kind));
        let settings = self.settings().await?;
        let mut balance = settings
            .as_ref()
            .map(|s| amount(&s.opening_cents, true))
            .transpose()?
            .unwrap_or(0);
        let mut report = build_view(
            settings,
            self.boxes().await?,
            entries,
            Query {
                include_voided: true,
                ..Default::default()
            },
            self.last_backup.clone(),
            self.backup_error.clone(),
        )?;
        report.query = query;
        let Some(last_date) = report.days.first().map(|day| day.date.clone()) else {
            return Ok(report);
        };
        let selected_rows: std::collections::HashMap<_, _> = report
            .entries
            .iter()
            .enumerate()
            .map(|(index, row)| (row.entry.id.clone(), index))
            .collect();
        let selected_days: std::collections::HashMap<_, _> = report
            .days
            .iter()
            .enumerate()
            .map(|(index, day)| (day.date.clone(), index))
            .collect();
        // Only selected rows are hydrated. Replay narrow deltas to obtain the
        // real balances, including unselected entries on the same day.
        let mut history = sqlx::query_as::<_, (String, String, i64)>(
            "SELECT id,date,CASE
                WHEN voided<>0 THEN 0
                WHEN kind IN ('expense','other_outgoing','adjustment_negative') THEN -cents
                ELSE cents END
             FROM journal_entries WHERE date<=? ORDER BY date,position,id",
        )
        .bind(last_date)
        .fetch(&mut self.conn);
        let mut day = String::new();
        let mut selected_day: Option<usize> = None;
        while let Some((id, date, delta)) = history.try_next().await.map_err(err)? {
            if day != date {
                selected_day = selected_days.get(&date).copied();
                if let Some(index) = selected_day {
                    report.days[index].opening_cents = balance.to_string();
                }
                day = date;
            }
            balance = balance
                .checked_add(delta)
                .ok_or("saldo: Se ha superado el límite de cálculo del libro.")?;
            if let Some(index) = selected_day {
                report.days[index].closing_cents = balance.to_string();
            }
            if let Some(index) = selected_rows.get(&id) {
                report.entries[*index].balance_cents = balance.to_string();
            }
        }
        Ok(report)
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
}

#[cfg(test)]
mod transaction_tests {
    use super::*;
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

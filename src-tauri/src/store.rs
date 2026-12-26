mod backups;
mod cash_counts;
mod corrections;
use crate::error_code::ErrorCode;
pub use corrections::{Correction, CorrectionLink, CorrectionPreview};
mod categories;
pub use categories::{Category, CategoryRule, CategorySettings, DuplicateCandidate};
mod durability;
mod history;
mod voided;
pub use voided::VoidedPage;
mod ledger;
mod migrations;
mod movement_templates;
mod protection;
mod report_spool;
pub(crate) use protection::Protection;
mod alerts;
mod mutation;
mod open;
mod recycle;
mod review;
mod writes;
pub use recycle::RecycleList;
pub use review::ReviewItem;
mod operations;
mod oversight;
pub use operations::{DocumentNote, Scope};
mod reads;
mod report_collections;
mod reports;
pub use report_collections::{BudgetLimit, MonthlyBudget, NamedReports, ReportPreset};
mod transaction;
use transaction::StoreTransaction;

pub use backups::{BackupInfo, BackupTimings, PreparedRestore, RestorePreview};
pub use cash_counts::{CashCountDraft, CashCountPage, CashCountSnapshot, CashDenomination};
pub use durability::{BackupHealth, RecentBackup};
pub use ledger::{
    LedgerCursor, LedgerDaySelection, LedgerOpen, LedgerPage, LedgerSelection, LedgerTarget,
    PendingAllocationsPage, SelectionChange, SelectionPage,
};
pub use movement_templates::{MovementTemplate, MovementTemplateDraft};
pub use report_spool::PreparedReportPages;
mod day_protection;
mod workflows;
pub use day_protection::{DayCredentials, DayProtectionMode};
mod attachment_vault;
mod attachments;
mod comparison;
mod imports;
mod recurrence;
#[cfg(test)]
mod shared_attachment_tests;
#[cfg(test)]
mod upgrade_tests;
pub use attachments::AttachmentInfo;
pub use comparison::ComparisonPeriod;
pub use imports::{
    ImportBatch, ImportChoices, ImportColumns, ImportDateFormat, ImportEntry, ImportMapping,
    ImportPreview, ImportSource, ImportTable,
};
pub use recurrence::{OccurrenceAction, RecurrenceItem, RecurrenceSchedule};
pub use workflows::{CloseDay, DayBoxCount, DayReview, QueryPeriod, SavedQuery, SavedQueryResult};

use crate::domain::*;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;
use std::path::PathBuf;
use uuid::Uuid;

const BOOK_FILES: [&str; 3] = ["nexora.sqlite", "nexora.sqlite-wal", "nexora.sqlite-shm"];
const ENTRY_DATE_RANGE: &str = "e.date>=?1 AND e.date<=?2 AND ?3 IS NULL";
const ENTRY_IDS: &str = "e.id IN (SELECT value FROM json_each(?3)) AND e.date>=?1 AND e.date<=?2";
fn err(e: impl std::fmt::Display) -> String {
    format!("No se ha guardado la operación: {e}")
}
fn invalid_book_data(error: impl std::fmt::Display) -> String {
    ErrorCode::InvalidData.message(error)
}
fn now() -> String {
    Utc::now().to_rfc3339()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    CorrectMovement {
        operation: Uuid,
        draft: Correction,
        preview: CorrectionPreview,
        #[serde(default, skip_serializing)]
        credentials: DayCredentials,
    },
    CloseDay {
        operation: Uuid,
        draft: CloseDay,
        #[serde(default, skip_serializing)]
        credentials: DayCredentials,
    },
    ReopenDay {
        operation: Uuid,
        date: String,
        revision: i64,
        reason: String,
        #[serde(default, skip_serializing)]
        credentials: DayCredentials,
    },
    SaveQuery {
        operation: Uuid,
        item: SavedQuery,
    },
    DeleteQuery {
        operation: Uuid,
        id: Uuid,
        revision: i64,
    },
    SaveRecurrence {
        operation: Uuid,
        id: Uuid,
        template: Uuid,
        revision: i64,
        schedule: RecurrenceSchedule,
    },
    HandleOccurrence {
        operation: Uuid,
        id: Uuid,
        revision: i64,
        action: OccurrenceAction,
    },
    AddAttachment {
        operation: Uuid,
        entry: String,
        path: String,
    },
    SaveEntryWithAttachments {
        operation: Uuid,
        entry: Entry,
        before_id: Option<String>,
        after_id: Option<String>,
        attachments: Vec<String>,
    },
    RemoveAttachment {
        operation: Uuid,
        id: Uuid,
    },
    ImportMovements {
        operation: Uuid,
        label: String,
        request_hash: String,
        entries: Vec<ImportEntry>,
    },
    RecordDocument {
        operation: Uuid,
        id: Uuid,
        revision: String,
        note: DocumentNote,
    },
    ResolvePair {
        operation: Uuid,
        left: String,
        right: String,
        versions: [i64; 2],
        reason: String,
    },
    RecoverBatch {
        operation: Uuid,
        id: Uuid,
        reversed_at: String,
    },
    ReverseImport {
        operation: Uuid,
        id: Uuid,
    },
    SaveCategorySettings {
        operation: Uuid,
        settings: CategorySettings,
    },
    SaveMonthlyBudget {
        operation: Uuid,
        month: String,
        revision: i64,
        items: Vec<BudgetLimit>,
    },
    SaveNamedReports {
        operation: Uuid,
        revision: i64,
        items: Vec<ReportPreset>,
    },
    SaveReportPreferences {
        preferences: ReportPreferencesPatch,
    },
    Initialize {
        settings: Settings,
        boxes: Vec<CashBox>,
        confirm_zero: bool,
    },
    RecoverItem {
        operation: Uuid,
        token: Uuid,
    },
    RecycleDays {
        days: i64,
    },
    ResetPreferences {
        operation: Uuid,
        revision: i64,
    },
    UndoPreferences {
        operation: Uuid,
        reset: Uuid,
        revision: i64,
    },
    SaveAlerts {
        alerts: BookAlerts,
        reset: bool,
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
impl Action {
    fn workflow_id(&self) -> Option<Uuid> {
        match self {
            Self::ResetPreferences { operation, .. }
            | Self::UndoPreferences { operation, .. }
            | Self::SaveCategorySettings { operation, .. }
            | Self::SaveMonthlyBudget { operation, .. }
            | Self::SaveNamedReports { operation, .. }
            | Self::CorrectMovement { operation, .. }
            | Self::RecoverItem { operation, .. }
            | Self::CloseDay { operation, .. }
            | Self::ReopenDay { operation, .. }
            | Self::SaveQuery { operation, .. }
            | Self::DeleteQuery { operation, .. }
            | Self::SaveRecurrence { operation, .. }
            | Self::HandleOccurrence { operation, .. }
            | Self::AddAttachment { operation, .. }
            | Self::RemoveAttachment { operation, .. }
            | Self::SaveEntryWithAttachments { operation, .. }
            | Self::ImportMovements { operation, .. }
            | Self::RecordDocument { operation, .. }
            | Self::ResolvePair { operation, .. }
            | Self::RecoverBatch { operation, .. }
            | Self::ReverseImport { operation, .. } => Some(*operation),
            _ => None,
        }
    }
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

impl Default for ReportPreferences {
    fn default() -> Self {
        Self {
            kind: "detailed".into(),
            paper: "A4".into(),
            landscape: false,
            corporate: true,
            notes: false,
            breakdown: false,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReportPreferencesPatch {
    pub kind: Option<String>,
    pub paper: Option<String>,
    pub landscape: Option<bool>,
    pub corporate: Option<bool>,
    pub notes: Option<bool>,
    pub breakdown: Option<bool>,
}

impl ReportPreferencesPatch {
    fn merge(self, saved: ReportPreferences) -> ReportPreferences {
        ReportPreferences {
            kind: self.kind.unwrap_or(saved.kind),
            paper: self.paper.unwrap_or(saved.paper),
            landscape: self.landscape.unwrap_or(saved.landscape),
            corporate: self.corporate.unwrap_or(saved.corporate),
            notes: self.notes.unwrap_or(saved.notes),
            breakdown: self.breakdown.unwrap_or(saved.breakdown),
        }
    }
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
    report_preference_changes: i64,
    suggestions: BookSuggestions,
    opening_cache: OpeningBalanceCache,
    ledger: std::collections::VecDeque<std::sync::Arc<ledger::LedgerIndex>>,
    report_spool: Option<report_spool::ReportSpool>,
    selection: ledger::selection::Selection,
}

#[derive(Default)]
struct OpeningBalanceCache {
    revision: Option<(i64, i64)>,
    values: std::collections::VecDeque<((String, i64), i64)>,
}

#[derive(Default)]
struct BookSuggestions {
    revision: Option<(i64, i64)>,
    category_counts: std::collections::BTreeMap<String, i64>,
    categories: Vec<String>,
    concepts: Vec<String>,
}
impl Store {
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

    #[tokio::test]
    async fn rollback_discards_suggestions_read_inside_the_transaction() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path().to_owned()).await.unwrap();
        {
            let mut transaction = StoreTransaction::begin(&mut store).await.unwrap();
            sqlx::query(
                "INSERT INTO journal_entries(id,date,position,kind,concept,cents,category,created_at,updated_at)
                 VALUES('temporary','2026-11-02',1,'other_income','Temporal',1,'Temporal','','')",
            )
            .execute(&mut transaction.conn)
            .await
            .unwrap();
            let revision = transaction.read_revision().await.unwrap();
            let suggestions = transaction.book_suggestions(revision).await.unwrap();
            assert_eq!(suggestions.concepts, ["Temporal"]);
            assert_eq!(suggestions.categories, ["Temporal"]);
        }
        let revision = store.read_revision().await.unwrap();
        let suggestions = store.book_suggestions(revision).await.unwrap();
        assert!(suggestions.concepts.is_empty() && suggestions.categories.is_empty());
    }

    #[tokio::test]
    async fn opening_balance_cache_tracks_other_connections_and_rollback() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path().to_owned()).await.unwrap();
        let query = Query {
            from: "2026-11-03".into(),
            ..Default::default()
        };
        assert_eq!(
            store
                .view(query.clone())
                .await
                .unwrap()
                .totals
                .opening_cents,
            "0"
        );
        sqlx::query(
            "INSERT INTO journal_entries(id,date,position,kind,concept,cents,category,created_at,updated_at)
             VALUES('before','2026-11-02',1,'other_income','Apertura',20,'','','')",
        )
        .execute(&mut store.conn)
        .await
        .unwrap();
        assert_eq!(
            store
                .view(query.clone())
                .await
                .unwrap()
                .totals
                .opening_cents,
            "20"
        );
        assert_eq!(
            store
                .view(query.clone())
                .await
                .unwrap()
                .totals
                .opening_cents,
            "20"
        );

        let mut other = protection::open_connection(&store.book_path, None, false, false, false)
            .await
            .unwrap();
        sqlx::query("UPDATE journal_entries SET cents=30 WHERE id='before'")
            .execute(&mut other)
            .await
            .unwrap();
        assert_eq!(
            store
                .view(query.clone())
                .await
                .unwrap()
                .totals
                .opening_cents,
            "30"
        );
        {
            let mut transaction = StoreTransaction::begin(&mut store).await.unwrap();
            sqlx::query("UPDATE journal_entries SET cents=40 WHERE id='before'")
                .execute(&mut transaction.conn)
                .await
                .unwrap();
            assert_eq!(
                transaction
                    .view(query.clone())
                    .await
                    .unwrap()
                    .totals
                    .opening_cents,
                "40"
            );
        }
        assert_eq!(store.view(query).await.unwrap().totals.opening_cents, "30");
    }

    #[tokio::test]
    async fn report_gap_uses_ordered_deltas_when_totals_could_hide_an_overflow() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path().to_owned()).await.unwrap();
        sqlx::query(
            "INSERT INTO journal_entries(id,date,position,kind,concept,cents,created_at,updated_at)
             VALUES ('out','2026-11-02',1,'expense','Salida',10,'',''),
                    ('in','2026-11-02',2,'other_income','Entrada',10,'','')",
        )
        .execute(&mut store.conn)
        .await
        .unwrap();
        let before = i64::MAX - 5;
        assert_eq!(
            store
                .advance_report_gap(before, "2026-11-01", "2026-11-03")
                .await
                .unwrap(),
            before
        );
        sqlx::query("UPDATE journal_entries SET position=0 WHERE id='in'")
            .execute(&mut store.conn)
            .await
            .unwrap();
        assert!(store
            .advance_report_gap(before, "2026-11-01", "2026-11-03")
            .await
            .is_err());
    }
}

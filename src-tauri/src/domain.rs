mod query_matcher;
mod view;
pub(crate) use query_matcher::QueryMatcher;
pub(crate) use view::ViewAccumulator;

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

pub type Result<T> = std::result::Result<T, String>;
pub const MAX_CENTS: i64 = 9_000_000_000_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    pub business: String,
    pub opening_date: String,
    pub opening_cents: String,
    pub backup_dir: String,
    pub retention: usize,
    pub check_updates: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CashBox {
    pub id: String,
    pub name: String,
    pub active: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Collection,
    OtherIncome,
    Expense,
    OtherOutgoing,
    AdjustmentPositive,
    AdjustmentNegative,
}
impl Kind {
    pub fn sign(&self) -> i64 {
        match self {
            Self::Expense | Self::OtherOutgoing | Self::AdjustmentNegative => -1,
            _ => 1,
        }
    }
    /// Money that leaves the fund for a reason. It may name the box it left
    /// from, which only labels it: boxes never hold a balance of their own.
    pub fn is_outgoing(&self) -> bool {
        matches!(self, Self::Expense | Self::OtherOutgoing)
    }
    pub fn is_adjustment(&self) -> bool {
        matches!(self, Self::AdjustmentPositive | Self::AdjustmentNegative)
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Collection => "collection",
            Self::OtherIncome => "other_income",
            Self::Expense => "expense",
            Self::OtherOutgoing => "other_outgoing",
            Self::AdjustmentPositive => "adjustment_positive",
            Self::AdjustmentNegative => "adjustment_negative",
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Allocation {
    pub box_id: String,
    pub cents: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub date: String,
    #[serde(default)]
    pub position: i64,
    pub kind: Kind,
    pub concept: String,
    pub cents: String,
    pub category: String,
    pub notes: String,
    pub boxes: Vec<String>,
    pub allocations: Vec<Allocation>,
    pub allocated: bool,
    #[serde(default)]
    pub voided: bool,
    pub version: i64,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Query {
    pub from: String,
    pub to: String,
    pub text: String,
    pub boxes: Vec<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub attributed_box: String,
    pub kind: String,
    pub category: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub without_category: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub category_group: bool,
    #[serde(skip)]
    pub category_members: std::collections::HashSet<String>,
    pub min_cents: String,
    pub max_cents: String,
    pub include_voided: bool,
    pub show_empty: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub corrected: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntryView {
    #[serde(flatten)]
    pub entry: Entry,
    pub balance_cents: String,
    pub query_cents: Option<String>,
    pub pending: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correction_date: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Day {
    pub date: String,
    pub opening_cents: String,
    pub closing_cents: String,
    pub income_cents: String,
    pub outgoing_cents: String,
    pub adjustment_cents: String,
    pub count: usize,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Totals {
    pub opening_cents: String,
    pub closing_cents: String,
    pub income_cents: String,
    pub outgoing_cents: String,
    pub adjustment_cents: String,
    pub query_income_cents: String,
    pub query_outgoing_cents: String,
    pub query_adjustment_cents: String,
    pub pending_count: usize,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoxTotal {
    pub id: String,
    pub name: String,
    pub attributed_cents: String,
    pub pending_count: usize,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonthTotal {
    pub month: String,
    pub income_cents: String,
    pub outgoing_cents: String,
    pub adjustment_cents: String,
}
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct BookAlerts {
    pub revision: i64,
    pub minimum: String,
    pub closing_time: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookView {
    #[serde(default)]
    pub alerts: BookAlerts,
    #[serde(default)]
    pub below_minimum: bool,
    #[serde(default)]
    pub last_closed_day: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub book_id: Option<uuid::Uuid>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub closed_days: std::collections::BTreeMap<String, String>,
    pub settings: Option<Settings>,
    pub boxes: Vec<CashBox>,
    pub entries: Vec<EntryView>,
    pub days: Vec<Day>,
    pub totals: Totals,
    pub last_backup: Option<String>,
    pub backup_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backup_status_warning: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_health: Option<crate::store::BackupHealth>,
    #[serde(default)]
    pub category_settings: crate::store::CategorySettings,
    #[serde(default)]
    pub category_counts: std::collections::BTreeMap<String, i64>,
    pub categories: Vec<String>,
    pub concepts: Vec<String>,
    pub query: Query,
    pub generated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_balance_cents: Option<String>,
    pub box_totals: Vec<BoxTotal>,
    pub months: Vec<MonthTotal>,
}
impl BookView {
    pub fn discard_notes(&mut self) {
        use zeroize::Zeroize;

        for entry in &mut self.entries {
            entry.entry.notes.zeroize();
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Audit {
    pub id: i64,
    pub entry_id: Option<String>,
    pub occurred_at: String,
    pub action: String,
    pub before_json: Option<String>,
    pub after_json: Option<String>,
    pub operation_id: Option<String>,
    pub context: Option<AuditContext>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AuditContext {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub boxes: Option<std::collections::BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub restored_from: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub restored_side: Option<HistorySide>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HistorySide {
    Before,
    After,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HistoryField {
    Date,
    Concept,
    Amount,
    Cash,
    Category,
    Notes,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryRecoverySelection {
    pub entry_id: String,
    pub event_id: i64,
    pub side: HistorySide,
    pub fields: Vec<HistoryField>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryRecoveryRequest {
    pub selection: HistoryRecoverySelection,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HistoryRecoveryPreview {
    pub preview: String,
    pub current: Entry,
    pub proposed: Entry,
    pub delta_cents: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct HistoryQuery {
    pub entry_id: Option<String>,
    pub before: Option<i64>,
    pub text: String,
    pub from: Option<String>,
    pub until: Option<String>,
    pub accounting_date: Option<String>,
    pub day_events_only: bool,
    pub box_id: Option<String>,
    pub actions: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HistoryItem {
    #[serde(flatten)]
    pub event: Audit,
    pub affected_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct HistoryPage {
    pub items: Vec<HistoryItem>,
    pub next_before: Option<i64>,
    pub current: Option<Entry>,
}

pub fn amount(s: &str, zero_allowed: bool) -> Result<i64> {
    if s.is_empty() || !s.bytes().all(|c| c.is_ascii_digit()) {
        return Err("importe: Introduce un importe válido en céntimos.".into());
    }
    let value = s
        .parse::<i64>()
        .map_err(|_| "importe: El importe es demasiado grande.")?;
    if value > MAX_CENTS || (!zero_allowed && value == 0) {
        return Err(
            "importe: El importe debe ser mayor que cero y no superar 90.000.000.000 €.".into(),
        );
    }
    Ok(value)
}
pub fn date(s: &str) -> Result<NaiveDate> {
    let d = NaiveDate::parse_from_str(s, "%Y-%m-%d")
        .map_err(|_| "fecha: Introduce una fecha válida.")?;
    if d.format("%Y-%m-%d").to_string() != s || !("1900-01-01"..="9999-12-31").contains(&s) {
        return Err("fecha: Usa una fecha entre 1900 y 9999.".into());
    }
    Ok(d)
}
pub fn validate_settings(s: &Settings) -> Result<()> {
    if s.business.trim().is_empty() || s.business.chars().count() > 200 {
        return Err("negocio: Escribe un nombre de hasta 200 caracteres.".into());
    }
    date(&s.opening_date)?;
    amount(&s.opening_cents, true)?;
    if s.backup_dir.trim().is_empty() {
        return Err("copias: Elige una carpeta de copias.".into());
    }
    if !(1..=365).contains(&s.retention) {
        return Err("copias: Conserva entre 1 y 365 copias automáticas.".into());
    }
    Ok(())
}
/// The same collection rules apply to initialization, edits and restored books.
pub fn validate_boxes(boxes: &[CashBox]) -> Result<()> {
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for b in boxes {
        if b.id.trim().is_empty() || !ids.insert(&b.id) {
            return Err("cajas: Hay identificadores de caja vacíos o repetidos.".into());
        }
        let name = b.name.trim();
        if name.is_empty() || name.chars().count() > 100 {
            return Err("caja: Escribe un nombre de hasta 100 caracteres.".into());
        }
        if !names.insert(name.to_lowercase()) {
            return Err("caja: Ya existe una caja con ese nombre.".into());
        }
    }
    if !boxes.iter().any(|b| b.active) {
        return Err("cajas: Deja al menos una caja activa para registrar entradas.".into());
    }
    Ok(())
}

pub fn validate_query(q: &Query) -> Result<()> {
    if !q.from.is_empty() {
        date(&q.from)?;
    }
    if !q.to.is_empty() {
        date(&q.to)?;
    }
    if !q.from.is_empty() && !q.to.is_empty() && q.from > q.to {
        return Err("periodo: La fecha inicial debe ser anterior a la final.".into());
    }
    let min = if q.min_cents.is_empty() {
        0
    } else {
        amount(&q.min_cents, true)?
    };
    let max = if q.max_cents.is_empty() {
        MAX_CENTS
    } else {
        amount(&q.max_cents, true)?
    };
    if min > max {
        return Err("importe: El mínimo supera al máximo.".into());
    }
    if q.show_empty
        && !q.from.is_empty()
        && !q.to.is_empty()
        && (date(&q.to)? - date(&q.from)?).num_days() > 3660
    {
        return Err(
            "periodo: Para mostrar días vacíos, elige un periodo de hasta diez años.".into(),
        );
    }
    Ok(())
}

pub fn validate_entry(
    e: &Entry,
    settings: &Settings,
    boxes: &[CashBox],
    previous: Option<&Entry>,
) -> Result<()> {
    validate_entry_cents(e, settings, boxes, previous).map(|_| ())
}

fn validate_entry_cents(
    e: &Entry,
    settings: &Settings,
    boxes: &[CashBox],
    previous: Option<&Entry>,
) -> Result<i64> {
    date(&e.date)?;
    validate_entry_fields(e, settings, boxes, previous)
}

fn exceeds_chars(value: &str, max: usize) -> bool {
    value.len() > max && value.chars().nth(max).is_some()
}

fn validate_origin(e: &Entry, boxes: &[CashBox], previous: Option<&Entry>) -> Result<()> {
    for id in &e.boxes {
        let b = boxes
            .iter()
            .find(|b| &b.id == id)
            .ok_or("cajas: La caja no existe.")?;
        if !b.active && !previous.is_some_and(|old| old.boxes.contains(id)) {
            return Err("cajas: No puedes añadir una caja desactivada.".into());
        }
    }
    Ok(())
}

fn validate_entry_fields(
    e: &Entry,
    settings: &Settings,
    boxes: &[CashBox],
    previous: Option<&Entry>,
) -> Result<i64> {
    if e.date < settings.opening_date {
        return Err(
            "fecha: La fecha es anterior a la apertura. Modifica primero la apertura en Ajustes."
                .into(),
        );
    }
    if e.concept.trim().is_empty() || exceeds_chars(&e.concept, 500) {
        return Err("concepto: Escribe un concepto de hasta 500 caracteres.".into());
    }
    if exceeds_chars(&e.notes, 5000) || exceeds_chars(&e.category, 100) {
        return Err("observaciones: El texto es demasiado largo.".into());
    }
    let total = amount(&e.cents, false)?;
    let unique: HashSet<_> = e.boxes.iter().collect();
    if unique.len() != e.boxes.len() {
        return Err("cajas: Hay cajas repetidas.".into());
    }
    if e.kind == Kind::Collection {
        if e.boxes.is_empty() {
            return Err("cajas: Selecciona al menos una caja de procedencia.".into());
        }
        validate_origin(e, boxes, previous)?;
        if e.allocated {
            let allocation_boxes: HashSet<_> = e.allocations.iter().map(|a| &a.box_id).collect();
            if allocation_boxes != unique || e.allocations.len() != unique.len() {
                return Err("desglose: Introduce un importe por cada caja seleccionada.".into());
            }
            let mut sum = 0i64;
            for a in &e.allocations {
                sum = sum
                    .checked_add(amount(&a.cents, false)?)
                    .ok_or("desglose: Importe demasiado grande.")?;
            }
            if sum != total {
                return Err("desglose: El desglose debe coincidir con el total.".into());
            }
        } else if e.boxes.len() == 1 || !e.allocations.is_empty() {
            return Err("desglose: Una caja individual debe tener el importe atribuido.".into());
        }
    } else if !e.allocations.is_empty() || e.allocated {
        return Err("cajas: Solo las recaudaciones se reparten entre cajas.".into());
    } else if e.kind.is_outgoing() {
        if e.boxes.len() > 1 {
            return Err("cajas: Indica una sola caja de salida.".into());
        }
        validate_origin(e, boxes, previous)?;
    } else if !e.boxes.is_empty() {
        return Err("cajas: Este movimiento no admite cajas.".into());
    }
    Ok(total)
}
fn add(a: i64, b: i64) -> Result<i64> {
    a.checked_add(b)
        .ok_or_else(|| "saldo: Se ha superado el límite de cálculo del libro.".into())
}

pub fn build_view(
    settings: Option<Settings>,
    boxes: Vec<CashBox>,
    entries: Vec<Entry>,
    q: Query,
    last_backup: Option<String>,
    backup_error: Option<String>,
) -> Result<BookView> {
    build_view_seeded(settings, boxes, entries, q, last_backup, backup_error, None)
}

pub fn build_view_seeded(
    settings: Option<Settings>,
    boxes: Vec<CashBox>,
    entries: Vec<Entry>,
    q: Query,
    last_backup: Option<String>,
    backup_error: Option<String>,
    initial_balance: Option<i64>,
) -> Result<BookView> {
    build_view_with_metadata(
        settings,
        boxes,
        entries,
        q,
        last_backup,
        backup_error,
        ViewOptions {
            initial_balance,
            collect_suggestions: true,
        },
    )
}

pub(crate) struct ViewOptions {
    pub initial_balance: Option<i64>,
    pub collect_suggestions: bool,
}

#[derive(Default)]
struct DayAmounts {
    opening: i64,
    closing: i64,
    income: i64,
    outgoing: i64,
    adjustment: i64,
    count: usize,
}

pub(crate) fn build_view_with_metadata(
    settings: Option<Settings>,
    boxes: Vec<CashBox>,
    mut entries: Vec<Entry>,
    q: Query,
    last_backup: Option<String>,
    backup_error: Option<String>,
    options: ViewOptions,
) -> Result<BookView> {
    if !q.from.is_empty() {
        date(&q.from)?;
    }
    if !q.to.is_empty() {
        date(&q.to)?;
    }
    if !q.from.is_empty() && !q.to.is_empty() && q.from > q.to {
        return Err("periodo: La fecha inicial debe ser anterior a la final.".into());
    }
    // Database reads are ordered already; standalone callers may supply unsorted rows.
    if !entries
        .windows(2)
        .all(|w| (&w[0].date, w[0].position, &w[0].id) <= (&w[1].date, w[1].position, &w[1].id))
    {
        entries.sort_by(|a, b| (&a.date, a.position, &a.id).cmp(&(&b.date, b.position, &b.id)));
    }
    let mut view = ViewAccumulator::new(settings.as_ref(), &boxes, &q, options)?;
    let first = entries.first().map(|entry| entry.date.clone());
    let last = entries.last().map(|entry| entry.date.clone());
    let mut visible = Vec::new();
    for entry in entries {
        if let Some(row) = view.push(entry)? {
            visible.push(row.into_view());
        }
    }
    view.finish(
        settings,
        first.as_deref(),
        last.as_deref(),
        visible,
        last_backup,
        backup_error,
    )
}

pub(crate) struct BookEntryValidation<'a> {
    settings: &'a Settings,
    boxes: &'a [CashBox],
    balance: i64,
    previous_date: String,
}

impl<'a> BookEntryValidation<'a> {
    pub(crate) fn new(settings: &'a Settings, boxes: &'a [CashBox]) -> Result<Self> {
        Ok(Self {
            settings,
            boxes,
            balance: amount(&settings.opening_cents, true)?,
            previous_date: String::new(),
        })
    }

    pub(crate) fn check(&mut self, entry: &Entry) -> Result<()> {
        if self.previous_date.is_empty() || self.previous_date != entry.date {
            date(&entry.date)?;
            self.previous_date.clone_from(&entry.date);
        }
        let cents = validate_entry_fields(entry, self.settings, self.boxes, Some(entry))?;
        if !entry.voided {
            self.balance = add(self.balance, cents * entry.kind.sign())?;
        }
        Ok(())
    }
}

pub fn validate_total(settings: &Settings, entries: &[Entry]) -> Result<()> {
    let mut balance = amount(&settings.opening_cents, true)?;
    for e in entries.iter().filter(|e| !e.voided) {
        balance = add(balance, amount(&e.cents, false)? * e.kind.sign())?;
    }
    Ok(())
}

pub fn default_boxes() -> Vec<CashBox> {
    [1, 2, 3, 10, 11]
        .iter()
        .map(|n| CashBox {
            id: n.to_string(),
            name: format!("Caja {n}"),
            active: true,
        })
        .collect()
}

pub fn allocation_map(entries: &[Entry]) -> HashMap<String, Vec<Allocation>> {
    entries
        .iter()
        .map(|e| (e.id.clone(), e.allocations.clone()))
        .collect()
}

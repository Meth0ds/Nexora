use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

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
    pub min_cents: String,
    pub max_cents: String,
    pub include_voided: bool,
    pub show_empty: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntryView {
    #[serde(flatten)]
    pub entry: Entry,
    pub balance_cents: String,
    pub query_cents: Option<String>,
    pub pending: bool,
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
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookView {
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
    if e.date < settings.opening_date {
        return Err(
            "fecha: La fecha es anterior a la apertura. Modifica primero la apertura en Ajustes."
                .into(),
        );
    }
    if e.concept.trim().is_empty() || e.concept.chars().count() > 500 {
        return Err("concepto: Escribe un concepto de hasta 500 caracteres.".into());
    }
    if e.notes.chars().count() > 5000 || e.category.chars().count() > 100 {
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
        for id in &e.boxes {
            let b = boxes
                .iter()
                .find(|b| &b.id == id)
                .ok_or("cajas: La caja no existe.")?;
            if !b.active && !previous.is_some_and(|old| old.boxes.contains(id)) {
                return Err("cajas: No puedes añadir una caja desactivada.".into());
            }
        }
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
    } else if !e.boxes.is_empty() || !e.allocations.is_empty() || e.allocated {
        return Err("cajas: Solo las recaudaciones tienen cajas de procedencia.".into());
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
    mut entries: Vec<Entry>,
    q: Query,
    last_backup: Option<String>,
    backup_error: Option<String>,
    initial_balance: Option<i64>,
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
    let amount_filtered = !q.min_cents.is_empty() || !q.max_cents.is_empty();
    // Database reads are ordered already; standalone callers may supply unsorted rows.
    if !entries
        .windows(2)
        .all(|w| (&w[0].date, w[0].position, &w[0].id) <= (&w[1].date, w[1].position, &w[1].id))
    {
        entries.sort_by(|a, b| (&a.date, a.position, &a.id).cmp(&(&b.date, b.position, &b.id)));
    }
    let empty_from = if q.from.is_empty() {
        settings
            .as_ref()
            .map(|s| s.opening_date.clone())
            .or_else(|| entries.first().map(|e| e.date.clone()))
    } else {
        Some(q.from.clone())
    };
    let empty_to = if q.to.is_empty() {
        entries
            .last()
            .map(|e| e.date.clone())
            .or_else(|| empty_from.clone())
    } else {
        Some(q.to.clone())
    };
    let opening = settings
        .as_ref()
        .map(|s| amount(&s.opening_cents, true))
        .transpose()?
        .unwrap_or(0);
    let opening = initial_balance.unwrap_or(opening);
    // Entries cannot predate the book. Their seeded balance includes the opening
    // cash, but a requested boundary or an empty day can precede that deposit.
    let before_opening = |day: &str| {
        !day.is_empty()
            && settings
                .as_ref()
                .is_some_and(|s| day < s.opening_date.as_str())
    };
    let mut balance = opening;
    let (mut period_open, mut period_close) = (opening, opening);
    let (mut income, mut outgoing, mut adjustment) = (0i64, 0i64, 0i64);
    let (mut query_income, mut query_outgoing, mut query_adjustment) = (0i64, 0i64, 0i64);
    let mut pending_count = 0;
    let mut days = BTreeMap::<String, Day>::new();
    let mut visible = Vec::new();
    let mut categories = HashSet::new();
    let mut concepts = Vec::new();
    let mut seen_concepts = HashSet::new();
    let search = q.text.trim().to_lowercase();
    let box_names: HashMap<_, _> = boxes
        .iter()
        .map(|b| (b.id.as_str(), b.name.as_str()))
        .collect();
    let selected_boxes: HashSet<_> = q.boxes.iter().map(String::as_str).collect();
    for e in entries {
        let cents = amount(&e.cents, false)?;
        let before = balance;
        if !e.voided {
            balance = add(balance, cents * e.kind.sign())?;
        }
        if !q.from.is_empty() && e.date < q.from {
            period_open = balance;
        }
        if q.to.is_empty() || e.date <= q.to {
            period_close = balance;
        }
        if !e.category.is_empty() {
            categories.insert(e.category.clone());
        }
        if seen_concepts.insert(e.concept.clone()) {
            concepts.push(e.concept.clone());
        }
        if (!q.from.is_empty() && e.date < q.from) || (!q.to.is_empty() && e.date > q.to) {
            continue;
        }
        if !e.voided {
            if e.kind.is_adjustment() {
                adjustment = add(adjustment, cents * e.kind.sign())?;
            } else if e.kind.sign() > 0 {
                income = add(income, cents)?;
            } else {
                outgoing = add(outgoing, cents)?;
            }
        }
        let d = days.entry(e.date.clone()).or_insert(Day {
            date: e.date.clone(),
            opening_cents: before.to_string(),
            closing_cents: balance.to_string(),
            income_cents: "0".into(),
            outgoing_cents: "0".into(),
            adjustment_cents: "0".into(),
            count: 0,
        });
        d.closing_cents = balance.to_string();
        let names = if search.is_empty() {
            String::new()
        } else {
            e.boxes
                .iter()
                .filter_map(|id| box_names.get(id.as_str()).copied())
                .collect::<Vec<_>>()
                .join(" ")
        };
        if (e.voided && !q.include_voided)
            || !match q.kind.as_str() {
                "" => true,
                "income" => e.kind.sign() > 0 && !e.kind.is_adjustment(),
                "outgoing" => e.kind.sign() < 0 && !e.kind.is_adjustment(),
                "adjustments" => e.kind.is_adjustment(),
                "ordinary" => !e.kind.is_adjustment(),
                value => e.kind.as_str() == value,
            }
            || (q.without_category && !e.category.is_empty())
            || (!q.category.is_empty() && e.category != q.category)
            || (!search.is_empty()
                && !format!("{} {} {} {}", e.concept, e.notes, e.category, names)
                    .to_lowercase()
                    .contains(&search))
        {
            continue;
        }
        let mut attributed = Some(cents);
        if !q.boxes.is_empty() {
            if e.kind != Kind::Collection
                || !e.boxes.iter().any(|b| selected_boxes.contains(b.as_str()))
            {
                continue;
            }
            if e.allocated {
                let mut sum = 0;
                for a in &e.allocations {
                    if selected_boxes.contains(a.box_id.as_str()) {
                        sum = add(sum, amount(&a.cents, false)?)?;
                    }
                }
                attributed = Some(sum);
            } else if !e.boxes.iter().all(|b| selected_boxes.contains(b.as_str())) {
                attributed = None;
            }
        }
        // A box query presents the amount attributed to its selected boxes.
        // Undistributed amounts cannot satisfy an explicit numeric range.
        if amount_filtered && attributed.is_none_or(|value| value < min || value > max) {
            continue;
        }
        // A comparison detail shows one allocation from the movements that
        // already matched the original filters, including their amount range.
        if !q.attributed_box.is_empty() {
            let Some(allocation) = e.allocations.iter().find(|allocation| {
                e.kind == Kind::Collection && e.allocated && allocation.box_id == q.attributed_box
            }) else {
                continue;
            };
            attributed = Some(amount(&allocation.cents, false)?);
        }
        let pending = !e.allocated && e.kind == Kind::Collection;
        d.count += 1;
        if !e.voided {
            if let Some(value) = attributed {
                if e.kind.is_adjustment() {
                    query_adjustment = add(query_adjustment, value * e.kind.sign())?;
                    d.adjustment_cents = add(
                        d.adjustment_cents.parse().unwrap_or(0),
                        value * e.kind.sign(),
                    )?
                    .to_string();
                } else if e.kind.sign() > 0 {
                    query_income = add(query_income, value)?;
                    d.income_cents = add(d.income_cents.parse().unwrap_or(0), value)?.to_string();
                } else {
                    query_outgoing = add(query_outgoing, value)?;
                    d.outgoing_cents =
                        add(d.outgoing_cents.parse().unwrap_or(0), value)?.to_string();
                }
            }
            if pending {
                pending_count += 1;
            }
        }
        visible.push(EntryView {
            balance_cents: balance.to_string(),
            query_cents: attributed.map(|v| v.to_string()),
            pending,
            entry: e,
        });
    }
    if let (true, Some(from), Some(to)) = (q.show_empty, empty_from, empty_to) {
        let mut cursor = date(&from)?;
        let end = date(&to)?;
        if (end - cursor).num_days() > 3660 {
            return Err(
                "periodo: Para mostrar días vacíos, elige un periodo de hasta diez años.".into(),
            );
        }
        let mut carry = period_open;
        while cursor <= end {
            let key = cursor.format("%Y-%m-%d").to_string();
            if let Some(d) = days.get(&key) {
                carry = d.closing_cents.parse().map_err(|_| "Saldo inválido")?;
            } else {
                let day_balance = if before_opening(&key) { 0 } else { carry };
                days.insert(
                    key.clone(),
                    Day {
                        date: key,
                        opening_cents: day_balance.to_string(),
                        closing_cents: day_balance.to_string(),
                        income_cents: "0".into(),
                        outgoing_cents: "0".into(),
                        adjustment_cents: "0".into(),
                        count: 0,
                    },
                );
            }
            cursor = match cursor.succ_opt() {
                Some(d) => d,
                None => break,
            };
        }
    } else {
        days.retain(|_, day| day.count != 0);
    }
    let mut categories: Vec<_> = categories.into_iter().collect();
    categories.sort();
    concepts.reverse();
    concepts.truncate(200);
    let mut by_box = HashMap::<&str, (i64, usize)>::new();
    for e in visible
        .iter()
        .filter(|e| !e.entry.voided && e.entry.kind == Kind::Collection)
    {
        if e.entry.allocated {
            for a in &e.entry.allocations {
                let values = by_box.entry(a.box_id.as_str()).or_default();
                values.0 = add(values.0, amount(&a.cents, false)?)?;
            }
        } else {
            for id in &e.entry.boxes {
                by_box.entry(id.as_str()).or_default().1 += 1;
            }
        }
    }
    let box_totals = boxes
        .iter()
        .filter(|b| {
            if q.attributed_box.is_empty() {
                selected_boxes.is_empty() || selected_boxes.contains(b.id.as_str())
            } else {
                b.id == q.attributed_box
            }
        })
        .map(|b| {
            let (attributed, pending) = by_box.get(b.id.as_str()).copied().unwrap_or_default();
            BoxTotal {
                id: b.id.clone(),
                name: b.name.clone(),
                attributed_cents: attributed.to_string(),
                pending_count: pending,
            }
        })
        .collect();
    let mut monthly = BTreeMap::<String, (i64, i64, i64)>::new();
    for d in days.values() {
        let values = monthly.entry(d.date[..7].into()).or_default();
        values.0 = add(values.0, d.income_cents.parse().unwrap_or(0))?;
        values.1 = add(values.1, d.outgoing_cents.parse().unwrap_or(0))?;
        values.2 = add(values.2, d.adjustment_cents.parse().unwrap_or(0))?;
    }
    let months = monthly
        .into_iter()
        .map(|(month, (i, o, a))| MonthTotal {
            month,
            income_cents: i.to_string(),
            outgoing_cents: o.to_string(),
            adjustment_cents: a.to_string(),
        })
        .collect();
    if before_opening(&q.to) {
        period_open = 0;
        period_close = 0;
    } else if before_opening(&q.from) {
        period_open = 0;
    }
    Ok(BookView {
        book_id: None,
        closed_days: Default::default(),
        settings,
        boxes,
        entries: visible,
        days: days.into_values().rev().collect(),
        totals: Totals {
            opening_cents: period_open.to_string(),
            closing_cents: period_close.to_string(),
            income_cents: income.to_string(),
            outgoing_cents: outgoing.to_string(),
            adjustment_cents: adjustment.to_string(),
            query_income_cents: query_income.to_string(),
            query_outgoing_cents: query_outgoing.to_string(),
            query_adjustment_cents: query_adjustment.to_string(),
            pending_count,
        },
        last_backup,
        backup_error,
        backup_status_warning: None,
        backup_health: None,
        categories,
        concepts,
        query: q,
        generated_at: chrono::Utc::now().to_rfc3339(),
        saved_id: None,
        saved_balance_cents: None,
        box_totals,
        months,
    })
}

pub(crate) fn validate_book_entries(
    settings: &Settings,
    boxes: &[CashBox],
    entries: &[Entry],
) -> Result<()> {
    let mut balance = amount(&settings.opening_cents, true)?;
    for entry in entries {
        let cents = validate_entry_cents(entry, settings, boxes, Some(entry))?;
        if !entry.voided {
            balance = add(balance, cents * entry.kind.sign())?;
        }
    }
    Ok(())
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

use super::QueryMatcher;
use super::{
    add, amount, date, BookView, BoxTotal, CashBox, Day, DayAmounts, Entry, EntryView, Kind,
    MonthTotal, Query, Result, Settings, Totals, ViewOptions,
};
use std::collections::{BTreeMap, HashMap, HashSet};

pub(crate) struct ViewAccumulator<'a> {
    q: &'a Query,
    boxes: &'a [CashBox],
    matcher: QueryMatcher<'a>,
    collect_suggestions: bool,
    balance: i64,
    period_open: i64,
    period_close: i64,
    income: i64,
    outgoing: i64,
    adjustment: i64,
    query_income: i64,
    query_outgoing: i64,
    query_adjustment: i64,
    pending_count: usize,
    days: BTreeMap<String, DayAmounts>,
    categories: HashSet<String>,
    concepts: Vec<String>,
    seen_concepts: HashSet<String>,
    by_box: HashMap<&'a str, (i64, usize)>,
}

pub(crate) struct MatchedEntry {
    pub(crate) entry: Entry,
    balance: i64,
    attributed: Option<i64>,
    pending: bool,
}

impl MatchedEntry {
    pub(crate) fn attributed_amount(&self) -> Option<i64> {
        self.attributed
    }

    pub(crate) fn into_view(self) -> EntryView {
        EntryView {
            entry: self.entry,
            balance_cents: self.balance.to_string(),
            query_cents: self.attributed.map(|value| value.to_string()),
            pending: self.pending,
            correction_date: None,
        }
    }
}

impl<'a> ViewAccumulator<'a> {
    pub(crate) fn new(
        settings: Option<&Settings>,
        boxes: &'a [CashBox],
        q: &'a Query,
        options: ViewOptions,
    ) -> Result<Self> {
        let opening = settings
            .map(|s| amount(&s.opening_cents, true))
            .transpose()?
            .unwrap_or(0);
        let opening = options.initial_balance.unwrap_or(opening);
        Ok(Self {
            q,
            boxes,
            matcher: QueryMatcher::new(q, boxes)?,
            collect_suggestions: options.collect_suggestions,
            balance: opening,
            period_open: opening,
            period_close: opening,
            income: 0,
            outgoing: 0,
            adjustment: 0,
            query_income: 0,
            query_outgoing: 0,
            query_adjustment: 0,
            pending_count: 0,
            days: BTreeMap::new(),
            categories: HashSet::new(),
            concepts: Vec::new(),
            seen_concepts: HashSet::new(),
            by_box: HashMap::new(),
        })
    }

    pub(crate) fn balance(&self) -> i64 {
        self.balance
    }

    pub(crate) fn push(&mut self, e: Entry) -> Result<Option<MatchedEntry>> {
        let Self {
            q,
            matcher,
            collect_suggestions,
            balance,
            period_open,
            period_close,
            income,
            outgoing,
            adjustment,
            query_income,
            query_outgoing,
            query_adjustment,
            pending_count,
            days,
            categories,
            concepts,
            seen_concepts,
            by_box,
            ..
        } = self;
        let cents = amount(&e.cents, false)?;
        let before = *balance;
        if !e.voided {
            *balance = add(*balance, cents * e.kind.sign())?;
        }
        if !q.from.is_empty() && e.date < q.from {
            *period_open = *balance;
        }
        if q.to.is_empty() || e.date <= q.to {
            *period_close = *balance;
        }
        if *collect_suggestions {
            if !e.category.is_empty() {
                categories.insert(e.category.clone());
            }
            if seen_concepts.insert(e.concept.clone()) {
                concepts.push(e.concept.clone());
            }
        }
        if (!q.from.is_empty() && e.date < q.from) || (!q.to.is_empty() && e.date > q.to) {
            return Ok(None);
        }
        if !e.voided {
            if e.kind.is_adjustment() {
                *adjustment = add(*adjustment, cents * e.kind.sign())?;
            } else if e.kind.sign() > 0 {
                *income = add(*income, cents)?;
            } else {
                *outgoing = add(*outgoing, cents)?;
            }
        }
        let d = days.entry(e.date.clone()).or_insert_with(|| DayAmounts {
            opening: before,
            ..Default::default()
        });
        d.closing = *balance;
        let Some(attributed) = matcher.attributed(&e, cents)? else {
            return Ok(None);
        };
        let pending = !e.allocated && e.kind == Kind::Collection;
        d.count += 1;
        if !e.voided {
            if let Some(value) = attributed {
                if e.kind.is_adjustment() {
                    *query_adjustment = add(*query_adjustment, value * e.kind.sign())?;
                    d.adjustment = add(d.adjustment, value * e.kind.sign())?;
                } else if e.kind.sign() > 0 {
                    *query_income = add(*query_income, value)?;
                    d.income = add(d.income, value)?;
                } else {
                    *query_outgoing = add(*query_outgoing, value)?;
                    d.outgoing = add(d.outgoing, value)?;
                }
            }
            if pending {
                *pending_count += 1;
            }
        }
        if !e.voided && e.kind == Kind::Collection {
            if e.allocated {
                for allocation in &e.allocations {
                    let cents = amount(&allocation.cents, false)?;
                    if let Some((&id, _)) =
                        matcher.box_names.get_key_value(allocation.box_id.as_str())
                    {
                        let values = by_box.entry(id).or_default();
                        values.0 = add(values.0, cents)?;
                    }
                }
            } else {
                for id in &e.boxes {
                    if let Some((&id, _)) = matcher.box_names.get_key_value(id.as_str()) {
                        by_box.entry(id).or_default().1 += 1;
                    }
                }
            }
        }
        Ok(Some(MatchedEntry {
            balance: *balance,
            attributed,
            pending,
            entry: e,
        }))
    }

    pub(crate) fn finish(
        self,
        settings: Option<Settings>,
        first: Option<&str>,
        last: Option<&str>,
        visible: Vec<EntryView>,
        last_backup: Option<String>,
        backup_error: Option<String>,
    ) -> Result<BookView> {
        let Self {
            q,
            boxes,
            matcher,
            mut period_open,
            mut period_close,
            income,
            outgoing,
            adjustment,
            query_income,
            query_outgoing,
            query_adjustment,
            pending_count,
            mut days,
            categories,
            mut concepts,
            by_box,
            ..
        } = self;
        let empty_from = if q.from.is_empty() {
            settings
                .as_ref()
                .map(|s| s.opening_date.clone())
                .or_else(|| first.map(str::to_owned))
        } else {
            Some(q.from.clone())
        };
        let empty_to = if q.to.is_empty() {
            last.map(str::to_owned).or_else(|| empty_from.clone())
        } else {
            Some(q.to.clone())
        };
        // Entries cannot predate the book. Their seeded balance includes the opening
        // cash, but a requested boundary or an empty day can precede that deposit.
        let before_opening = |day: &str| {
            !day.is_empty()
                && settings
                    .as_ref()
                    .is_some_and(|s| day < s.opening_date.as_str())
        };
        if let (true, Some(from), Some(to)) = (q.show_empty, empty_from, empty_to) {
            let mut cursor = date(&from)?;
            let end = date(&to)?;
            if (end - cursor).num_days() > 3660 {
                return Err(
                    "periodo: Para mostrar días vacíos, elige un periodo de hasta diez años."
                        .into(),
                );
            }
            let mut carry = period_open;
            while cursor <= end {
                let key = cursor.format("%Y-%m-%d").to_string();
                if let Some(d) = days.get(&key) {
                    carry = d.closing;
                } else {
                    let day_balance = if before_opening(&key) { 0 } else { carry };
                    days.insert(
                        key,
                        DayAmounts {
                            opening: day_balance,
                            closing: day_balance,
                            ..Default::default()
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
        let box_totals = boxes
            .iter()
            .filter(|b| {
                if q.attributed_box.is_empty() {
                    matcher.selected_boxes.is_empty()
                        || matcher.selected_boxes.contains(b.id.as_str())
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
        for (date, day) in &days {
            let values = monthly.entry(date[..7].into()).or_default();
            values.0 = add(values.0, day.income)?;
            values.1 = add(values.1, day.outgoing)?;
            values.2 = add(values.2, day.adjustment)?;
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
            category_settings: Default::default(),
            category_counts: Default::default(),
            alerts: Default::default(),
            below_minimum: false,
            last_closed_day: None,
            closed_days: Default::default(),
            settings,
            boxes: boxes.to_vec(),
            entries: visible,
            days: days
                .into_iter()
                .rev()
                .map(|(date, day)| Day {
                    date,
                    opening_cents: day.opening.to_string(),
                    closing_cents: day.closing.to_string(),
                    income_cents: day.income.to_string(),
                    outgoing_cents: day.outgoing.to_string(),
                    adjustment_cents: day.adjustment.to_string(),
                    count: day.count,
                })
                .collect(),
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
            query: q.clone(),
            generated_at: chrono::Utc::now().to_rfc3339(),
            saved_id: None,
            saved_balance_cents: None,
            box_totals,
            months,
        })
    }
}

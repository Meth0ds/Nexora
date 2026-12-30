use super::{LedgerIndex, ENTRY_DATE_RANGE, ENTRY_IDS, STALE};
use crate::{
    domain::{
        amount, BookView, EntryView, Query, QueryMatcher, Result, ViewAccumulator, ViewOptions,
    },
    store::{err, ReportKind, Store, StoreTransaction},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

const PAGE: usize = 200;

#[derive(Default)]
pub(in crate::store) struct Selection {
    version: Uuid,
    revision: Option<(i64, i64)>,
    ids: HashSet<String>,
    dates: Option<(String, String)>,
    cached: Option<(Uuid, LedgerSelection)>,
}

impl Selection {
    pub(in crate::store) fn check_report(&self, version: Uuid, revision: (i64, i64)) -> Result<()> {
        if self.version != version || self.revision != Some(revision) || self.ids.is_empty() {
            return Err("La selección ha cambiado. Revísala antes de preparar el informe.".into());
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SelectionChange {
    Inspect,
    Clear,
    Toggle { id: String },
    Day { date: String },
    Run { ids: Vec<String>, selected: bool },
}

#[derive(Clone, Serialize)]
pub struct LedgerSelection {
    pub version: Uuid,
    pub total: usize,
    pub outside: usize,
    pub marked: Vec<String>,
    pub by_day: BTreeMap<String, usize>,
    pub totals: Option<SelectionTotals>,
}

#[derive(Clone, Serialize)]
pub struct SelectionTotals {
    income: String,
    outgoing: String,
    net: String,
}

#[derive(Serialize)]
pub struct SelectionPage {
    pub entries: Vec<EntryView>,
    pub outside: Vec<String>,
    pub has_next: bool,
}

impl Store {
    pub async fn update_ledger_selection(
        &mut self,
        view: Uuid,
        change: SelectionChange,
        page_ids: Vec<String>,
    ) -> Result<LedgerSelection> {
        if page_ids.len() > PAGE {
            return Err("El bloque de selección es demasiado grande.".into());
        }
        let index = self
            .ledger
            .iter()
            .find(|index| index.id == view)
            .cloned()
            .ok_or(STALE)?;
        if matches!(change, SelectionChange::Inspect) {
            if self.read_revision().await? != index.revision {
                return Err(STALE.into());
            }
            if let Some((_, summary)) = self
                .selection
                .cached
                .as_ref()
                .filter(|(view, _)| *view == index.id)
            {
                let mut status = summary.clone();
                status.marked = page_ids
                    .into_iter()
                    .filter(|id| self.selection.ids.contains(id))
                    .collect();
                return Ok(status);
            }
        }
        let mut next = self.selection.ids.clone();
        let original_version = self.selection.version;
        let mut added = Vec::new();
        match change {
            SelectionChange::Inspect => {}
            SelectionChange::Clear => next.clear(),
            SelectionChange::Toggle { id } => {
                if !next.remove(&id) {
                    next.insert(id.clone());
                    added.push(id);
                }
            }
            SelectionChange::Day { date } => {
                let ids = self.ledger_day_selection(view, date).await?.ids;
                if !ids.is_empty() && ids.iter().all(|id| next.contains(id)) {
                    for id in ids {
                        next.remove(&id);
                    }
                } else {
                    next.extend(ids);
                }
            }
            SelectionChange::Run { ids, selected } => {
                if ids.len() > PAGE {
                    return Err("El bloque de selección es demasiado grande.".into());
                }
                for id in ids {
                    if !selected {
                        next.remove(&id);
                    } else if next.insert(id.clone()) {
                        added.push(id);
                    }
                }
            }
        }
        let (mut condensed, present, dates) = self
            .ledger_selection_summary(&index, &next, &page_ids)
            .await?;
        // The summary already reads the selected IDs. Verify the new rows there
        // before publishing, so a failed change leaves the previous version intact.
        if added.iter().any(|id| !present.contains(id)) {
            return Err("El movimiento ya no está en el libro.".into());
        }
        let modified =
            self.selection.ids != present || self.selection.revision != Some(index.revision);
        let version = if modified {
            Uuid::new_v4()
        } else {
            original_version
        };
        condensed.version = version;
        self.selection = Selection {
            version,
            revision: Some(index.revision),
            ids: present,
            dates,
            cached: Some((index.id, condensed.clone())),
        };
        Ok(condensed)
    }

    async fn ledger_selection_summary(
        &mut self,
        index: &LedgerIndex,
        chosen: &HashSet<String>,
        page_ids: &[String],
    ) -> Result<(LedgerSelection, HashSet<String>, Option<(String, String)>)> {
        let mut read = StoreTransaction::begin_with_access(self, false).await?;
        if read.read_revision().await? != index.revision {
            read.commit().await?;
            return Err(STALE.into());
        }
        let boxes = read.boxes().await?;
        let query = &index.query;
        let mut visited = HashSet::with_capacity(chosen.len());
        let mut dates = BTreeMap::<String, usize>::new();
        let mut by_day = BTreeMap::<String, usize>::new();
        let mut income = 0i128;
        let mut outgoing = 0i128;
        let mut matched = HashSet::new();
        let marked_ids: HashSet<&str> = page_ids.iter().map(String::as_str).collect();
        let mut inside = 0usize;
        let matcher = QueryMatcher::new(query, &boxes)?;
        let mut ids = chosen.iter();
        loop {
            let ids: Vec<_> = ids.by_ref().take(2048).collect();
            if ids.is_empty() {
                break;
            }
            let parameter = serde_json::to_string(&ids).map_err(err)?;
            read.visit_entries_projected(
                ENTRY_IDS,
                None,
                None,
                Some(&parameter),
                !query.text.trim().is_empty(),
                |entry| {
                    *dates.entry(entry.date.clone()).or_default() += 1;
                    let cents = amount(&entry.cents, false)?;
                    if !entry.voided {
                        let cents = i128::from(cents);
                        if entry.kind.sign() > 0 {
                            income += cents;
                        } else {
                            outgoing += cents;
                        }
                    }
                    visited.insert(entry.id.clone());
                    if matcher.attributed(&entry, cents)?.is_some() {
                        inside += 1;
                        *by_day.entry(entry.date).or_default() += 1;
                        if marked_ids.contains(entry.id.as_str()) {
                            matched.insert(entry.id);
                        }
                    }
                    Ok(())
                },
            )
            .await?;
        }
        read.commit().await?;
        if self.read_revision().await? != index.revision {
            return Err(STALE.into());
        }
        let total = visited.len();
        let totals = (total > 1 && dates.len() == 1).then(|| SelectionTotals {
            income: income.to_string(),
            outgoing: outgoing.to_string(),
            net: (income - outgoing).to_string(),
        });
        let bounds = dates
            .first_key_value()
            .zip(dates.last_key_value())
            .map(|((first, _), (last, _))| (first.clone(), last.clone()));
        Ok((
            LedgerSelection {
                version: Uuid::nil(),
                total,
                outside: total - inside,
                marked: page_ids
                    .iter()
                    .filter(|id| matched.contains(id.as_str()))
                    .cloned()
                    .collect(),
                by_day,
                totals,
            },
            visited,
            bounds,
        ))
    }

    pub(in crate::store) async fn visit_selected_report(
        &mut self,
        query: Query,
        kind: ReportKind,
        include_notes: bool,
        mut check: impl FnMut() -> Result<()>,
        mut visit: impl FnMut(EntryView) -> Result<()>,
    ) -> Result<BookView> {
        let ids = self.selection.ids.clone();
        if ids.len() <= 1000 {
            let mut summary = self
                .report_selection(query, ids.into_iter().collect(), kind)
                .await?;
            if !include_notes {
                summary.discard_notes();
            }
            for entry in std::mem::take(&mut summary.entries) {
                visit(entry)?;
            }
            return Ok(summary);
        }

        let (from, to) = self.selection.dates.clone().ok_or(STALE)?;
        let mut read = StoreTransaction::begin_with_access(self, false).await?;
        let settings = read.settings().await?;
        let boxes = read.boxes().await?;
        let opening = settings
            .as_ref()
            .map(|settings| amount(&settings.opening_cents, true))
            .transpose()?
            .unwrap_or(0);
        let projections = read.projections(query.corrected).await?;
        let mut real_balance = read.fund_balance(opening, &from, false).await?;
        let selected = Query {
            include_voided: true,
            ..Default::default()
        };
        let mut report = ViewAccumulator::new(
            settings.as_ref(),
            &boxes,
            &selected,
            ViewOptions {
                initial_balance: None,
                collect_suggestions: false,
            },
        )?;
        let mut balances = BTreeMap::<String, (i64, i64)>::new();
        let mut scanned = 0usize;
        read.visit_entries_projected(
            ENTRY_DATE_RANGE,
            Some(&from),
            Some(&to),
            None,
            include_notes,
            |entry| {
                if scanned.is_multiple_of(500) {
                    check()?;
                }
                scanned += 1;
                let day = balances
                    .entry(entry.date.clone())
                    .or_insert((real_balance, real_balance));
                if !entry.voided {
                    let delta = amount(&entry.cents, false)? * entry.kind.sign();
                    real_balance = real_balance
                        .checked_add(delta)
                        .ok_or("saldo: Se ha superado el límite de cálculo del libro.")?;
                }
                day.1 = real_balance;
                let mut entry = entry;
                if ids.contains(&entry.id)
                    && Self::matches_report_kind(&entry, kind)
                    && projections.project(&mut entry)?
                {
                    if let Some(item) = report.push(entry)? {
                        let mut row = item.into_view();
                        row.correction_date = projections.date(&row.entry.id);
                        row.balance_cents = real_balance.to_string();
                        visit(row)?;
                    }
                }
                Ok(())
            },
        )
        .await?;
        let mut summary = report.finish(
            settings,
            None,
            None,
            Vec::new(),
            read.last_backup.clone(),
            read.backup_error.clone(),
        )?;
        read.commit().await?;
        for day in &mut summary.days {
            if let Some((opening, closing)) = balances.get(&day.date) {
                day.opening_cents = opening.to_string();
                day.closing_cents = closing.to_string();
            }
        }
        summary.query = query;
        Ok(summary)
    }

    pub async fn review_ledger_selection(
        &mut self,
        view: Uuid,
        version: Uuid,
        start: usize,
    ) -> Result<SelectionPage> {
        let index = self
            .ledger
            .iter()
            .find(|index| index.id == view)
            .cloned()
            .ok_or(STALE)?;
        if self.read_revision().await? != index.revision {
            return Err(STALE.into());
        }
        let ids = &self.selection.ids;
        if self.selection.version != version || self.selection.revision != Some(index.revision) {
            return Err("La selección ha cambiado. Vuelve a cargarla.".into());
        }
        if ids.is_empty() {
            return Ok(SelectionPage {
                entries: Vec::new(),
                outside: Vec::new(),
                has_next: false,
            });
        }
        let end = start.saturating_add(PAGE);
        let total = ids.len();
        let next = if total <= PAGE {
            if start == 0 {
                ids.iter().cloned().collect()
            } else {
                Vec::new()
            }
        } else {
            use futures_util::TryStreamExt;
            let mut rows = sqlx::query_scalar::<_, String>(
                "SELECT id FROM journal_entries ORDER BY date,position,id",
            )
            .fetch(&mut self.conn);
            let mut ordinal = 0usize;
            let mut next = Vec::with_capacity(PAGE);
            while let Some(id) = rows.try_next().await.map_err(err)? {
                if ids.contains(&id) {
                    if ordinal >= start {
                        next.push(id);
                    }
                    ordinal += 1;
                    if ordinal >= end {
                        break;
                    }
                }
            }
            next
        };
        let report = self
            .report_selection(index.query.clone(), next, ReportKind::Custom)
            .await?;
        // report_selection already loaded every field needed by the original query,
        // including notes. Keep the report balances and only test membership here.
        let matcher = QueryMatcher::new(&index.query, &report.boxes)?;
        let mut outside = Vec::new();
        for row in &report.entries {
            let entry = &row.entry;
            if matcher
                .attributed(entry, amount(&entry.cents, false)?)?
                .is_none()
            {
                outside.push(entry.id.clone());
            }
        }
        if self.read_revision().await? != index.revision {
            return Err(STALE.into());
        }
        Ok(SelectionPage {
            entries: report.entries,
            outside,
            has_next: end < total,
        })
    }
}

use super::{LedgerIndex, ENTRY_DATE_RANGE, ENTRY_IDS, STALE};
use crate::{
    domain::{amount, BookView, Entry, EntryView, Query, Result, ViewAccumulator, ViewOptions},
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
        match change {
            SelectionChange::Inspect => {}
            SelectionChange::Clear => next.clear(),
            SelectionChange::Toggle { id } => {
                if !next.remove(&id) {
                    self.ledger_entry(&id).await?;
                    next.insert(id);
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
        }
        let (mut condensed, present, dates) = self
            .ledger_selection_summary(&index, &next, &page_ids)
            .await?;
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
        let settings = read.settings().await?;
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
        let mut accumulator = ViewAccumulator::new(
            settings.as_ref(),
            &boxes,
            query,
            ViewOptions {
                initial_balance: Some(0),
                collect_suggestions: false,
            },
        )?;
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
                    if !entry.voided {
                        let cents = entry.cents.parse::<i128>().map_err(err)?;
                        if entry.kind.sign() > 0 {
                            income += cents;
                        } else {
                            outgoing += cents;
                        }
                    }
                    visited.insert(entry.id.clone());
                    if let Some(row) = accumulator.push(entry)? {
                        inside += 1;
                        *by_day.entry(row.entry.date).or_default() += 1;
                        if marked_ids.contains(row.entry.id.as_str()) {
                            matched.insert(row.entry.id);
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
                if ids.contains(&entry.id) && Self::matches_report_kind(&entry, kind) {
                    if let Some(item) = report.push(entry)? {
                        let mut row = item.into_view();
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
        let entries = self
            .report_selection(index.query.clone(), next, crate::store::ReportKind::Custom)
            .await?
            .entries;
        let visible_ids = entries
            .iter()
            .map(|row| row.entry.id.clone())
            .collect::<Vec<_>>();
        let query = index.query.clone();
        let boxes = self.boxes().await?;
        let mut filter = ViewAccumulator::new(
            None,
            &boxes,
            &query,
            ViewOptions {
                initial_balance: Some(0),
                collect_suggestions: false,
            },
        )?;
        let parameter = serde_json::to_string(&visible_ids).map_err(err)?;
        let mut outside = Vec::new();
        self.visit_entries_projected(
            ENTRY_IDS,
            None,
            None,
            Some(&parameter),
            !query.text.trim().is_empty(),
            |entry: Entry| {
                let id = entry.id.clone();
                if filter.push(entry)?.is_none() {
                    outside.push(id);
                }
                Ok(())
            },
        )
        .await?;
        if self.read_revision().await? != index.revision {
            return Err(STALE.into());
        }
        Ok(SelectionPage {
            entries,
            outside,
            has_next: end < total,
        })
    }
}

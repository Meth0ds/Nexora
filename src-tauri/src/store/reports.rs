use super::{
    err, ReportKind, ReportPreferences, Store, StoreTransaction, ENTRY_DATE_RANGE, ENTRY_IDS,
};
use crate::domain::*;
use futures_util::TryStreamExt;

impl Store {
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
        self.report_period(q, report_kind, true, true).await
    }

    pub async fn report_period(
        &mut self,
        q: Query,
        report_kind: ReportKind,
        include_notes: bool,
        collect_rows: bool,
    ) -> Result<BookView> {
        let mut entries = Vec::new();
        let visit = collect_rows.then_some(|entry| {
            entries.push(entry);
            Ok(())
        });
        let mut report = self
            .visit_report_period(
                q,
                report_kind,
                include_notes,
                collect_rows,
                || Ok(()),
                visit,
            )
            .await?;
        report.entries = entries;
        Ok(report)
    }

    pub(super) async fn visit_report_period(
        &mut self,
        q: Query,
        report_kind: ReportKind,
        include_notes: bool,
        suggestions: bool,
        mut check: impl FnMut() -> Result<()>,
        mut visit: Option<impl FnMut(EntryView) -> Result<()>>,
    ) -> Result<BookView> {
        use zeroize::Zeroize;

        validate_query(&q)?;
        let mut read = StoreTransaction::begin_with_access(self, false).await?;
        let mut q = q;
        read.resolve_category(&mut q).await?;
        let settings = read.settings().await?;
        let boxes = read.boxes().await?;
        let initial = settings
            .as_ref()
            .map(|settings| amount(&settings.opening_cents, true))
            .transpose()?
            .unwrap_or(0);
        let prior = read.opening_for_query(initial, &q.from, None).await?;
        let detail_query = Query {
            show_empty: false,
            ..q.clone()
        };
        // A corrected amount can cross the query threshold. Apply filters to
        // projected rows, but carry the historical running balance unchanged.
        let projections = read.projections(q.corrected).await?;
        let balance_query = Query {
            from: q.from.clone(),
            to: q.to.clone(),
            show_empty: q.show_empty,
            include_voided: q.include_voided,
            ..Query::default()
        };
        let mut base = ViewAccumulator::new(
            settings.as_ref(),
            &boxes,
            if q.corrected { &balance_query } else { &q },
            ViewOptions {
                initial_balance: Some(prior),
                collect_suggestions: false,
            },
        )?;
        let mut report = ViewAccumulator::new(
            settings.as_ref(),
            &boxes,
            &detail_query,
            ViewOptions {
                initial_balance: None,
                collect_suggestions: suggestions,
            },
        )?;
        let mut first = None::<String>;
        let mut last = None::<String>;
        let mut scanned = 0usize;
        let from = (!q.from.is_empty()).then_some(q.from.as_str());
        let to = (!q.to.is_empty()).then_some(q.to.as_str());
        read.visit_entries_projected(
            ENTRY_DATE_RANGE,
            from,
            to,
            None,
            include_notes || !q.text.trim().is_empty(),
            |entry| {
                if scanned.is_multiple_of(500) {
                    check()?;
                }
                scanned += 1;
                if first.is_none() {
                    first = Some(entry.date.clone());
                }
                if last.as_deref() != Some(entry.date.as_str()) {
                    last = Some(entry.date.clone());
                }
                let Some(mut matched) = base.push(entry)? else {
                    return Ok(());
                };
                let balance = base.balance();
                if !projections.project(&mut matched.entry)? {
                    return Ok(());
                }
                if Self::matches_report_kind(&matched.entry, report_kind) {
                    if let Some(mut item) = report.push(matched.entry)? {
                        if let Some(visit) = &mut visit {
                            if !include_notes {
                                item.entry.notes.zeroize();
                            }
                            let mut row = item.into_view();
                            row.correction_date = projections.date(&row.entry.id);
                            row.balance_cents = balance.to_string();
                            visit(row)?;
                        }
                    }
                }
                Ok(())
            },
        )
        .await?;
        let last_backup = read.last_backup.clone();
        let backup_error = read.backup_error.clone();
        let base = base.finish(
            settings.clone(),
            first.as_deref(),
            last.as_deref(),
            Vec::new(),
            last_backup.clone(),
            backup_error.clone(),
        )?;
        let mut result = report.finish(
            settings,
            first.as_deref(),
            last.as_deref(),
            Vec::new(),
            last_backup,
            backup_error,
        )?;
        read.commit().await?;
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
    pub(super) fn matches_report_kind(entry: &Entry, report_kind: ReportKind) -> bool {
        match report_kind {
            ReportKind::Outgoing => matches!(entry.kind, Kind::Expense | Kind::OtherOutgoing),
            ReportKind::Income => matches!(entry.kind, Kind::Collection | Kind::OtherIncome),
            ReportKind::Boxes => entry.kind == Kind::Collection,
            ReportKind::Detailed | ReportKind::Daily | ReportKind::Monthly | ReportKind::Custom => {
                true
            }
        }
    }

    pub(super) async fn report_selection(
        &mut self,
        query: Query,
        ids: Vec<String>,
        report_kind: ReportKind,
    ) -> Result<BookView> {
        let ids = serde_json::to_string(&ids).map_err(err)?;
        let mut entries = self
            .read_entries_matching(ENTRY_IDS, None, None, Some(&ids))
            .await?;
        let projections = self.projections(query.corrected).await?;
        let mut projected = Vec::with_capacity(entries.len());
        for mut entry in entries.drain(..) {
            if Self::matches_report_kind(&entry, report_kind) && projections.project(&mut entry)? {
                projected.push(entry);
            }
        }
        let entries = projected;
        let settings = self.settings().await?;
        let opening = settings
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
        for row in &mut report.entries {
            row.correction_date = projections.date(&row.entry.id);
        }
        report.query = query;
        let (Some(earliest), Some(latest)) = (report.days.last(), report.days.first()) else {
            return Ok(report);
        };
        let first_date = earliest.date.clone();
        let last_date = latest.date.clone();
        let mut balance = self.fund_balance(opening, &first_date, false).await?;
        let selected_rows: std::collections::HashMap<_, _> = report
            .entries
            .iter()
            .enumerate()
            .map(|(index, row)| (row.entry.id.clone(), index))
            .collect();
        let day_count = report.days.len();
        if (2..=32).contains(&day_count)
            && date(&last_date)
                .ok()
                .zip(date(&first_date).ok())
                .is_some_and(|(last, first)| (last - first).num_days() >= 4 * day_count as i64)
        {
            let mut previous = None;
            for day in report.days.iter_mut().rev() {
                if let Some(from) = previous {
                    balance = self.advance_report_gap(balance, from, &day.date).await?;
                }
                day.opening_cents = balance.to_string();
                let mut rows = sqlx::query_as::<_, (String, i64)>(
                    "SELECT id,CASE
                        WHEN voided<>0 THEN 0
                        WHEN kind IN ('expense','other_outgoing','adjustment_negative') THEN -cents
                        ELSE cents END
                     FROM journal_entries WHERE date=? ORDER BY position,id",
                )
                .bind(&day.date)
                .fetch(&mut self.conn);
                while let Some((id, delta)) = rows.try_next().await.map_err(err)? {
                    balance = balance
                        .checked_add(delta)
                        .ok_or("saldo: Se ha superado el límite de cálculo del libro.")?;
                    if let Some(index) = selected_rows.get(&id) {
                        report.entries[*index].balance_cents = balance.to_string();
                    }
                }
                day.closing_cents = balance.to_string();
                previous = Some(day.date.as_str());
            }
            return Ok(report);
        }
        let selected_days: std::collections::HashMap<_, _> = report
            .days
            .iter()
            .enumerate()
            .map(|(index, day)| (day.date.clone(), index))
            .collect();
        // The opening prefix is aggregated by SQLite. Replay narrow deltas in
        // the selected date range to preserve balances at each row and day.
        let mut history = sqlx::query_as::<_, (String, String, i64)>(
            "SELECT id,date,CASE
                WHEN voided<>0 THEN 0
                WHEN kind IN ('expense','other_outgoing','adjustment_negative') THEN -cents
                ELSE cents END
             FROM journal_entries WHERE date>=? AND date<=? ORDER BY date,position,id",
        )
        .bind(first_date)
        .bind(last_date)
        .fetch(&mut self.conn);
        let mut day = String::new();
        let mut selected_day: Option<usize> = None;
        while let Some((id, date, delta)) = history.try_next().await.map_err(err)? {
            if day != date {
                if let Some(index) = selected_day {
                    report.days[index].closing_cents = balance.to_string();
                }
                selected_day = selected_days.get(&date).copied();
                if let Some(index) = selected_day {
                    report.days[index].opening_cents = balance.to_string();
                }
                day = date;
            }
            balance = balance
                .checked_add(delta)
                .ok_or("saldo: Se ha superado el límite de cálculo del libro.")?;
            if selected_day.is_some() {
                if let Some(index) = selected_rows.get(&id) {
                    report.entries[*index].balance_cents = balance.to_string();
                }
            }
        }
        if let Some(index) = selected_day {
            report.days[index].closing_cents = balance.to_string();
        }
        Ok(report)
    }

    pub(super) async fn advance_report_gap(
        &mut self,
        balance: i64,
        from: &str,
        to: &str,
    ) -> Result<i64> {
        let sums = sqlx::query_as::<_, (i64, i64)>(
            "SELECT
                COALESCE(SUM(CASE WHEN kind IN ('expense','other_outgoing','adjustment_negative') THEN 0 ELSE cents END),0),
                COALESCE(SUM(CASE WHEN kind IN ('expense','other_outgoing','adjustment_negative') THEN cents ELSE 0 END),0)
             FROM journal_entries WHERE date>? AND date<? AND voided=0",
        )
        .bind(from)
        .bind(to)
        .fetch_one(&mut self.conn)
        .await;
        match sums {
            Ok((credits, debits)) => {
                // If both extremes fit, every possible intermediate balance fits.
                if let (Some(highest), Some(_)) =
                    (balance.checked_add(credits), balance.checked_sub(debits))
                {
                    return Ok(highest - debits);
                }
            }
            Err(error) if error.to_string().contains("integer overflow") => {}
            Err(error) => return Err(err(error)),
        }
        let mut balance = balance;
        let mut deltas = sqlx::query_scalar::<_, i64>(
            "SELECT CASE WHEN kind IN ('expense','other_outgoing','adjustment_negative') THEN -cents ELSE cents END
             FROM journal_entries WHERE date>? AND date<? AND voided=0 ORDER BY date,position,id",
        )
        .bind(from)
        .bind(to)
        .fetch(&mut self.conn);
        while let Some(delta) = deltas.try_next().await.map_err(err)? {
            balance = balance
                .checked_add(delta)
                .ok_or("saldo: Se ha superado el límite de cálculo del libro.")?;
        }
        Ok(balance)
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

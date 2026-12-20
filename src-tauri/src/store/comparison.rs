use super::{err, Store, ENTRY_DATE_RANGE};
use crate::domain::{amount, validate_query, Query, Result, Totals, ViewAccumulator, ViewOptions};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
pub struct ComparisonPeriod {
    movements: u64,
    absolute_gap: String,
    query: Query,
    totals: Totals,
    pub(super) categories: BTreeMap<String, String>,
    boxes: Vec<crate::domain::BoxTotal>,
}

impl Store {
    pub async fn compare_periods(
        &mut self,
        filters: Query,
        first: (String, String),
        second: (String, String),
    ) -> Result<[ComparisonPeriod; 2]> {
        let mut transaction = super::StoreTransaction::begin_with_access(self, false).await?;
        let a = transaction
            .comparison_period(filters.clone(), first)
            .await?;
        let b = transaction.comparison_period(filters, second).await?;
        transaction.commit().await?;
        Ok([a, b])
    }

    pub(super) async fn comparison_period(
        &mut self,
        mut query: Query,
        (from, to): (String, String),
    ) -> Result<ComparisonPeriod> {
        if from.is_empty() || to.is_empty() {
            return Err("Indica el inicio y fin de cada periodo.".into());
        }
        query.from = from;
        query.to = to;
        self.resolve_category(&mut query).await?;
        let scope = Query {
            show_empty: false,
            ..query.clone()
        };
        validate_query(&scope)?;
        let settings = self.settings().await?;
        let boxes = self.boxes().await?;
        let initial = settings
            .as_ref()
            .map(|settings| amount(&settings.opening_cents, true))
            .transpose()?
            .unwrap_or(0);
        let prior = self.opening_for_query(initial, &scope.from, None).await?;
        let mut view = ViewAccumulator::new(
            settings.as_ref(),
            &boxes,
            &scope,
            ViewOptions {
                initial_balance: Some(prior),
                collect_suggestions: false,
            },
        )?;
        let projections = self.projections(query.corrected).await?;
        let mut movements = 0_u64;
        let mut amounts = BTreeMap::<String, i128>::new();
        let (mut income, mut outgoing, mut adjustments) = (0i128, 0i128, 0i128);
        self.visit_entries_projected(
            ENTRY_DATE_RANGE,
            Some(&scope.from),
            Some(&scope.to),
            None,
            !scope.text.trim().is_empty(),
            |mut entry| {
                if !projections.project(&mut entry)? {
                    return Ok(());
                }
                let Some(item) = view.push(entry)? else {
                    return Ok(());
                };
                if item.entry.voided {
                    return Ok(());
                }
                movements += 1;
                let gross = item.entry.cents.parse::<i128>().map_err(err)?;
                let sign = i128::from(item.entry.kind.sign());
                if item.entry.kind.is_adjustment() {
                    adjustments += gross * sign;
                } else {
                    if sign > 0 {
                        income += gross;
                    } else {
                        outgoing += gross;
                    }
                    if let Some(value) = item.attributed_amount() {
                        let name = if scope.category_group && !scope.category.is_empty() {
                            scope.category.clone()
                        } else {
                            item.entry.category
                        };
                        *amounts.entry(name).or_default() += i128::from(value) * sign;
                    }
                }
                Ok(())
            },
        )
        .await?;
        let mut data = view.finish(settings, None, None, Vec::new(), None, None)?;
        if query.corrected {
            data.totals.closing_cents = self
                .fund_balance(initial, &query.to, true)
                .await?
                .to_string();
        }
        data.totals.income_cents = income.to_string();
        data.totals.outgoing_cents = outgoing.to_string();
        data.totals.adjustment_cents = adjustments.to_string();
        let counts:Vec<(i64,String)>=sqlx::query_as(
            "SELECT d.counted_cents,CAST(k.details->>'$.expected_cents' AS TEXT)
             FROM day_closures d JOIN cash_counts k ON k.id=d.cash_count_id
             WHERE d.status='closed' AND d.date BETWEEN ? AND ?
             AND CASE WHEN json_valid(k.details) THEN k.details->>'$.expected_cents' IS NOT NULL ELSE 0 END"
        ).bind(&query.from).bind(&query.to).fetch_all(&mut self.conn).await.map_err(err)?;
        let mut gap = 0_i128;
        for (counted, expected) in counts {
            gap += (i128::from(counted) - i128::from(expected.parse::<i64>().map_err(err)?)).abs();
        }
        Ok(ComparisonPeriod {
            movements,
            absolute_gap: gap.to_string(),
            query,
            totals: data.totals,
            categories: amounts
                .into_iter()
                .map(|(key, value)| (key, value.to_string()))
                .collect(),
            boxes: data.box_totals,
        })
    }
}

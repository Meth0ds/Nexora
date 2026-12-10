use super::{err, Store};
use crate::domain::{Query, Result, Totals};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
pub struct ComparisonPeriod {
    query: Query,
    totals: Totals,
    categories: BTreeMap<String, String>,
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

    async fn comparison_period(
        &mut self,
        mut query: Query,
        (from, to): (String, String),
    ) -> Result<ComparisonPeriod> {
        if from.is_empty() || to.is_empty() {
            return Err("Indica el inicio y fin de cada periodo.".into());
        }
        query.from = from;
        query.to = to;
        // Comparison only uses totals and categories. Summarize the filtered
        // rows from the book directly, without rebuilding a detailed report
        // or materializing empty days.
        let mut data = self
            .query_view(Query {
                show_empty: false,
                ..query.clone()
            })
            .await?;
        data.discard_notes();
        let mut amounts = BTreeMap::<String, i128>::new();
        let (mut income, mut outgoing, mut adjustments) = (0i128, 0i128, 0i128);
        for item in data.entries {
            if item.entry.voided {
                continue;
            }
            let gross = item.entry.cents.parse::<i128>().map_err(err)?;
            let sign = i128::from(item.entry.kind.sign());
            if item.entry.kind.is_adjustment() {
                adjustments += gross * sign;
                continue;
            } else if sign > 0 {
                income += gross;
            } else {
                outgoing += gross;
            }
            if let Some(value) = item.query_cents {
                let cents = value.parse::<i128>().map_err(err)?;
                *amounts.entry(item.entry.category).or_default() += cents * sign;
            }
        }
        data.totals.income_cents = income.to_string();
        data.totals.outgoing_cents = outgoing.to_string();
        data.totals.adjustment_cents = adjustments.to_string();
        Ok(ComparisonPeriod {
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

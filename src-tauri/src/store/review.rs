use super::{err, Store};
use crate::domain::{amount, Query, Result};
use serde::Serialize;

#[derive(Serialize)]
pub struct ReviewItem {
    pub id: String,
    pub date: String,
    pub label: String,
    pub reasons: Vec<&'static str>,
}

impl Store {
    pub async fn review_items(&mut self, mut query: Query) -> Result<Vec<ReviewItem>> {
        query.include_voided = false;
        query.show_empty = false;
        let settings = self.category_settings().await?;
        let limit = if settings.limit_cents.is_empty() {
            None
        } else {
            Some(amount(&settings.limit_cents, false)?)
        };
        let days=sqlx::query_as::<_,(String,String)>("SELECT date,status FROM day_closures WHERE (status='review' OR (status='closed' AND counted_cents<>closing_cents)) AND date>=? AND (?='' OR date<=?) ORDER BY date DESC")
            .bind(&query.from).bind(&query.to).bind(&query.to).fetch_all(&mut self.conn).await.map_err(err)?;
        let mut items: Vec<_> = days
            .into_iter()
            .map(|(date, status)| ReviewItem {
                id: String::new(),
                date,
                label: "Cierre de jornada".into(),
                reasons: vec![if status == "review" {
                    "Revisión pendiente"
                } else {
                    "Diferencia de efectivo"
                }],
            })
            .collect();
        let duplicates:std::collections::HashSet<String>=sqlx::query_scalar("SELECT id FROM (SELECT id,COUNT(*) OVER(PARTITION BY date,concept,kind,cents) AS n FROM journal_entries WHERE voided=0 AND date>=? AND (?='' OR date<=?)) WHERE n>1")
            .bind(&query.from).bind(&query.to).bind(&query.to).fetch_all(&mut self.conn).await.map_err(err)?.into_iter().collect();
        let view = self.query_view(query).await?;
        for entry in view.entries.into_iter().rev() {
            let e = entry.entry;
            let mut reasons = Vec::new();
            if duplicates.contains(&e.id) {
                reasons.push("Posible duplicado");
            }
            if entry.pending || (e.kind.as_str() == "collection" && !e.allocated) {
                reasons.push("Reparto pendiente");
            }
            if e.category.trim().is_empty() && !e.kind.is_adjustment() {
                reasons.push("Sin categoría");
            }
            if let Some(max) = limit {
                if amount(&e.cents, false)? > max {
                    reasons.push("Supera el límite");
                }
            }
            if !reasons.is_empty() {
                items.push(ReviewItem {
                    id: e.id,
                    date: e.date,
                    label: e.concept,
                    reasons,
                });
            }
        }
        Ok(items)
    }
}

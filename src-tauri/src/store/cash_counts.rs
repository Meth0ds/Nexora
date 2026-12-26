use super::{err, now, Store};
use crate::domain::{amount, date, Result};
use chrono::Local;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::HashSet;
use uuid::Uuid;

const DENOMINATIONS: [u32; 15] = [
    1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000,
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CashDenomination {
    pub cents: u32,
    pub quantity: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CashCountDraft {
    pub id: Uuid,
    pub date: String,
    pub expected_cents: String,
    pub counted_cents: String,
    pub denominations: Option<Vec<CashDenomination>>,
    pub adjustment_reason: Option<String>,
}

impl CashCountDraft {
    pub(super) fn validate(&self) -> Result<i64> {
        let counted = amount(&self.counted_cents, true)?;
        if let Some(denominations) = &self.denominations {
            let mut selected = HashSet::new();
            let mut total = 0i64;
            for item in denominations {
                if !DENOMINATIONS.contains(&item.cents)
                    || !selected.insert(item.cents)
                    || item.quantity == 0
                {
                    return Err(
                        "El recuento contiene denominaciones o cantidades inválidas.".into(),
                    );
                }
                total += i64::from(item.cents) * i64::from(item.quantity);
            }
            if counted != total {
                return Err(
                    "El efectivo contado debe coincidir con los billetes y monedas.".into(),
                );
            }
        }
        if self.adjustment_reason.as_ref().is_some_and(|reason| {
            let reason = reason.trim();
            reason.is_empty() || reason.chars().count() > 500
        }) {
            return Err("Escribe un motivo de hasta 500 caracteres para el ajuste.".into());
        }
        Ok(counted)
    }
}

#[derive(Serialize)]
pub struct CashCountSnapshot {
    pub id: Uuid,
    pub date: String,
    pub expected_cents: String,
}

#[derive(Serialize)]
pub struct CashCount {
    pub seq: i64,
    pub recorded_at: String,
    pub details: CashCountDraft,
    pub adjustment_entry_id: Option<String>,
    pub adjustment_voided: bool,
}

#[derive(Serialize)]
pub struct CashCountPage {
    pub items: Vec<CashCount>,
    pub next_before: Option<i64>,
}

impl Store {
    pub async fn cash_count_snapshot(&mut self) -> Result<CashCountSnapshot> {
        let day = Local::now().date_naive().to_string();
        date(&day)?;
        let settings = self
            .settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        if day < settings.opening_date {
            return Err(
                "El arqueo estará disponible a partir de la fecha de apertura del libro.".into(),
            );
        }
        let opening = amount(&settings.opening_cents, true)?;
        let balance = self.fund_balance(opening, &day, true).await?;
        Ok(CashCountSnapshot {
            id: Uuid::new_v4(),
            date: day,
            expected_cents: balance.to_string(),
        })
    }

    pub(super) async fn cash_count_exists(&mut self, draft: &CashCountDraft) -> Result<bool> {
        let saved: Option<String> =
            sqlx::query_scalar("SELECT details FROM cash_counts WHERE id=?")
                .bind(draft.id.to_string())
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?;
        match saved {
            None => Ok(false),
            Some(saved)
                if serde_json::from_str::<CashCountDraft>(&saved).map_err(err)? == *draft =>
            {
                Ok(true)
            }
            Some(_) => Err(
                "NEXORA_INVALID_DATA:Este arqueo ya se guardó con otros datos. Consulta su historial."
                    .into(),
            ),
        }
    }

    pub(super) async fn insert_cash_count(
        &mut self,
        draft: &CashCountDraft,
        adjustment: Option<&str>,
    ) -> Result<()> {
        sqlx::query(
            "INSERT INTO cash_counts(id,recorded_at,details,adjustment_entry_id) VALUES(?,?,?,?)",
        )
        .bind(draft.id.to_string())
        .bind(now())
        .bind(serde_json::to_string(draft).map_err(err)?)
        .bind(adjustment)
        .execute(&mut self.conn)
        .await
        .map_err(err)?;
        Ok(())
    }

    pub async fn cash_count_history(&mut self, before: Option<i64>) -> Result<CashCountPage> {
        let rows = sqlx::query(
            "SELECT c.seq,c.recorded_at,c.details,c.adjustment_entry_id,COALESCE(e.voided,0) AS adjustment_voided
             FROM cash_counts c LEFT JOIN journal_entries e ON e.id=c.adjustment_entry_id
             WHERE c.seq < ? ORDER BY c.seq DESC LIMIT 31",
        )
        .bind(before.unwrap_or(i64::MAX))
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?;
        let has_more = rows.len() > 30;
        let items: Vec<_> = rows
            .into_iter()
            .take(30)
            .map(|row| {
                let details: String = row.get("details");
                Ok(CashCount {
                    seq: row.get("seq"),
                    recorded_at: row.get("recorded_at"),
                    details: serde_json::from_str(&details).map_err(err)?,
                    adjustment_entry_id: row.get("adjustment_entry_id"),
                    adjustment_voided: row.get("adjustment_voided"),
                })
            })
            .collect::<Result<_>>()?;
        let next_before = items.last().filter(|_| has_more).map(|item| item.seq);
        Ok(CashCountPage { items, next_before })
    }
}

use crate::domain::*;
use crate::store::{err, CashCountDraft, Store};

impl Store {
    pub(super) async fn save_cash_count(&mut self, draft: CashCountDraft) -> Result<String> {
        if self.cash_count_exists(&draft).await? {
            return Ok(draft.id.to_string());
        }
        let counted = draft.validate()?;
        let snapshot = self.cash_count_snapshot().await?;
        if draft.date != snapshot.date || draft.expected_cents != snapshot.expected_cents {
            return Err("NEXORA_CONFLICT:La fecha o el saldo del fondo han cambiado. Revisa el arqueo de nuevo.".into());
        }
        self.ensure_day_open(&draft.date).await?;
        let adjustment = if let Some(reason) = draft.adjustment_reason.as_deref() {
            let expected: i64 = snapshot.expected_cents.parse().map_err(err)?;
            Some(
                self.write_count_adjustment(&draft.date, expected, counted, reason)
                    .await?,
            )
        } else {
            None
        };
        self.insert_cash_count(&draft, adjustment.as_deref())
            .await?;
        Ok(draft.id.to_string())
    }

    pub(in crate::store) async fn write_count_adjustment(
        &mut self,
        day: &str,
        expected: i64,
        counted: i64,
        reason: &str,
    ) -> Result<String> {
        let difference = counted
            .checked_sub(expected)
            .ok_or("El importe de la diferencia es demasiado grande.")?;
        if difference == 0 {
            return Err("El fondo cuadra. Guarda el arqueo sin ajuste.".into());
        }
        let entry = Entry {
            id: String::new(),
            date: day.into(),
            position: 0,
            kind: if difference > 0 {
                Kind::AdjustmentPositive
            } else {
                Kind::AdjustmentNegative
            },
            concept: reason.trim().to_owned(),
            cents: difference.unsigned_abs().to_string(),
            category: String::new(),
            notes: String::new(),
            boxes: Vec::new(),
            allocations: Vec::new(),
            allocated: false,
            voided: false,
            version: 0,
            created_at: String::new(),
            updated_at: String::new(),
        };
        self.save_entry(entry, None, None).await
    }
}

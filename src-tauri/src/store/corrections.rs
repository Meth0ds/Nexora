use super::{err, Store, StoreTransaction};
use crate::domain::{amount, date, validate_entry, Entry, Kind, Result};
use chrono::Local;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Correction {
    pub id: String,
    pub version: i64,
    pub corrected_cents: String,
    pub reason: String,
    pub box_id: Option<String>,
    // None means reopen and correct the original transaction in place.
    pub compensation_date: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct CorrectionPreview {
    pub date: String,
    pub closing_before: String,
    pub closing_after: String,
    pub delta_cents: String,
    pub affected_days: Vec<String>,
    pub book_revision: Option<String>,
    pub closure_revision: i64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub protected: bool,
}

#[derive(Serialize)]
pub struct CorrectionLink {
    original_id: String,
    original_date: String,
    adjustment_id: String,
    adjustment_date: String,
    before_cents: String,
    after_cents: String,
    reason: String,
    active: bool,
}

const ACTIVE: &str =
    "Este movimiento tiene una compensación activa. Anula primero la compensación vinculada.";
const STALE: &str =
    "NEXORA_CONFLICT:El movimiento o los cierres han cambiado. Revisa la corrección de nuevo.";

fn apply_amount(entry: &mut Entry, after: i64, box_id: Option<&str>) -> Result<()> {
    let before = amount(&entry.cents, false)?;
    if entry.allocated {
        let row = entry
            .allocations
            .iter_mut()
            .find(|row| Some(row.box_id.as_str()) == box_id)
            .ok_or("Elige la caja a la que corresponde la diferencia.")?;
        let corrected = amount(&row.cents, false)? + after - before;
        if corrected <= 0 {
            return Err("La caja debe conservar un importe positivo. Para modificar todo el reparto, reabre la jornada.".into());
        }
        row.cents = corrected.to_string();
    } else if box_id.is_some() {
        return Err("Este movimiento no tiene un desglose por cajas.".into());
    }
    entry.cents = after.to_string();
    Ok(())
}

impl Store {
    pub async fn correction_links(&mut self, id: &str) -> Result<Vec<CorrectionLink>> {
        let rows = sqlx::query(
            "SELECT c.*, a.date, a.voided FROM movement_compensations c
            JOIN journal_entries a ON a.id=c.adjustment_id
            WHERE c.original_id=? OR c.adjustment_id=? ORDER BY a.date DESC,a.position DESC",
        )
        .bind(id)
        .bind(id)
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?;
        Ok(rows
            .into_iter()
            .map(|r| CorrectionLink {
                original_id: r.get("original_id"),
                original_date: r.get("original_date"),
                adjustment_id: r.get("adjustment_id"),
                adjustment_date: r.get("date"),
                before_cents: r.get::<i64, _>("before_cents").to_string(),
                after_cents: r.get::<i64, _>("after_cents").to_string(),
                reason: r.get("reason"),
                active: !r.get::<bool, _>("voided"),
            })
            .collect())
    }

    pub(super) async fn ensure_not_compensated(&mut self, id: &str) -> Result<()> {
        let active: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM movement_compensations c
            JOIN journal_entries a ON a.id=c.adjustment_id WHERE c.original_id=? AND a.voided=0)",
        )
        .bind(id)
        .fetch_one(&mut self.conn)
        .await
        .map_err(err)?;
        if active {
            return Err(ACTIVE.into());
        }
        Ok(())
    }

    pub(super) async fn protect_linked_edit(&mut self, old: &Entry, new: &Entry) -> Result<()> {
        let linked: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM movement_compensations WHERE adjustment_id=?)",
        )
        .bind(&old.id)
        .fetch_one(&mut self.conn)
        .await
        .map_err(err)?;
        if linked {
            return Err("Para sustituir esta compensación, anúlala y crea una nueva desde el movimiento original.".into());
        }
        if old.date != new.date
            || old.kind != new.kind
            || old.cents != new.cents
            || old.boxes != new.boxes
            || old.allocated != new.allocated
            || !old
                .allocations
                .iter()
                .map(|r| (&r.box_id, &r.cents))
                .eq(new.allocations.iter().map(|r| (&r.box_id, &r.cents)))
        {
            self.ensure_not_compensated(&old.id).await?;
        }
        Ok(())
    }

    pub(super) async fn check_compensation_recovery(&mut self, adjustment: &Entry) -> Result<()> {
        let Some(row) = sqlx::query("SELECT * FROM movement_compensations WHERE adjustment_id=?")
            .bind(&adjustment.id)
            .fetch_optional(&mut self.conn)
            .await
            .map_err(err)?
        else {
            return Ok(());
        };
        let id = row.get::<String, _>("original_id");
        self.ensure_not_compensated(&id).await?;
        let mut original = self
            .entry_by_id(&id)
            .await?
            .filter(|e| !e.voided)
            .ok_or(STALE)?;
        if original.date != row.get::<String, _>("original_date")
            || original.kind.as_str() != row.get::<String, _>("original_kind")
            || amount(&original.cents, false)? != row.get::<i64, _>("before_cents")
        {
            return Err(STALE.into());
        }
        apply_amount(&mut original, row.get("after_cents"), row.get("box_id"))
    }

    pub async fn preview_correction(&mut self, draft: &Correction) -> Result<CorrectionPreview> {
        let mut read = StoreTransaction::begin_with_access(self, false).await?;
        let (preview, _) = read.correction_plan(draft).await?;
        read.commit().await?;
        Ok(preview)
    }

    async fn correction_plan(&mut self, draft: &Correction) -> Result<(CorrectionPreview, Entry)> {
        let reason = draft.reason.trim();
        if reason.is_empty() || reason.chars().count() > 500 {
            return Err("Indica el motivo de la corrección en un máximo de 500 caracteres.".into());
        }
        let mut original = self
            .entry_by_id(&draft.id)
            .await?
            .filter(|e| !e.voided && e.version == draft.version && !e.kind.is_adjustment())
            .ok_or(STALE)?;
        self.ensure_not_compensated(&original.id).await?;
        let (closure_revision, protected) = sqlx::query_as::<_, (i64, bool)>(
            "SELECT revision,password_verifier IS NOT NULL FROM day_closures WHERE date=? AND status<>'open'",
        ).bind(&original.date).fetch_optional(&mut self.conn).await.map_err(err)?
            .ok_or("En una jornada abierta puedes editar el movimiento directamente.")?;
        let after = amount(&draft.corrected_cents, false)?;
        let delta = (after - amount(&original.cents, false)?) * original.kind.sign();
        if delta == 0 {
            return Err("El importe coincide con el original.".into());
        }
        let settings = self
            .settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        let day = if let Some(day) = &draft.compensation_date {
            if day <= &original.date || date(day)? > Local::now().date_naive() {
                return Err(
                    "Elige una jornada posterior al movimiento y no posterior a hoy.".into(),
                );
            }
            self.ensure_day_open(day).await?;
            day.clone()
        } else {
            original.date.clone()
        };
        let previous = original.clone();
        apply_amount(&mut original, after, draft.box_id.as_deref())?;
        validate_entry(&original, &settings, &self.boxes().await?, Some(&previous))?;
        let balance = self
            .fund_balance(amount(&settings.opening_cents, true)?, &day, true)
            .await?;
        let affected_days = sqlx::query_scalar(
            "SELECT date FROM day_closures WHERE date>? AND status='closed' ORDER BY date",
        )
        .bind(&day)
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?;
        Ok((
            CorrectionPreview {
                date: day,
                closing_before: balance.to_string(),
                closing_after: balance
                    .checked_add(delta)
                    .ok_or("Se supera el límite del saldo.")?
                    .to_string(),
                delta_cents: delta.to_string(),
                affected_days,
                closure_revision,
                protected: protected && draft.compensation_date.is_none(),
                book_revision: sqlx::query_scalar(
                    "SELECT revision FROM backup_revision WHERE id=1",
                )
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?,
            },
            original,
        ))
    }

    pub(super) async fn correct_movement(
        &mut self,
        operation: uuid::Uuid,
        draft: Correction,
        preview: CorrectionPreview,
    ) -> Result<String> {
        let (current, corrected) = self.correction_plan(&draft).await?;
        if preview != current {
            return Err(STALE.into());
        }
        let reason = draft.reason.trim().to_owned();
        if draft.compensation_date.is_none() {
            self.reopen_day(
                operation,
                corrected.date.clone(),
                preview.closure_revision,
                reason,
                Some(&corrected.id),
            )
            .await?;
            return self.save_entry(corrected, None, None).await;
        }
        let delta = preview.delta_cents.parse::<i64>().map_err(err)?;
        let after = amount(&corrected.cents, false)?;
        let before = after - delta * corrected.kind.sign();
        let id = self
            .save_entry(
                Entry {
                    id: String::new(),
                    date: preview.date,
                    position: 0,
                    kind: if delta > 0 {
                        Kind::AdjustmentPositive
                    } else {
                        Kind::AdjustmentNegative
                    },
                    concept: "Compensación de movimiento".into(),
                    cents: delta.unsigned_abs().to_string(),
                    notes: reason.clone(),
                    category: String::new(),
                    boxes: vec![],
                    allocations: vec![],
                    allocated: false,
                    voided: false,
                    version: 0,
                    created_at: String::new(),
                    updated_at: String::new(),
                },
                None,
                None,
            )
            .await?;
        sqlx::query("INSERT INTO movement_compensations(adjustment_id,original_id,before_cents,after_cents,original_kind,original_date,box_id,reason)
            VALUES(?,?,?,?,?,?,?,?)")
            .bind(&id).bind(&draft.id).bind(before).bind(after).bind(corrected.kind.as_str())
            .bind(&corrected.date).bind(&draft.box_id).bind(&reason).execute(&mut self.conn).await.map_err(err)?;
        self.audit(
            Some(&draft.id),
            "compensación vinculada",
            Some(serde_json::json!({"cents":before.to_string()}).to_string()),
            Some(
                serde_json::json!({
                    "adjustment_id":id,"original_id":draft.id,"date":draft.compensation_date,
                    "cents":after.to_string(),"reason":reason,"concept":corrected.concept
                })
                .to_string(),
            ),
        )
        .await?;
        Ok(id)
    }
}

#[derive(Default)]
pub(super) struct Projections {
    corrections: HashMap<String, (i64, Option<String>, String)>,
    adjustments: HashSet<String>,
}

impl Store {
    pub(super) async fn projections(&mut self, enabled: bool) -> Result<Projections> {
        let mut plan = Projections::default();
        if enabled {
            // The adjustment can lie outside the requested month. Read both sides
            // in the same snapshot used for the report.
            let rows = sqlx::query(
                "SELECT c.*,a.date FROM movement_compensations c
                JOIN journal_entries a ON a.id=c.adjustment_id WHERE a.voided=0",
            )
            .fetch_all(&mut self.conn)
            .await
            .map_err(err)?;
            for row in rows {
                let key: String = row.get("original_id");
                let value = (row.get("after_cents"), row.get("box_id"), row.get("date"));
                if plan.corrections.insert(key, value).is_some() {
                    return Err("Hay compensaciones activas duplicadas.".into());
                }
                plan.adjustments.insert(row.get("adjustment_id"));
            }
        }
        Ok(plan)
    }
}

impl Projections {
    pub(super) fn project(&self, entry: &mut Entry) -> Result<bool> {
        if self.adjustments.contains(&entry.id) {
            return Ok(false);
        }
        if let Some((after, id, _)) = self.corrections.get(&entry.id) {
            apply_amount(entry, *after, id.as_deref())?;
        }
        Ok(true)
    }
    pub(super) fn date(&self, id: &str) -> Option<String> {
        self.corrections.get(id).map(|(_, _, date)| date.clone())
    }
}

use super::{err, Store};
use crate::domain::{amount, date, Allocation, Entry, Kind, Result};
use chrono::{Days, Local, Months, NaiveDate};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecurrenceSchedule {
    pub start: String,
    pub end: Option<String>,
    pub frequency: Frequency,
    pub paused: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Frequency {
    Weekly,
    Monthly,
    Yearly,
}

impl RecurrenceSchedule {
    fn occurrence(&self, index: u32) -> Option<String> {
        let start = NaiveDate::parse_from_str(&self.start, "%Y-%m-%d").ok()?;
        let due = match self.frequency {
            Frequency::Weekly => start.checked_add_days(Days::new(u64::from(index) * 7)),
            Frequency::Monthly => start.checked_add_months(Months::new(index)),
            Frequency::Yearly => start.checked_add_months(Months::new(index.checked_mul(12)?)),
        }?
        .to_string();
        date(&due).ok()?;
        self.end
            .as_ref()
            .is_none_or(|end| &due <= end)
            .then_some(due)
    }

    fn validate(&self) -> Result<()> {
        date(&self.start)?;
        if let Some(end) = &self.end {
            date(end)?;
            if end < &self.start {
                return Err("La fecha final precede a la fecha inicial.".into());
            }
        }
        Ok(())
    }
}

#[derive(Serialize)]
pub struct RecurrenceItem {
    id: String,
    template_id: String,
    schedule: RecurrenceSchedule,
    revision: i64,
    pub due: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum OccurrenceAction {
    Skip,
    Postpone {
        date: String,
    },
    ReviewedRecord {
        date: String,
        cents: String,
        allocations: Option<Vec<Allocation>>,
        category: String,
        template_version: i64,
    },
    Record {
        date: String,
        cents: String,
        #[serde(default)]
        allocations: Option<Vec<Allocation>>,
    },
}

impl Store {
    pub async fn recurrences(&mut self) -> Result<Vec<RecurrenceItem>> {
        let rows = sqlx::query("SELECT id,template_id,schedule,next_index,postponed,revision FROM recurring_movements ORDER BY id")
            .fetch_all(&mut self.conn).await.map_err(err)?;
        rows.into_iter()
            .map(|row| {
                let schedule: RecurrenceSchedule =
                    serde_json::from_str(row.get("schedule")).map_err(err)?;
                let index = u32::try_from(row.get::<i64, _>("next_index")).map_err(err)?;
                let due = schedule.occurrence(index).map(|original| {
                    row.get::<Option<String>, _>("postponed")
                        .unwrap_or(original)
                });
                Ok(RecurrenceItem {
                    id: row.get("id"),
                    template_id: row.get("template_id"),
                    schedule,
                    revision: row.get("revision"),
                    due,
                })
            })
            .collect()
    }

    pub(super) async fn save_recurrence(
        &mut self,
        id: Uuid,
        template: Uuid,
        revision: i64,
        schedule: RecurrenceSchedule,
    ) -> Result<String> {
        schedule.validate()?;
        if revision == 0
            && !self
                .movement_templates()
                .await?
                .iter()
                .any(|entry| entry.id == template)
        {
            return Err("La plantilla del movimiento ya no está disponible.".into());
        }
        let id = id.to_string();
        let schedule = serde_json::to_string(&schedule).map_err(err)?;
        let affected = if revision == 0 {
            sqlx::query("INSERT INTO recurring_movements(id,template_id,schedule,next_index,revision) VALUES(?,?,?,0,1) ON CONFLICT(id) DO NOTHING")
                .bind(&id).bind(template.to_string()).bind(&schedule).execute(&mut self.conn).await.map_err(err)?
        } else {
            // Once generated, the cadence and its anchor remain immutable.
            let original: String = sqlx::query_scalar("SELECT schedule FROM recurring_movements WHERE id=? AND revision=? AND template_id=?")
                .bind(&id).bind(revision).bind(template.to_string()).fetch_optional(&mut self.conn).await.map_err(err)?
                .ok_or("NEXORA_CONFLICT:La recurrencia ha cambiado.")?;
            let mut original: RecurrenceSchedule = serde_json::from_str(&original).map_err(err)?;
            let patch: RecurrenceSchedule = serde_json::from_str(&schedule).map_err(err)?;
            original.paused = patch.paused;
            original.end = patch.end;
            original.validate()?;
            sqlx::query("UPDATE recurring_movements SET schedule=?,revision=revision+1 WHERE id=? AND revision=?")
                .bind(serde_json::to_string(&original).map_err(err)?).bind(&id).bind(revision).execute(&mut self.conn).await.map_err(err)?
        };
        if affected.rows_affected() != 1 {
            return Err("NEXORA_CONFLICT:La recurrencia ha cambiado.".into());
        }
        self.audit(None, "recurrencia guardada", None, Some(id.clone()))
            .await?;
        Ok(id)
    }

    pub(super) async fn handle_occurrence(
        &mut self,
        id: Uuid,
        revision: i64,
        action: OccurrenceAction,
    ) -> Result<String> {
        let id = id.to_string();
        let rule = sqlx::query("SELECT template_id,schedule,next_index,postponed FROM recurring_movements WHERE id=? AND revision=?")
            .bind(&id).bind(revision).fetch_optional(&mut self.conn).await.map_err(err)?
            .ok_or("NEXORA_CONFLICT:La recurrencia ha cambiado.")?;
        let schedule: RecurrenceSchedule =
            serde_json::from_str(rule.get("schedule")).map_err(err)?;
        let index = u32::try_from(rule.get::<i64, _>("next_index")).map_err(err)?;
        let original_due = schedule
            .occurrence(index)
            .filter(|_| !schedule.paused)
            .ok_or("No hay movimientos pendientes para esta regla.")?;
        let due = rule
            .get::<Option<String>, _>("postponed")
            .unwrap_or_else(|| original_due.clone());
        let today = Local::now().date_naive().to_string();
        if due > today {
            return Err("Esta ocurrencia todavía no ha vencido.".into());
        }
        if let OccurrenceAction::Postpone { date: ref future } = action {
            date(future)?;
            if future <= &today {
                return Err("Elige una fecha posterior a hoy.".into());
            }
            sqlx::query(
                "UPDATE recurring_movements SET postponed=?,revision=revision+1 WHERE id=?",
            )
            .bind(future)
            .bind(&id)
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
            self.audit(
                None,
                "recurrencia reprogramada",
                Some(due),
                Some(future.into()),
            )
            .await?;
            return Ok(id);
        }
        let pending = match action {
            OccurrenceAction::Record {
                date,
                cents,
                allocations,
            } => Some((date, cents, allocations, None)),
            OccurrenceAction::ReviewedRecord {
                date,
                cents,
                allocations,
                category,
                template_version,
            } => Some((date, cents, allocations, Some((category, template_version)))),
            _ => None,
        };
        let movement = if let Some((day, cents, allocations, reviewed)) = pending {
            date(&day)?;
            if day > today {
                return Err("Confirma el movimiento cuando exista el cobro o pago real.".into());
            }
            amount(&cents, false)?;
            let template_id: String = rule.get("template_id");
            let template = self
                .movement_templates()
                .await?
                .into_iter()
                .find(|t| t.id.to_string() == template_id)
                .ok_or("La plantilla ya no existe.")?;
            let category = self
                .category_settings()
                .await?
                .preferred(&template.draft.category)
                .to_owned();
            if reviewed
                .is_some_and(|(name, version)| name != category || version != template.version)
            {
                return Err("NEXORA_CONFLICT:La categoría o la plantilla ha cambiado. Vuelve a revisar el vencimiento.".into());
            }
            let mut template = template.draft;
            let boxes = self.boxes().await?;
            if template.kind.is_outgoing() {
                // The box is a label: retiring it must not block a payment.
                template
                    .boxes
                    .retain(|id| boxes.iter().any(|b| &b.id == id && b.active));
            }
            template.validate(&boxes, true)?;
            let allocated =
                template.kind == Kind::Collection && (template.boxes.len() == 1 || template.split);
            let allocations = if allocated && template.boxes.len() == 1 {
                vec![Allocation {
                    box_id: template.boxes[0].clone(),
                    cents: cents.clone(),
                }]
            } else if allocated {
                allocations.unwrap_or(template.allocations)
            } else {
                template.allocations
            };
            let entry = Entry {
                id: String::new(),
                date: day,
                position: 0,
                kind: template.kind,
                concept: if template.concept.is_empty() {
                    template.name
                } else {
                    template.concept
                },
                cents,
                notes: template.notes,
                category,
                boxes: template.boxes,
                allocations,
                allocated,
                voided: false,
                version: 0,
                created_at: String::new(),
                updated_at: String::new(),
            };
            Some(self.save_entry(entry, None, None).await?)
        } else {
            None
        };
        sqlx::query("INSERT INTO recurrence_history(rule_id,occurrence,due,effective_due,movement) VALUES(?,?,?,?,?)")
            .bind(&id).bind(i64::from(index)).bind(&original_due).bind(&due).bind(&movement).execute(&mut self.conn).await.map_err(err)?;
        sqlx::query("UPDATE recurring_movements SET next_index=next_index+1,postponed=NULL,revision=revision+1 WHERE id=?")
            .bind(&id).execute(&mut self.conn).await.map_err(err)?;
        self.audit(
            movement.as_deref(),
            "ocurrencia recurrente",
            Some(original_due),
            Some(due),
        )
        .await?;
        Ok(movement.unwrap_or(id))
    }
}

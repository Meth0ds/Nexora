use super::{err, Action, ReportPreferences, Store};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
struct PreviousPreferences {
    alerts: BookAlerts,
    check_updates: bool,
    report: Option<ReportPreferences>,
}
use crate::domain::{amount, BookAlerts, Result};

fn validate(alerts: &BookAlerts) -> Result<()> {
    if !alerts.minimum.is_empty() {
        amount(&alerts.minimum, true)?;
    }
    let time = &alerts.closing_time;
    if !time.is_empty()
        && (time.len() != 5 || chrono::NaiveTime::parse_from_str(time, "%H:%M").is_err())
    {
        return Err("Indica una hora válida para el recordatorio.".into());
    }
    Ok(())
}

impl Store {
    pub(super) async fn book_alerts(&mut self) -> Result<BookAlerts> {
        let value = sqlx::query_as::<_, (i64, String, String)>(
            "SELECT revision,minimum,closing_time FROM book_alerts WHERE id=1",
        )
        .fetch_optional(&mut self.conn)
        .await
        .map_err(err)?;
        let (revision, minimum, closing_time) = value.unwrap_or_default();
        let alerts = BookAlerts {
            revision,
            minimum,
            closing_time,
        };
        validate(&alerts)?;
        Ok(alerts)
    }

    // Keep the snapshot in the same transaction as the reset. A retry of
    // either operation returns its original receipt without a second write.
    pub(super) async fn reset_preferences(&mut self, revision: i64) -> Result<String> {
        let before = PreviousPreferences {
            alerts: self.book_alerts().await?,
            check_updates: self
                .settings()
                .await?
                .ok_or("Falta el libro.")?
                .check_updates,
            report: self.report_preferences().await?,
        };
        if before.alerts.revision != revision {
            return Err("NEXORA_CONFLICT:Los avisos han cambiado. Actualiza el libro.".into());
        }
        self.save_alerts(before.alerts.clone(), true, true).await?;
        serde_json::to_string(&before).map_err(err)
    }

    pub(super) async fn undo_preferences(&mut self, reset: Uuid, revision: i64) -> Result<String> {
        let receipt = self
            .workflow_result(&Action::ResetPreferences {
                operation: reset,
                revision,
            })
            .await?
            .ok_or("No se encuentra el restablecimiento en este libro.")?;
        let mut before: PreviousPreferences = serde_json::from_str(&receipt).map_err(err)?;
        let current = self.book_alerts().await?;
        let mut settings = self.settings().await?.ok_or("Falta el libro.")?;
        if revision.checked_add(1) != Some(current.revision)
            || !current.minimum.is_empty()
            || !current.closing_time.is_empty()
            || !settings.check_updates
            || self.report_preferences().await?.is_some()
        {
            return Err("NEXORA_CONFLICT:Las preferencias han cambiado. Se conservan los cambios posteriores.".into());
        }
        if !before.check_updates {
            settings.check_updates = false;
            self.save_settings(settings).await?;
        }
        if let Some(report) = before.report {
            let value = serde_json::to_string(&report).map_err(err)?;
            sqlx::query("INSERT INTO report_profiles(id,value) VALUES(1,?)")
                .bind(&value)
                .execute(&mut self.conn)
                .await
                .map_err(err)?;
            self.audit(None, "recuperar preferencias de informe", None, Some(value))
                .await?;
        }
        before.alerts.revision = current.revision;
        self.save_alerts(before.alerts, false, true).await?;
        serde_json::to_string(&self.book_alerts().await?).map_err(err)
    }

    pub(super) async fn save_alerts(
        &mut self,
        mut alerts: BookAlerts,
        reset: bool,
        advance: bool,
    ) -> Result<String> {
        validate(&alerts)?;
        let mut settings = self
            .settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        let old = self.book_alerts().await?;
        if alerts.revision != old.revision {
            return Err("NEXORA_CONFLICT: Los avisos han cambiado. Actualiza el libro.".into());
        }
        if reset {
            alerts.minimum.clear();
            alerts.closing_time.clear();
            if !settings.check_updates {
                settings.check_updates = true;
                self.save_settings(settings).await?;
            }
            if let Some(previous) = self.report_preferences().await? {
                sqlx::query("DELETE FROM report_profiles WHERE id=1")
                    .execute(&mut self.conn)
                    .await
                    .map_err(err)?;
                self.audit(
                    None,
                    "restablecer preferencias de informe",
                    Some(serde_json::to_string(&previous).map_err(err)?),
                    None,
                )
                .await?;
            }
        }
        if advance || alerts != old {
            alerts.revision = old.revision.checked_add(1).ok_or("Revisión inválida.")?;
            sqlx::query("INSERT INTO book_alerts(id,revision,minimum,closing_time) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,minimum=excluded.minimum,closing_time=excluded.closing_time")
                .bind(alerts.revision).bind(&alerts.minimum).bind(&alerts.closing_time)
                .execute(&mut self.conn).await.map_err(err)?;
            self.audit(
                None,
                "avisos del libro",
                Some(serde_json::to_string(&old).map_err(err)?),
                Some(serde_json::to_string(&alerts).map_err(err)?),
            )
            .await?;
        }
        Ok("book_alerts".into())
    }
}

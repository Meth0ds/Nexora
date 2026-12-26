use crate::domain::*;
use crate::store::{
    backups::prepare_backup_directory, err, ReportKind, ReportPreferencesPatch, Store,
};
use std::path::Path;
use uuid::Uuid;

impl Store {
    pub(super) async fn save_report_preferences(
        &mut self,
        changes: ReportPreferencesPatch,
    ) -> Result<String> {
        self.settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        let old = self.report_preferences().await?;
        let existing = old.clone().unwrap_or_default();
        let preferences = changes.merge(existing.clone());
        if preferences.kind.parse::<ReportKind>().is_err()
            || !["A4", "A3"].contains(&preferences.paper.as_str())
        {
            return Err("Preferencias de informe inválidas.".into());
        }
        if existing == preferences {
            return Ok("report_preferences".into());
        }
        let before = old
            .map(|p| serde_json::to_string(&p))
            .transpose()
            .map_err(err)?;
        let value = serde_json::to_string(&preferences).map_err(err)?;
        sqlx::query("INSERT INTO report_profiles(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value").bind(&value).execute(&mut self.conn).await.map_err(err)?;
        self.audit(None, "preferencias de informe", before, Some(value))
            .await?;
        Ok("report_preferences".into())
    }

    pub(super) async fn initialize_book(
        &mut self,
        mut settings: Settings,
        boxes: Vec<CashBox>,
        confirm_zero: bool,
    ) -> Result<String> {
        if self.settings().await?.is_some() {
            return Err("El libro ya está configurado.".into());
        }
        settings.business = settings.business.trim().into();
        validate_settings(&settings)?;
        if amount(&settings.opening_cents, true)? == 0 && !confirm_zero {
            return Err("apertura: Confirma que empiezas con cero euros.".into());
        }
        if boxes.len() != 5 {
            return Err("Confirma las cinco cajas iniciales.".into());
        }
        validate_boxes(&boxes)?;
        prepare_backup_directory(Path::new(&settings.backup_dir)).await?;
        for b in boxes {
            sqlx::query("INSERT INTO cash_boxes(id,name,active) VALUES(?,?,?)")
                .bind(b.id)
                .bind(b.name.trim())
                .bind(b.active)
                .execute(&mut self.conn)
                .await
                .map_err(err)?;
        }
        let json = serde_json::to_string(&settings).map_err(err)?;
        sqlx::query("INSERT INTO settings(id,value) VALUES(1,?)")
            .bind(&json)
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        self.audit(None, "apertura", None, Some(json)).await?;
        Ok("settings".into())
    }

    pub(in crate::store) async fn save_settings(
        &mut self,
        mut settings: Settings,
    ) -> Result<String> {
        let old = self
            .settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        settings.business = settings.business.trim().into();
        validate_settings(&settings)?;
        let too_early: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM journal_entries WHERE date<?)")
                .bind(&settings.opening_date)
                .fetch_one(&mut self.conn)
                .await
                .map_err(err)?;
        if too_early {
            return Err(
                "fecha: La apertura no puede ser posterior a movimientos existentes.".into(),
            );
        }
        if settings.opening_date > old.opening_date {
            let previous_close: bool =
                sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM day_closures WHERE date<?)")
                    .bind(&settings.opening_date)
                    .fetch_one(&mut self.conn)
                    .await
                    .map_err(err)?;
            if previous_close {
                return Err(
                    "fecha: La apertura no puede ser posterior a un arqueo de cierre registrado."
                        .into(),
                );
            }
        }
        // A consistent backup was created before BEGIN IMMEDIATE.
        let json = serde_json::to_string(&settings).map_err(err)?;
        sqlx::query("UPDATE settings SET value=? WHERE id=1")
            .bind(&json)
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        self.audit(
            None,
            "ajustes",
            Some(serde_json::to_string(&old).map_err(err)?),
            Some(json),
        )
        .await?;
        if old.opening_cents != settings.opening_cents || old.opening_date != settings.opening_date
        {
            self.mark_changed_closures(&settings.opening_date, None)
                .await?;
        }
        if old.backup_dir != settings.backup_dir {
            self.auto_day = None;
            self.clear_backup_error();
        }
        Ok("settings".into())
    }

    pub(super) async fn save_box(&mut self, mut cash_box: CashBox) -> Result<String> {
        self.settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        cash_box.name = cash_box.name.trim().into();
        let boxes = self.boxes().await?;
        let old = boxes.iter().find(|b| b.id == cash_box.id);
        if old.is_none() {
            cash_box.id = Uuid::new_v4().to_string();
        }
        let mut next: Vec<_> = boxes
            .iter()
            .filter(|b| b.id != cash_box.id)
            .cloned()
            .collect();
        next.push(cash_box.clone());
        validate_boxes(&next)?;
        sqlx::query("INSERT INTO cash_boxes(id,name,active) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,active=excluded.active").bind(&cash_box.id).bind(&cash_box.name).bind(cash_box.active).execute(&mut self.conn).await.map_err(err)?;
        self.audit(
            None,
            "caja",
            old.map(serde_json::to_string).transpose().map_err(err)?,
            Some(serde_json::to_string(&cash_box).map_err(err)?),
        )
        .await?;
        Ok(cash_box.id)
    }
}

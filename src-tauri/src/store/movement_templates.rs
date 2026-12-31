use super::{err, Store};
use crate::domain::{amount, Allocation, CashBox, Kind, Result};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::HashSet;
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

const STALE: &str =
    "NEXORA_CONFLICT:La plantilla ha cambiado. Actualiza la lista antes de continuar.";

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct MovementTemplateDraft {
    pub name: String,
    pub kind: Kind,
    pub concept: String,
    pub category: String,
    pub notes: String,
    pub boxes: Vec<String>,
    pub split: bool,
    pub fixed_cents: Option<String>,
    pub allocations: Vec<Allocation>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct MovementTemplate {
    pub id: Uuid,
    pub version: i64,
    #[serde(flatten)]
    pub draft: MovementTemplateDraft,
}

impl MovementTemplateDraft {
    pub(super) fn validate(&self, boxes: &[CashBox], active_only: bool) -> Result<()> {
        if self.name.is_empty() || self.name.chars().count() > 100 {
            return Err("Escribe un nombre de hasta 100 caracteres para la plantilla.".into());
        }
        if self.kind.is_adjustment() {
            return Err("Los ajustes del fondo se registran desde su formulario.".into());
        }
        if self.concept.chars().count() > 500
            || (self.kind != Kind::Collection && self.concept.is_empty())
        {
            return Err("Escribe un concepto de hasta 500 caracteres.".into());
        }
        if self.category.chars().count() > 100 || self.notes.chars().count() > 5000 {
            return Err("La categoría o las observaciones son demasiado largas.".into());
        }
        let total = self
            .fixed_cents
            .as_deref()
            .map(|value| amount(value, false))
            .transpose()?;
        if self.kind != Kind::Collection {
            if self.split || !self.allocations.is_empty() {
                return Err("Solo las plantillas de recaudación se reparten entre cajas.".into());
            }
            return match self.boxes.as_slice() {
                [] => Ok(()),
                [id] if self.kind.is_outgoing() => boxes
                    .iter()
                    .any(|b| &b.id == id && (b.active || !active_only))
                    .then_some(())
                    .ok_or_else(|| "Elige una caja activa o deja la salida sin caja.".into()),
                _ => Err("Una plantilla de salida admite una sola caja.".into()),
            };
        }
        let selected: HashSet<_> = self.boxes.iter().collect();
        if selected.is_empty()
            || selected.len() != self.boxes.len()
            || selected.iter().any(|id| {
                !boxes
                    .iter()
                    .any(|b| &b.id == *id && (b.active || !active_only))
            })
        {
            return Err("Selecciona cajas activas para la plantilla.".into());
        }
        if selected.len() == 1 && !self.split {
            return Err("El importe de una sola caja debe quedar atribuido.".into());
        }
        if let Some(total) = total.filter(|_| self.split && selected.len() > 1) {
            let allocation_boxes: HashSet<_> =
                self.allocations.iter().map(|item| &item.box_id).collect();
            if allocation_boxes != selected || self.allocations.len() != selected.len() {
                return Err("Introduce un importe por cada caja seleccionada.".into());
            }
            let mut sum = 0i64;
            for item in &self.allocations {
                sum = sum
                    .checked_add(amount(&item.cents, false)?)
                    .ok_or("El reparto supera el importe máximo.")?;
            }
            if sum != total {
                return Err("El reparto debe coincidir con el importe de la plantilla.".into());
            }
        } else if !self.allocations.is_empty() {
            return Err("Elimina los importes por caja que ya no se aplican.".into());
        }
        Ok(())
    }
}

fn write_error(error: sqlx::Error) -> String {
    if error
        .as_database_error()
        .is_some_and(|db| db.is_unique_violation())
    {
        return "Ya hay una plantilla con ese nombre.".into();
    }
    err(error)
}

impl Store {
    pub async fn movement_templates(&mut self) -> Result<Vec<MovementTemplate>> {
        sqlx::query("SELECT id,version,details FROM movement_templates ORDER BY name_key,id")
            .fetch_all(&mut self.conn)
            .await
            .map_err(err)?
            .into_iter()
            .map(|row| {
                let id: String = row.get("id");
                let details: String = row.get("details");
                Ok(MovementTemplate {
                    id: Uuid::parse_str(&id).map_err(err)?,
                    version: row.get("version"),
                    draft: serde_json::from_str(&details).map_err(err)?,
                })
            })
            .collect()
    }

    pub(super) async fn save_movement_template(
        &mut self,
        id: Option<Uuid>,
        version: Option<i64>,
        mut draft: MovementTemplateDraft,
    ) -> Result<String> {
        self.settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        draft.name = draft.name.trim().nfc().collect();
        draft.concept = draft.concept.trim().to_owned();
        draft.category = draft.category.trim().to_owned();
        draft.validate(&self.boxes().await?, true)?;
        let name_key: String = draft.name.to_lowercase().nfc().collect();
        let details = serde_json::to_string(&draft).map_err(err)?;
        match (id, version) {
            (None, None) => {
                let id = Uuid::new_v4().to_string();
                sqlx::query(
                    "INSERT INTO movement_templates (id,name_key,version,details) VALUES (?,?,1,?)",
                )
                .bind(&id)
                .bind(name_key)
                .bind(details)
                .execute(&mut self.conn)
                .await
                .map_err(write_error)?;
                Ok(id)
            }
            (Some(id), Some(version)) => {
                let id = id.to_string();
                let result = sqlx::query("UPDATE movement_templates SET name_key=?,version=version+1,details=? WHERE id=? AND version=?")
                    .bind(name_key).bind(details).bind(&id).bind(version)
                    .execute(&mut self.conn).await.map_err(write_error)?;
                if result.rows_affected() != 1 {
                    return Err(STALE.into());
                }
                Ok(id)
            }
            _ => Err(STALE.into()),
        }
    }

    pub(super) async fn delete_movement_template(
        &mut self,
        id: Uuid,
        version: i64,
    ) -> Result<String> {
        let id = id.to_string();
        let payload: String = sqlx::query_scalar("SELECT json_set(details,'$.id',id,'$.version',version) FROM movement_templates WHERE id=? AND version=?")
            .bind(&id).bind(version).fetch_optional(&mut self.conn).await.map_err(err)?.ok_or(STALE)?;
        self.recycle("template", &payload).await?;
        let result = sqlx::query("DELETE FROM movement_templates WHERE id=? AND version=?")
            .bind(&id)
            .bind(version)
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        if result.rows_affected() != 1 {
            return Err(STALE.into());
        }
        Ok(id)
    }
}

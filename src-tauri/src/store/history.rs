use super::{err, now, Store};
use crate::domain::*;
use chrono::DateTime;
use sha2::{Digest, Sha256};
use sqlx::{sqlite::SqliteRow, QueryBuilder, Row};

const PAGE_SIZE: i64 = 50;
pub(super) const STALE_HISTORY: &str =
    "NEXORA_CONFLICT:El movimiento o su historial ha cambiado. Vuelve a revisar la recuperación.";

impl Audit {
    pub(super) fn from_row(row: &SqliteRow) -> Self {
        Self {
            id: row.get("id"),
            entry_id: row.get("entry_id"),
            occurred_at: row.get("occurred_at"),
            action: row.get("action"),
            before_json: row.get("before_json"),
            after_json: row.get("after_json"),
            operation_id: row.get("operation_id"),
            context: row
                .get::<Option<String>, _>("context_json")
                .and_then(|json| serde_json::from_str(&json).ok()),
        }
    }
}

// SQLite's lower() only handles ASCII. Include the Spanish letters used in
// concepts and treat the query as literal text rather than a LIKE pattern.
pub(super) fn spanish_search_sql(expression: &str) -> String {
    // Match the composed and decomposed forms of Spanish text from any keyboard.
    // Preserve ñ as its own letter while treating accents on vowels as optional.
    let mut result = format!(
        "replace(replace(replace(replace({expression},'N'||char(771),'ñ'),'n'||char(771),'ñ'),char(769),''),char(776),'')"
    );
    for (letters, plain) in [
        ("Áá", "a"),
        ("Éé", "e"),
        ("Íí", "i"),
        ("Óó", "o"),
        ("ÚúÜü", "u"),
        ("Ñ", "ñ"),
    ] {
        for letter in letters.chars() {
            result = format!("replace({result},'{letter}','{plain}')");
        }
    }
    format!("lower({result})")
}

impl Store {
    pub(super) async fn write_audit(
        &mut self,
        entry_id: Option<&str>,
        action: &str,
        before: Option<String>,
        after: Option<String>,
        operation: Option<(&str, &str, &str)>,
        context: Option<AuditContext>,
    ) -> Result<()> {
        sqlx::query(
            "INSERT INTO audit_events(entry_id,occurred_at,action,before_json,after_json,operation_id,primary_entry_id,context_json)
             VALUES(?,?,?,?,?,?,?,?)",
        )
        .bind(entry_id)
        .bind(operation.map_or_else(now, |(_, _, time)| time.to_owned()))
        .bind(action)
        .bind(before)
        .bind(after)
        .bind(operation.map(|(id, _, _)| id))
        .bind(operation.map(|(_, entry, _)| entry))
        .bind(context.map(|value| serde_json::to_string(&value)).transpose().map_err(err)?)
        .execute(&mut self.conn)
        .await
        .map_err(err)?;
        Ok(())
    }

    pub(super) async fn audit_movement(
        &mut self,
        before: Option<&Entry>,
        after: &Entry,
        boxes: Vec<CashBox>,
        action: &str,
        recovery: Option<(i64, HistorySide)>,
    ) -> Result<()> {
        let boxes = boxes
            .into_iter()
            .filter_map(|cash_box| {
                (after.boxes.contains(&cash_box.id)
                    || before.is_some_and(|entry| entry.boxes.contains(&cash_box.id)))
                .then_some((cash_box.id, cash_box.name))
            })
            .collect();
        self.write_audit(
            Some(&after.id),
            action,
            before.map(serde_json::to_string).transpose().map_err(err)?,
            Some(serde_json::to_string(after).map_err(err)?),
            None,
            Some(AuditContext {
                boxes: Some(boxes),
                restored_from: recovery.map(|(id, _)| id),
                restored_side: recovery.map(|(_, side)| side),
            }),
        )
        .await
    }

    pub async fn query_history(&mut self, query: HistoryQuery) -> Result<HistoryPage> {
        let parse = |value: &str| {
            DateTime::parse_from_rfc3339(value)
                .map_err(|_| "Introduce fechas válidas para consultar el historial.")
        };
        let from = query.from.as_deref().map(parse).transpose()?;
        let until = query.until.as_deref().map(parse).transpose()?;
        if matches!((from, until), (Some(start), Some(end)) if start >= end) {
            return Err("La fecha final debe ser igual o posterior a la inicial.".into());
        }
        if query.text.chars().count() > 200 || query.actions.len() > 16 {
            return Err("Acorta la búsqueda del historial.".into());
        }
        let mut sql = QueryBuilder::new(
            "SELECT e.*, CASE WHEN operation_id IS NULL THEN 1 ELSE
             (SELECT COUNT(*) FROM audit_events WHERE operation_id=e.operation_id)
             END AS affected_count FROM audit_events e WHERE 1=1",
        );
        if let Some(id) = &query.entry_id {
            sql.push(" AND e.entry_id=").push_bind(id);
        } else {
            // Keep each order operation in the page containing its representative.
            sql.push(" AND (e.operation_id IS NULL OR e.id=COALESCE(
                (SELECT MAX(linked.id) FROM audit_events linked
                 WHERE linked.operation_id=e.operation_id AND linked.entry_id=e.primary_entry_id),
                (SELECT MAX(linked.id) FROM audit_events linked WHERE linked.operation_id=e.operation_id)))");
        }
        if let Some(before) = query.before {
            sql.push(" AND e.id<").push_bind(before);
        }
        if let Some(from) = &query.from {
            sql.push(" AND julianday(e.occurred_at)>=julianday(")
                .push_bind(from)
                .push(")");
        }
        if let Some(until) = &query.until {
            sql.push(" AND julianday(e.occurred_at)<julianday(")
                .push_bind(until)
                .push(")");
        }
        if !query.actions.is_empty() {
            let mut list = sql.push(" AND e.action IN (").separated(",");
            for action in &query.actions {
                list.push_bind(action);
            }
            list.push_unseparated(")");
        }
        let day_events =
            "e.entry_id IS NULL AND e.action IN ('cierre de jornada','cierre revisado',
            'reapertura de jornada','cierre pendiente de revisión','clave de jornada recuperada')";
        if query.day_events_only {
            sql.push(" AND ").push(day_events);
        }
        if let Some(day) = &query.accounting_date {
            crate::domain::date(day)?;
            sql.push(" AND ((").push(day_events)
                .push(" AND CASE WHEN json_valid(e.after_json) THEN json_extract(e.after_json,'$.date') END=")
                .push_bind(day).push(")");
            if !query.day_events_only {
                sql.push(" OR EXISTS (SELECT 1 FROM audit_events a
                    WHERE (a.id=e.id OR (e.operation_id IS NOT NULL AND a.operation_id=e.operation_id))
                    AND a.entry_id IS NOT NULL
                    AND (json_extract(CASE WHEN json_valid(a.before_json) THEN a.before_json END,'$.date')=")
                    .push_bind(day)
                    .push(" OR json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json END,'$.date')=")
                    .push_bind(day)
                    .push("))");
            }
            sql.push(")");
        }
        if let Some(box_id) = &query.box_id {
            sql.push(" AND EXISTS (SELECT 1 FROM audit_events a
                WHERE (a.id=e.id OR (e.operation_id IS NOT NULL AND a.operation_id=e.operation_id))
                AND ((a.entry_id IS NULL AND a.action='caja' AND
                    (json_extract(CASE WHEN json_valid(a.before_json) THEN a.before_json END,'$.id')=")
                .push_bind(box_id)
                .push(" OR json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json END,'$.id')=")
                .push_bind(box_id)
                .push(")) OR EXISTS (SELECT 1 FROM json_each(
                    CASE WHEN json_valid(a.before_json) THEN a.before_json END,'$.boxes') b WHERE b.value=")
                .push_bind(box_id)
                .push(") OR EXISTS (SELECT 1 FROM json_each(
                    CASE WHEN json_valid(a.after_json) THEN a.after_json END,'$.boxes') b WHERE b.value=")
                .push_bind(box_id)
                .push(")))");
        }
        if !query.text.trim().is_empty() {
            let concepts = "coalesce(j.concept,'') || char(10) ||
                coalesce(json_extract(CASE WHEN json_valid(a.before_json) THEN a.before_json END,'$.concept'),'') || char(10) ||
                coalesce(json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json END,'$.concept'),'')";
            let needle = spanish_search_sql("?");
            let (prefix, suffix) = needle.split_once('?').expect("history search placeholder");
            sql.push(" AND EXISTS (SELECT 1 FROM audit_events a LEFT JOIN journal_entries j ON j.id=a.entry_id
                WHERE (a.id=e.id OR (e.operation_id IS NOT NULL AND a.operation_id=e.operation_id))
                AND instr(")
                .push(spanish_search_sql(concepts))
                .push(",")
                .push(prefix)
                .push_bind(query.text.trim())
                .push(suffix)
                .push(")>0)");
        }
        sql.push(" ORDER BY e.id DESC LIMIT ")
            .push_bind(PAGE_SIZE + 1);
        let rows = sql.build().fetch_all(&mut self.conn).await.map_err(err)?;
        let items: Vec<_> = rows
            .iter()
            .take(PAGE_SIZE as usize)
            .map(|row| HistoryItem {
                event: Audit::from_row(row),
                affected_count: row.get("affected_count"),
            })
            .collect();
        let next_before = (rows.len() as i64 > PAGE_SIZE)
            .then(|| items.last().expect("full history page").event.id);
        let current = if let Some(id) = &query.entry_id {
            self.entry_by_id(id).await?
        } else {
            None
        };
        Ok(HistoryPage {
            items,
            next_before,
            current,
        })
    }

    pub async fn history_order(&mut self, operation: &str) -> Result<Vec<Audit>> {
        let rows = sqlx::query(
            "SELECT * FROM audit_events WHERE operation_id=? ORDER BY entry_id=primary_entry_id DESC,id",
        )
        .bind(operation)
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?;
        Ok(rows.iter().map(Audit::from_row).collect())
    }

    pub async fn preview_history_recovery(
        &mut self,
        mut selection: HistoryRecoverySelection,
    ) -> Result<HistoryRecoveryPreview> {
        selection.fields.sort_unstable();
        selection.fields.dedup();
        if selection.fields.is_empty() {
            return Err("Selecciona al menos un campo para recuperar.".into());
        }
        let event = sqlx::query("SELECT * FROM audit_events WHERE id=? AND entry_id=?")
            .bind(selection.event_id)
            .bind(&selection.entry_id)
            .fetch_optional(&mut self.conn)
            .await
            .map_err(err)?
            .as_ref()
            .map(Audit::from_row)
            .ok_or(STALE_HISTORY)?;
        if !matches!(
            event.action.as_str(),
            "creación" | "edición" | "recuperación de valores"
        ) {
            return Err("Elige una versión de una creación o edición del movimiento.".into());
        }
        let snapshot = match selection.side {
            HistorySide::Before => &event.before_json,
            HistorySide::After => &event.after_json,
        };
        let historical: Entry = snapshot
            .as_ref()
            .and_then(|json| serde_json::from_str(json).ok())
            .filter(|entry: &Entry| entry.id == selection.entry_id && !entry.voided)
            .ok_or("Esta versión no contiene valores que se puedan recuperar.")?;
        let current = self
            .entry_by_id(&selection.entry_id)
            .await?
            .ok_or(STALE_HISTORY)?;
        if current.voided {
            return Err("Recupera el movimiento anulado antes de recuperar sus valores.".into());
        }
        let mut proposed = current.clone();
        let collection = current.kind == Kind::Collection || historical.kind == Kind::Collection;
        for field in &selection.fields {
            match field {
                HistoryField::Date => proposed.date.clone_from(&historical.date),
                HistoryField::Concept => proposed.concept = historical.concept.trim().into(),
                HistoryField::Category => proposed.category = historical.category.trim().into(),
                HistoryField::Notes => proposed.notes.clone_from(&historical.notes),
                HistoryField::Amount if !collection => proposed.cents.clone_from(&historical.cents),
                HistoryField::Cash => {
                    proposed.kind.clone_from(&historical.kind);
                    if collection {
                        proposed.cents.clone_from(&historical.cents);
                        proposed.boxes.clone_from(&historical.boxes);
                        proposed.allocations.clone_from(&historical.allocations);
                        proposed.allocated = historical.allocated;
                    } else if historical.kind.is_outgoing() {
                        proposed.boxes.clone_from(&historical.boxes);
                    }
                }
                HistoryField::Amount => return Err(
                    "Recupera el importe junto con la procedencia y el desglose de la recaudación."
                        .into(),
                ),
            }
        }
        let state = |entry| serde_json::to_vec(entry).map_err(err);
        let current_json = state(&current)?;
        let proposed_json = state(&proposed)?;
        if current_json == proposed_json {
            return Err("Los valores seleccionados ya coinciden con el movimiento actual.".into());
        }
        let settings = self
            .settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        validate_entry(&proposed, &settings, &self.boxes().await?, Some(&current))?;
        proposed.position = self.entry_position(&proposed.date, Some(&current)).await?;
        let signed = |entry: &Entry| -> Result<i128> {
            Ok(i128::from(amount(&entry.cents, false)?) * i128::from(entry.kind.sign()))
        };
        let delta_cents = (signed(&proposed)? - signed(&current)?).to_string();
        let reviewed = serde_json::to_vec(&(selection, event, &current, &proposed)).map_err(err)?;
        let preview = format!("{:x}", Sha256::digest(reviewed));
        Ok(HistoryRecoveryPreview {
            preview,
            current,
            proposed,
            delta_cents,
        })
    }
}

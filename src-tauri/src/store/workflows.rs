use super::day_protection::{DayAccessEvent, DayProtectionChange, DayProtectionMode};
use super::{err, now, Action, CashCountDraft, Store};
use crate::domain::{amount, date, validate_query, Query, Result};
use chrono::{Datelike, Days, Local, Months, NaiveDate};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::Row;
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedQuery {
    pub id: Uuid,
    pub name: String,
    pub pinned: bool,
    pub period: QueryPeriod,
    pub query: Query,
    pub revision: i64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QueryPeriod {
    Fixed,
    Today,
    CurrentMonth,
    PreviousMonth,
}

#[derive(Serialize)]
pub struct SavedQueryResult {
    pub item: SavedQuery,
    pub resolved: Query,
    pub missing_boxes: Vec<String>,
}

#[derive(Serialize)]
pub struct DayReview {
    date: String,
    state: String,
    revision: i64,
    opening_cents: String,
    expected_cents: String,
    income_cents: String,
    outgoing_cents: String,
    adjustment_cents: String,
    pending_count: usize,
    saved_cents: Option<String>,
    saved_counted_cents: Option<String>,
    original_expected: Option<String>,
    closed_at: Option<String>,
    reason: Option<String>,
    book_revision: Option<String>,
    protected: bool,
    box_count: Option<Vec<DayBoxSnapshot>>,
    access_log: Vec<DayAccessEvent>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloseDay {
    pub expected_revision: i64,
    pub book_revision: Option<String>,
    pub count: CashCountDraft,
    pub reason: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub box_count: Vec<DayBoxCount>,
    #[serde(default, skip_serializing_if = "DayProtectionMode::is_keep")]
    pub protection: DayProtectionMode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DayBoxCount {
    pub box_id: String,
    pub cents: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct DayBoxSnapshot {
    box_id: String,
    name: String,
    cents: String,
}

pub(super) fn validate_reopening_reason(reason: &str) -> Result<()> {
    if reason.trim().is_empty() || reason.trim().chars().count() > 500 {
        return Err("Escribe un motivo de hasta 500 caracteres para esta operación.".into());
    }
    Ok(())
}

impl Store {
    pub async fn day_review(&mut self, day: &str) -> Result<DayReview> {
        date(day)?;
        let settings = self
            .settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        if day < settings.opening_date.as_str() {
            return Err("La jornada es anterior a la apertura del libro.".into());
        }
        let view = self
            .query_view(Query {
                from: day.into(),
                to: day.into(),
                ..Query::default()
            })
            .await?;
        let old = sqlx::query("SELECT status,revision,closing_cents,counted_cents,closed_at,reason,box_count_json,password_verifier IS NOT NULL AS protected,
            (SELECT CASE WHEN json_valid(details) THEN details->>'$.expected_cents' END FROM cash_counts WHERE id=day_closures.cash_count_id) AS original_expected
            FROM day_closures WHERE date=?")
            .bind(day).fetch_optional(&mut self.conn).await.map_err(err)?;
        let totals = view.totals;
        let access_log = self.day_access_log(day).await?;
        Ok(DayReview {
            date: day.into(),
            protected: old.as_ref().is_some_and(|row| row.get::<bool, _>("protected")),
            box_count: old.as_ref().and_then(|row| row.get::<Option<String>, _>("box_count_json"))
                .map(|value| serde_json::from_str(&value)).transpose().map_err(err)?,
            access_log,
            state: old
                .as_ref()
                .map(|r| r.get("status"))
                .unwrap_or_else(|| "open".into()),
            revision: old.as_ref().map_or(0, |r| r.get("revision")),
            opening_cents: totals.opening_cents,
            expected_cents: totals.closing_cents,
            income_cents: totals.income_cents,
            outgoing_cents: totals.outgoing_cents,
            adjustment_cents: totals.adjustment_cents,
            pending_count: totals.pending_count,
            saved_cents: old
                .as_ref()
                .map(|r| r.get::<i64, _>("closing_cents").to_string()),
            original_expected: old.as_ref().and_then(|r| r.get("original_expected")),
            saved_counted_cents: old
                .as_ref()
                .map(|r| r.get::<i64, _>("counted_cents").to_string()),
            closed_at: old.as_ref().map(|r| r.get("closed_at")),
            reason: old.as_ref().map(|r| r.get("reason")),
            book_revision: sqlx::query_scalar("SELECT revision FROM backup_revision WHERE id=1")
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?,
        })
    }

    pub(super) async fn ensure_day_open(&mut self, day: &str) -> Result<()> {
        let protected: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM day_closures WHERE date=? AND status<>'open')",
        )
        .bind(day)
        .fetch_one(&mut self.conn)
        .await
        .map_err(err)?;
        if protected {
            return Err(format!(
                "NEXORA_DAY_CLOSED:Reabre la jornada del {day} antes de modificarla."
            ));
        }
        Ok(())
    }

    pub(super) async fn mark_changed_closures(&mut self, from: &str, movement: Option<&str>) -> Result<()> {
        let candidates: Vec<(String, i64, String, i64)> = sqlx::query_as(
            "SELECT date,closing_cents,status,revision FROM day_closures WHERE status<>'open' AND date>=? ORDER BY date",
        ).bind(from).fetch_all(&mut self.conn).await.map_err(err)?;
        if candidates.is_empty() {
            return Ok(());
        }
        let settings = self
            .settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        let opening = amount(&settings.opening_cents, true)?;
        let mut balance = self.fund_balance(opening, from, false).await?;
        let flows = sqlx::query_as::<_, (String, i64, String)>(
            "SELECT date,cents,kind FROM journal_entries WHERE date>=? AND date<=? AND voided=0 ORDER BY date,position,id",
        ).bind(from).bind(&candidates.last().unwrap().0).fetch_all(&mut self.conn).await.map_err(err)?;
        let mut changes = flows.into_iter().peekable();
        for (day, saved_balance, status, revision) in candidates {
            while changes.peek().is_some_and(|(date, _, _)| date <= &day) {
                let (_, cents, kind) = changes.next().unwrap();
                let outgoing = matches!(
                    kind.as_str(),
                    "expense" | "other_outgoing" | "adjustment_negative"
                );
                balance = balance
                    .checked_add(if outgoing { -cents } else { cents })
                    .ok_or("saldo: Se ha superado el límite de cálculo del libro.")?;
            }
            let previous = if status == "review" {
                sqlx::query_scalar::<_, String>(
                    "SELECT CAST(json_extract(after_json,'$.after') AS TEXT) FROM audit_events
                     WHERE entry_id IS NULL AND action='cierre pendiente de revisión'
                     AND CASE WHEN json_valid(after_json) THEN json_extract(after_json,'$.date') END=?
                     ORDER BY id DESC LIMIT 1",
                ).bind(&day).fetch_optional(&mut self.conn).await.map_err(err)?
                    .and_then(|value| value.parse::<i64>().ok())
            } else {
                Some(saved_balance)
            };
            if previous != Some(balance) && (status == "review" || balance != saved_balance) {
                sqlx::query("UPDATE day_closures SET status='review',revision=revision+1 WHERE date=?")
                    .bind(&day).execute(&mut self.conn).await.map_err(err)?;
                self.audit(None, "cierre pendiente de revisión",
                    Some(serde_json::json!({"date":day,"day_state":status,"revision":revision,"cents":saved_balance.to_string(),"expected_cents":previous.map(|value| value.to_string())}).to_string()),
                    Some(serde_json::json!({"date":day,"day_state":"review","revision":revision+1,"after":balance.to_string(),"expected_cents":balance.to_string(),"cents":saved_balance.to_string(),"movement_id":movement}).to_string())
                ).await?;
            }
        }
        Ok(())
    }

    pub(super) async fn close_day(&mut self, operation: Uuid, mut draft: CloseDay, protection: DayProtectionChange) -> Result<String> {
        let day = draft.count.date.clone();
        if day > Local::now().date_naive().to_string() {
            return Err("Puedes cerrar la jornada de hoy o una anterior.".into());
        }
        let report = self.day_review(&day).await?;
        if report.state == "closed"
            || report.revision != draft.expected_revision
            || report.book_revision != draft.book_revision
            || report.expected_cents != draft.count.expected_cents
        {
            return Err("NEXORA_CONFLICT:La jornada ha cambiado. Actualiza el recuento.".into());
        }
        let reason = draft.reason.trim();
        if reason.chars().count() > 500 {
            return Err("Las observaciones del cierre pueden tener hasta 500 caracteres.".into());
        }
        // Some denotes an explicitly selected adjustment, even when the user
        // leaves the optional notes blank.
        if let Some(adjustment_reason) = &mut draft.count.adjustment_reason {
            if adjustment_reason.trim().is_empty() {
                *adjustment_reason = "Diferencia del recuento de cierre".into();
            }
        }
        let counted = draft.count.validate()?;
        let box_count = self.validate_day_box_count(&draft.box_count, counted).await?;
        let expected = report.expected_cents.parse::<i64>().map_err(err)?;
        let action_reason = draft.count.adjustment_reason.as_deref();
        let adjustment = if report.state == "review" && action_reason.is_some() {
            return Err("Reabre la jornada antes de registrar un ajuste.".into());
        } else if let Some(adjustment_reason) = action_reason {
            Some(
                self.write_count_adjustment(&day, expected, counted, adjustment_reason)
                    .await?,
            )
        } else {
            None
        };
        let closing = if adjustment.is_some() {
            counted
        } else {
            expected
        };
        let opening = report.opening_cents.parse::<i64>().map_err(err)?;
        self.insert_cash_count(&draft.count, adjustment.as_deref())
            .await?;
        let breakdown = box_count.as_ref().map(serde_json::to_string).transpose().map_err(err)?;
        let timestamp = now();
        let before = self.day_closure_snapshot(&day).await?;
        sqlx::query("INSERT INTO day_closures(date,status,revision,opening_cents,closing_cents,counted_cents,cash_count_id,closed_at,reason,box_count_json)
            VALUES(?,'closed',?,?,?,?,?,?,?,?) ON CONFLICT(date) DO UPDATE SET
            status='closed',revision=excluded.revision,opening_cents=excluded.opening_cents,
            closing_cents=excluded.closing_cents,counted_cents=excluded.counted_cents,cash_count_id=excluded.cash_count_id,
            closed_at=excluded.closed_at,reason=excluded.reason,box_count_json=excluded.box_count_json")
            .bind(&day).bind(report.revision + 1).bind(opening).bind(closing).bind(counted)
            .bind(draft.count.id.to_string()).bind(&timestamp).bind(reason).bind(breakdown)
            .execute(&mut self.conn).await.map_err(err)?;
        let protected = match &protection {
            DayProtectionChange::Keep => report.protected,
            DayProtectionChange::Replace { .. } => true,
            DayProtectionChange::Remove => false,
        };
        let protection_change = match (&protection, report.protected) {
            (DayProtectionChange::Replace { .. }, false) => Some("Activada"),
            (DayProtectionChange::Replace { .. }, true) => Some("Cambiada"),
            (DayProtectionChange::Remove, true) => Some("Retirada"),
            _ => None,
        };
        self.apply_day_protection(&day, protection).await?;
        if report.protected && report.state == "review" { self.reset_day_attempts(&day).await?; }
        let event = serde_json::json!({
            "date": day, "operation": operation, "closed_at": timestamp, "revision":report.revision+1,
            "day_state":"closed","opening_cents":opening.to_string(),"expected_cents":expected.to_string(),
            "cents":closing.to_string(),"counted":counted.to_string(),"difference_cents":(i128::from(counted)-i128::from(expected)).to_string(),
            "reason":reason,"protected":protected,"protection_change":protection_change,
            "authorization": if report.protected && (report.state == "review" || !draft.protection.is_keep()) { Some("Clave de jornada") } else { None },
            "pending_count":report.pending_count,"cash_count_id":draft.count.id,"adjustment_id":adjustment,
            "denominations":draft.count.denominations,
            "box_count":box_count, "unassigned_cents": box_count.as_ref().map(|boxes| {
                (counted - boxes.iter().filter_map(|row| row.cents.parse::<i64>().ok()).sum::<i64>()).to_string()
            }),
        });
        let action = if report.state == "review" { "cierre revisado" } else { "cierre de jornada" };
        self.audit(None, action, before.map(|value| value.to_string()), Some(event.to_string())).await?;
        Ok(day)
    }

    async fn validate_day_box_count(&mut self, rows: &[DayBoxCount], counted: i64) -> Result<Option<Vec<DayBoxSnapshot>>> {
        if rows.is_empty() { return Ok(None); }
        let boxes = self.boxes().await?;
        if rows.len() > boxes.len() {
            return Err("Revisa las cajas indicadas en el desglose.".into());
        }
        let mut ids = std::collections::HashSet::new();
        let mut total = 0i64;
        let mut snapshot = Vec::with_capacity(rows.len());
        for row in rows {
            let cash_box = boxes.iter().find(|cash_box| cash_box.id == row.box_id)
                .ok_or("Hay una caja del desglose que ya no está disponible.")?;
            if !ids.insert(&row.box_id) { return Err("Una caja aparece dos veces en el desglose.".into()); }
            let cents = amount(&row.cents, true)?;
            total = total.checked_add(cents).filter(|total| *total <= counted)
                .ok_or("El desglose por caja supera el efectivo contado.")?;
            snapshot.push(DayBoxSnapshot { box_id: row.box_id.clone(), name: cash_box.name.clone(), cents: cents.to_string() });
        }
        Ok(Some(snapshot))
    }

    async fn day_closure_snapshot(&mut self, day: &str) -> Result<Option<serde_json::Value>> {
        let row = sqlx::query("SELECT status, revision, opening_cents, closing_cents, counted_cents, closed_at,
            reason, c.cash_count_id, c.password_verifier IS NOT NULL AS protected, c.box_count_json,
            k.adjustment_entry_id, k.details
            FROM day_closures c JOIN cash_counts k ON k.id=c.cash_count_id WHERE c.date=?")
            .bind(day).fetch_optional(&mut self.conn).await.map_err(err)?;
        let Some(row) = row else { return Ok(None); };
        let box_count = row.get::<Option<String>, _>("box_count_json")
            .map(|json| serde_json::from_str::<Vec<DayBoxSnapshot>>(&json)).transpose().map_err(err)?;
        let cash_count = serde_json::from_str::<CashCountDraft>(&row.get::<String, _>("details")).ok();
        Ok(Some(serde_json::json!({
            "date":day, "day_state":row.get::<String,_>("status"), "revision":row.get::<i64,_>("revision"),
            "opening_cents":row.get::<i64,_>("opening_cents").to_string(),
            "expected_cents":cash_count.as_ref().map(|value| &value.expected_cents),
            "denominations":cash_count.as_ref().and_then(|value| value.denominations.as_ref()),
            "cents":row.get::<i64,_>("closing_cents").to_string(),
            "counted":row.get::<i64,_>("counted_cents").to_string(),
            "closed_at":row.get::<String,_>("closed_at"), "reason":row.get::<String,_>("reason"),
            "cash_count_id":row.get::<String,_>("cash_count_id"),
            "adjustment_id":row.get::<Option<String>,_>("adjustment_entry_id"),
            "protected":row.get::<bool,_>("protected"), "box_count":box_count,
        })))
    }

    pub(super) async fn reopen_day(
        &mut self, operation: Uuid, day: String, revision: i64, reason: String, movement: Option<&str>,
    ) -> Result<String> {
        date(&day)?;
        validate_reopening_reason(&reason)?;
        let before = self.day_closure_snapshot(&day).await?;
        if sqlx::query("UPDATE day_closures SET status='open',revision=revision+1 WHERE date=? AND revision=? AND status<>'open'")
            .bind(&day).bind(revision).execute(&mut self.conn).await.map_err(err)?.rows_affected() != 1
        {
            return Err("NEXORA_CONFLICT:El cierre ha cambiado. Vuelve a abrir la jornada.".into());
        }
        let protected = before.as_ref().and_then(|value| value["protected"].as_bool()).unwrap_or(false);
        if protected { self.reset_day_attempts(&day).await?; }
        self.audit(None, "reapertura de jornada", before.map(|value| value.to_string()),
            Some(serde_json::json!({"date":day,"day_state":"open","reason":reason.trim(),"revision":revision+1,
                "operation":operation,"protected":protected,"movement_id":movement,
                "authorization":if protected { "Clave de jornada" } else { "Sin clave" }}).to_string())
        ).await?;
        Ok(day)
    }

    pub(super) async fn reset_day_protection(
        &mut self, operation: Uuid, day: String, revision: i64, reason: String, change: DayProtectionChange,
    ) -> Result<String> {
        validate_reopening_reason(&reason)?;
        let before = self.day_closure_snapshot(&day).await?;
        if sqlx::query("UPDATE day_closures SET revision=revision+1 WHERE date=? AND revision=? AND password_verifier IS NOT NULL")
            .bind(&day).bind(revision).execute(&mut self.conn).await.map_err(err)?.rows_affected() != 1
        {
            return Err("NEXORA_CONFLICT:La protección de la jornada ha cambiado.".into());
        }
        self.apply_day_protection(&day, change).await?;
        self.audit(None, "clave de jornada recuperada", before.map(|value| value.to_string()),
            Some(serde_json::json!({"date":day,"revision":revision+1,"operation":operation,
                "reason":reason.trim(),"protected":true,"authorization":"Clave de recuperación"}).to_string())
        ).await?;
        Ok(day)
    }

    pub async fn saved_queries(&mut self) -> Result<Vec<SavedQueryResult>> {
        let values: Vec<String> =
            sqlx::query_scalar("SELECT value FROM saved_queries ORDER BY name_key")
                .fetch_all(&mut self.conn)
                .await
                .map_err(err)?;
        let boxes = self.boxes().await?;
        let today = Local::now().date_naive();
        let mut items = Vec::new();
        for value in values {
            let item: SavedQuery = serde_json::from_str(&value).map_err(err)?;
            let mut resolved = item.query.clone();
            if !matches!(item.period, QueryPeriod::Fixed) {
                let first = today.with_day(1).ok_or("Fecha inválida.")?;
                let (from, to) = match item.period {
                    QueryPeriod::Today => (today, today),
                    QueryPeriod::CurrentMonth => (first, last_day(first)?),
                    QueryPeriod::PreviousMonth => {
                        let previous = first
                            .checked_sub_months(Months::new(1))
                            .ok_or("Fecha inválida.")?;
                        (previous, last_day(previous)?)
                    }
                    QueryPeriod::Fixed => unreachable!(),
                };
                resolved.from = from.to_string();
                resolved.to = to.to_string();
            }
            let missing_boxes = resolved
                .boxes
                .iter()
                .chain((!resolved.attributed_box.is_empty() && !resolved.boxes.contains(&resolved.attributed_box))
                    .then_some(&resolved.attributed_box))
                .filter(|id| !boxes.iter().any(|b| &b.id == *id))
                .cloned()
                .collect();
            items.push(SavedQueryResult {
                item,
                resolved,
                missing_boxes,
            });
        }
        items.sort_by_key(|result| !result.item.pinned);
        Ok(items)
    }

    pub(super) async fn save_query(&mut self, mut item: SavedQuery) -> Result<String> {
        item.name = item.name.trim().nfc().collect();
        if item.name.is_empty() || item.name.chars().count() > 80 {
            return Err("Introduce un nombre de hasta 80 caracteres.".into());
        }
        validate_query(&item.query)?;
        let id = item.id.to_string();
        let old: Option<String> = sqlx::query_scalar("SELECT value FROM saved_queries WHERE id=?")
            .bind(&id)
            .fetch_optional(&mut self.conn)
            .await
            .map_err(err)?;
        let revision = old
            .as_deref()
            .map(serde_json::from_str::<SavedQuery>)
            .transpose()
            .map_err(err)?
            .map_or(0, |v| v.revision);
        if revision != item.revision {
            return Err("NEXORA_CONFLICT:La consulta guardada ha cambiado.".into());
        }
        item.revision += 1;
        let json = serde_json::to_string(&item).map_err(err)?;
        let result = sqlx::query("INSERT INTO saved_queries(id,name_key,value) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name_key=excluded.name_key,value=excluded.value")
            .bind(&id).bind(item.name.to_lowercase()).bind(&json).execute(&mut self.conn).await;
        if result
            .as_ref()
            .err()
            .and_then(|e| e.as_database_error())
            .is_some_and(|e| e.is_unique_violation())
        {
            return Err("Ya hay una consulta guardada con ese nombre.".into());
        }
        result.map_err(err)?;
        self.audit(None, "consulta guardada", old, Some(json))
            .await?;
        Ok(id)
    }

    pub(super) async fn delete_query(&mut self, id: Uuid, revision: i64) -> Result<String> {
        let id = id.to_string();
        let old: Option<String> = sqlx::query_scalar("DELETE FROM saved_queries WHERE id=? AND json_extract(value,'$.revision')=? RETURNING value")
            .bind(&id).bind(revision).fetch_optional(&mut self.conn).await.map_err(err)?;
        if old.is_none() {
            return Err("NEXORA_CONFLICT:La consulta guardada ha cambiado.".into());
        }
        if let Some(value) = &old { self.recycle("query", value).await?; }
        self.audit(None, "consulta retirada", old, None).await?;
        Ok(id)
    }

    pub(super) async fn workflow_result(&mut self, action: &Action) -> Result<Option<String>> {
        let Some(id) = action.workflow_id() else {
            return Ok(None);
        };
        let stored: Option<(String, String)> =
            sqlx::query_as("SELECT request,result FROM workflow_operations WHERE id=?")
                .bind(id.to_string())
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?;
        match stored {
            Some((request, result)) if request == workflow_hash(action)? => Ok(Some(result)),
            Some(_) => Err("NEXORA_CONFLICT:La operación ya se guardó con otros datos.".into()),
            None => Ok(None),
        }
    }
}
pub(super) fn workflow_hash(action: &Action) -> Result<String> {
    let bytes = zeroize::Zeroizing::new(serde_json::to_vec(action).map_err(err)?);
    Ok(format!("{:x}", Sha256::digest(&*bytes)))
}

fn last_day(first: NaiveDate) -> Result<NaiveDate> {
    first
        .checked_add_months(Months::new(1))
        .and_then(|d| d.checked_sub_days(Days::new(1)))
        .ok_or_else(|| "Fecha inválida.".into())
}

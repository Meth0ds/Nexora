use super::{err, Store};
use crate::domain::Result;
use serde_json::{json, Value};
use sqlx::Row;
use std::collections::{HashMap, HashSet};

impl Store {
    // Each group needs only the first unreviewed partner per row. Avoid building
    // all N*(N-1)/2 pairs when a file contains many identical sales.
    pub(super) async fn unresolved_pairs(
        &mut self,
        from: &str,
        to: &str,
    ) -> Result<HashMap<String, String>> {
        let rows: Vec<(String,i64,i64)>=sqlx::query_as(
            "SELECT id,version,g FROM (SELECT id,version,
             dense_rank() OVER(ORDER BY date,concept,kind,cents) g,
             count(*) OVER(PARTITION BY date,concept,kind,cents) n
             FROM journal_entries WHERE voided=0 AND date>=? AND (?='' OR date<=?)) WHERE n>1 ORDER BY g,id"
        ).bind(from).bind(to).bind(to).fetch_all(&mut self.conn).await.map_err(err)?;
        let mut result = HashMap::new();
        if rows.is_empty() {
            return Ok(result);
        }
        let decisions:Vec<(String,i64,String,i64)>=sqlx::query_as(
            "SELECT after_json->>'$.left',after_json->>'$.versions[0]',after_json->>'$.right',after_json->>'$.versions[1]'
             FROM audit_events WHERE action='ventas distintas'"
        ).fetch_all(&mut self.conn).await.map_err(err)?;
        let mut done = HashSet::new();
        for (a, v, b, w) in decisions {
            done.insert((a.clone(), v, b.clone(), w));
            done.insert((b, w, a, v));
        }
        for group in rows.chunk_by(|a, b| a.2 == b.2) {
            for (id, v, _) in group {
                if let Some((peer, _, _)) = group
                    .iter()
                    .find(|(b, w, _)| b != id && !done.contains(&(id.clone(), *v, b.clone(), *w)))
                {
                    result.insert(id.clone(), peer.clone());
                }
            }
        }
        Ok(result)
    }

    async fn pair_data(&mut self, left: &str, right: &str) -> Result<[crate::domain::Entry; 2]> {
        let stale = "NEXORA_CONFLICT:La coincidencia ha cambiado. Vuelve a revisar el libro.";
        let a = self.entry_by_id(left).await?.ok_or(stale)?;
        let b = self.entry_by_id(right).await?.ok_or(stale)?;
        if left == right
            || a.voided
            || b.voided
            || a.date != b.date
            || a.kind != b.kind
            || a.cents != b.cents
            || a.concept != b.concept
        {
            return Err(stale.into());
        }
        Ok([a, b])
    }

    pub(super) async fn resolve_pair(
        &mut self,
        left: String,
        right: String,
        versions: [i64; 2],
        reason: String,
    ) -> Result<String> {
        let reason = reason.trim();
        if reason.is_empty() || reason.chars().count() > 300 {
            return Err("Indica un motivo de hasta 300 caracteres.".into());
        }
        let [a, b] = self.pair_data(&left, &right).await?;
        if versions != [a.version, b.version] {
            return Err("NEXORA_CONFLICT:Las versiones han cambiado. Revisa de nuevo.".into());
        }
        let event = json!({"left":left,"right":right,"versions":versions,"reason":reason,"date":a.date,"concept":a.concept});
        self.audit(None, "ventas distintas", None, Some(event.to_string()))
            .await?;
        Ok(left)
    }

    pub(super) async fn recover_batch(
        &mut self,
        id: String,
        reversed_at: String,
    ) -> Result<String> {
        let conflict =
            "NEXORA_CONFLICT:El lote o sus movimientos han cambiado. Actualiza el historial.";
        let members:Vec<(String,i64)>=sqlx::query_as("SELECT m.entry_id,m.version FROM import_members m JOIN import_batches b ON b.id=m.batch_id WHERE b.id=? AND b.reversed_at=?")
            .bind(&id).bind(&reversed_at).fetch_all(&mut self.conn).await.map_err(err)?;
        if members.is_empty() {
            return Err(conflict.into());
        }
        let mut earliest = String::from("9999-12-31");
        for (entry, version) in members {
            let date = self.change_void_state(entry, version + 1, false).await?;
            earliest = earliest.min(date);
        }
        self.mark_changed_closures(&earliest, None).await?;
        sqlx::query("UPDATE import_members SET version=version+2 WHERE batch_id=?")
            .bind(&id)
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        sqlx::query("UPDATE import_batches SET reversed_at=NULL WHERE id=?")
            .bind(&id)
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        self.audit(
            None,
            "recuperación de importación",
            None,
            Some(json!({"batch":id,"reversed_at":reversed_at}).to_string()),
        )
        .await?;
        Ok(id)
    }

    pub async fn book_control(&mut self, pair: Option<[String; 2]>, check: bool) -> Result<Value> {
        if let Some([a, b]) = pair {
            let entries = self.pair_data(&a, &b).await?;
            let boxes = self.boxes().await?;
            return Ok(json!(entries.iter().map(|e|json!({"id":e.id,"date":e.date,"concept":e.concept,"version":e.version,"cents":e.cents,"category":e.category,"notes":e.notes,"created":e.created_at,"boxes":boxes.iter().filter(|b|e.boxes.contains(&b.id)).map(|b|&b.name).collect::<Vec<_>>()})).collect::<Vec<_>>()));
        }
        let integrity = if check {
            let ok: String = sqlx::query_scalar("PRAGMA quick_check(1)")
                .fetch_one(&mut self.conn)
                .await
                .map_err(err)?;
            Some(
                ok == "ok"
                    && sqlx::query("PRAGMA foreign_key_check")
                        .fetch_optional(&mut self.conn)
                        .await
                        .map_err(err)?
                        .is_none(),
            )
        } else {
            None
        };
        let (total,active,last):(i64,i64,Option<String>)=sqlx::query_as("SELECT count(*),count(*) FILTER(WHERE voided=0),max(date) FILTER(WHERE voided=0) FROM journal_entries").fetch_one(&mut self.conn).await.map_err(err)?;
        let days = self.closure_details("1900-01-01", "9999-12-31").await?;
        Ok(json!({"total":total,"active":active,"last":last,"integrity":integrity,"days":days}))
    }

    pub(super) async fn closure_details(&mut self, from: &str, to: &str) -> Result<Vec<Value>> {
        let rows=sqlx::query("SELECT d.date,d.status,d.counted_cents,d.closing_cents,d.reason,
            CASE WHEN json_valid(k.details) THEN k.details->>'$.expected_cents' END,k.adjustment_entry_id,
            CASE WHEN json_valid(k.details) THEN k.details->>'$.adjustment_reason' END
            FROM day_closures d LEFT JOIN cash_counts k ON k.id=d.cash_count_id WHERE status<>'open' AND d.date BETWEEN ? AND ? ORDER BY d.date DESC").bind(from).bind(to)
            .fetch_all(&mut self.conn).await.map_err(err)?;
        let mut days = Vec::new();
        for row in rows {
            let counted: i64 = row.try_get(2).map_err(err)?;
            let closing: i64 = row.try_get(3).map_err(err)?;
            let expected: Option<String> = row.try_get(5).map_err(err)?;
            days.push(json!({"date":row.try_get::<String,_>(0).map_err(err)?,"state":row.try_get::<String,_>(1).map_err(err)?,
                "counted":counted.to_string(),"closing":closing.to_string(),"reason":row.try_get::<String,_>(4).map_err(err)?,
                "cause":row.try_get::<Option<String>,_>(7).map_err(err)?,"expected":expected,"adjusted":row.try_get::<Option<String>,_>(6).map_err(err)?.is_some()}));
        }
        Ok(days)
    }
}

use super::{err, Store, StoreTransaction};
use crate::domain::{amount, date, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::Row;
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentNote {
    pub supplier: String,
    pub reference: String,
    pub issued: String,
    pub verified: bool,
    pub class: String,
    pub amount: String,
}
#[derive(Deserialize)]
pub struct Scope {
    pub from: String,
    pub to: String,
    pub revision: Option<String>,
    // Position is a signed SQLite integer and can exceed Number.MAX_SAFE_INTEGER.
    pub cursor: Option<(String, String, String)>,
    #[serde(default)]
    pub mode: String,
}

#[derive(Default, Serialize)]
struct Metric {
    count: u64,
    #[serde(serialize_with = "decimal")]
    income: i128,
    #[serde(serialize_with = "decimal")]
    outgoing: i128,
    #[serde(serialize_with = "decimal")]
    adjustment: i128,
}
fn decimal<S: serde::Serializer>(x: &i128, s: S) -> std::result::Result<S::Ok, S::Error> {
    s.serialize_str(&x.to_string())
}
impl Metric {
    fn add(&mut self, kind: &str, cents: i128, count: u64) {
        self.count += count;
        match kind {
            "expense" | "other_outgoing" => self.outgoing += cents,
            "adjustment_negative" => self.adjustment -= cents,
            "adjustment_positive" => self.adjustment += cents,
            _ => self.income += cents,
        }
    }
}
const CONFLICT: &str = "NEXORA_CONFLICT:El libro ha cambiado. Actualiza la vista para continuar.";
impl Store {
    async fn operations_revision(&mut self) -> Result<String> {
        let id = Self::book_identity(&mut self.conn).await?;
        let (data, changes) = self.read_revision().await?;
        let last: i64 = sqlx::query_scalar("SELECT coalesce(max(id),0) FROM audit_events")
            .fetch_one(&mut self.conn)
            .await
            .map_err(err)?;
        Ok(format!("{id}/{last}/{data}/{changes}"))
    }
    pub(super) async fn record_document(
        &mut self,
        id: Uuid,
        revision: String,
        note: DocumentNote,
    ) -> Result<String> {
        if self.operations_revision().await? != revision {
            return Err(CONFLICT.into());
        }
        if !note.issued.is_empty() {
            date(&note.issued)?;
        }
        if !note.amount.is_empty() {
            amount(&note.amount, true)?;
        }
        if !["Factura", "Ticket", "Recibo", "Otro"].contains(&note.class.as_str())
            || [&note.reference, &note.supplier]
                .iter()
                .any(|s| s.chars().count() > 160 || s.chars().any(char::is_control))
        {
            return Err("Comprueba los datos del documento.".into());
        }
        let entry: String =
            sqlx::query_scalar("SELECT entry_id FROM movement_attachments WHERE id=?")
                .bind(id.to_string())
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?
                .ok_or(CONFLICT)?;
        self.audit(
            Some(&entry),
            "ficha documental",
            None,
            Some(json!({"document":id,"note":note}).to_string()),
        )
        .await?;
        Ok(entry)
    }
    pub async fn operations(&mut self, scope: Scope) -> Result<Value> {
        if date(&scope.from)? > date(&scope.to)? {
            return Err("Revisa el intervalo de fechas.".into());
        }
        let mut tx = StoreTransaction::begin_with_access(self, false).await?;
        let revision = tx.operations_revision().await?;
        if scope.revision.as_ref().is_some_and(|r| r != &revision) {
            return Err(CONFLICT.into());
        }
        let result = match scope.mode.as_str() {
            "activity" => {
                // Only expose event metadata. Before/after snapshots may carry
                // sensitive data unrelated to this accounting period.
                let events:Vec<(String,String,String,Option<String>)>=sqlx::query_as(
                    "SELECT coalesce(j.date,CASE WHEN json_valid(a.after_json) THEN a.after_json->>'$.date' END),
                            a.occurred_at,a.action,a.entry_id
                     FROM audit_events a LEFT JOIN journal_entries j ON j.id=a.entry_id
                     WHERE (j.id IS NOT NULL OR a.action IN ('cierre de jornada','cierre revisado',
                        'reapertura de jornada','cierre pendiente de revisión','clave de jornada recuperada'))
                     AND coalesce(j.date,CASE WHEN json_valid(a.after_json) THEN a.after_json->>'$.date' END)
                     BETWEEN ? AND ? ORDER BY a.id DESC")
                    .bind(&scope.from).bind(&scope.to).fetch_all(&mut tx.conn).await.map_err(err)?;
                json!({"revision":revision,"events":events})
            }
            "verify" => json!({"revision":revision}),
            "page" | "documents" => tx.operation_page(scope, revision).await?,
            "summary" => tx.operations_summary(scope, revision).await?,
            _ => return Err("Vista desconocida.".into()),
        };
        tx.commit().await?;
        Ok(result)
    }
    async fn operations_summary(&mut self, s: Scope, revision: String) -> Result<Value> {
        use futures_util::TryStreamExt;
        let settings = self.settings().await?.ok_or("Abre el libro.")?;
        let opening = self
            .fund_balance(amount(&settings.opening_cents, true)?, &s.from, false)
            .await?;
        let mut days = BTreeMap::<String, Metric>::new();
        let mut categories = BTreeMap::<String, Metric>::new();
        let mut total = Metric::default();
        let mut missing = 0_i64;
        // Return one record per group, keeping all arithmetic integral. Split
        // gross totals since SQLite SUM may overflow even for a valid balance.
        let mut rows=sqlx::query(
            "SELECT date,kind,category,count(*),sum(cents/1000000),sum(cents%1000000),
                    sum(CASE WHEN kind IN ('expense','other_outgoing') AND NOT EXISTS
                       (SELECT 1 FROM movement_attachments a WHERE a.entry_id=e.id) THEN 1 ELSE 0 END)
             FROM journal_entries e WHERE date BETWEEN ? AND ? AND voided=0
             GROUP BY date,kind,category"
        ).bind(&s.from).bind(&s.to).fetch(&mut self.conn);
        while let Some(row) = rows.try_next().await.map_err(err)? {
            let k: &str = row.try_get(1).map_err(err)?;
            let count = row.try_get::<i64, _>(3).map_err(err)? as u64;
            let cents = i128::from(row.try_get::<i64, _>(4).map_err(err)?) * 1000000
                + i128::from(row.try_get::<i64, _>(5).map_err(err)?);
            total.add(k, cents, count);
            days.entry(row.try_get(0).map_err(err)?)
                .or_default()
                .add(k, cents, count);
            categories
                .entry(row.try_get(2).map_err(err)?)
                .or_default()
                .add(k, cents, count);
            missing += row.try_get::<i64, _>(6).map_err(err)?;
        }
        drop(rows);
        let amounts: Vec<(String, i64, i64)> = sqlx::query_as(
            "SELECT coalesce(b.name,'Sin reparto'),sum(coalesce(a.cents,e.cents)/1000000),
                    sum(coalesce(a.cents,e.cents)%1000000)
             FROM journal_entries e LEFT JOIN entry_allocations a ON a.entry_id=e.id
             LEFT JOIN cash_boxes b ON b.id=a.box_id
             WHERE e.date BETWEEN ? AND ? AND e.voided=0 AND e.kind IN ('collection','other_income')
             GROUP BY b.id",
        )
        .bind(&s.from)
        .bind(&s.to)
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?;
        let boxes: Vec<_> = amounts
            .into_iter()
            .map(|(name, hi, lo)| {
                (
                    name,
                    (i128::from(hi) * 1000000 + i128::from(lo)).to_string(),
                )
            })
            .collect();
        let closures = self.closure_details(&s.from, &s.to).await?;
        let docs: (i64, i64) = sqlx::query_as(
            "SELECT count(*),coalesce(sum(a.size),0) FROM movement_attachments a
           JOIN journal_entries e ON e.id=a.entry_id WHERE e.date BETWEEN ? AND ? AND e.voided=0",
        )
        .bind(&s.from)
        .bind(&s.to)
        .fetch_one(&mut self.conn)
        .await
        .map_err(err)?;
        Ok(json!({
            "revision":revision, "business":settings.business, "from":s.from, "to":s.to,
            "opening":opening.to_string(), "total":total, "days":days, "categories":categories,
            "boxes":boxes, "missing":missing, "closures":closures, "files":docs.0, "bytes":docs.1
        }))
    }
    async fn operation_page(&mut self, s: Scope, revision: String) -> Result<Value> {
        let (day, pos, id) = match s.cursor {
            Some((day, pos, id)) => {
                let position = pos
                    .parse::<i64>()
                    .map_err(|_| "Posición de página no válida.")?;
                (day, position, id)
            }
            // ISO days sort before the same date with a time suffix. Use an
            // exclusive key above all entries, including position i64::MAX.
            None => (format!("{}T00:00:00", s.to), 0, String::new()),
        };
        let mut result = vec![];
        let mut cursor = None;
        let limit = 500;
        // Resolve only the newest note for each attachment. Read metadata here,
        // never the blob. The host checks the document digest before packaging.
        let rows=sqlx::query(
            "WITH notes AS (
                SELECT after_json->>'$.document' doc,after_json->'$.note' note,max(id)
                FROM audit_events WHERE action='ficha documental' GROUP BY doc
            )
            SELECT e.id,e.date,e.position,e.kind,e.concept,e.cents,e.category,e.voided,e.version,e.notes,
                (SELECT json_group_array(json_object(
                    'id',a.id,'name',a.name,'size',a.size,'mime',a.mime,
                    'digest',a.digest,'note',json(n.note)))
                 FROM movement_attachments a LEFT JOIN notes n ON n.doc=a.id WHERE a.entry_id=e.id),
                CASE WHEN e.kind IN ('expense','other_outgoing') THEN
                  (SELECT json_group_array(json_array(b.name,cast(e.cents as text)))
                   FROM entry_box_members m JOIN cash_boxes b ON b.id=m.box_id WHERE m.entry_id=e.id)
                ELSE
                  (SELECT json_group_array(json_array(b.name,cast(a.cents as text)))
                   FROM entry_allocations a JOIN cash_boxes b ON b.id=a.box_id WHERE a.entry_id=e.id)
                END
            FROM journal_entries e
            WHERE e.date BETWEEN ? AND ? AND (e.date,e.position,e.id)<(?,?,?)
                AND (?=0 OR (e.kind IN ('expense','other_outgoing') AND e.voided=0)
                  OR EXISTS(SELECT 1 FROM movement_attachments a WHERE a.entry_id=e.id))
            ORDER BY e.date DESC,e.position DESC,e.id DESC LIMIT ?"
        )
        .bind(s.from).bind(s.to).bind(day).bind(pos).bind(id)
        .bind(s.mode=="documents").bind(limit+1)
        .fetch_all(&mut self.conn).await.map_err(err)?;
        let more = rows.len() > limit as usize;
        for r in rows.into_iter().take(limit as usize) {
            let id: String = r.try_get(0).map_err(err)?;
            let date: String = r.try_get(1).map_err(err)?;
            let position: i64 = r.try_get(2).map_err(err)?;
            let files: Value = serde_json::from_str(r.try_get(10).map_err(err)?).map_err(err)?;
            let boxes: Value = serde_json::from_str(r.try_get(11).map_err(err)?).map_err(err)?;
            result.push(json!({
                "id":id, "date":date, "kind":r.try_get::<String,_>(3).map_err(err)?,
                "concept":r.try_get::<String,_>(4).map_err(err)?,
                "cents":r.try_get::<i64,_>(5).map_err(err)?.to_string(),
                "category":r.try_get::<String,_>(6).map_err(err)?,
                "voided":r.try_get::<bool,_>(7).map_err(err)?,
                "version":r.try_get::<i64,_>(8).map_err(err)?,
                "notes":r.try_get::<String,_>(9).map_err(err)?, "files":files, "boxes":boxes
            }));
            if more {
                cursor = Some((date, position.to_string(), id))
            }
        }
        Ok(json!({"revision":revision,"rows":result,"cursor":cursor}))
    }
}

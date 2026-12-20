use super::{err, history::spanish_search_sql, Store};
use crate::domain::Result;
use serde::Serialize;

#[derive(Serialize, sqlx::FromRow)]
pub struct VoidedMovement {
    pub id: String,
    pub date: String,
    pub kind: String,
    pub concept: String,
    pub category: String,
    pub cents: String,
    pub version: i64,
    pub voided: bool,
    pub closed: bool,
}

#[derive(Serialize)]
pub struct VoidedPage {
    pub entries: Vec<VoidedMovement>,
    pub offset: i64,
    pub total: i64,
}

impl Store {
    /// Read independently of the visible ledger period and its active filters.
    pub async fn voided_movements(
        &mut self,
        text: &str,
        offset: i64,
        size: i64,
    ) -> Result<VoidedPage> {
        let text = text.trim();
        if text.chars().count() > 200 || offset < 0 || !(1..=50).contains(&size) {
            return Err("Revisa la búsqueda y la página solicitada.".into());
        }
        let filter = |sql: &mut sqlx::QueryBuilder<sqlx::Sqlite>| {
            sql.push(" WHERE j.voided=1");
            if !text.is_empty() {
                let fields = spanish_search_sql("j.concept||char(10)||j.category||char(10)||j.date||char(10)||strftime('%d/%m/%Y',j.date)");
                let needle = spanish_search_sql("?");
                let (prefix, suffix) = needle.split_once('?').expect("search placeholder");
                sql.push(" AND instr(")
                    .push(fields)
                    .push(",")
                    .push(prefix)
                    .push_bind(text)
                    .push(suffix)
                    .push(")>0");
            }
        };
        let mut count = sqlx::QueryBuilder::new("SELECT count(*) FROM journal_entries j");
        filter(&mut count);
        let total: i64 = count
            .build_query_scalar()
            .fetch_one(&mut self.conn)
            .await
            .map_err(err)?;
        // Removing the last item on a page should return the previous page.
        let offset = offset.min((total - 1).max(0)) / size * size;
        let mut entries = sqlx::QueryBuilder::new(
            "SELECT j.id,j.date,j.kind,j.concept,j.category,CAST(j.cents AS TEXT) AS cents,
                    j.version,j.voided,COALESCE(d.status<>'open',0) AS closed
             FROM journal_entries j LEFT JOIN day_closures d ON d.date=j.date",
        );
        filter(&mut entries);
        // Moving a neighbouring row can change updated_at on a voided entry.
        // Use the last actual void event, with a fallback for older books.
        let entries = entries
            .push(
                " ORDER BY (SELECT a.id FROM audit_events a
                    WHERE a.entry_id=j.id AND a.action='anulación'
                    ORDER BY a.id DESC LIMIT 1) DESC, j.updated_at DESC, j.id DESC LIMIT ",
            )
            .push_bind(size)
            .push(" OFFSET ")
            .push_bind(offset)
            .build_query_as::<VoidedMovement>()
            .fetch_all(&mut self.conn)
            .await
            .map_err(err)?;
        Ok(VoidedPage {
            entries,
            offset,
            total,
        })
    }
}

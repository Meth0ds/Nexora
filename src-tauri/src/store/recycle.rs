use super::{err, now, MovementTemplate, SavedQuery, Store};
use crate::domain::Result;
use serde::Serialize;
use uuid::Uuid;

#[derive(Serialize)]
pub struct RecycleList {
    days: i64,
    items: Vec<RecycleItem>,
}
#[derive(Serialize)]
struct RecycleItem {
    token: String,
    kind: String,
    name: String,
    removed_at: String,
}

impl Store {
    async fn recycle_days(&mut self) -> Result<i64> {
        Ok(
            sqlx::query_scalar("SELECT days FROM recycle_policy WHERE id=1")
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?
                .unwrap_or(30),
        )
    }
    pub(super) async fn recycle(&mut self, kind: &str, payload: &str) -> Result<()> {
        self.cleanup_recycle().await?;
        sqlx::query("INSERT INTO recycle_items(token,kind,payload,removed_at) VALUES(?,?,?,?)")
            .bind(Uuid::new_v4().to_string())
            .bind(kind)
            .bind(payload)
            .bind(now())
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        Ok(())
    }
    async fn cleanup_recycle(&mut self) -> Result<()> {
        let days = self.recycle_days().await?;
        sqlx::query("DELETE FROM recycle_items WHERE julianday(removed_at)<=julianday('now')-?")
            .bind(days)
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        Ok(())
    }
    pub async fn recycle_list(&mut self) -> Result<RecycleList> {
        let days = self.recycle_days().await?;
        let rows=sqlx::query_as::<_,(String,String,String,String)>("SELECT token,kind,json_extract(payload,'$.name'),removed_at FROM recycle_items WHERE julianday(removed_at)>julianday('now')-? ORDER BY removed_at DESC")
        .bind(days).fetch_all(&mut self.conn).await.map_err(err)?;
        let items = rows
            .into_iter()
            .map(|(token, kind, name, removed_at)| RecycleItem {
                token,
                kind,
                name,
                removed_at,
            })
            .collect();
        Ok(RecycleList { days, items })
    }
    pub(super) async fn set_recycle_days(&mut self, days: i64) -> Result<String> {
        if !(1..=365).contains(&days) {
            return Err("Elige entre 1 y 365 días.".into());
        }
        let old = self.recycle_days().await?;
        self.cleanup_recycle().await?;
        sqlx::query("INSERT INTO recycle_policy(id,days) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET days=excluded.days")
        .bind(days).execute(&mut self.conn).await.map_err(err)?;
        self.cleanup_recycle().await?;
        self.audit(
            None,
            "conservación de papelera",
            Some(old.to_string()),
            Some(days.to_string()),
        )
        .await?;
        Ok("recycle_policy".into())
    }
    pub(super) async fn restore_item(&mut self, token: Uuid) -> Result<String> {
        self.cleanup_recycle().await?;
        let (kind, payload) = sqlx::query_as::<_, (String, String)>(
            "DELETE FROM recycle_items WHERE token=? RETURNING kind,payload",
        )
        .bind(token.to_string())
        .fetch_optional(&mut self.conn)
        .await
        .map_err(err)?
        .ok_or("El elemento ya se recuperó o caducó. Actualiza la papelera.")?;
        let id = match kind.as_str() {
            "template" => {
                let item: MovementTemplate = serde_json::from_str(&payload).map_err(err)?;
                self.save_movement_template(None, None, item.draft).await?
            }
            "query" => {
                let mut item: SavedQuery = serde_json::from_str(&payload).map_err(err)?;
                item.id = Uuid::new_v4();
                item.revision = 0;
                self.save_query(item).await?
            }
            _ => return Err("Elemento de papelera desconocido.".into()),
        };
        self.audit(
            None,
            "recuperación de papelera",
            Some(payload),
            Some(serde_json::to_string(&id).map_err(err)?),
        )
        .await?;
        Ok(id)
    }
}

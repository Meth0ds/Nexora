use super::{JournalKey, STALE};
use crate::{
    domain::{amount, Entry, QueryMatcher, Result},
    store::{err, Store, StoreTransaction, ENTRY_IDS},
};
use serde::Serialize;
use uuid::Uuid;
use zeroize::Zeroize;

const PAGE_SIZE: usize = 50;
const BATCH_SIZE: i64 = 128;

#[derive(Serialize)]
pub struct PendingAllocationsPage {
    pub entries: Vec<Entry>,
    pub next: Option<String>,
}

impl Store {
    pub async fn pending_allocations(
        &mut self,
        view: Uuid,
        after: Option<String>,
    ) -> Result<PendingAllocationsPage> {
        self.pending_allocations_checked(view, after, || Ok(()))
            .await
    }

    pub(crate) async fn pending_allocations_checked(
        &mut self,
        view: Uuid,
        after: Option<String>,
        mut check: impl FnMut() -> Result<()>,
    ) -> Result<PendingAllocationsPage> {
        check()?;
        let index = self
            .ledger
            .iter()
            .find(|index| index.id == view)
            .cloned()
            .ok_or(STALE)?;
        let mut read = StoreTransaction::begin_with_access(self, false).await?;
        if read.read_revision().await? != index.revision {
            read.commit().await?;
            return Err(STALE.into());
        }
        let query = &index.query;
        let boxes = read.boxes().await?;
        let matcher = QueryMatcher::new(query, &boxes)?;
        let mut cursor = if let Some(after) = after {
            sqlx::query_as::<_, JournalKey>(
                "SELECT date,position,id FROM journal_entries WHERE id=?",
            )
            .bind(after)
            .fetch_optional(&mut read.conn)
            .await
            .map_err(err)?
            .ok_or(STALE)?
        } else {
            // Start immediately before any valid journal date.
            JournalKey {
                date: String::new(),
                position: 0,
                id: String::new(),
            }
        };
        let to = if query.to.is_empty() {
            "9999-12-31"
        } else {
            &query.to
        };
        let mut entries = Vec::with_capacity(PAGE_SIZE + 1);
        while entries.len() <= PAGE_SIZE {
            check()?;
            let candidates = sqlx::query_as::<_, JournalKey>(
                "SELECT date,position,id FROM journal_entries
                 WHERE date >= ?1 AND date <= ?2 AND (date,position,id) > (?3,?4,?5)
                   AND kind='collection' AND allocated=0 AND voided=0
                 ORDER BY date,position,id LIMIT ?6",
            )
            .bind(&query.from)
            .bind(to)
            .bind(&cursor.date)
            .bind(cursor.position)
            .bind(&cursor.id)
            .bind(BATCH_SIZE)
            .fetch_all(&mut read.conn)
            .await
            .map_err(err)?;
            let Some(last) = candidates.last() else { break };
            let ids =
                serde_json::to_string(&candidates.iter().map(|key| &key.id).collect::<Vec<_>>())
                    .map_err(err)?;
            read.visit_entries_projected(
                ENTRY_IDS,
                None,
                None,
                Some(&ids),
                !query.text.trim().is_empty(),
                |mut entry| {
                    let matches = matcher.attributed(&entry, amount(&entry.cents, false)?);
                    entry.notes.zeroize();
                    if entries.len() <= PAGE_SIZE && matches?.is_some() {
                        entries.push(entry);
                    }
                    Ok(())
                },
            )
            .await?;
            if candidates.len() < BATCH_SIZE as usize {
                break;
            }
            cursor = last.clone();
        }
        let next = if entries.len() > PAGE_SIZE {
            entries.pop();
            entries.last().map(|entry| entry.id.clone())
        } else {
            None
        };
        check()?;
        read.commit().await?;
        if self.read_revision().await? != index.revision {
            return Err(STALE.into());
        }
        Ok(PendingAllocationsPage { entries, next })
    }
}

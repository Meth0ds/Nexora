use super::{err, Store};
use crate::domain::Result;
use sqlx::SqlSafeStr;
use sqlx_core::transaction::TransactionManager;

struct BackupState {
    last_backup: Option<String>,
    auto_day: Option<String>,
    error: Option<String>,
}

/// SQLx queues a rollback on drop, including when an async operation is cancelled.
pub(super) struct StoreTransaction<'a> {
    store: &'a mut Store,
    active: bool,
    backup_state: Option<BackupState>,
}
impl<'a> StoreTransaction<'a> {
    pub(super) async fn begin(store: &'a mut Store) -> Result<Self> {
        Self::begin_with_access(store, true).await
    }

    pub(super) async fn begin_with_access(store: &'a mut Store, write: bool) -> Result<Self> {
        sqlx::sqlite::SqliteTransactionManager::begin(
            &mut store.conn,
            write.then(|| "BEGIN IMMEDIATE".into_sql_str()),
        )
        .await
        .map_err(err)?;
        let backup_state = write.then(|| BackupState {
            last_backup: store.last_backup.clone(),
            auto_day: store.auto_day.clone(),
            error: store.backup_error.clone(),
        });
        Ok(Self {
            store,
            active: true,
            backup_state,
        })
    }
    pub(super) async fn commit(mut self) -> Result<()> {
        sqlx::sqlite::SqliteTransactionManager::commit(&mut self.store.conn)
            .await
            .map_err(err)?;
        self.active = false;
        Ok(())
    }
}
impl std::ops::Deref for StoreTransaction<'_> {
    type Target = Store;
    fn deref(&self) -> &Store {
        self.store
    }
}
impl std::ops::DerefMut for StoreTransaction<'_> {
    fn deref_mut(&mut self) -> &mut Store {
        self.store
    }
}
impl Drop for StoreTransaction<'_> {
    fn drop(&mut self) {
        if !self.active {
            return;
        }
        sqlx::sqlite::SqliteTransactionManager::start_rollback(&mut self.store.conn);
        // Read snapshots only populate revision-keyed caches. Cancelling one
        // must not evict other views or rewrite the backup status on disk.
        if let Some(previous) = self.backup_state.take() {
            self.store.suggestions.revision = None;
            self.store.opening_cache = Default::default();
            self.store.ledger.clear();
            self.store.last_backup = previous.last_backup;
            self.store.auto_day = previous.auto_day;
            self.store.backup_error = previous.error;
            self.store.persist_backup_status();
        }
    }
}

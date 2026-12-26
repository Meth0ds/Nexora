//! Replaces the content of an open book with a checked copy.
use super::*;

impl Store {
    pub async fn restore(&mut self, path: PathBuf) -> Result<()> {
        let candidate = PreparedRestore::new(&self.data_dir, &path).await?;
        self.restore_prepared(&candidate).await
    }

    #[cfg(feature = "desktop")]
    pub(crate) async fn check_restore_target(&mut self, candidate: &PreparedRestore) -> Result<()> {
        if let Some(id) = candidate.book_id() {
            if self.settings().await?.is_some() && id != Self::book_identity(&mut self.conn).await?
            {
                return Err("NEXORA_OTHER_BOOK:La copia pertenece a otro libro. Impórtala desde el selector de libros.".into());
            }
        }
        Ok(())
    }
    pub async fn restore_prepared(&mut self, candidate: &PreparedRestore) -> Result<()> {
        let path = candidate.snapshot();
        let local_backup_dir = self
            .settings()
            .await
            .ok()
            .flatten()
            .map(|s| s.backup_dir)
            .filter(|path| !path.trim().is_empty())
            .unwrap_or_else(|| self.data_dir.join("backups").to_string_lossy().into());
        self.recovery_backup().await?;
        // Use a dedicated connection for the attachment so the live book
        // never retains a lock on the checked copy.
        let mut restore = Self {
            conn: open_connection(
                &self.book_path,
                self.protection.as_ref().map(|p| &p.key),
                false,
                false,
                true,
            )
            .await?,
            protection: self.protection.clone(),
            book_path: self.book_path.clone(),
            data_dir: self.data_dir.clone(),
            last_backup: self.last_backup.clone(),
            backup_error: self.backup_error.clone(),
            backup_status_warning: self.backup_status_warning.clone(),
            auto_day: self.auto_day.clone(),
            durability: None,
            suggestions: Default::default(),
            opening_cache: Default::default(),
            ledger: Default::default(),
            report_preference_changes: 0,
            report_spool: None,
            selection: Default::default(),
        };
        let restored = restore
            .apply_prepared_restore(&path, candidate, local_backup_dir)
            .await;
        // SQLite releases its worker asynchronously on drop. Wait for it before
        // the candidate's temporary directory is deleted, including on failure.
        let _ = restore.close().await;
        restored?;
        self.reset_backup_after_restore();
        self.protect_current_revision().await;
        Ok(())
    }

    #[cfg(feature = "desktop")]
    pub(crate) async fn new_workbook_identity(&mut self) -> Result<()> {
        sqlx::query("UPDATE book_identity SET identity=? WHERE id=1")
            .bind(Uuid::new_v4().as_bytes().to_vec())
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        Ok(())
    }

    #[cfg(feature = "desktop")]
    pub(crate) async fn import_new_book(
        &mut self,
        candidate: &PreparedRestore,
        location: &Path,
    ) -> Result<()> {
        let destination = location.join("backups").to_string_lossy().into_owned();
        self.apply_prepared_restore(&candidate.snapshot(), candidate, destination)
            .await?;
        self.new_workbook_identity().await
    }

    pub(super) async fn apply_prepared_restore(
        &mut self,
        path: &Path,
        candidate: &PreparedRestore,
        local_backup_dir: String,
    ) -> Result<()> {
        attach(&mut self.conn, path, "recovery", candidate.key.as_ref()).await?;
        let mut transaction = StoreTransaction::begin(self).await?;
        let legacy_identity = if candidate.info.book_id.is_none() {
            Some(Self::book_identity(&mut transaction.conn).await?)
        } else {
            None
        };
        for table in [
            "import_members",
            "import_batches",
            "recurrence_history",
            "recurring_movements",
            "movement_attachments",
            "workflow_operations",
            "saved_queries",
            "movement_compensations",
            "day_closures",
            "day_access_attempts",
            "day_access_log",
            "cash_counts",
            "movement_templates",
            "entry_allocations",
            "entry_box_members",
            "journal_entries",
            "cash_boxes",
            "settings",
            "audit_events",
            "recycle_items",
            "recycle_policy",
            "book_alerts",
            "category_settings",
            "report_profiles",
            "report_collections",
            "book_identity",
        ] {
            sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM main.{table}")))
                .execute(&mut transaction.conn)
                .await
                .map_err(err)?;
        }
        for table in [
            "settings",
            "cash_boxes",
            "journal_entries",
            "cash_counts",
            "movement_compensations",
            "movement_attachments",
            "recurring_movements",
            "recurrence_history",
            "import_batches",
            "import_members",
            "day_closures",
            "day_access_attempts",
            "day_access_log",
            "saved_queries",
            "workflow_operations",
            "movement_templates",
            "entry_box_members",
            "entry_allocations",
            "audit_events",
            "recycle_items",
            "recycle_policy",
            "book_alerts",
            "category_settings",
            "report_profiles",
            "report_collections",
            "book_identity",
        ] {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "INSERT INTO main.{table} SELECT * FROM recovery.{table}"
            )))
            .execute(&mut transaction.conn)
            .await
            .map_err(err)?;
        }
        transaction
            .set_restored_backup_dir(local_backup_dir)
            .await?;
        if let Some(identity) = legacy_identity {
            sqlx::query("UPDATE book_identity SET identity=? WHERE id=1")
                .bind(identity.as_bytes().as_slice())
                .execute(&mut transaction.conn)
                .await
                .map_err(err)?;
        }
        transaction
            .audit(None, "restauración", None, Some(candidate.audit_source()))
            .await?;
        transaction.stamp_backup_revision().await?;
        transaction.commit().await
    }
}

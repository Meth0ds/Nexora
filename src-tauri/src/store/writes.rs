mod cash_count;
mod entries;
mod settings;

use super::{backups::prepare_backup_directory, err, Action, Store, StoreTransaction};
use crate::domain::*;
use futures_util::TryStreamExt;
use std::path::Path;

impl Store {
    pub async fn mutate(&mut self, action: Action) -> Result<String> {
        if let Some(result) = self.workflow_result(&action).await? {
            return Ok(result);
        }
        if let Action::RecordCashCount { draft } = &action {
            if self.cash_count_exists(draft).await? {
                return Ok(draft.id.to_string());
            }
        }
        let template_only = matches!(
            action,
            Action::SaveMovementTemplate { .. }
                | Action::DeleteMovementTemplate { .. }
                | Action::SaveMonthlyBudget { .. }
                | Action::SaveNamedReports { .. }
                | Action::SaveCategorySettings { .. }
                | Action::SaveQuery { .. }
                | Action::DeleteQuery { .. }
        );
        // Changing backup destination must remain possible when the old disk is unavailable.
        let preferences_only = matches!(action, Action::SaveReportPreferences { .. });
        if let Action::SaveSettings { settings } = &action {
            validate_settings(settings)?;
            if let Some(old) = self.settings().await? {
                let repair = old.business == settings.business
                    && old.opening_date == settings.opening_date
                    && old.opening_cents == settings.opening_cents
                    && (old.backup_dir != settings.backup_dir
                        || old.retention != settings.retention);
                self.check_backup_barrier(repair).await?;
                // Only accounting-relevant changes need a fresh snapshot. Preferences
                // such as check_updates must remain editable when the backup disk is offline.
                if old.business != settings.business
                    || old.opening_date != settings.opening_date
                    || old.opening_cents != settings.opening_cents
                    || old.backup_dir != settings.backup_dir
                    || old.retention != settings.retention
                {
                    prepare_backup_directory(Path::new(&settings.backup_dir)).await?;
                    if !repair || !self.backup_health().is_some_and(|health| health.blocked) {
                        self.recovery_backup().await?;
                    }
                }
            }
        } else if !preferences_only {
            self.check_backup_barrier(false).await?;
            if self.durability.is_none() {
                self.auto_backup().await?;
            }
        }
        let day_protection = self.authorize_day_action(&action).await?;
        let mut transaction = StoreTransaction::begin(self).await?;
        if let Some(result) = transaction.workflow_result(&action).await? {
            return Ok(result);
        }
        let workflow = action
            .workflow_id()
            .map(|id| super::workflows::workflow_hash(&action).map(|request| (id, request)))
            .transpose()?;
        // Measure the actual SQLite delta inside the write transaction.
        // Saving an identical profile is a no-op. Never discount a failed commit.
        // Named reports and budgets are backed up, but neither changes the
        // ledger. Include their workflow receipt and backup stamp in the delta.
        let keep_selection = preferences_only
            || matches!(
                action,
                Action::SaveNamedReports { .. } | Action::SaveMonthlyBudget { .. }
            );
        let previous = if keep_selection {
            Some(transaction.read_revision().await?.1)
        } else {
            None
        };
        let id = transaction.apply(action, day_protection).await?;
        if let Some((operation, request)) = workflow {
            sqlx::query("INSERT INTO workflow_operations(id,request,result) VALUES(?,?,?)")
                .bind(operation.to_string())
                .bind(request)
                .bind(&id)
                .execute(&mut transaction.conn)
                .await
                .map_err(err)?;
        }
        if !preferences_only {
            if !template_only {
                transaction.validate_running_balance().await?;
            }
            transaction.stamp_backup_revision().await?;
        }
        let preference_changes = match previous {
            Some(before) => transaction.read_revision().await?.1 - before,
            None => 0,
        };
        transaction.commit().await?;
        self.report_preference_changes += preference_changes;
        if !preferences_only {
            self.protect_current_revision().await;
        }
        Ok(id)
    }

    async fn validate_running_balance(&mut self) -> Result<()> {
        let Some(settings) = self.settings().await? else {
            return Ok(());
        };
        let mut balance = amount(&settings.opening_cents, true)?;
        let magnitude = sqlx::query_scalar::<_, Option<i64>>(
            "SELECT SUM(cents) FROM journal_entries WHERE voided=0",
        )
        .fetch_one(&mut self.conn)
        .await;
        match magnitude {
            // All stored amounts are positive. Opening cash plus their sum
            // bounds the magnitude of every running balance, regardless of order.
            Ok(total) if balance.checked_add(total.unwrap_or(0)).is_some() => return Ok(()),
            Ok(_) => {}
            Err(error)
                if error
                    .as_database_error()
                    .is_some_and(|db| db.message() == "integer overflow") => {}
            Err(error) => return Err(err(error)),
        }

        // An inconclusive bound still requires checking every balance in order.
        let mut deltas = sqlx::query_scalar::<_, i64>(
            "SELECT CASE WHEN kind IN ('expense','other_outgoing','adjustment_negative')
                THEN -cents ELSE cents END
             FROM journal_entries WHERE voided=0 ORDER BY date,position,id",
        )
        .fetch(&mut self.conn);
        while let Some(delta) = deltas.try_next().await.map_err(err)? {
            balance = balance
                .checked_add(delta)
                .ok_or("saldo: Se ha superado el límite de cálculo del libro.")?;
        }
        Ok(())
    }

    async fn apply(
        &mut self,
        action: Action,
        day_protection: super::day_protection::DayProtectionChange,
    ) -> Result<String> {
        match action {
            Action::CorrectMovement {
                operation,
                draft,
                preview,
                ..
            } => self.correct_movement(operation, draft, preview).await,
            Action::CloseDay {
                operation, draft, ..
            } => self.close_day(operation, draft, day_protection).await,
            Action::ReopenDay {
                operation,
                date,
                revision,
                reason,
                ..
            } => {
                self.reopen_day(operation, date, revision, reason, None)
                    .await
            }
            Action::SaveQuery { item, .. } => self.save_query(item).await,
            Action::DeleteQuery { id, revision, .. } => self.delete_query(id, revision).await,
            Action::SaveRecurrence {
                id,
                template,
                revision,
                schedule,
                ..
            } => self.save_recurrence(id, template, revision, schedule).await,
            Action::HandleOccurrence {
                id,
                revision,
                action,
                ..
            } => self.handle_occurrence(id, revision, action).await,
            Action::AddAttachment { entry, path, .. } => self.add_attachment(entry, path).await,
            Action::SaveEntryWithAttachments {
                entry,
                before_id,
                after_id,
                attachments,
                ..
            } => {
                if attachments.is_empty() || attachments.len() > 5 {
                    return Err("Selecciona entre uno y cinco comprobantes por operación.".into());
                }
                let id = self.save_entry(entry, before_id, after_id).await?;
                for path in attachments {
                    self.add_attachment(id.clone(), path).await?;
                }
                Ok(id)
            }
            Action::RemoveAttachment { id, .. } => self.remove_attachment(id).await,
            Action::ImportMovements {
                operation,
                label,
                request_hash,
                entries,
            } => {
                self.save_import(operation, label, request_hash, entries)
                    .await
            }
            Action::RecordDocument {
                id, revision, note, ..
            } => self.record_document(id, revision, note).await,
            Action::ResolvePair {
                left,
                right,
                versions,
                reason,
                ..
            } => self.resolve_pair(left, right, versions, reason).await,
            Action::RecoverBatch {
                id, reversed_at, ..
            } => self.recover_batch(id.to_string(), reversed_at).await,
            Action::ReverseImport { id, .. } => self.reverse_import(id).await,
            Action::SaveCategorySettings { settings, .. } => {
                self.save_category_settings(settings).await
            }
            Action::SaveMonthlyBudget {
                month,
                revision,
                items,
                ..
            } => self.save_monthly_budget(&month, revision, items).await,
            Action::SaveNamedReports {
                revision, items, ..
            } => self.save_named_reports(revision, items).await,
            Action::SaveReportPreferences { preferences } => {
                self.save_report_preferences(preferences).await
            }
            Action::Initialize {
                settings,
                boxes,
                confirm_zero,
            } => self.initialize_book(settings, boxes, confirm_zero).await,
            Action::RecoverItem { token, .. } => self.restore_item(token).await,
            Action::RecycleDays { days } => self.set_recycle_days(days).await,
            Action::ResetPreferences { revision, .. } => self.reset_preferences(revision).await,
            Action::UndoPreferences {
                reset, revision, ..
            } => self.undo_preferences(reset, revision).await,
            Action::SaveAlerts { alerts, reset } => self.save_alerts(alerts, reset, false).await,
            Action::SaveSettings { settings } => self.save_settings(settings).await,
            Action::SaveBox { cash_box } => self.save_box(cash_box).await,
            Action::SaveEntry {
                entry,
                before_id,
                after_id,
            } => self.save_entry(entry, before_id, after_id).await,
            Action::CompleteAllocation {
                id,
                version,
                allocations,
            } => self.complete_allocation(id, version, allocations).await,
            Action::RecordCashCount { draft } => self.save_cash_count(draft).await,
            Action::SaveMovementTemplate { id, version, draft } => {
                self.save_movement_template(id, version, draft).await
            }
            Action::DeleteMovementTemplate { id, version } => {
                self.delete_movement_template(id, version).await
            }
            Action::VoidEntry {
                id,
                version,
                voided,
            } => self.set_voided(id, version, voided).await,
            Action::MoveEntry {
                id,
                version,
                before_id,
                after_id,
            } => self.move_entry(id, version, before_id, after_id).await,
            Action::RecoverHistory { request } => self.recover_history(request).await,
        }
    }
}

use super::{
    backups::prepare_backup_directory, err, now, Action, CashCountDraft, ReportKind,
    ReportPreferencesPatch, Store, StoreTransaction,
};
use crate::domain::*;
use futures_util::TryStreamExt;
use std::path::Path;
use uuid::Uuid;

impl Store {
    pub async fn mutate(&mut self, action: Action) -> Result<String> {
        if let Some(result) = self.workflow_result(&action).await? { return Ok(result); }
        if let Action::RecordCashCount { draft } = &action {
            if self.cash_count_exists(draft).await? {
                return Ok(draft.id.to_string());
            }
        }
        let template_only = matches!(
            action,
            Action::SaveMovementTemplate { .. } | Action::DeleteMovementTemplate { .. }
                | Action::SaveQuery { .. } | Action::DeleteQuery { .. }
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
        let mut transaction = StoreTransaction::begin(self).await?;
        if let Some(result) = transaction.workflow_result(&action).await? { return Ok(result); }
        let workflow = action.workflow_id().map(|id| {
            super::workflows::workflow_hash(&action).map(|request| (id, request))
        }).transpose()?;
        let id = transaction.apply(action).await?;
        if let Some((operation, request)) = workflow {
            sqlx::query("INSERT INTO workflow_operations(id,request,result) VALUES(?,?,?)")
                .bind(operation.to_string()).bind(request).bind(&id)
                .execute(&mut transaction.conn).await.map_err(err)?;
        }
        if !preferences_only {
            if !template_only {
                transaction.validate_running_balance().await?;
            }
            transaction.stamp_backup_revision().await?;
        }
        transaction.commit().await?;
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
                if error.as_database_error().is_some_and(|db| db.message() == "integer overflow") => {}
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

    async fn apply(&mut self, action: Action) -> Result<String> {
        match action {
            Action::CloseDay { draft, .. } => self.close_day(draft).await,
            Action::ReopenDay { date, revision, reason, .. } => self.reopen_day(date, revision, reason).await,
            Action::SaveQuery { item, .. } => self.save_query(item).await,
            Action::DeleteQuery { id, revision, .. } => self.delete_query(id, revision).await,
            Action::SaveRecurrence { id, template, revision, schedule, .. } => self.save_recurrence(id, template, revision, schedule).await,
            Action::HandleOccurrence { id, revision, action, .. } => self.handle_occurrence(id, revision, action).await,
            Action::AddAttachment { entry, path, .. } => self.add_attachment(entry, path).await,
            Action::SaveEntryWithAttachments { entry, before_id, after_id, attachments, .. } => {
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
            Action::ImportMovements { operation, label, request_hash, entries } => {
                self.save_import(operation, label, request_hash, entries).await
            }
            Action::ReverseImport { id, .. } => self.reverse_import(id).await,
            Action::SaveReportPreferences { preferences } => {
                self.save_report_preferences(preferences).await
            }
            Action::Initialize {
                settings,
                boxes,
                confirm_zero,
            } => self.initialize_book(settings, boxes, confirm_zero).await,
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
            } => {
                let mut row = self.read_entries(None, None, Some(&id)).await?
                    .into_iter().next()
                    .filter(|entry| entry.version == version && !entry.voided
                        && entry.kind == Kind::Collection && !entry.allocated)
                    .ok_or("NEXORA_CONFLICT:La recaudación ha cambiado. Actualiza la lista de pendientes.")?;
                row.allocated = true;
                row.allocations = allocations;
                self.save_entry(row, None, None).await
            }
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
            Action::RecoverHistory { request } => {
                let prepared = self
                    .preview_history_recovery(request.selection.clone())
                    .await?;
                if prepared.preview != request.preview {
                    return Err(super::history::STALE_HISTORY.into());
                }
                self.save_entry_with_history(
                    prepared.proposed,
                    None,
                    None,
                    Some((request.selection.event_id, request.selection.side)),
                )
                .await
            }
        }
    }

    async fn save_report_preferences(&mut self, changes: ReportPreferencesPatch) -> Result<String> {
        self.settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        let old = self.report_preferences().await?;
        let existing = old.clone().unwrap_or_default();
        let preferences = changes.merge(existing.clone());
        if preferences.kind.parse::<ReportKind>().is_err()
            || !["A4", "A3"].contains(&preferences.paper.as_str())
        {
            return Err("Preferencias de informe inválidas.".into());
        }
        if existing == preferences {
            return Ok("report_preferences".into());
        }
        let before = old
            .map(|p| serde_json::to_string(&p))
            .transpose()
            .map_err(err)?;
        let value = serde_json::to_string(&preferences).map_err(err)?;
        sqlx::query("INSERT INTO report_profiles(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value").bind(&value).execute(&mut self.conn).await.map_err(err)?;
        self.audit(None, "preferencias de informe", before, Some(value))
            .await?;
        Ok("report_preferences".into())
    }

    async fn initialize_book(
        &mut self,
        mut settings: Settings,
        boxes: Vec<CashBox>,
        confirm_zero: bool,
    ) -> Result<String> {
        if self.settings().await?.is_some() {
            return Err("El libro ya está configurado.".into());
        }
        settings.business = settings.business.trim().into();
        validate_settings(&settings)?;
        if amount(&settings.opening_cents, true)? == 0 && !confirm_zero {
            return Err("apertura: Confirma que empiezas con cero euros.".into());
        }
        if boxes.len() != 5 {
            return Err("Confirma las cinco cajas iniciales.".into());
        }
        validate_boxes(&boxes)?;
        prepare_backup_directory(Path::new(&settings.backup_dir)).await?;
        for b in boxes {
            sqlx::query("INSERT INTO cash_boxes(id,name,active) VALUES(?,?,?)")
                .bind(b.id)
                .bind(b.name.trim())
                .bind(b.active)
                .execute(&mut self.conn)
                .await
                .map_err(err)?;
        }
        let json = serde_json::to_string(&settings).map_err(err)?;
        sqlx::query("INSERT INTO settings(id,value) VALUES(1,?)")
            .bind(&json)
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        self.audit(None, "apertura", None, Some(json)).await?;
        Ok("settings".into())
    }

    async fn save_settings(&mut self, mut settings: Settings) -> Result<String> {
        let old = self
            .settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        settings.business = settings.business.trim().into();
        validate_settings(&settings)?;
        let too_early: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM journal_entries WHERE date<?)")
                .bind(&settings.opening_date)
                .fetch_one(&mut self.conn)
                .await
                .map_err(err)?;
        if too_early {
            return Err(
                "fecha: La apertura no puede ser posterior a movimientos existentes.".into(),
            );
        }
        if settings.opening_date > old.opening_date {
            let previous_close: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM day_closures WHERE date<?)",
            ).bind(&settings.opening_date).fetch_one(&mut self.conn).await.map_err(err)?;
            if previous_close {
                return Err("fecha: La apertura no puede ser posterior a un arqueo de cierre registrado.".into());
            }
        }
        // A consistent backup was created before BEGIN IMMEDIATE.
        let json = serde_json::to_string(&settings).map_err(err)?;
        sqlx::query("UPDATE settings SET value=? WHERE id=1")
            .bind(&json)
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        self.audit(
            None,
            "ajustes",
            Some(serde_json::to_string(&old).map_err(err)?),
            Some(json),
        )
        .await?;
        if old.opening_cents != settings.opening_cents || old.opening_date != settings.opening_date {
            self.mark_changed_closures(&settings.opening_date).await?;
        }
        if old.backup_dir != settings.backup_dir {
            self.auto_day = None;
            self.clear_backup_error();
        }
        Ok("settings".into())
    }

    async fn save_box(&mut self, mut cash_box: CashBox) -> Result<String> {
        self.settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        cash_box.name = cash_box.name.trim().into();
        let boxes = self.boxes().await?;
        let old = boxes.iter().find(|b| b.id == cash_box.id);
        if old.is_none() {
            cash_box.id = Uuid::new_v4().to_string();
        }
        let mut next: Vec<_> = boxes
            .iter()
            .filter(|b| b.id != cash_box.id)
            .cloned()
            .collect();
        next.push(cash_box.clone());
        validate_boxes(&next)?;
        sqlx::query("INSERT INTO cash_boxes(id,name,active) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,active=excluded.active").bind(&cash_box.id).bind(&cash_box.name).bind(cash_box.active).execute(&mut self.conn).await.map_err(err)?;
        self.audit(
            None,
            "caja",
            old.map(serde_json::to_string).transpose().map_err(err)?,
            Some(serde_json::to_string(&cash_box).map_err(err)?),
        )
        .await?;
        Ok(cash_box.id)
    }

    pub(super) async fn entry_position(&mut self, date: &str, old: Option<&Entry>) -> Result<i64> {
        if let Some(entry) = old.filter(|entry| entry.date == date) {
            return Ok(entry.position);
        }
        sqlx::query_scalar("SELECT COALESCE(MAX(position),0)+1 FROM journal_entries WHERE date=?")
            .bind(date)
            .fetch_one(&mut self.conn)
            .await
            .map_err(err)
    }

    async fn save_cash_count(&mut self, draft: CashCountDraft) -> Result<String> {
        if self.cash_count_exists(&draft).await? {
            return Ok(draft.id.to_string());
        }
        let counted = draft.validate()?;
        let snapshot = self.cash_count_snapshot().await?;
        if draft.date != snapshot.date || draft.expected_cents != snapshot.expected_cents {
            return Err("NEXORA_CONFLICT:La fecha o el saldo del fondo han cambiado. Revisa el arqueo de nuevo.".into());
        }
        self.ensure_day_open(&draft.date).await?;
        let adjustment = if let Some(reason) = draft.adjustment_reason.as_deref() {
            let expected: i64 = snapshot.expected_cents.parse().map_err(err)?;
            Some(self.write_count_adjustment(&draft.date, expected, counted, reason).await?)
        } else {
            None
        };
        self.insert_cash_count(&draft, adjustment.as_deref())
            .await?;
        Ok(draft.id.to_string())
    }

    pub(super) async fn write_count_adjustment(&mut self, day: &str, expected: i64, counted: i64, reason: &str) -> Result<String> {
        let difference = counted
                .checked_sub(expected)
                .ok_or("El importe de la diferencia es demasiado grande.")?;
            if difference == 0 {
                return Err("El fondo cuadra. Guarda el arqueo sin ajuste.".into());
            }
            let entry = Entry {
                id: String::new(),
                date: day.into(),
                position: 0,
                kind: if difference > 0 {
                    Kind::AdjustmentPositive
                } else {
                    Kind::AdjustmentNegative
                },
                concept: reason.trim().to_owned(),
                cents: difference.unsigned_abs().to_string(),
                category: String::new(),
                notes: String::new(),
                boxes: Vec::new(),
                allocations: Vec::new(),
                allocated: false,
                voided: false,
                version: 0,
                created_at: String::new(),
                updated_at: String::new(),
            };
        self.save_entry(entry, None, None).await
    }

    pub(super) async fn save_entry(
        &mut self,
        entry: Entry,
        before_id: Option<String>,
        after_id: Option<String>,
    ) -> Result<String> {
        self.save_entry_with_history(entry, before_id, after_id, None)
            .await
    }

    async fn save_entry_with_history(
        &mut self,
        mut entry: Entry,
        before_id: Option<String>,
        after_id: Option<String>,
        recovery: Option<(i64, HistorySide)>,
    ) -> Result<String> {
        let settings = self
            .settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        let entries = self.read_entries(None, None, Some(&entry.id)).await?;
        let old = entries.iter().find(|e| e.id == entry.id);
        if !entry.id.is_empty() && old.is_none() {
            return Err("No se encuentra el movimiento original.".into());
        }
        if old.is_some_and(|e| e.version != entry.version) {
            return Err(
                "NEXORA_CONFLICT:El movimiento ha cambiado. Vuelve a abrirlo antes de guardar."
                    .into(),
            );
        }
        if old.is_some_and(|e| e.voided) {
            return Err("Recupera el movimiento anulado antes de editarlo.".into());
        }
        self.ensure_day_open(&entry.date).await?;
        if let Some(old) = old.filter(|old| old.date != entry.date) {
            self.ensure_day_open(&old.date).await?;
        }
        entry.concept = entry.concept.trim().into();
        entry.category = entry.category.trim().into();
        validate_entry(&entry, &settings, &self.boxes().await?, old)?;
        entry.id = old
            .map(|e| e.id.clone())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        entry.version = old.map(|e| e.version + 1).unwrap_or(1);
        entry.created_at = old.map(|e| e.created_at.clone()).unwrap_or_else(now);
        entry.updated_at = now();
        entry.voided = false;
        entry.position = self.entry_position(&entry.date, old).await?;
        sqlx::query("INSERT INTO journal_entries(id,date,position,kind,concept,cents,category,notes,allocated,voided,version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET date=excluded.date,position=excluded.position,kind=excluded.kind,concept=excluded.concept,cents=excluded.cents,category=excluded.category,notes=excluded.notes,allocated=excluded.allocated,version=excluded.version,updated_at=excluded.updated_at")
            .bind(&entry.id).bind(&entry.date).bind(entry.position).bind(entry.kind.as_str()).bind(&entry.concept).bind(amount(&entry.cents,false)?).bind(&entry.category).bind(&entry.notes).bind(entry.allocated).bind(false).bind(entry.version).bind(&entry.created_at).bind(&entry.updated_at).execute(&mut self.conn).await.map_err(err)?;
        if old.is_some() {
            sqlx::query("DELETE FROM entry_box_members WHERE entry_id=?")
                .bind(&entry.id)
                .execute(&mut self.conn)
                .await
                .map_err(err)?;
        }
        for b in &entry.boxes {
            sqlx::query("INSERT INTO entry_box_members(entry_id,box_id) VALUES(?,?)")
                .bind(&entry.id)
                .bind(b)
                .execute(&mut self.conn)
                .await
                .map_err(err)?;
        }
        for a in &entry.allocations {
            sqlx::query("INSERT INTO entry_allocations(entry_id,box_id,cents) VALUES(?,?,?)")
                .bind(&entry.id)
                .bind(&a.box_id)
                .bind(amount(&a.cents, false)?)
                .execute(&mut self.conn)
                .await
                .map_err(err)?;
        }
        if before_id.is_some() || after_id.is_some() {
            self.reorder(&entry.id, &entry.date, before_id, after_id, false)
                .await?;
        }
        let saved = self
            .read_entries(None, None, Some(&entry.id))
            .await?
            .into_iter()
            .find(|e| e.id == entry.id)
            .ok_or("No se encuentra el movimiento guardado.")?;
        self.audit_movement(
            old,
            &saved,
            if recovery.is_some() {
                "recuperación de valores"
            } else if old.is_some() {
                "edición"
            } else {
                "creación"
            },
            recovery,
        )
        .await?;
        if old.is_none_or(|old| old.date != saved.date || old.cents != saved.cents || old.kind.sign() != saved.kind.sign()) {
            let from = old.map_or(saved.date.as_str(), |old| old.date.as_str().min(saved.date.as_str()));
            self.mark_changed_closures(from).await?;
        }
        Ok(entry.id)
    }

    async fn set_voided(&mut self, id: String, version: i64, voided: bool) -> Result<String> {
        let entries = self.read_entries(None, None, Some(&id)).await?;
        let old = entries
            .iter()
            .find(|e| e.id == id)
            .ok_or("No se encuentra el movimiento.")?;
        if old.version != version {
            return Err("NEXORA_CONFLICT:El movimiento ha cambiado. Actualiza el libro.".into());
        }
        if old.voided == voided {
            return Err("El movimiento ya tiene ese estado.".into());
        }
        self.ensure_day_open(&old.date).await?;
        let changed_at = now();
        sqlx::query(
            "UPDATE journal_entries SET voided=?,version=version+1,updated_at=? WHERE id=?",
        )
        .bind(voided)
        .bind(&changed_at)
        .bind(&id)
        .execute(&mut self.conn)
        .await
        .map_err(err)?;
        let mut updated = old.clone();
        updated.voided = voided;
        updated.version += 1;
        updated.updated_at = changed_at;
        self.audit_movement(
            Some(old),
            &updated,
            if voided {
                "anulación"
            } else {
                "recuperación"
            },
            None,
        )
        .await?;
        self.mark_changed_closures(&old.date).await?;
        Ok(id)
    }

    async fn move_entry(
        &mut self,
        id: String,
        version: i64,
        before_id: Option<String>,
        after_id: Option<String>,
    ) -> Result<String> {
        let entries = self.read_entries(None, None, Some(&id)).await?;
        let old = entries
            .iter()
            .find(|e| e.id == id)
            .ok_or("No se encuentra el movimiento.")?;
        if old.version != version || old.voided {
            return Err(
                "NEXORA_CONFLICT:El movimiento ha cambiado o está anulado. Actualiza el libro."
                    .into(),
            );
        }
        self.ensure_day_open(&old.date).await?;
        self.reorder(&id, &old.date, before_id, after_id, true)
            .await?;
        Ok(id)
    }
    async fn reorder(
        &mut self,
        id: &str,
        date: &str,
        before_id: Option<String>,
        after_id: Option<String>,
        audit_moved_entry: bool,
    ) -> Result<()> {
        if before_id.is_some() && after_id.is_some() {
            return Err("Elige una sola posición de destino.".into());
        }
        let all = self.read_entries(Some(date), Some(date), None).await?;
        let entry = all
            .iter()
            .find(|e| e.id == id)
            .ok_or("No existe el movimiento.")?;
        let mut day: Vec<_> = all
            .iter()
            .filter(|e| e.date == date && e.id != id)
            .cloned()
            .collect();
        let at = if let Some(target) = before_id {
            day.iter()
                .position(|e| e.id == target)
                .ok_or("La posición de destino no pertenece al día.")?
        } else if let Some(target) = after_id {
            day.iter()
                .position(|e| e.id == target)
                .ok_or("La posición de destino no pertenece al día.")?
                + 1
        } else {
            day.len()
        };
        day.insert(at, entry.clone());
        let operation = Uuid::new_v4().to_string();
        let changed_at = now();
        for (index, e) in day.iter().enumerate() {
            let pos = index as i64 + 1;
            if pos != e.position {
                // Una fila anulada solo puede recuperarse; reordenar no debe invalidar
                // la versión que conserva la acción de deshacer.
                let delta = if e.voided { 0 } else { 1 };
                sqlx::query("UPDATE journal_entries SET position=?,version=version+?,updated_at=? WHERE id=?").bind(pos).bind(delta).bind(&changed_at).bind(&e.id).execute(&mut self.conn).await.map_err(err)?;
                // A save already records the movement at its final position.
                // Only its neighbours need separate order events in that case.
                if e.id == id && !audit_moved_entry {
                    continue;
                }
                let mut updated = e.clone();
                updated.position = pos;
                updated.version += delta;
                updated.updated_at.clone_from(&changed_at);
                self.write_audit(
                    Some(&e.id),
                    "orden",
                    Some(serde_json::to_string(e).map_err(err)?),
                    Some(serde_json::to_string(&updated).map_err(err)?),
                    Some((&operation, id, &changed_at)),
                    None,
                )
                .await?;
            }
        }
        Ok(())
    }
}

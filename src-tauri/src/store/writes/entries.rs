use crate::domain::*;
use crate::store::{err, now, Store};
use uuid::Uuid;

impl Store {
    pub(in crate::store) async fn entry_position(
        &mut self,
        date: &str,
        old: Option<&Entry>,
    ) -> Result<i64> {
        if let Some(entry) = old.filter(|entry| entry.date == date) {
            return Ok(entry.position);
        }
        sqlx::query_scalar("SELECT COALESCE(MAX(position),0)+1 FROM journal_entries WHERE date=?")
            .bind(date)
            .fetch_one(&mut self.conn)
            .await
            .map_err(err)
    }

    pub(in crate::store) async fn save_entry(
        &mut self,
        entry: Entry,
        before_id: Option<String>,
        after_id: Option<String>,
    ) -> Result<String> {
        let settings = self.entry_settings().await?;
        let original = if entry.id.is_empty() {
            None
        } else {
            Some(
                self.entry_by_id(&entry.id)
                    .await?
                    .ok_or("No se encuentra el movimiento original.")?,
            )
        };
        self.persist_entry(
            entry,
            original.as_ref(),
            &settings,
            before_id,
            after_id,
            None,
        )
        .await
    }

    async fn entry_settings(&mut self) -> Result<Settings> {
        self.settings()
            .await?
            .ok_or_else(|| "Primero configura el libro.".into())
    }

    pub(super) async fn complete_allocation(
        &mut self,
        id: String,
        version: i64,
        allocations: Vec<Allocation>,
    ) -> Result<String> {
        let original = self
            .entry_by_id(&id)
            .await?
            .filter(|entry| {
                entry.version == version
                    && !entry.voided
                    && entry.kind == Kind::Collection
                    && !entry.allocated
            })
            .ok_or(
                "NEXORA_CONFLICT:La recaudación ha cambiado. Actualiza la lista de pendientes.",
            )?;
        let settings = self.entry_settings().await?;
        let updated = Entry {
            allocated: true,
            allocations,
            ..original.clone()
        };
        self.persist_entry(updated, Some(&original), &settings, None, None, None)
            .await
    }

    pub(super) async fn recover_history(
        &mut self,
        request: HistoryRecoveryRequest,
    ) -> Result<String> {
        let source = (request.selection.event_id, request.selection.side);
        // Recreate the preview under the write lock. Never trust a client-supplied snapshot.
        let prepared = self.preview_history_recovery(request.selection).await?;
        if prepared.preview != request.preview {
            return Err(crate::store::history::STALE_HISTORY.into());
        }
        let settings = self.entry_settings().await?;
        self.persist_entry(
            prepared.proposed,
            Some(&prepared.current),
            &settings,
            None,
            None,
            Some(source),
        )
        .await
    }

    // The original, when present, was read inside this write transaction.
    async fn persist_entry(
        &mut self,
        mut entry: Entry,
        old: Option<&Entry>,
        settings: &Settings,
        before_id: Option<String>,
        after_id: Option<String>,
        recovery: Option<(i64, HistorySide)>,
    ) -> Result<String> {
        if old.is_some_and(|e| e.version != entry.version) {
            return Err(
                "NEXORA_CONFLICT:El movimiento ha cambiado. Vuelve a abrirlo antes de guardar."
                    .into(),
            );
        }
        if old.is_some_and(|e| e.voided) {
            return Err("Recupera el movimiento anulado antes de editarlo.".into());
        }
        if let Some(old) = old {
            self.protect_linked_edit(old, &entry).await?;
        }
        self.ensure_day_open(&entry.date).await?;
        if let Some(old) = old.filter(|old| old.date != entry.date) {
            self.ensure_day_open(&old.date).await?;
        }
        entry.concept = entry.concept.trim().into();
        entry.category = entry.category.trim().into();
        let boxes = self.movement_boxes(old, &entry).await?;
        validate_entry(&entry, settings, &boxes, old)?;
        entry.id = old
            .map(|e| e.id.clone())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        entry.version = old.map(|e| e.version + 1).unwrap_or(1);
        entry.created_at = old.map(|e| e.created_at.clone()).unwrap_or_else(now);
        entry.updated_at = now();
        entry.voided = false;
        entry.position = self.entry_position(&entry.date, old).await?;
        sqlx::query(
            "INSERT INTO journal_entries(
                id,date,position,kind,concept,cents,category,notes,allocated,voided,version,created_at,updated_at
             ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(id) DO UPDATE SET
                date=excluded.date, position=excluded.position, kind=excluded.kind,
                concept=excluded.concept, cents=excluded.cents, category=excluded.category,
                notes=excluded.notes, allocated=excluded.allocated, version=excluded.version,
                updated_at=excluded.updated_at",
        )
        .bind(&entry.id)
        .bind(&entry.date)
        .bind(entry.position)
        .bind(entry.kind.as_str())
        .bind(&entry.concept)
        .bind(amount(&entry.cents, false)?)
        .bind(&entry.category)
        .bind(&entry.notes)
        .bind(entry.allocated)
        .bind(false)
        .bind(entry.version)
        .bind(&entry.created_at)
        .bind(&entry.updated_at)
        .execute(&mut self.conn)
        .await
        .map_err(err)?;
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
            .entry_by_id(&entry.id)
            .await?
            .ok_or("No se encuentra el movimiento guardado.")?;
        self.audit_movement(
            old,
            &saved,
            boxes,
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
        if old.is_none_or(|old| {
            old.date != saved.date
                || old.cents != saved.cents
                || old.kind.sign() != saved.kind.sign()
        }) {
            let from = old.map_or(saved.date.as_str(), |old| {
                old.date.as_str().min(saved.date.as_str())
            });
            self.mark_changed_closures(from, Some(&saved.id)).await?;
        }
        Ok(entry.id)
    }

    // Validation needs the new boxes and the audit also names any removed ones.
    async fn movement_boxes(
        &mut self,
        before: Option<&Entry>,
        after: &Entry,
    ) -> Result<Vec<CashBox>> {
        if after.boxes.is_empty() && before.is_none_or(|entry| entry.boxes.is_empty()) {
            Ok(Vec::new())
        } else {
            self.boxes().await
        }
    }

    pub(super) async fn set_voided(
        &mut self,
        id: String,
        version: i64,
        voided: bool,
    ) -> Result<String> {
        let date = self.change_void_state(id.clone(), version, voided).await?;
        self.mark_changed_closures(&date, Some(&id)).await?;
        Ok(id)
    }

    // A recovery checks the final batch balance, never intermediate rows.
    pub(crate) async fn change_void_state(
        &mut self,
        id: String,
        version: i64,
        voided: bool,
    ) -> Result<String> {
        let old = self
            .entry_by_id(&id)
            .await?
            .ok_or("No se encuentra el movimiento.")?;
        if old.version != version {
            return Err("NEXORA_CONFLICT:El movimiento ha cambiado. Actualiza el libro.".into());
        }
        if old.voided == voided {
            return Err("El movimiento ya tiene ese estado.".into());
        }
        if voided {
            self.ensure_not_compensated(&id).await?;
        } else {
            self.check_compensation_recovery(&old).await?;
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
        let boxes = self.movement_boxes(Some(&old), &updated).await?;
        self.audit_movement(
            Some(&old),
            &updated,
            boxes,
            if voided {
                "anulación"
            } else {
                "recuperación"
            },
            None,
        )
        .await?;
        Ok(old.date)
    }

    pub(super) async fn move_entry(
        &mut self,
        id: String,
        version: i64,
        before_id: Option<String>,
        after_id: Option<String>,
    ) -> Result<String> {
        let old = self
            .entry_by_id(&id)
            .await?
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
        let mut day = self.read_entries(Some(date), Some(date)).await?;
        let source = day
            .iter()
            .position(|entry| entry.id == id)
            .ok_or("No existe el movimiento.")?;
        let entry = day.remove(source);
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
        day.insert(at, entry);
        let operation = Uuid::new_v4().to_string();
        let changed_at = now();
        for (index, mut e) in day.into_iter().enumerate() {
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
                let before = serde_json::to_string(&e).map_err(err)?;
                e.position = pos;
                e.version += delta;
                e.updated_at.clone_from(&changed_at);
                self.write_audit(
                    Some(&e.id),
                    "orden",
                    Some(before),
                    Some(serde_json::to_string(&e).map_err(err)?),
                    Some((&operation, id, &changed_at)),
                    None,
                )
                .await?;
            }
        }
        Ok(())
    }
}

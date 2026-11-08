use crate::domain::*;
use chrono::{Local, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode},
    Connection, Row, SqliteConnection,
};
use std::path::{Path, PathBuf};
use uuid::Uuid;

fn err(e: impl std::fmt::Display) -> String {
    format!("No se ha guardado la operación: {e}")
}
fn now() -> String {
    Utc::now().to_rfc3339()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    SaveReportPreferences {
        preferences: ReportPreferences,
    },
    Initialize {
        settings: Settings,
        boxes: Vec<CashBox>,
        confirm_zero: bool,
    },
    SaveSettings {
        settings: Settings,
    },
    SaveBox {
        cash_box: CashBox,
    },
    SaveEntry {
        entry: Entry,
        before_id: Option<String>,
        after_id: Option<String>,
    },
    VoidEntry {
        id: String,
        version: i64,
        voided: bool,
    },
    MoveEntry {
        id: String,
        version: i64,
        before_id: Option<String>,
        after_id: Option<String>,
    },
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReportPreferences {
    pub kind: String,
    pub paper: String,
    pub landscape: bool,
    pub corporate: bool,
    pub notes: bool,
    pub breakdown: bool,
}
#[derive(Serialize, Deserialize)]
pub struct BackupInfo {
    pub path: String,
    pub created_at: String,
    pub business: String,
    pub entries: i64,
    pub opening_date: String,
}

pub struct Store {
    pub conn: SqliteConnection,
    pub data_dir: PathBuf,
    pub last_backup: Option<String>,
    pub backup_error: Option<String>,
    auto_day: Option<String>,
}
impl Store {
    pub async fn recover_unopened(data_dir: &Path, source: &Path) -> Result<()> {
        std::fs::create_dir_all(data_dir).map_err(err)?;
        let staged = data_dir.join(format!("candidate-{}.sqlite", Uuid::new_v4()));
        std::fs::copy(source, &staged).map_err(err)?;
        if let Err(e) = Self::inspect(&staged).await {
            let _ = std::fs::remove_file(&staged);
            return Err(e);
        }
        let rescue = data_dir
            .join("recovery")
            .join(format!("previo-arranque-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&rescue).map_err(err)?;
        let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
        for name in ["nexora.sqlite", "nexora.sqlite-wal", "nexora.sqlite-shm"] {
            let original = data_dir.join(name);
            let preserved = rescue.join(name);
            if original.exists() {
                if let Err(e) = std::fs::rename(&original, &preserved) {
                    for (from, to) in moved.iter().rev() {
                        let _ = std::fs::rename(to, from);
                    }
                    let _ = std::fs::remove_file(&staged);
                    return Err(format!("No se ha podido conservar el libro anterior: {e}"));
                }
                moved.push((original, preserved));
            }
        }
        if let Err(e) = std::fs::rename(&staged, data_dir.join("nexora.sqlite")) {
            for (from, to) in moved.iter().rev() {
                let _ = std::fs::rename(to, from);
            }
            return Err(format!("No se ha podido recuperar el libro: {e}"));
        }
        let _ = std::fs::remove_file(data_dir.join("backup-status.json"));
        Ok(())
    }
    pub async fn open(data_dir: PathBuf) -> Result<Self> {
        std::fs::create_dir_all(&data_dir).map_err(err)?;
        let path = data_dir.join("nexora.sqlite");
        // Preserve the pre-migration database before SQLx changes its schema.
        let options = SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true)
            .busy_timeout(std::time::Duration::from_secs(3))
            .foreign_keys(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(sqlx::sqlite::SqliteSynchronous::Full);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .map_err(err)?;
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut conn)
            .await
            .map_err(err)?;
        if version > 1 {
            return Err("Este libro pertenece a una versión más reciente de Nexora. Instala esa versión para abrirlo.".into());
        }
        if version > 0 {
            let pending: bool = sqlx::query_scalar(
                "SELECT NOT EXISTS(SELECT 1 FROM sqlite_master WHERE name='_sqlx_migrations')",
            )
            .fetch_one(&mut conn)
            .await
            .map_err(err)?;
            if pending {
                return Err(
                    "La estructura del libro no es compatible. Restaura una copia válida.".into(),
                );
            }
        }
        let migrator = sqlx::migrate!("./migrations");
        if version > 0 {
            let applied: i64 = sqlx::query_scalar(
                "SELECT COALESCE(MAX(version),0) FROM _sqlx_migrations WHERE success=1",
            )
            .fetch_one(&mut conn)
            .await
            .map_err(err)?;
            if migrator.iter().any(|m| m.version > applied) {
                let recovery = data_dir.join("recovery");
                std::fs::create_dir_all(&recovery).map_err(err)?;
                let target =
                    recovery.join(format!("nexora-previa-migracion-{}.sqlite", Uuid::new_v4()));
                sqlx::query("VACUUM main INTO ?")
                    .bind(target.to_string_lossy().as_ref())
                    .execute(&mut conn)
                    .await
                    .map_err(err)?;
            }
        }
        migrator.run(&mut conn).await.map_err(|e| {
            format!("No se ha podido migrar el libro. Se ha detenido la apertura: {e}")
        })?;
        let status = data_dir.join("backup-status.json");
        let previous: Option<(String, String)> = std::fs::read(status)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok());
        Ok(Self {
            conn,
            data_dir,
            last_backup: previous.as_ref().map(|p| p.0.clone()),
            auto_day: previous.map(|p| p.1),
            backup_error: None,
        })
    }
    pub async fn settings(&mut self) -> Result<Option<Settings>> {
        let value: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE id=1")
            .fetch_optional(&mut self.conn)
            .await
            .map_err(err)?;
        value
            .map(|s| serde_json::from_str(&s).map_err(err))
            .transpose()
    }
    pub async fn record_startup_recovery(&mut self) -> Result<()> {
        self.audit(None, "recuperación al iniciar", None, None)
            .await
    }
    pub async fn boxes(&mut self) -> Result<Vec<CashBox>> {
        Ok(
            sqlx::query("SELECT id,name,active FROM cash_boxes ORDER BY (id GLOB '*[^0-9]*'), CAST(id AS INTEGER), rowid")
                .fetch_all(&mut self.conn)
                .await
                .map_err(err)?
                .iter()
                .map(|r| CashBox {
                    id: r.get("id"),
                    name: r.get("name"),
                    active: r.get("active"),
                })
                .collect(),
        )
    }
    pub async fn entries(&mut self) -> Result<Vec<Entry>> {
        let rows = sqlx::query("SELECT * FROM journal_entries ORDER BY date,position,id")
            .fetch_all(&mut self.conn)
            .await
            .map_err(err)?;
        let members = sqlx::query(
            "SELECT m.entry_id,m.box_id FROM entry_box_members m \
             JOIN cash_boxes b ON b.id=m.box_id \
             ORDER BY (b.id GLOB '*[^0-9]*'), CAST(b.id AS INTEGER), b.rowid",
        )
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?;
        let allocations = sqlx::query(
            "SELECT a.entry_id,a.box_id,a.cents FROM entry_allocations a \
             JOIN cash_boxes b ON b.id=a.box_id \
             ORDER BY (b.id GLOB '*[^0-9]*'), CAST(b.id AS INTEGER), b.rowid",
        )
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?;
        let mut member_map = std::collections::HashMap::<String, Vec<String>>::new();
        for m in members {
            member_map
                .entry(m.get("entry_id"))
                .or_default()
                .push(m.get("box_id"));
        }
        let mut allocation_map = std::collections::HashMap::<String, Vec<Allocation>>::new();
        for a in allocations {
            allocation_map
                .entry(a.get("entry_id"))
                .or_default()
                .push(Allocation {
                    box_id: a.get("box_id"),
                    cents: a.get::<i64, _>("cents").to_string(),
                });
        }
        rows.iter()
            .map(|r| {
                let id: String = r.get("id");
                let kind: String = r.get("kind");
                Ok(Entry {
                    boxes: member_map.remove(&id).unwrap_or_default(),
                    allocations: allocation_map.remove(&id).unwrap_or_default(),
                    id,
                    date: r.get("date"),
                    position: r.get("position"),
                    kind: serde_json::from_value(serde_json::Value::String(kind)).map_err(err)?,
                    concept: r.get("concept"),
                    cents: r.get::<i64, _>("cents").to_string(),
                    category: r.get("category"),
                    notes: r.get("notes"),
                    allocated: r.get("allocated"),
                    voided: r.get("voided"),
                    version: r.get("version"),
                    created_at: r.get("created_at"),
                    updated_at: r.get("updated_at"),
                })
            })
            .collect()
    }
    pub async fn view(&mut self, q: Query) -> Result<BookView> {
        let settings = self.settings().await?;
        let boxes = self.boxes().await?;
        let entries = self.entries().await?;
        build_view(
            settings,
            boxes,
            entries,
            q,
            self.last_backup.clone(),
            self.backup_error.clone(),
        )
    }
    pub async fn mutate_and_view(&mut self, action: Action, query: Query) -> Result<BookView> {
        self.view(query.clone()).await?;
        self.mutate(action).await?;
        self.view(query).await.map_err(|e| format!("NEXORA_WRITE_COMMITTED:{e}"))
    }
    async fn audit(
        &mut self,
        entry_id: Option<&str>,
        action: &str,
        before: Option<String>,
        after: Option<String>,
    ) -> Result<()> {
        sqlx::query("INSERT INTO audit_events(entry_id,occurred_at,action,before_json,after_json) VALUES(?,?,?,?,?)").bind(entry_id).bind(now()).bind(action).bind(before).bind(after).execute(&mut self.conn).await.map_err(err)?;
        Ok(())
    }
    pub async fn history(&mut self, id: Option<String>) -> Result<Vec<Audit>> {
        let rows=sqlx::query("SELECT * FROM audit_events WHERE (? IS NULL OR entry_id=?) ORDER BY id DESC LIMIT 1000").bind(&id).bind(&id).fetch_all(&mut self.conn).await.map_err(err)?;
        Ok(rows
            .iter()
            .map(|r| Audit {
                id: r.get("id"),
                entry_id: r.get("entry_id"),
                occurred_at: r.get("occurred_at"),
                action: r.get("action"),
                before_json: r.get("before_json"),
                after_json: r.get("after_json"),
            })
            .collect())
    }
    async fn auto_backup(&mut self) -> Result<()> {
        if self.auto_day.as_deref() == Some(&Local::now().format("%Y-%m-%d").to_string()) {
            return Ok(());
        }
        if let Some(s) = self.settings().await? {
            if let Err(e) = self.backup(PathBuf::from(&s.backup_dir), true).await {
                self.backup_error = Some(e.clone());
                return Err(format!("La copia automática ha fallado. No se ha guardado el cambio. Revisa la carpeta en Ajustes. {e}"));
            }
        }
        Ok(())
    }
    pub async fn mutate(&mut self, action: Action) -> Result<String> {
        // Changing backup destination must remain possible when the old disk is unavailable.
        if let Action::SaveSettings { settings } = &action {
            validate_settings(settings)?;
            if let Some(old) = self.settings().await? {
                // Only accounting-relevant changes need a fresh snapshot. Preferences
                // such as check_updates must remain editable when the backup disk is offline.
                if old.business != settings.business
                    || old.opening_date != settings.opening_date
                    || old.opening_cents != settings.opening_cents
                    || old.backup_dir != settings.backup_dir
                    || old.retention != settings.retention
                {
                    self.backup(PathBuf::from(&settings.backup_dir), false)
                        .await?;
                }
            }
        } else {
            self.auto_backup().await?;
        }
        sqlx::query("BEGIN IMMEDIATE")
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        let result: Result<String> = async {
            let id = self.apply(action).await?;
            if let Some(s) = self.settings().await? {
                validate_total(&s, &self.entries().await?)?;
            }
            Ok(id)
        }
        .await;
        match result {
            Ok(id) => {
                if let Err(e) = sqlx::query("COMMIT").execute(&mut self.conn).await {
                    let _ = sqlx::query("ROLLBACK").execute(&mut self.conn).await;
                    return Err(err(e));
                }
                Ok(id)
            }
            Err(e) => {
                let _ = sqlx::query("ROLLBACK").execute(&mut self.conn).await;
                Err(e)
            }
        }
    }
    async fn apply(&mut self, action: Action) -> Result<String> {
        match action {
            Action::SaveReportPreferences { preferences } => {
                self.settings()
                    .await?
                    .ok_or("Primero configura el libro.")?;
                if ![
                    "detailed", "daily", "monthly", "boxes", "outgoing", "income", "custom",
                ]
                .contains(&preferences.kind.as_str())
                    || !["A4", "A3"].contains(&preferences.paper.as_str())
                {
                    return Err("Preferencias de informe inválidas.".into());
                }
                let before = self
                    .report_preferences()
                    .await?
                    .map(|p| serde_json::to_string(&p))
                    .transpose()
                    .map_err(err)?;
                let value = serde_json::to_string(&preferences).map_err(err)?;
                sqlx::query("INSERT INTO report_profiles(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value").bind(&value).execute(&mut self.conn).await.map_err(err)?;
                self.audit(None, "preferencias de informe", before, Some(value))
                    .await?;
                Ok("report_preferences".into())
            }
            Action::Initialize {
                mut settings,
                boxes,
                confirm_zero,
            } => {
                if self.settings().await?.is_some() {
                    return Err("El libro ya está configurado.".into());
                }
                settings.business = settings.business.trim().into();
                validate_settings(&settings)?;
                if amount(&settings.opening_cents, true)? == 0 && !confirm_zero {
                    return Err("apertura: Confirma que empiezas con cero euros.".into());
                }
                if boxes.len() != 5 || boxes.iter().any(|b| b.name.trim().is_empty()) {
                    return Err("Confirma las cinco cajas iniciales.".into());
                }
                if !boxes.iter().any(|b| b.active) {
                    return Err("cajas: Selecciona al menos una caja activa.".into());
                }
                std::fs::create_dir_all(&settings.backup_dir).map_err(err)?;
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
            Action::SaveSettings { mut settings } => {
                let old = self
                    .settings()
                    .await?
                    .ok_or("Primero configura el libro.")?;
                settings.business = settings.business.trim().into();
                validate_settings(&settings)?;
                if self
                    .entries()
                    .await?
                    .iter()
                    .any(|e| e.date < settings.opening_date)
                {
                    return Err(
                        "fecha: La apertura no puede ser posterior a movimientos existentes."
                            .into(),
                    );
                }
                std::fs::create_dir_all(&settings.backup_dir).map_err(err)?;
                // Snapshot current database before modifying any accounting settings.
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
                self.auto_day = None;
                self.backup_error = None;
                Ok("settings".into())
            }
            Action::SaveBox { mut cash_box } => {
                self.settings()
                    .await?
                    .ok_or("Primero configura el libro.")?;
                cash_box.name = cash_box.name.trim().into();
                if cash_box.name.is_empty() || cash_box.name.chars().count() > 100 {
                    return Err("caja: Escribe un nombre de hasta 100 caracteres.".into());
                }
                let boxes = self.boxes().await?;
                let old = boxes.iter().find(|b| b.id == cash_box.id);
                if boxes.iter().any(|b| {
                    b.name.to_lowercase() == cash_box.name.to_lowercase() && b.id != cash_box.id
                }) {
                    return Err("caja: Ya existe una caja con ese nombre.".into());
                }
                if old.is_none() {
                    cash_box.id = Uuid::new_v4().to_string();
                }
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
            Action::SaveEntry {
                mut entry,
                before_id,
                after_id,
            } => {
                let settings = self
                    .settings()
                    .await?
                    .ok_or("Primero configura el libro.")?;
                let entries = self.entries().await?;
                let old = entries.iter().find(|e| e.id == entry.id);
                if !entry.id.is_empty() && old.is_none() {
                    return Err("No se encuentra el movimiento original.".into());
                }
                if old.is_some_and(|e| e.version != entry.version) {
                    return Err(
                        "El movimiento ha cambiado. Vuelve a abrirlo antes de guardar.".into(),
                    );
                }
                if old.is_some_and(|e| e.voided) {
                    return Err("Recupera el movimiento anulado antes de editarlo.".into());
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
                entry.position = if let Some(e) = old.filter(|e| e.date == entry.date) {
                    e.position
                } else {
                    entries
                        .iter()
                        .filter(|e| e.date == entry.date)
                        .map(|e| e.position)
                        .max()
                        .unwrap_or(0)
                        + 1
                };
                sqlx::query("INSERT INTO journal_entries(id,date,position,kind,concept,cents,category,notes,allocated,voided,version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET date=excluded.date,position=excluded.position,kind=excluded.kind,concept=excluded.concept,cents=excluded.cents,category=excluded.category,notes=excluded.notes,allocated=excluded.allocated,version=excluded.version,updated_at=excluded.updated_at")
                    .bind(&entry.id).bind(&entry.date).bind(entry.position).bind(entry.kind.as_str()).bind(&entry.concept).bind(amount(&entry.cents,false)?).bind(&entry.category).bind(&entry.notes).bind(entry.allocated).bind(false).bind(entry.version).bind(&entry.created_at).bind(&entry.updated_at).execute(&mut self.conn).await.map_err(err)?;
                sqlx::query("DELETE FROM entry_box_members WHERE entry_id=?")
                    .bind(&entry.id)
                    .execute(&mut self.conn)
                    .await
                    .map_err(err)?;
                for b in &entry.boxes {
                    sqlx::query("INSERT INTO entry_box_members(entry_id,box_id) VALUES(?,?)")
                        .bind(&entry.id)
                        .bind(b)
                        .execute(&mut self.conn)
                        .await
                        .map_err(err)?;
                }
                for a in &entry.allocations {
                    sqlx::query(
                        "INSERT INTO entry_allocations(entry_id,box_id,cents) VALUES(?,?,?)",
                    )
                    .bind(&entry.id)
                    .bind(&a.box_id)
                    .bind(amount(&a.cents, false)?)
                    .execute(&mut self.conn)
                    .await
                    .map_err(err)?;
                }
                if before_id.is_some() || after_id.is_some() {
                    self.reorder(&entry.id, &entry.date, before_id, after_id)
                        .await?;
                }
                let saved = self
                    .entries()
                    .await?
                    .into_iter()
                    .find(|e| e.id == entry.id)
                    .ok_or("No se encuentra el movimiento guardado.")?;
                self.audit(
                    Some(&entry.id),
                    if old.is_some() {
                        "edición"
                    } else {
                        "creación"
                    },
                    old.map(serde_json::to_string).transpose().map_err(err)?,
                    Some(serde_json::to_string(&saved).map_err(err)?),
                )
                .await?;
                Ok(entry.id)
            }
            Action::VoidEntry {
                id,
                version,
                voided,
            } => {
                let entries = self.entries().await?;
                let old = entries
                    .iter()
                    .find(|e| e.id == id)
                    .ok_or("No se encuentra el movimiento.")?;
                if old.version != version {
                    return Err("El movimiento ha cambiado. Actualiza el libro.".into());
                }
                if old.voided == voided {
                    return Err("El movimiento ya tiene ese estado.".into());
                }
                sqlx::query(
                    "UPDATE journal_entries SET voided=?,version=version+1,updated_at=? WHERE id=?",
                )
                .bind(voided)
                .bind(now())
                .bind(&id)
                .execute(&mut self.conn)
                .await
                .map_err(err)?;
                let mut updated = old.clone();
                updated.voided = voided;
                updated.version += 1;
                updated.updated_at = now();
                self.audit(
                    Some(&id),
                    if voided {
                        "anulación"
                    } else {
                        "recuperación"
                    },
                    Some(serde_json::to_string(old).map_err(err)?),
                    Some(serde_json::to_string(&updated).map_err(err)?),
                )
                .await?;
                Ok(id)
            }
            Action::MoveEntry {
                id,
                version,
                before_id,
                after_id,
            } => {
                let entries = self.entries().await?;
                let old = entries
                    .iter()
                    .find(|e| e.id == id)
                    .ok_or("No se encuentra el movimiento.")?;
                if old.version != version || old.voided {
                    return Err(
                        "El movimiento ha cambiado o está anulado. Actualiza el libro.".into(),
                    );
                }
                self.reorder(&id, &old.date, before_id, after_id).await?;
                Ok(id)
            }
        }
    }
    async fn reorder(
        &mut self,
        id: &str,
        date: &str,
        before_id: Option<String>,
        after_id: Option<String>,
    ) -> Result<()> {
        if before_id.is_some() && after_id.is_some() {
            return Err("Elige una sola posición de destino.".into());
        }
        let all = self.entries().await?;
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
        for (index, e) in day.iter().enumerate() {
            let pos = index as i64 + 1;
            if pos != e.position {
                sqlx::query("UPDATE journal_entries SET position=?,version=version+1,updated_at=? WHERE id=?").bind(pos).bind(now()).bind(&e.id).execute(&mut self.conn).await.map_err(err)?;
                let mut updated = e.clone();
                updated.position = pos;
                updated.version += 1;
                updated.updated_at = now();
                self.audit(
                    Some(&e.id),
                    "orden",
                    Some(serde_json::to_string(e).map_err(err)?),
                    Some(serde_json::to_string(&updated).map_err(err)?),
                )
                .await?;
            }
        }
        Ok(())
    }
    pub async fn backup(&mut self, destination: PathBuf, automatic: bool) -> Result<BackupInfo> {
        let s = self
            .settings()
            .await?
            .ok_or("Configura el libro antes de crear una copia.")?;
        std::fs::create_dir_all(&destination).map_err(err)?;
        let prefix = if automatic {
            "nexora-auto"
        } else {
            "nexora-manual"
        };
        let path = destination.join(format!(
            "{prefix}-{}-{}.sqlite",
            Local::now().format("%Y%m%d-%H%M%S"),
            Uuid::new_v4()
        ));
        sqlx::query("VACUUM main INTO ?")
            .bind(path.to_string_lossy().as_ref())
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        let info = Self::inspect(&path).await?;
        self.last_backup = Some(info.created_at.clone());
        self.backup_error = None;
        if automatic {
            let day = Local::now().format("%Y-%m-%d").to_string();
            self.auto_day = Some(day.clone());
            // Retention is best-effort: a locked or unreadable old copy must not
            // discard a fresh backup or block the financial write that follows.
            if let Ok(directory) = std::fs::read_dir(&destination) {
                let mut paths: Vec<_> = directory
                    .filter_map(|p| p.ok())
                    .filter(|p| {
                        p.file_name().to_string_lossy().starts_with("nexora-auto-")
                            && p.path().extension().is_some_and(|x| x == "sqlite")
                    })
                    .collect();
                paths.sort_by_key(|p| p.file_name());
                let remove = paths.len().saturating_sub(s.retention);
                for p in paths.into_iter().take(remove) {
                    let _ = std::fs::remove_file(p.path());
                }
            }
        }
        if let Ok(status) = serde_json::to_vec(&(
            info.created_at.clone(),
            self.auto_day.clone().unwrap_or_default(),
        )) {
            let _ = std::fs::write(self.data_dir.join("backup-status.json"), status);
        }
        Ok(info)
    }
    pub async fn report(
        &mut self,
        q: Query,
        ids: Option<Vec<String>>,
        report_kind: &str,
    ) -> Result<BookView> {
        let all = self.entries().await?;
        let settings = self.settings().await?;
        let boxes = self.boxes().await?;
        let base = build_view(
            settings.clone(),
            boxes.clone(),
            all.clone(),
            if ids.is_some() {
                Query::default()
            } else {
                q.clone()
            },
            self.last_backup.clone(),
            self.backup_error.clone(),
        )?;
        let mut selected: Vec<_> = base
            .entries
            .iter()
            .filter(|e| !e.entry.voided && ids.as_ref().is_none_or(|ids| ids.contains(&e.entry.id)))
            .map(|e| e.entry.clone())
            .collect();
        selected.retain(|e| match report_kind {
            "outgoing" => matches!(e.kind, Kind::Expense | Kind::OtherOutgoing),
            "income" => matches!(e.kind, Kind::Collection | Kind::OtherIncome),
            "boxes" => e.kind == Kind::Collection,
            _ => true,
        });
        let mut result = build_view(
            settings,
            boxes,
            selected,
            if ids.is_some() {
                Query::default()
            } else {
                q.clone()
            },
            self.last_backup.clone(),
            self.backup_error.clone(),
        )?;
        let original = build_view(
            result.settings.clone(),
            result.boxes.clone(),
            all,
            Query::default(),
            None,
            None,
        )?;
        for row in &mut result.entries {
            if let Some(real) = original.entries.iter().find(|e| e.entry.id == row.entry.id) {
                row.balance_cents = real.balance_cents.clone();
            }
        }
        for day in &mut result.days {
            if let Some(real) = original.days.iter().find(|d| d.date == day.date) {
                day.opening_cents = real.opening_cents.clone();
                day.closing_cents = real.closing_cents.clone();
            }
        }
        if ids.is_none() {
            result.totals.opening_cents = base.totals.opening_cents;
            result.totals.closing_cents = base.totals.closing_cents;
        }
        result.query = q;
        Ok(result)
    }
    pub async fn report_preferences(&mut self) -> Result<Option<ReportPreferences>> {
        let value: Option<String> =
            sqlx::query_scalar("SELECT value FROM report_profiles WHERE id=1")
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?;
        value
            .map(|v| serde_json::from_str(&v).map_err(err))
            .transpose()
    }
    pub async fn inspect(path: &Path) -> Result<BackupInfo> {
        if !path.is_file() {
            return Err("No se encuentra el archivo de copia.".into());
        }
        let options = SqliteConnectOptions::new()
            .filename(path)
            .read_only(true)
            .foreign_keys(true);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .map_err(|_| {
                "No se puede abrir la copia. Selecciona una copia SQLite de Nexora.".to_string()
            })?;
        let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&mut conn)
            .await
            .map_err(err)?;
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut conn)
            .await
            .map_err(err)?;
        if integrity != "ok" || version != 1 {
            return Err("La copia está dañada o pertenece a una versión incompatible.".into());
        }
        if !sqlx::query("PRAGMA foreign_key_check")
            .fetch_all(&mut conn)
            .await
            .map_err(err)?
            .is_empty()
        {
            return Err("La copia contiene referencias inválidas.".into());
        }
        let value: String = sqlx::query_scalar("SELECT value FROM settings WHERE id=1")
            .fetch_one(&mut conn)
            .await
            .map_err(err)?;
        let settings: Settings = serde_json::from_str(&value).map_err(err)?;
        validate_settings(&settings)?;
        // Validate complete domain data, not just the SQLite file structure.
        let mut probe = Self {
            conn,
            data_dir: PathBuf::new(),
            last_backup: None,
            backup_error: None,
            auto_day: None,
        };
        let entries = probe.entries().await?;
        let boxes = probe.boxes().await?;
        probe.report_preferences().await?;
        for e in &entries {
            validate_entry(e, &settings, &boxes, Some(e))?;
        }
        validate_total(&settings, &entries)?;
        let count = entries.len() as i64;
        let modified = std::fs::metadata(path)
            .and_then(|m| m.modified())
            .map(chrono::DateTime::<Utc>::from)
            .map_err(err)?;
        Ok(BackupInfo {
            path: path.to_string_lossy().into(),
            created_at: modified.to_rfc3339(),
            business: settings.business,
            entries: count,
            opening_date: settings.opening_date,
        })
    }
    pub async fn restore(&mut self, path: PathBuf) -> Result<()> {
        // Freeze a private candidate to avoid restoring a file changed after inspection.
        let staged = self
            .data_dir
            .join(format!("restore-{}.sqlite", Uuid::new_v4()));
        std::fs::copy(&path, &staged).map_err(err)?;
        let result = self.restore_staged(&staged).await;
        let _ = std::fs::remove_file(&staged);
        result
    }
    async fn restore_staged(&mut self, path: &Path) -> Result<()> {
        Self::inspect(path).await?;
        if self.settings().await?.is_some() {
            self.backup(self.data_dir.join("recovery"), false).await?;
        }
        sqlx::query("ATTACH DATABASE ? AS recovery")
            .bind(path.to_string_lossy().as_ref())
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        sqlx::query("BEGIN IMMEDIATE")
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        let result:Result<()>=async {
            for table in ["entry_allocations","entry_box_members","journal_entries","cash_boxes","settings","audit_events","report_profiles"] { sqlx::query(&format!("DELETE FROM main.{table}")).execute(&mut self.conn).await.map_err(err)?; }
            for table in ["settings","cash_boxes","journal_entries","entry_box_members","entry_allocations","audit_events","report_profiles"] { sqlx::query(&format!("INSERT INTO main.{table} SELECT * FROM recovery.{table}")).execute(&mut self.conn).await.map_err(err)?; }
            self.audit(None,"restauración",None,Some(serde_json::json!({"source":path.file_name().unwrap_or_default().to_string_lossy()}).to_string())).await?;
            sqlx::query("COMMIT").execute(&mut self.conn).await.map_err(err)?;
            Ok(())
        }.await;
        if result.is_err() {
            let _ = sqlx::query("ROLLBACK").execute(&mut self.conn).await;
        }
        let detach = sqlx::query("DETACH DATABASE recovery")
            .execute(&mut self.conn)
            .await
            .map_err(err);
        result?;
        detach?;
        self.auto_day = None;
        self.last_backup = None;
        self.backup_error = None;
        let _ = std::fs::remove_file(self.data_dir.join("backup-status.json"));
        Ok(())
    }
}

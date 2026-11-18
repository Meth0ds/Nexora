use super::AppState;
use crate::{
    domain::Result,
    security::{self, Envelope, Generation, Key},
    store::Store,
    CommandError, CommandResult,
};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Phase {
    Plain,
    Locked,
    Unlocking,
    Unlocked,
    Locking,
    Working,
    Recovery,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    phase: Phase,
    pub(super) protected: bool,
    revision: u64,
    session: Option<Uuid>,
    operation: Option<Uuid>,
    step: Option<&'static str>,
    cancellable: bool,
    message: Option<String>,
    error_code: Option<&'static str>,
    notice: Option<String>,
    metadata_available: bool,
}

struct PendingCode {
    fingerprint: [u8; 32],
    session: Option<Uuid>,
    expires: Instant,
}

pub(super) struct Security {
    current: Mutex<Snapshot>,
    pub(super) exclusive: tokio::sync::Mutex<()>,
    pub(super) closing: AtomicBool,
    cancelled: AtomicBool,
    attempt: Mutex<Option<(u32, Instant)>>,
    pending_code: Mutex<Option<PendingCode>>,
}

impl Security {
    pub(super) fn new(directory: &Path) -> Self {
        let current = Generation::load(directory);
        let notice = current.as_ref().ok().and_then(|generation| {
            match Generation::resume(directory, generation.as_ref()) {
                Ok(notice) => notice.map(str::to_owned),
                Err(error) => Some(CommandError::from(error).message),
            }
        });
        let metadata_available = current.is_ok();
        let (phase, protected, error) = match current {
            Ok(Some(generation)) if generation.envelope.is_some() => (Phase::Locked, true, None),
            Ok(_) => (Phase::Plain, false, None),
            Err(error) => (Phase::Recovery, true, Some(CommandError::from(error))),
        };
        Self {
            current: Mutex::new(Snapshot {
                phase,
                protected,
                revision: 0,
                session: (phase == Phase::Plain).then(Uuid::new_v4),
                operation: None,
                step: None,
                cancellable: false,
                message: error.as_ref().map(|e| e.message.clone()),
                error_code: error.map(|e| e.code),
                notice,
                metadata_available,
            }),
            exclusive: tokio::sync::Mutex::new(()),
            closing: AtomicBool::new(false),
            cancelled: AtomicBool::new(false),
            attempt: Mutex::new(None),
            pending_code: Mutex::new(None),
        }
    }

    pub(super) fn snapshot(&self) -> Snapshot {
        self.current.lock().unwrap().clone()
    }

    pub(super) fn set_metadata_available(&self, app: &AppHandle, available: bool) {
        if self.snapshot().metadata_available != available {
            self.update(app, |state| state.metadata_available = available);
        }
    }

    pub(super) fn recovery_allowed(&self) -> bool {
        self.snapshot().phase == Phase::Recovery && !self.closing.load(Ordering::SeqCst)
    }

    pub(super) fn admit(&self) -> Result<Uuid> {
        self.admission(None, false)
    }

    pub(super) fn admit_webview(&self, session: Option<Uuid>) -> Result<Uuid> {
        self.admission(session, true)
    }

    fn admission(&self, requested: Option<Uuid>, from_webview: bool) -> Result<Uuid> {
        if self.closing.load(Ordering::SeqCst) {
            return Err(security::LOCKED.into());
        }
        let state = self.current.lock().unwrap();
        let session = state
            .session
            .filter(|_| matches!(state.phase, Phase::Plain | Phase::Unlocked))
            .ok_or_else(|| match state.phase {
                Phase::Working | Phase::Unlocking => security::BUSY,
                _ => security::LOCKED,
            })?;
        if from_webview && (requested.is_some() || state.protected) && requested != Some(session) {
            return Err(security::LOCKED.into());
        }
        Ok(session)
    }

    fn update(&self, app: &AppHandle, apply: impl FnOnce(&mut Snapshot)) {
        let mut state = self.current.lock().unwrap();
        apply(&mut state);
        state.revision += 1;
        // Clients can always recover the current snapshot via security_status.
        let _ = app.emit("nexora:security", &*state);
    }

    pub(super) fn begin(&self, app: &AppHandle, phase: Phase, step: &'static str) {
        let id = Uuid::new_v4();
        self.update(app, |s| {
            self.cancelled.store(false, Ordering::SeqCst);
            s.phase = phase;
            s.operation = Some(id);
            s.step = Some(step);
            s.cancellable = phase == Phase::Working;
            s.message = None;
            s.error_code = None;
        });
    }

    pub(super) fn step(&self, app: &AppHandle, step: &'static str) {
        self.update(app, |s| s.step = Some(step));
    }

    pub(super) fn publishing(&self, app: &AppHandle) -> Result<()> {
        let mut result = Ok(());
        self.update(app, |s| {
            if self.cancelled.load(Ordering::SeqCst) || self.closing.load(Ordering::SeqCst) {
                result = Err(security::CANCELLED.into());
            } else {
                s.step = Some("publishing");
                s.cancellable = false;
            }
        });
        result
    }

    pub(super) fn end(
        &self,
        app: &AppHandle,
        phase: Phase,
        protected: bool,
        reset: bool,
        result: &Result<()>,
    ) {
        let error = result.as_ref().err().cloned().map(CommandError::from);
        let old = self.snapshot();
        if let Some(error) = &error {
            let line = format!(
                "Nexora security operation={} phase={} code={}",
                old.operation
                    .map(|id| id.to_string())
                    .as_deref()
                    .unwrap_or("-"),
                old.step.unwrap_or("-"),
                error.code,
            );
            log_failure(app, &line);
        }
        self.update(app, |s| {
            s.phase = phase;
            s.protected = protected;
            if matches!(phase, Phase::Unlocked | Phase::Plain) {
                if reset || s.session.is_none() {
                    s.session = Some(Uuid::new_v4());
                }
            } else {
                s.session = None;
            }
            s.operation = None;
            s.step = None;
            s.cancellable = false;
            s.message = error.as_ref().map(|e| e.message.clone());
            s.error_code = error.map(|e| e.code);
        });
    }

    fn remember_code(&self, code: &str, session: Option<Uuid>) -> Result<()> {
        let fingerprint = security::recovery_fingerprint(code)?;
        *self.pending_code.lock().unwrap() = Some(PendingCode {
            fingerprint,
            session,
            expires: Instant::now() + Duration::from_secs(15 * 60),
        });
        Ok(())
    }

    fn verify_generated_code(&self, code: &str, session: Option<Uuid>) -> Result<()> {
        let fingerprint = security::recovery_fingerprint(code)?;
        let pending = self.pending_code.lock().unwrap();
        if pending.as_ref().is_some_and(|pending| {
            pending.fingerprint == fingerprint
                && pending.session == session
                && Instant::now() < pending.expires
        }) {
            return Ok(());
        }
        Err("La clave de emergencia caducó. Vuelve al paso anterior y genera otra.".into())
    }

    pub(super) fn check_delay(&self) -> Result<()> {
        if self
            .attempt
            .lock()
            .unwrap()
            .is_some_and(|(_, until)| Instant::now() < until)
        {
            return Err(
                "NEXORA_BAD_CREDENTIAL:Espera unos segundos antes de volver a intentarlo.".into(),
            );
        }
        Ok(())
    }

    pub(super) fn result_of_credential<T>(&self, result: &Result<T>) {
        let mut attempt = self.attempt.lock().unwrap();
        if result
            .as_ref()
            .err()
            .is_some_and(|error| error == security::BAD_CREDENTIAL)
        {
            let failures = attempt.map_or(1, |(count, _)| (count + 1).min(5));
            *attempt = Some((
                failures,
                Instant::now() + Duration::from_millis(250 << failures),
            ));
        } else if result.is_ok() {
            *attempt = None;
        }
    }
}

fn log_failure(app: &AppHandle, line: &str) {
    use std::io::Write;
    let Ok(directory) = app.path().app_data_dir() else {
        return;
    };
    let path = directory.join("security.log");
    let reset = std::fs::metadata(&path).is_ok_and(|info| info.len() >= 128 * 1024);
    let file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(!reset)
        .truncate(reset)
        .open(path);
    if let Ok(mut file) = file {
        let _ = writeln!(file, "{} {}", chrono::Utc::now().to_rfc3339(), line);
    }
}

#[tauri::command]
pub fn security_status(state: State<'_, AppState>) -> Snapshot {
    state.security.snapshot()
}

#[tauri::command]
pub fn security_new_code(state: State<'_, AppState>) -> CommandResult<String> {
    let result: Result<String> = (|| {
        let _transition = state
            .security
            .exclusive
            .try_lock()
            .map_err(|_| security::BUSY)?;
        let current = state.security.snapshot();
        if state.security.closing.load(Ordering::SeqCst)
            || !matches!(
                current.phase,
                Phase::Plain | Phase::Unlocked | Phase::Locked
            )
        {
            return Err(security::BUSY.into());
        }
        let code = security::recovery_code()?;
        state.security.remember_code(&code, current.session)?;
        Ok(code.to_string())
    })();
    result.map_err(CommandError::from)
}

#[tauri::command]
pub fn security_cancel(state: State<'_, AppState>, operation: Uuid) -> CommandResult<()> {
    let current = state.security.current.lock().unwrap();
    if current.cancellable && current.operation == Some(operation) {
        state.security.cancelled.store(true, Ordering::SeqCst);
        Ok(())
    } else {
        Err(CommandError::from(security::BUSY.to_owned()))
    }
}

pub(super) async fn unlock_key(
    envelope: Envelope,
    secret: Zeroizing<String>,
    recovery: bool,
) -> Result<Key> {
    tokio::task::spawn_blocking(move || envelope.unlock(&secret, recovery))
        .await
        .map_err(|_| security::DAMAGED)?
}

#[tauri::command]
pub async fn security_unlock(
    app: AppHandle,
    state: State<'_, AppState>,
    credential: String,
) -> CommandResult<()> {
    let credential = Zeroizing::new(credential);
    let result = async {
        let _transition = state
            .security
            .exclusive
            .try_lock()
            .map_err(|_| security::BUSY)?;
        let previous = state.security.snapshot().phase;
        if previous == Phase::Unlocked {
            return Ok(());
        }
        if !matches!(previous, Phase::Locked | Phase::Recovery) {
            return Err(security::BUSY.into());
        }
        state.security.check_delay()?;
        state
            .security
            .begin(&app, Phase::Unlocking, "checking_credential");
        let result = async {
            let generation = Generation::load(&state.data_dir);
            match &generation {
                Ok(generation) => state.security.set_metadata_available(
                    &app,
                    generation.as_ref().is_some_and(|g| g.envelope.is_some()),
                ),
                Err(error) if error == security::DAMAGED || error == security::FORMAT => {
                    state.security.set_metadata_available(&app, false);
                }
                Err(_) => {}
            }
            let generation = generation?.ok_or(security::DAMAGED)?;
            let envelope = generation.envelope.clone().ok_or(security::DAMAGED)?;
            let key = unlock_key(envelope, credential, false).await;
            state.security.result_of_credential(&key);
            let key = key?;
            state.security.step(&app, "opening");
            let (store, _) =
                Store::open_generation(state.data_dir.clone(), Some(&generation), Some(key))
                    .await
                    .map_err(security::storage_error)?;
            generation.cleanup(&state.data_dir)?;
            Generation::finish_pending(&state.data_dir)?;
            *state.store.lock().await = Some(store);
            Ok(())
        }
        .await;
        let phase = if result.is_ok() {
            Phase::Unlocked
        } else if previous == Phase::Recovery
            || result
                .as_ref()
                .err()
                .is_some_and(|e| e == security::DAMAGED || e == security::FORMAT)
        {
            Phase::Recovery
        } else {
            Phase::Locked
        };
        state.security.end(&app, phase, true, true, &result);
        result
    }
    .await;
    result.map_err(CommandError::from)
}

pub(super) async fn lock(state: &AppState, app: &AppHandle, closing: bool) -> Result<()> {
    let _transition = if closing {
        state.security.exclusive.lock().await
    } else {
        state
            .security
            .exclusive
            .try_lock()
            .map_err(|_| security::BUSY)?
    };
    let snapshot = state.security.snapshot();
    *state.security.pending_code.lock().unwrap() = None;
    if !snapshot.protected || snapshot.phase == Phase::Locked {
        return Ok(());
    }
    if !closing {
        state.writable()?;
    }
    if snapshot.phase == Phase::Recovery {
        *state.restore_candidate.lock().await = None;
        return Ok(());
    }
    state.security.begin(app, Phase::Locking, "closing");
    let mut store = state.store.lock().await;
    *state.restore_candidate.lock().await = None;
    let result = if let Some(store) = store.take() {
        store.close().await
    } else {
        Ok(())
    };
    state.security.end(app, Phase::Locked, true, true, &result);
    result
}

#[tauri::command]
pub async fn security_lock(app: AppHandle, state: State<'_, AppState>) -> CommandResult<()> {
    lock(&state, &app, false).await.map_err(CommandError::from)
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum ProtectionAction {
    Enable,
    ChangePassword,
    RenewRecovery,
    RecoverPassword,
    Disable,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeRequest {
    change: ProtectionAction,
    current: Option<String>,
    password: Option<String>,
    recovery: Option<String>,
    confirmation: Option<String>,
}

#[tauri::command]
pub async fn security_change(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ChangeRequest,
) -> CommandResult<()> {
    let current = request.current.map(Zeroizing::new);
    let password = request.password.map(Zeroizing::new);
    let recovery = request.recovery.map(Zeroizing::new);
    let confirmation = request.confirmation.map(Zeroizing::new);
    let change = request.change;
    let result = async {
        let _transition = state
            .security
            .exclusive
            .try_lock()
            .map_err(|_| security::BUSY)?;
        state.writable()?;
        if state.security.closing.load(Ordering::SeqCst) {
            return Err(security::LOCKED.into());
        }
        if change == ProtectionAction::Enable {
            // The normal initializer handles new, migrated and legacy books.
            drop(state.store().await?);
        }
        let previous = state.security.snapshot();
        let allowed = match change {
            ProtectionAction::Enable => previous.phase == Phase::Plain,
            ProtectionAction::RecoverPassword => previous.phase == Phase::Locked,
            _ => previous.phase == Phase::Unlocked,
        };
        if !allowed {
            return Err(security::LOCKED.into());
        }
        state.security.check_delay()?;
        state
            .security
            .begin(&app, Phase::Working, "checking_credential");
        let mut slot = state.store.lock().await;
        *state.restore_candidate.lock().await = None;
        let mut published = None;
        let mut staged = None;
        let mut result = async {
            let credentials = if change != ProtectionAction::Enable {
                let generation = Generation::load(&state.data_dir)?.ok_or(security::DAMAGED)?;
                let envelope = generation.envelope.clone().ok_or(security::DAMAGED)?;
                let secret = current.as_ref().ok_or(security::BAD_CREDENTIAL)?;
                let key = unlock_key(
                    envelope,
                    secret.clone(),
                    change == ProtectionAction::RecoverPassword,
                )
                .await;
                state.security.result_of_credential(&key);
                Some((generation, key?))
            } else {
                None
            };
            let source = if change == ProtectionAction::RecoverPassword {
                let (generation, key) = credentials.ok_or(security::DAMAGED)?;
                let (source, _) =
                    Store::open_generation(state.data_dir.clone(), Some(&generation), Some(key))
                        .await
                        .map_err(|e| {
                            if e.starts_with("NEXORA_") {
                                e
                            } else {
                                security::DAMAGED.into()
                            }
                        })?;
                slot.insert(source)
            } else {
                slot.as_mut().ok_or(security::LOCKED)?
            };
            let (envelope, key) = if change == ProtectionAction::Disable {
                (None, None)
            } else {
                let password = if change == ProtectionAction::RenewRecovery {
                    current
                } else {
                    password
                }
                .ok_or("Introduce una contraseña nueva.")?;
                let recovery = recovery.ok_or("Genera una clave de emergencia.")?;
                state
                    .security
                    .verify_generated_code(&recovery, previous.session)?;
                let confirmation =
                    confirmation.ok_or("Verifica la clave de emergencia guardada.")?;
                let (envelope, key) = tokio::task::spawn_blocking(move || {
                    security::confirm_recovery(&recovery, &confirmation)?;
                    Envelope::new(&password, &recovery)
                })
                .await
                .map_err(|_| security::DAMAGED)??;
                (Some(envelope), Some(key))
            };
            if state.security.cancelled.load(Ordering::SeqCst) {
                return Err(security::CANCELLED.into());
            }
            let generation = Generation::new(envelope);
            generation.record_pending(&state.data_dir)?;
            staged = Some(generation.clone());
            state.security.step(&app, "converting");
            let candidate = source
                .stage_generation(&generation, key)
                .await
                .map_err(security::storage_error)?;
            state.writable()?;
            state.security.publishing(&app)?;
            let publish = generation.publish(&state.data_dir);
            if publish
                .as_ref()
                .err()
                .is_some_and(|e| !e.starts_with("NEXORA_WRITE_COMMITTED:"))
            {
                return publish;
            }
            published = Some(generation.envelope.is_some());
            *state.security.pending_code.lock().unwrap() = None;
            let previous_store = slot.replace(candidate);
            if let Some(previous_store) = previous_store {
                let _ = previous_store.close().await;
            }
            publish?;
            generation
                .cleanup(&state.data_dir)
                .and_then(|_| Generation::finish_pending(&state.data_dir))
                .map_err(|_| security::COMMITTED_CLEANUP.into())
        }
        .await;
        if published.is_none() {
            if let Some(generation) = staged {
                if let Err(error) = generation.rollback(&state.data_dir) {
                    result = Err(error);
                }
            }
            if change == ProtectionAction::RecoverPassword {
                if let Some(store) = slot.take() {
                    let _ = store.close().await;
                }
            }
        }
        let (phase, protected) = match published {
            Some(true) if result.is_err() => {
                if let Some(store) = slot.take() {
                    let _ = store.close().await;
                }
                (Phase::Recovery, true)
            }
            Some(true) => (Phase::Unlocked, true),
            Some(false) => (Phase::Plain, false),
            None if change == ProtectionAction::RecoverPassword
                && result
                    .as_ref()
                    .err()
                    .is_some_and(|e| e == security::DAMAGED) =>
            {
                (Phase::Recovery, true)
            }
            None => (previous.phase, previous.protected),
        };
        state
            .security
            .end(&app, phase, protected, published.is_some(), &result);
        result
    }
    .await;
    result.map_err(CommandError::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn book_commands_reject_missing_and_previous_protected_sessions() {
        let root = tempfile::tempdir().unwrap();
        let security = Security::new(root.path());
        let plain = security.admit_webview(None).unwrap();
        let active = Uuid::new_v4();
        {
            let mut state = security.current.lock().unwrap();
            state.phase = Phase::Unlocked;
            state.protected = true;
            state.session = Some(active);
        }
        assert_eq!(security.admit_webview(None).unwrap_err(), security::LOCKED);
        assert_eq!(
            security.admit_webview(Some(plain)).unwrap_err(),
            security::LOCKED
        );
        assert_eq!(security.admit_webview(Some(active)).unwrap(), active);
        assert_eq!(security.admit().unwrap(), active);
    }
}

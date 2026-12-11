use super::idle_lock::{Moment, Preference, Timer, READ_ERROR};
use super::security_audit::{Method, SecurityAudit, DELAYED};
use super::AppState;
use crate::{
    domain::{CashBox, Result, Settings},
    security::{self, Envelope, Generation, Key},
    store::{Action, Store},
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
    lock_revision: u64,
    session: Option<Uuid>,
    operation: Option<Uuid>,
    step: Option<&'static str>,
    cancellable: bool,
    message: Option<String>,
    error_code: Option<&'static str>,
    notice: Option<String>,
    metadata_available: bool,
    auto_lock: Preference,
    auto_lock_error: Option<&'static str>,
    auto_locked: bool,
    system_locked: bool,
    book_alias: Option<String>,
}
impl Snapshot {
    pub(super) fn is_plain(&self) -> bool {
        self.phase == Phase::Plain
    }
}

struct PendingCode {
    fingerprint: [u8; 32],
    action: ProtectionAction,
    session: Option<Uuid>,
    expires: Instant,
}

pub(super) struct Security {
    current: Mutex<Snapshot>,
    idle_timer: Mutex<Timer>,
    pub(super) exclusive: tokio::sync::Mutex<()>,
    pub(super) closing: AtomicBool,
    system_lock_requested: AtomicBool,
    system_lock_running: AtomicBool,
    system_lock_signal: tokio::sync::Notify,
    cancelled: AtomicBool,
    attempt: Mutex<Option<(u32, Instant)>>,
    pending_code: Mutex<Option<PendingCode>>,
    pub(super) audit: SecurityAudit,
}

impl Security {
    pub(super) fn new(directory: &Path, book_alias: Option<String>) -> Self {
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
        let (auto_lock, auto_lock_error) = match Preference::load(directory) {
            Ok(value) => (value, None),
            Err(_) => (
                Preference {
                    enabled: true,
                    ..Preference::default()
                },
                Some(READ_ERROR),
            ),
        };
        Self {
            current: Mutex::new(Snapshot {
                phase,
                protected,
                revision: 0,
                lock_revision: 0,
                session: (phase == Phase::Plain).then(Uuid::new_v4),
                operation: None,
                step: None,
                cancellable: false,
                message: error.as_ref().map(|e| e.message.clone()),
                error_code: error.map(|e| e.code),
                notice,
                metadata_available,
                book_alias,
                auto_lock,
                auto_lock_error,
                auto_locked: false,
                system_locked: false,
            }),
            idle_timer: Mutex::default(),
            exclusive: tokio::sync::Mutex::new(()),
            closing: AtomicBool::new(false),
            system_lock_requested: AtomicBool::new(false),
            system_lock_running: AtomicBool::new(false),
            system_lock_signal: tokio::sync::Notify::new(),
            cancelled: AtomicBool::new(false),
            attempt: Mutex::new(None),
            pending_code: Mutex::new(None),
            audit: SecurityAudit::default(),
        }
    }

    pub(super) fn snapshot(&self) -> Snapshot {
        self.current.lock().unwrap().clone()
    }

    pub(super) fn prepare_book(directory: &Path, alias: Option<String>) -> Result<Snapshot> {
        let next = Self::new(directory, alias).snapshot();
        if next.phase == Phase::Recovery {
            return Err(security::DAMAGED.into());
        }
        Ok(next)
    }

    pub(super) fn activate_book(&self, app: &AppHandle, mut next: Snapshot) {
        *self.attempt.lock().unwrap() = None;
        *self.pending_code.lock().unwrap() = None;
        *self.idle_timer.lock().unwrap() = Timer::default();
        self.cancelled.store(false, Ordering::SeqCst);
        self.update(app, |snapshot| {
            next.revision = snapshot.revision;
            next.lock_revision = snapshot.lock_revision + 1;
            *snapshot = next;
            self.closing.store(false, Ordering::SeqCst);
        });
    }

    pub(super) fn set_metadata_available(&self, app: &AppHandle, available: bool) {
        if self.snapshot().metadata_available != available {
            self.update(app, |state| state.metadata_available = available);
        }
    }

    pub(super) fn recovery_allowed(&self) -> bool {
        self.snapshot().phase == Phase::Recovery
            && !self.closing.load(Ordering::SeqCst)
            && !self.system_lock_pending()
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
        if state.protected && self.system_lock_pending() {
            return Err(security::LOCKED.into());
        }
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
        if from_webview && self.idle_expired(&state, Moment::now()) {
            return Err(security::LOCKED.into());
        }
        Ok(session)
    }

    fn system_lock_pending(&self) -> bool {
        self.system_lock_requested.load(Ordering::SeqCst)
            || self.system_lock_running.load(Ordering::SeqCst)
    }

    pub(super) fn request_system_lock(&self) {
        self.system_lock_requested.store(true, Ordering::SeqCst);
        self.system_lock_signal.notify_one();
    }

    fn idle_expired(&self, state: &Snapshot, now: Moment) -> bool {
        state.phase == Phase::Unlocked
            && state.protected
            && state.auto_lock.enabled
            && state.session.is_some_and(|session| {
                self.idle_timer
                    .lock()
                    .unwrap()
                    .expired(session, now, state.auto_lock)
            })
    }

    fn update(&self, app: &AppHandle, apply: impl FnOnce(&mut Snapshot)) {
        self.update_if(app, |snapshot| {
            apply(snapshot);
            true
        });
    }

    fn update_if(&self, app: &AppHandle, apply: impl FnOnce(&mut Snapshot) -> bool) -> bool {
        let mut state = self.current.lock().unwrap();
        if !apply(&mut state) {
            return false;
        }
        state.revision += 1;
        // Clients can always recover the current snapshot via security_status.
        let _ = app.emit("nexora:security", &*state);
        true
    }

    pub(super) fn begin(&self, app: &AppHandle, phase: Phase, step: &'static str) {
        self.update(app, |s| self.start_transition(s, phase, step));
    }

    fn start_transition(&self, snapshot: &mut Snapshot, phase: Phase, step: &'static str) {
        self.cancelled.store(false, Ordering::SeqCst);
        if phase == Phase::Locking {
            // Preserve the boundary even when the WebView misses the locked snapshot.
            snapshot.lock_revision += 1;
        }
        snapshot.phase = phase;
        snapshot.operation = Some(Uuid::new_v4());
        snapshot.step = Some(step);
        snapshot.cancellable = phase == Phase::Working;
        snapshot.message = None;
        snapshot.error_code = None;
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
            let previous_session = s.session;
            s.phase = phase;
            s.protected = protected;
            if matches!(phase, Phase::Unlocked | Phase::Plain) {
                if reset || s.session.is_none() {
                    s.session = Some(Uuid::new_v4());
                }
            } else {
                s.session = None;
            }
            if let Some(session) = s.session.filter(|_| phase == Phase::Unlocked) {
                s.auto_locked = false;
                s.system_locked = false;
                self.idle_timer
                    .lock()
                    .unwrap()
                    .resume(previous_session, session, Moment::now());
            } else {
                self.idle_timer.lock().unwrap().arm(None, Moment::now());
            }
            s.operation = None;
            s.step = None;
            s.cancellable = false;
            s.message = error.as_ref().map(|e| e.message.clone());
            s.error_code = error.map(|e| e.code);
        });
    }

    fn remember_code(
        &self,
        code: &str,
        action: ProtectionAction,
        session: Option<Uuid>,
    ) -> Result<()> {
        let fingerprint = security::recovery_fingerprint(code)?;
        *self.pending_code.lock().unwrap() = Some(PendingCode {
            fingerprint,
            action,
            session,
            expires: Instant::now() + Duration::from_secs(15 * 60),
        });
        Ok(())
    }

    fn verify_generated_code(
        &self,
        code: &str,
        action: ProtectionAction,
        session: Option<Uuid>,
    ) -> Result<()> {
        let fingerprint = security::recovery_fingerprint(code)?;
        let pending = self.pending_code.lock().unwrap();
        if pending.as_ref().is_some_and(|pending| {
            pending.fingerprint == fingerprint
                && pending.action == action
                && pending.session == session
                && Instant::now() < pending.expires
        }) {
            return Ok(());
        }
        Err("La clave de emergencia caducó. Genera otra para continuar.".into())
    }

    pub(super) fn check_delay(&self) -> Result<()> {
        if self
            .attempt
            .lock()
            .unwrap()
            .is_some_and(|(_, until)| Instant::now() < until)
        {
            return Err(DELAYED.into());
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
pub async fn security_status(
    app: AppHandle,
) -> CommandResult<Snapshot> {
    let state = app.try_state::<AppState>().ok_or_else(||
        CommandError::from(super::book_catalog::RECOVERY_REQUIRED.to_owned())
    )?;
    check_idle_lock(&state, &app).await;
    Ok(state.security.snapshot())
}

#[tauri::command]
pub async fn security_new_code(
    state: State<'_, AppState>,
    change: ProtectionAction,
    current: Option<Zeroizing<String>>,
) -> CommandResult<String> {
    let at = chrono::Utc::now();
    let directory = state.data_dir();
    let result = prepare_code(&state, change, current).await;
    if change == ProtectionAction::RecoverPassword {
        state
            .security
            .audit
            .record(
                &directory,
                at,
                Method::RescueKey,
                "recover_password",
                &result,
            )
            .await;
    }
    result.map_err(CommandError::from)
}

async fn prepare_code(
    state: &AppState,
    change: ProtectionAction,
    current: Option<Zeroizing<String>>,
) -> Result<String> {
    let _transition = state
        .security
        .exclusive
        .try_lock()
        .map_err(|_| security::BUSY)?;
    state.writable()?;
    let previous = state.security.snapshot();
    if state.security.closing.load(Ordering::SeqCst)
        || !change.allowed_in(previous.phase)
        || change == ProtectionAction::Disable
        || state.security.idle_expired(&previous, Moment::now())
    {
        return Err(security::LOCKED.into());
    }
    state.security.check_delay()?;
    let authenticated = authenticate_change(state, change, current.as_ref()).await?;
    let slot = state.store.lock().await;
    change.check_open_book(slot.as_ref(), authenticated.as_ref())?;
    if state.security.closing.load(Ordering::SeqCst)
        || state.security.idle_expired(&previous, Moment::now())
    {
        return Err(security::LOCKED.into());
    }
    let code = security::recovery_code()?;
    state
        .security
        .remember_code(&code, change, previous.session)?;
    Ok(code.to_string())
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
    credential: Zeroizing<String>,
) -> CommandResult<()> {
    let at = chrono::Utc::now();
    let mut directory = state.data_dir();
    let result = async {
        let _transition = state
            .security
            .exclusive
            .try_lock()
            .map_err(|_| security::BUSY)?;
        directory = state.data_dir();
        let previous = state.security.snapshot().phase;
        if state.security.system_lock_pending() {
            return Err(security::BUSY.into());
        }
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
            let generation = Generation::load(&state.data_dir());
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
            let (mut store, _) =
                Store::open_generation(state.data_dir(), Some(&generation), Some(key))
                    .await
                    .map_err(security::storage_error)?;
            generation.cleanup(&state.data_dir())?;
            Generation::finish_pending(&state.data_dir())?;
            store.enable_durable_backups().await;
            *state.store.lock().await = Some(store);
            Ok(())
        }
        .await;
        let phase = if result.is_ok() {
            Phase::Unlocked
        } else if previous == Phase::Recovery
            || state.security.snapshot().step == Some("opening")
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
    state
        .security
        .audit
        .record(&directory, at, Method::Password, "unlock", &result)
        .await;
    result.map_err(CommandError::from)
}

pub(super) async fn lock(state: &AppState, app: &AppHandle, closing: bool) -> Result<()> {
    let reason = if closing { LockReason::Closing } else { LockReason::Manual };
    lock_with_reason(state, app, reason).await
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum LockReason {
    Manual,
    Idle,
    System,
    Closing,
}

async fn lock_with_reason(state: &AppState, app: &AppHandle, reason: LockReason) -> Result<()> {
    let forced = matches!(reason, LockReason::System | LockReason::Closing);
    let _transition = if forced {
        state.security.exclusive.lock().await
    } else {
        state
            .security
            .exclusive
            .try_lock()
            .map_err(|_| security::BUSY)?
    };
    if reason == LockReason::Idle {
        if state.security.closing.load(Ordering::SeqCst) {
            return Ok(());
        }
        state.writable()?;
        if !state.security.update_if(app, |snapshot| {
            if !state.security.idle_expired(snapshot, Moment::now()) {
                return false;
            }
            snapshot.auto_locked = true;
            snapshot.system_locked = false;
            state
                .security
                .start_transition(snapshot, Phase::Locking, "closing");
            true
        }) {
            return Ok(());
        }
    } else {
        let snapshot = state.security.snapshot();
        *state.security.pending_code.lock().unwrap() = None;
        if !snapshot.protected {
            return Ok(());
        }
        if !forced {
            state.writable()?;
        }
        if matches!(snapshot.phase, Phase::Recovery | Phase::Locked) {
            state.legacy_backups.lock().await.clear();
            *state.restore_candidate.lock().await = None;
            *state.imported_book_code.lock().await = None;
            return Ok(());
        }
        state.security.update(app, |snapshot| {
            snapshot.auto_locked = false;
            snapshot.system_locked = reason == LockReason::System;
            state.security.start_transition(snapshot, Phase::Locking, "closing");
        });
    }
    if reason == LockReason::Idle {
        *state.security.pending_code.lock().unwrap() = None;
    }
    let mut store = state.store.lock().await;
    state.legacy_backups.lock().await.clear();
    *state.restore_candidate.lock().await = None;
    *state.imported_book_code.lock().await = None;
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

pub(super) async fn monitor_idle_lock(app: AppHandle) {
    let mut ticks = tokio::time::interval(Duration::from_secs(1));
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        ticks.tick().await;
        let state = app.state::<AppState>();
        check_idle_lock(&state, &app).await;
    }
}

pub(super) async fn monitor_system_lock(app: AppHandle) {
    let state = app.state::<AppState>();
    let security = &state.security;
    loop {
        security.system_lock_signal.notified().await;
        security.system_lock_running.store(true, Ordering::SeqCst);
        while security.system_lock_requested.swap(false, Ordering::SeqCst) {
            let _ = lock_with_reason(&state, &app, LockReason::System).await;
        }
        security.system_lock_running.store(false, Ordering::SeqCst);
    }
}

async fn check_idle_lock(state: &AppState, app: &AppHandle) {
    if state
        .security
        .idle_expired(&state.security.snapshot(), Moment::now())
    {
        // A busy transition is retried by the next tick. The lock reports
        // closing errors through the normal security snapshot.
        let _ = lock_with_reason(state, app, LockReason::Idle).await;
    }
}

#[tauri::command]
pub(super) fn security_activity(state: State<'_, AppState>, session: Uuid) {
    let snapshot = state.security.current.lock().unwrap();
    if snapshot.phase == Phase::Unlocked
        && snapshot.protected
        && snapshot.auto_lock.enabled
        && snapshot.session == Some(session)
    {
        state.security.idle_timer.lock().unwrap().activity(
            session,
            Moment::now(),
            snapshot.auto_lock,
        );
    }
}

#[tauri::command]
pub(super) async fn security_set_auto_lock(
    app: AppHandle,
    state: State<'_, AppState>,
    session: Uuid,
    preference: Preference,
) -> CommandResult<()> {
    let result: Result<()> = async {
        let _transition = state
            .security
            .exclusive
            .try_lock()
            .map_err(|_| security::BUSY)?;
        state.writable()?;
        state.security.admit_webview(Some(session))?;
        if state.security.snapshot().phase != Phase::Unlocked {
            return Err(security::LOCKED.into());
        }
        let directory = state.data_dir();
        let result = tokio::task::spawn_blocking(move || preference.save(&directory))
            .await
            .map_err(|_| {
                "NEXORA_SECURITY_IO:No se pudo guardar el ajuste de bloqueo automático."
            })?;
        // A directory sync can fail after the replacement became visible.
        // Adopt the saved policy in that case and report the durability error.
        if result
            .as_ref()
            .err()
            .is_none_or(|error| error.starts_with("NEXORA_WRITE_COMMITTED:"))
        {
            state.security.update(&app, |snapshot| {
                snapshot.auto_lock = preference;
                snapshot.auto_lock_error = None;
                state
                    .security
                    .idle_timer
                    .lock()
                    .unwrap()
                    .arm(Some(session), Moment::now());
            });
        }
        result
    }
    .await;
    result.map_err(CommandError::from)
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum ProtectionAction {
    Enable,
    ChangePassword,
    RenewRecovery,
    RecoverPassword,
    Disable,
}

impl ProtectionAction {
    fn allowed_in(self, phase: Phase) -> bool {
        match self {
            Self::Enable => phase == Phase::Plain,
            Self::RecoverPassword => phase == Phase::Locked,
            _ => phase == Phase::Unlocked,
        }
    }

    fn check_open_book(
        self,
        store: Option<&Store>,
        authenticated: Option<&(Generation, Key)>,
    ) -> Result<()> {
        if matches!(self, Self::Enable | Self::RecoverPassword) {
            return Ok(());
        }
        let protection = store.and_then(Store::protection).ok_or(security::LOCKED)?;
        if !authenticated.is_some_and(|(_, key)| *key == protection.key) {
            return Err(security::DAMAGED.into());
        }
        Ok(())
    }
}

async fn authenticate_change(
    state: &AppState,
    change: ProtectionAction,
    current: Option<&Zeroizing<String>>,
) -> Result<Option<(Generation, Key)>> {
    if change == ProtectionAction::Enable {
        return Ok(None);
    }
    let generation = Generation::load(&state.data_dir())?.ok_or(security::DAMAGED)?;
    let envelope = generation.envelope.clone().ok_or(security::DAMAGED)?;
    let key = if let Some(secret) = current {
        unlock_key(
            envelope,
            secret.clone(),
            change == ProtectionAction::RecoverPassword,
        )
        .await
    } else {
        Err(security::BAD_CREDENTIAL.into())
    };
    state.security.result_of_credential(&key);
    Ok(Some((generation, key?)))
}

async fn authorize_change(
    state: &AppState,
    change: ProtectionAction,
    current: Option<&Zeroizing<String>>,
    generated_code: Option<&str>,
    session: Option<Uuid>,
    store: Option<&Store>,
) -> Result<Option<(Generation, Key)>> {
    let authenticated = authenticate_change(state, change, current).await?;
    change.check_open_book(store, authenticated.as_ref())?;
    if change != ProtectionAction::Disable {
        let code = generated_code.ok_or("Genera una clave de emergencia.")?;
        state
            .security
            .verify_generated_code(code, change, session)?;
    }
    Ok(authenticated)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeRequest {
    change: ProtectionAction,
    current: Option<Zeroizing<String>>,
    password: Option<Zeroizing<String>>,
    recovery: Option<Zeroizing<String>>,
    confirmation: Option<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectedSetupRequest {
    settings: Settings,
    boxes: Vec<CashBox>,
    confirm_zero: bool,
    password: Zeroizing<String>,
    recovery: Zeroizing<String>,
    confirmation: Zeroizing<String>,
}

#[tauri::command]
pub async fn security_initialize_book(
    app: AppHandle,
    state: State<'_, AppState>,
    session: Uuid,
    request: ProtectedSetupRequest,
) -> CommandResult<()> {
    apply_security_change(
        app,
        state,
        ChangeRequest {
            change: ProtectionAction::Enable,
            current: None,
            password: Some(request.password),
            recovery: Some(request.recovery),
            confirmation: Some(request.confirmation),
        },
        Some((
            session,
            Action::Initialize {
                settings: request.settings,
                boxes: request.boxes,
                confirm_zero: request.confirm_zero,
            },
        )),
    )
    .await
}

#[tauri::command]
pub async fn security_change(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ChangeRequest,
) -> CommandResult<()> {
    apply_security_change(app, state, request, None).await
}

async fn apply_security_change(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ChangeRequest,
    initialization: Option<(Uuid, Action)>,
) -> CommandResult<()> {
    let ChangeRequest {
        change,
        current,
        password,
        recovery,
        confirmation,
    } = request;
    let at = chrono::Utc::now();
    let result = async {
        if initialization.is_some() {
            state.licensing.admit_edit(&app).await?;
        }
        let _transition = state
            .security
            .exclusive
            .try_lock()
            .map_err(|_| security::BUSY)?;
        state.writable()?;
        if state.security.closing.load(Ordering::SeqCst) {
            return Err(security::LOCKED.into());
        }
        if let Some((session, _)) = &initialization {
            state.licensing.require_edit()?;
            state.security.admit_webview(Some(*session))?;
        }
        if change == ProtectionAction::Enable {
            // The normal initializer handles new, migrated and legacy books.
            drop(state.store().await?);
        }
        let previous = state.security.snapshot();
        if !change.allowed_in(previous.phase)
            || state.security.idle_expired(&previous, Moment::now())
        {
            return Err(security::LOCKED.into());
        }
        state.security.check_delay()?;
        state
            .security
            .begin(&app, Phase::Working, "checking_credential");
        let mut slot = state.store.lock().await;
        *state.restore_candidate.lock().await = None;
        *state.imported_book_code.lock().await = None;
        let mut published = None;
        let mut staged = None;
        let mut result = async {
            let credentials = authorize_change(
                &state,
                change,
                current.as_ref(),
                recovery.as_deref().map(String::as_str),
                previous.session,
                slot.as_ref(),
            )
            .await?;
            let source = if change == ProtectionAction::RecoverPassword {
                let (generation, key) = credentials.ok_or(security::DAMAGED)?;
                let (source, _) =
                    Store::open_generation(state.data_dir(), Some(&generation), Some(key))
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
            if initialization.is_some() && source.settings().await?.is_some() {
                return Err("El libro ya está configurado.".into());
            }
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
            generation.record_pending(&state.data_dir())?;
            staged = Some(generation.clone());
            state.security.step(&app, "converting");
            let mut candidate = source
                .stage_generation(&generation, key)
                .await
                .map_err(security::storage_error)?;
            let ready = async {
                if let Some((_, action)) = initialization {
                    state.licensing.require_edit()?;
                    candidate.initialize_protected_candidate(action).await?;
                } else if candidate.settings().await?.is_some() {
                    candidate.stamp_backup_revision().await?;
                    candidate.verify_generation().await?;
                }
                state.writable()?;
                state.security.publishing(&app)
            }
            .await;
            if let Err(error) = ready {
                let _ = candidate.close().await;
                return Err(error);
            }
            let publish = generation.publish(&state.data_dir());
            if publish
                .as_ref()
                .err()
                .is_some_and(|e| !e.starts_with("NEXORA_WRITE_COMMITTED:"))
            {
                let _ = candidate.close().await;
                return publish;
            }
            published = Some(generation.envelope.is_some());
            *state.security.pending_code.lock().unwrap() = None;
            candidate.enable_durable_backups().await;
            let previous_store = slot.replace(candidate);
            if let Some(previous_store) = previous_store {
                let _ = previous_store.close().await;
            }
            publish?;
            generation
                .cleanup(&state.data_dir())
                .and_then(|_| Generation::finish_pending(&state.data_dir()))
                .map_err(|_| security::COMMITTED_CLEANUP.into())
        }
        .await;
        if published.is_none() {
            if let Some(generation) = staged {
                if let Err(error) = generation.rollback(&state.data_dir()) {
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
    if change == ProtectionAction::RecoverPassword {
        state
            .security
            .audit
            .record(
                &state.data_dir(),
                at,
                Method::RescueKey,
                "recover_password",
                &result,
            )
            .await;
    }
    result.map_err(CommandError::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn security_snapshots_remember_a_lock_after_unlocking_begins() {
        let directory = tempfile::tempdir().unwrap();
        let security = Security::new(directory.path(), None);
        let mut snapshot = security.snapshot();
        security.start_transition(&mut snapshot, Phase::Working, "converting");
        assert_eq!(snapshot.lock_revision, 0);
        security.start_transition(&mut snapshot, Phase::Locking, "closing");
        assert_eq!(snapshot.lock_revision, 1);
        security.start_transition(&mut snapshot, Phase::Unlocking, "opening");
        assert_eq!(snapshot.lock_revision, 1);
    }

    #[test]
    fn a_system_lock_closes_admission_even_with_the_idle_timer_disabled() {
        let directory = tempfile::tempdir().unwrap();
        let security = Security::new(directory.path(), None);
        let session = {
            let mut snapshot = security.current.lock().unwrap();
            snapshot.phase = Phase::Unlocked;
            snapshot.protected = true;
            snapshot.auto_lock.enabled = false;
            snapshot.session
        };
        assert!(security.admit_webview(session).is_ok());
        security.request_system_lock();
        assert_eq!(
            security.admit_webview(session).unwrap_err(),
            crate::security::LOCKED
        );
    }

    #[tokio::test]
    async fn recovery_and_renewal_require_the_books_credential_before_issuing_a_key() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().to_owned();
        let legacy = Store::open(directory.clone()).await.unwrap();
        let password = "Una contraseña ficticia del libro";
        let original_code = security::recovery_code().unwrap();
        let other_code = security::recovery_code().unwrap();
        let (envelope, key) = Envelope::new(password, &original_code).unwrap();
        let generation = Generation::new(Some(envelope));
        let protected_store = legacy
            .stage_generation(&generation, Some(key))
            .await
            .unwrap();
        generation.publish(&directory).unwrap();
        legacy.close().await.unwrap();
        generation.cleanup(&directory).unwrap();
        let state = AppState {
            catalog_root: directory.clone(),
            licensing: Default::default(),
            security: Security::new(&directory, None),
            store: tokio::sync::Mutex::new(None),
            data_dir: std::sync::RwLock::new(directory),
            updating: AtomicBool::new(false),
            first_query_logged: AtomicBool::new(false),
            book_jobs: Default::default(),
            restore_candidate: tokio::sync::Mutex::new(None),
            imported_book_code: tokio::sync::Mutex::new(None),
            legacy_backups: tokio::sync::Mutex::default(),
            backup_mirror: tokio::sync::Mutex::new(()),
        };

        let recover = ProtectionAction::RecoverPassword;
        let denied = prepare_code(&state, recover, Some(other_code)).await;
        assert_eq!(denied.err().as_deref(), Some(security::BAD_CREDENTIAL));
        assert!(state.security.pending_code.lock().unwrap().is_none());
        state.security.attempt.lock().unwrap().take();
        let prepared = prepare_code(&state, recover, Some(original_code.clone()))
            .await
            .unwrap();
        state
            .security
            .verify_generated_code(&prepared, recover, None)
            .unwrap();
        assert!(state
            .security
            .verify_generated_code(&prepared, ProtectionAction::RenewRecovery, None)
            .is_err());

        let session = Some(Uuid::new_v4());
        *state.store.lock().await = Some(protected_store);
        {
            let mut snapshot = state.security.current.lock().unwrap();
            snapshot.phase = Phase::Unlocked;
            snapshot.session = session;
        }
        state.security.pending_code.lock().unwrap().take();
        let renew = ProtectionAction::RenewRecovery;
        let denied = prepare_code(&state, renew, Some(original_code)).await;
        assert_eq!(denied.err().as_deref(), Some(security::BAD_CREDENTIAL));
        assert!(state.security.pending_code.lock().unwrap().is_none());
        state.security.attempt.lock().unwrap().take();
        let prepared = prepare_code(&state, renew, Some(Zeroizing::new(password.into())))
            .await
            .unwrap();
        state
            .security
            .verify_generated_code(&prepared, renew, session)
            .unwrap();
        assert!(state
            .security
            .verify_generated_code(&prepared, renew, None)
            .is_err());
    }

    #[tokio::test]
    async fn committing_a_credential_change_rechecks_the_current_book_credential() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().to_owned();
        let legacy = Store::open(path.clone()).await.unwrap();
        let current_password = Zeroizing::new("Contraseña ficticia del libro".to_owned());
        let wrong_password = Zeroizing::new("Una contraseña distinta y válida".to_owned());
        let current_code = security::recovery_code().unwrap();
        let foreign_code = security::recovery_code().unwrap();
        let (envelope, key) = Envelope::new(&current_password, &current_code).unwrap();
        let generation = Generation::new(Some(envelope));
        let store = legacy
            .stage_generation(&generation, Some(key))
            .await
            .unwrap();
        generation.publish(&path).unwrap();
        legacy.close().await.unwrap();
        generation.cleanup(&path).unwrap();
        let state = AppState {
            catalog_root: path.clone(),
            licensing: Default::default(),
            security: Security::new(&path, None),
            store: tokio::sync::Mutex::new(None),
            data_dir: std::sync::RwLock::new(path),
            updating: AtomicBool::new(false),
            first_query_logged: AtomicBool::new(false),
            book_jobs: Default::default(),
            restore_candidate: tokio::sync::Mutex::new(None),
            imported_book_code: tokio::sync::Mutex::new(None),
            legacy_backups: tokio::sync::Mutex::default(),
            backup_mirror: tokio::sync::Mutex::new(()),
        };
        let recover = ProtectionAction::RecoverPassword;
        let replacement = prepare_code(&state, recover, Some(current_code.clone()))
            .await
            .unwrap();
        let denied = authorize_change(
            &state,
            recover,
            Some(&foreign_code),
            Some(&replacement),
            None,
            None,
        )
        .await;
        assert_eq!(denied.err().as_deref(), Some(security::BAD_CREDENTIAL));
        assert!(authorize_change(
            &state,
            recover,
            Some(&current_code),
            Some(&replacement),
            None,
            None
        )
        .await
        .is_ok());

        let renew = ProtectionAction::RenewRecovery;
        let session = Uuid::new_v4();
        {
            let mut snapshot = state.security.current.lock().unwrap();
            snapshot.phase = Phase::Unlocked;
            snapshot.session = Some(session);
        }
        *state.store.lock().await = Some(store);
        let replacement = prepare_code(&state, renew, Some(current_password.clone()))
            .await
            .unwrap();
        let open_store = state.store.lock().await;
        let denied = authorize_change(
            &state,
            renew,
            Some(&wrong_password),
            Some(&replacement),
            Some(session),
            open_store.as_ref(),
        )
        .await;
        assert_eq!(denied.err().as_deref(), Some(security::BAD_CREDENTIAL));
        assert!(authorize_change(
            &state,
            renew,
            Some(&current_password),
            Some(&replacement),
            Some(session),
            open_store.as_ref()
        )
        .await
        .is_ok());
        assert_eq!(
            Generation::load(&state.data_dir())
                .unwrap()
                .unwrap()
                .path(&state.data_dir()),
            generation.path(&state.data_dir())
        );
    }

    #[test]
    fn book_commands_reject_missing_and_previous_protected_sessions() {
        let root = tempfile::tempdir().unwrap();
        let security = Security::new(root.path(), None);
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

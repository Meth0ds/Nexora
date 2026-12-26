//! Session, locking and credential attempts of the open book.
use super::*;

impl Security {
    pub(in crate::desktop) fn new(directory: &Path, book_alias: Option<String>) -> Self {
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

    pub(in crate::desktop) fn snapshot(&self) -> Snapshot {
        self.current.lock().unwrap().clone()
    }

    pub(in crate::desktop) fn prepare_book(
        directory: &Path,
        alias: Option<String>,
    ) -> Result<Snapshot> {
        let next = Self::new(directory, alias).snapshot();
        if next.phase == Phase::Recovery {
            return Err(security::DAMAGED.into());
        }
        Ok(next)
    }

    pub(in crate::desktop) fn activate_book(&self, app: &AppHandle, mut next: Snapshot) {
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

    pub(in crate::desktop) fn set_metadata_available(&self, app: &AppHandle, available: bool) {
        if self.snapshot().metadata_available != available {
            self.update(app, |state| state.metadata_available = available);
        }
    }

    pub(in crate::desktop) fn recovery_allowed(&self) -> bool {
        self.snapshot().phase == Phase::Recovery
            && !self.closing.load(Ordering::SeqCst)
            && !self.system_lock_pending()
    }

    pub(in crate::desktop) fn admit(&self) -> Result<Uuid> {
        self.admission(None, false)
    }

    pub(in crate::desktop) fn admit_webview(&self, session: Option<Uuid>) -> Result<Uuid> {
        self.admission(session, true)
    }

    pub(super) fn admission(&self, requested: Option<Uuid>, from_webview: bool) -> Result<Uuid> {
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

    pub(super) fn system_lock_pending(&self) -> bool {
        self.system_lock_requested.load(Ordering::SeqCst)
            || self.system_lock_running.load(Ordering::SeqCst)
    }

    pub(in crate::desktop) fn request_system_lock(&self) {
        self.system_lock_requested.store(true, Ordering::SeqCst);
        self.system_lock_signal.notify_one();
    }

    pub(super) fn idle_expired(&self, state: &Snapshot, now: Moment) -> bool {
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

    pub(super) fn update(&self, app: &AppHandle, apply: impl FnOnce(&mut Snapshot)) {
        self.update_if(app, |snapshot| {
            apply(snapshot);
            true
        });
    }

    pub(super) fn update_if(
        &self,
        app: &AppHandle,
        apply: impl FnOnce(&mut Snapshot) -> bool,
    ) -> bool {
        let mut state = self.current.lock().unwrap();
        if !apply(&mut state) {
            return false;
        }
        state.revision += 1;
        // Clients can always recover the current snapshot via security_status.
        let _ = app.emit("nexora:security", &*state);
        true
    }

    pub(in crate::desktop) fn begin(&self, app: &AppHandle, phase: Phase, step: &'static str) {
        self.update(app, |s| self.start_transition(s, phase, step));
    }

    pub(super) fn start_transition(
        &self,
        snapshot: &mut Snapshot,
        phase: Phase,
        step: &'static str,
    ) {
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

    pub(in crate::desktop) fn step(&self, app: &AppHandle, step: &'static str) {
        self.update(app, |s| s.step = Some(step));
    }

    pub(in crate::desktop) fn publishing(&self, app: &AppHandle) -> Result<()> {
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

    pub(in crate::desktop) fn end(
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

    pub(super) fn remember_code(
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

    pub(super) fn verify_generated_code(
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

    pub(in crate::desktop) fn check_delay(&self) -> Result<()> {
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

    pub(in crate::desktop) fn result_of_credential<T>(&self, result: &Result<T>) {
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

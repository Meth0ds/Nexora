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

use super::{
    protection::{unlock_key, Phase},
    security_audit::Method,
    AppState,
};
use crate::{
    domain::Result,
    security::{self, Generation},
    store::{BackupHealth, BackupInfo, PreparedRestore, RecentBackup, RestorePreview, Store},
    CommandError, CommandResult,
};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;
use zeroize::Zeroizing;

#[tauri::command]
pub async fn recover_book(
    app: AppHandle,
    state: State<'_, AppState>,
    token: String,
    credential: Option<String>,
    recovery: Option<bool>,
) -> CommandResult<()> {
    let method = credential.as_ref().map(|_| {
        if recovery.unwrap_or(false) {
            Method::RescueKey
        } else {
            Method::Password
        }
    });
    let at = chrono::Utc::now();
    let credential = credential.map(Zeroizing::new);
    let result: Result<_> = async {
        let _exclusive = state.security.exclusive.try_lock().map_err(|_| security::BUSY)?;
        state.writable()?;
        let mut slot = state.store.lock().await;
        let generation = Generation::load(&state.data_dir);
        let metadata_damaged = generation.as_ref().err().is_some_and(|error| error == security::DAMAGED);
        let generation = match generation {
            Ok(generation) => generation,
            Err(_) if metadata_damaged => None,
            Err(error) => return Err(error),
        };
        let envelope = generation.as_ref().and_then(|g| g.envelope.clone());
        if envelope.is_some() || metadata_damaged {
            if !state.security.recovery_allowed() { return Err(security::LOCKED.into()); }
            state.security.check_delay()?;
            state.security.begin(&app, Phase::Working, "checking_credential");
            let mut published = false;
            let mut staged = None;
            let mut result = async {
                let current = if let Some(envelope) = envelope {
                    let secret = credential.ok_or(security::LOCKED)?;
                    let key = unlock_key(envelope.clone(), secret, recovery.unwrap_or(false)).await;
                    state.security.result_of_credential(&key);
                    Some((envelope, key?))
                } else { None };
                let mut pending = state.restore_candidate.lock().await;
                let candidate = PreparedRestore::take(&mut pending, &token)?;
                drop(pending);
                let (envelope, key) = current.or_else(|| candidate.backup_protection())
                    .ok_or("NEXORA_CREDENTIAL_REQUIRED:Para recuperar un libro con metadatos dañados, selecciona una copia cifrada.")?;
                let directory = state.data_dir.clone();
                tokio::task::spawn_blocking(move || Generation::preserve_recovery_source(&directory))
                    .await.map_err(|error| error.to_string())??;
                let next = Generation::new(Some(envelope));
                next.record_pending(&state.data_dir)?;
                staged = Some(next.clone());
                state.security.step(&app, "converting");
                let mut store = Store::stage_recovery(&state.data_dir, &candidate, &next, key).await?;
                let publish = state.writable()
                    .and_then(|_| state.security.publishing(&app))
                    .and_then(|_| next.publish(&state.data_dir));
                if publish.as_ref().err().is_some_and(|e| !e.starts_with("NEXORA_WRITE_COMMITTED:")) {
                    let _ = store.close().await;
                    return publish;
                }
                published = true;
                state.security.set_metadata_available(&app, true);
                if publish.is_ok() {
                    store.reset_backup_after_restore();
                    store.enable_durable_backups().await;
                }
                let closed = store.close().await;
                publish?;
                closed
                    .and_then(|_| next.cleanup(&state.data_dir))
                    .and_then(|_| Generation::finish_pending(&state.data_dir))
                    .map_err(|_| security::COMMITTED_CLEANUP.into())
            }.await;
            if !published {
                if let Some(next) = staged {
                    if let Err(error) = next.rollback(&state.data_dir) {
                        result = Err(error);
                    }
                }
            }
            state.security.end(&app, if published { Phase::Locked } else { Phase::Recovery }, true, true, &result);
            return result;
        }
        let mut prepared = state.restore_candidate.lock().await;
        if let Some(store) = slot.as_mut() {
            if store.validate_book().await.is_ok() {
                return Err("El libro ya está abierto. Utiliza Restaurar copia desde Ajustes.".into());
            }
        }
        let candidate = PreparedRestore::take(&mut prepared, &token)?;
        drop(prepared);
        if let Some(store) = slot.as_mut() {
            if store.restore_prepared(&candidate).await.is_ok() {
                return Ok(());
            }
            if let Some(store) = slot.take() { store.close().await?; }
        }
        if generation.is_some() {
            let directory = state.data_dir.clone();
            tokio::task::spawn_blocking(move || Generation::preserve_recovery_source(&directory))
                .await.map_err(|error| error.to_string())??;
            Store::replace_plain_generation(&state.data_dir, &candidate).await
        } else {
            Store::recover_startup(&state.data_dir, candidate).await
        }
    }.await;
    if let Some(method) = method {
        state
            .security
            .audit
            .record(&state.data_dir, at, method, "recover_book", &result)
            .await;
    }
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn create_backup(
    state: State<'_, AppState>,
    directory: String,
    session: Option<Uuid>,
) -> CommandResult<BackupInfo> {
    let result: Result<BackupInfo> = async {
        let mut store = state.store_for(session).await?;
        state.writable()?;
        let info = store.backup(PathBuf::from(directory), false).await?;
        store.record_manual_backup(&info).await;
        Ok(info)
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn inspect_backup(
    state: State<'_, AppState>,
    path: String,
    session: Option<Uuid>,
    credential: Option<String>,
    recovery: Option<bool>,
) -> CommandResult<RestorePreview> {
    let method = credential.as_ref().map(|_| {
        if recovery.unwrap_or(false) {
            Method::RescueKey
        } else {
            Method::Password
        }
    });
    let at = chrono::Utc::now();
    let credential = credential.map(|secret| (Zeroizing::new(secret), recovery.unwrap_or(false)));
    let result: Result<_> = async {
        let _exclusive = state
            .security
            .exclusive
            .try_lock()
            .map_err(|_| security::BUSY)?;
        if !state.security.recovery_allowed() {
            state.security.admit_webview(session)?;
        } else if session.is_some() {
            return Err(security::LOCKED.into());
        }
        if credential.is_some() {
            state.security.check_delay()?;
        }
        let slot = state.store.lock().await;
        let mut prepared = state.restore_candidate.lock().await;
        *prepared = None;
        let scratch = match slot.as_ref().and_then(Store::protection) {
            Some(protection) => protection.key.clone(),
            None => security::random::<32>()?,
        };
        let uses_credential = credential.is_some();
        let candidate = PreparedRestore::with_credentials(
            &state.data_dir,
            &PathBuf::from(path),
            credential,
            Some(&scratch),
        )
        .await;
        if uses_credential {
            state.security.result_of_credential(&candidate);
        }
        let candidate = candidate?;
        let preview = candidate.preview();
        *prepared = Some(candidate);
        Ok(preview)
    }
    .await;
    if let Some(method) = method {
        state
            .security
            .audit
            .record(&state.data_dir, at, method, "open_backup", &result)
            .await;
    }
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn discard_backup_preview(
    state: State<'_, AppState>,
    token: String,
) -> CommandResult<()> {
    let mut candidate = state.restore_candidate.lock().await;
    let _ = PreparedRestore::take(&mut candidate, &token);
    Ok(())
}

#[tauri::command]
pub async fn restore_backup(
    state: State<'_, AppState>,
    token: String,
    session: Option<Uuid>,
) -> CommandResult<()> {
    let result: Result<_> = async {
        let mut store = state.store_for(session).await?;
        state.writable()?;
        let candidate = PreparedRestore::take(&mut *state.restore_candidate.lock().await, &token)?;
        store.restore_prepared(&candidate).await
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn default_backup_dir(state: State<'_, AppState>) -> Result<String> {
    Ok(state.data_dir.join("backups").to_string_lossy().into())
}

#[tauri::command]
pub(super) async fn retry_book_backup(
    state: State<'_, AppState>,
    session: Option<Uuid>,
) -> CommandResult<Option<BackupHealth>> {
    let result: Result<_> = async {
        let mirror = state.backup_mirror.try_lock();
        let (health, job) = {
            let mut store = state.store_for(session).await?;
            state.writable()?;
            store.protect_current_revision().await;
            let job = if mirror.is_ok() {
                store.mirror_job(true).await
            } else {
                None
            };
            (store.backup_health(), job)
        };
        if let Some(job) = job {
            let completed = job.execute().await;
            let mut store = state.store_for(session).await?;
            store.complete_mirror(completed);
            return Ok(store.backup_health());
        }
        Ok(health)
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub(super) async fn recent_book_backups(
    state: State<'_, AppState>,
    session: Option<Uuid>,
) -> CommandResult<Vec<RecentBackup>> {
    let result: Result<_> = async {
        let admitted = if state.security.recovery_allowed() && session.is_none() {
            None
        } else {
            Some(state.security.admit_webview(session)?)
        };
        let directory = state.data_dir.clone();
        let copies = tokio::task::spawn_blocking(move || Store::recent_backups(&directory))
            .await
            .map_err(|error| error.to_string())?;
        match admitted {
            Some(admitted) if state.security.admit_webview(session)? != admitted => {
                return Err(security::LOCKED.into())
            }
            None if !state.security.recovery_allowed() => return Err(security::LOCKED.into()),
            _ => {}
        }
        Ok(copies)
    }
    .await;
    result.map_err(CommandError::from)
}

pub(super) async fn monitor_backups(app: AppHandle) {
    use std::time::{Duration, Instant};
    let mut timer = tokio::time::interval(Duration::from_secs(2));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut last_status = None;
    let mut next_retry = Instant::now() + Duration::from_secs(30);
    loop {
        timer.tick().await;
        let state = app.state::<AppState>();
        let Ok(session) = state.security.admit() else {
            last_status = None;
            continue;
        };
        let mirror = state.backup_mirror.try_lock();
        let job = {
            let Ok(mut slot) = state.store.try_lock() else {
                continue;
            };
            let Some(store) = slot.as_mut() else { continue };
            if state.security.admit().ok() != Some(session) {
                continue;
            }
            if Instant::now() >= next_retry && state.writable().is_ok() {
                if store
                    .backup_health()
                    .is_some_and(|health| health.blocked || health.local_error.is_some())
                {
                    store.protect_current_revision().await;
                }
                next_retry = Instant::now() + Duration::from_secs(30);
            }
            let status = store.backup_health().map(|health| (session, health));
            if last_status != status {
                if let Some(status) = &status {
                    let _ = app.emit("nexora:backup-status", status);
                }
                last_status = status;
            }
            if state.writable().is_err() {
                continue;
            }
            if mirror.is_ok() {
                store.mirror_job(false).await
            } else {
                None
            }
        };
        if let Some(job) = job {
            let completed = job.execute().await;
            let mut slot = state.store.lock().await;
            if state.security.admit().ok() == Some(session) {
                if let Some(store) = slot.as_mut() {
                    store.complete_mirror(completed);
                }
            }
        }
    }
}

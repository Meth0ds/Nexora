use super::{
    protection::{unlock_key, Phase},
    AppState,
};
use crate::{
    domain::Result,
    security::{self, Generation},
    store::{BackupInfo, PreparedRestore, RestorePreview, Store},
    CommandError, CommandResult,
};
use std::path::PathBuf;
use tauri::{AppHandle, State};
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
                if publish.is_ok() { store.reset_backup_after_restore(); }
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
            let candidate = PreparedRestore::take(&mut prepared, &token)?;
            store.restore_prepared(&candidate).await?;
            return store.record_startup_recovery().await;
        }
        let candidate = PreparedRestore::take(&mut prepared, &token)?;
        drop(prepared);
        if generation.is_some() {
            return Store::replace_plain_generation(&state.data_dir, &candidate).await;
        } else {
            Store::recover_startup(&state.data_dir, candidate).await?;
        }
        drop(slot);
        state.store().await?.record_startup_recovery().await
    }.await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn create_backup(
    state: State<'_, AppState>,
    directory: String,
    session: Option<Uuid>,
) -> CommandResult<BackupInfo> {
    let result = async {
        let mut store = state.store_for(session).await?;
        state.writable()?;
        store.backup(PathBuf::from(directory), false).await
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

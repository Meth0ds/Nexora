use super::AppState;
use crate::{
    domain::Result,
    store::{BackupInfo, PreparedRestore, RestorePreview, Store},
    CommandError, CommandResult,
};
use std::path::PathBuf;
use tauri::State;

#[tauri::command]
pub async fn recover_book(state: State<'_, AppState>, token: String) -> CommandResult<()> {
    let result: Result<_> = async {
        let startup = state.startup.lock().await;
        if let Some(shared) = state.store.get() {
            let mut store = shared.lock().await;
            if store.validate_book().await.is_ok() {
                return Err(
                    "El libro ya está abierto. Utiliza Restaurar copia desde Ajustes.".into(),
                );
            }
            state.writable()?;
            let mut prepared = state.restore_candidate.lock().await;
            let candidate = PreparedRestore::take(&mut prepared, &token)?;
            drop(prepared);
            store.restore_prepared(&candidate).await?;
            return store.record_startup_recovery().await;
        }
        let mut prepared = state.restore_candidate.lock().await;
        let candidate = PreparedRestore::take(&mut prepared, &token)?;
        drop(prepared);
        let destination = state.data_dir.clone();
        tauri::async_runtime::spawn_blocking(move || {
            Store::recover_prepared(&destination, &candidate)
        })
        .await
        .map_err(|e| e.to_string())??;
        drop(startup);
        state
            .store()
            .await?
            .lock()
            .await
            .record_startup_recovery()
            .await
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn create_backup(
    state: State<'_, AppState>,
    directory: String,
) -> CommandResult<BackupInfo> {
    let result: Result<_> = async {
        state
            .store()
            .await?
            .lock()
            .await
            .backup(PathBuf::from(directory), false)
            .await
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn inspect_backup(
    state: State<'_, AppState>,
    path: String,
) -> CommandResult<RestorePreview> {
    let result: Result<_> = async {
        let mut prepared = state.restore_candidate.lock().await;
        *prepared = None;
        let candidate = PreparedRestore::new(&state.data_dir, &PathBuf::from(path)).await?;
        let preview = candidate.preview();
        *prepared = Some(candidate);
        Ok(preview)
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn restore_backup(state: State<'_, AppState>, token: String) -> CommandResult<()> {
    let result: Result<_> = async {
        let shared = state.store().await?;
        let mut store = shared.lock().await;
        state.writable()?;
        let mut prepared = state.restore_candidate.lock().await;
        let candidate = PreparedRestore::take(&mut prepared, &token)?;
        drop(prepared);
        store.restore_prepared(&candidate).await
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn default_backup_dir(state: State<'_, AppState>) -> Result<String> {
    Ok(state.data_dir.join("backups").to_string_lossy().into())
}

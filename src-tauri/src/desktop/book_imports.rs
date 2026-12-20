use super::AppState;
use crate::store::{
    ImportBatch, ImportColumns, ImportMapping, ImportPreview, ImportSource, ImportTable,
};
use crate::{domain::Result, CommandError, CommandResult};
use tauri::{AppHandle, State};
use uuid::Uuid;

async fn load_import(source: ImportSource) -> Result<ImportTable> {
    tokio::task::spawn_blocking(move || ImportTable::read(&source))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(super) async fn import_sheet(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    source: ImportSource,
) -> CommandResult<ImportColumns> {
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    let table = load_import(source).await.map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(table.columns())
}

#[tauri::command]
pub(super) async fn preview_import(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    source: ImportSource,
    mapping: ImportMapping,
    approved: Vec<usize>,
) -> CommandResult<ImportPreview> {
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    let table = load_import(source).await.map_err(CommandError::from)?;
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let (review, _, _) = store
        .prepare_import(table, mapping, approved)
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(review)
}

#[derive(serde::Deserialize)]
pub(super) struct ImportConfirmation {
    source: ImportSource,
    mapping: ImportMapping,
    operation: Uuid,
    fingerprint: String,
    approved: Vec<usize>,
    skip_invalid: bool,
}

#[tauri::command]
pub(super) async fn commit_import(
    app: AppHandle,
    state: State<'_, AppState>,
    session: Option<Uuid>,
    request: ImportConfirmation,
) -> CommandResult<String> {
    let result: Result<_> = async {
        state.licensing.admit_edit(&app).await?;
        state.security.admit_webview(session)?;
        let table = load_import(request.source).await?;
        let mut store = state.store_for(session).await?;
        state.writable()?;
        state.licensing.require_edit()?;
        store
            .commit_import(
                request.operation,
                table,
                request.mapping,
                request.fingerprint,
                request.approved,
                request.skip_invalid,
            )
            .await
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub(super) async fn import_batches(
    state: State<'_, AppState>,
    session: Option<Uuid>,
) -> CommandResult<Vec<ImportBatch>> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store.import_batches().await.map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

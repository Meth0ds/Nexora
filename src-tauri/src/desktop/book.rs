use super::AppState;
use crate::store::{ImportBatch, ImportColumns, ImportMapping, ImportPreview, ImportSource, ImportTable};

async fn load_import(source: ImportSource) -> Result<ImportTable> {
    tokio::task::spawn_blocking(move || ImportTable::read(&source)).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub(super) async fn import_sheet(state: State<'_, AppState>, session: Option<Uuid>, source: ImportSource) -> CommandResult<ImportColumns> {
    state.security.admit_webview(session).map_err(CommandError::from)?;
    let table = load_import(source).await.map_err(CommandError::from)?;
    state.security.admit_webview(session).map_err(CommandError::from)?;
    Ok(table.columns())
}

#[tauri::command]
pub(super) async fn preview_import(state: State<'_, AppState>, session: Option<Uuid>, source: ImportSource, mapping: ImportMapping, duplicates: bool) -> CommandResult<ImportPreview> {
    state.security.admit_webview(session).map_err(CommandError::from)?;
    let table = load_import(source).await.map_err(CommandError::from)?;
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let (review, _, _) = store.prepare_import(table, mapping, duplicates).await.map_err(CommandError::from)?;
    state.security.admit_webview(session).map_err(CommandError::from)?;
    Ok(review)
}

#[derive(serde::Deserialize)]
pub(super) struct ImportConfirmation {
    source: ImportSource,
    mapping: ImportMapping,
    operation: Uuid,
    fingerprint: String,
    duplicates: bool,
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
        store.commit_import(
            request.operation,
            table,
            request.mapping,
            request.fingerprint,
            request.duplicates,
            request.skip_invalid,
        ).await
    }.await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub(super) async fn import_batches(state: State<'_, AppState>, session: Option<Uuid>) -> CommandResult<Vec<ImportBatch>> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store.import_batches().await.map_err(CommandError::from)?;
    state.security.admit_webview(session).map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn movement_attachments(state: State<'_, AppState>, session: Option<Uuid>, entry: String) -> CommandResult<Vec<crate::store::AttachmentInfo>> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store.movement_attachments(&entry).await.map_err(CommandError::from)?;
    state.security.admit_webview(session).map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn attachment_bytes(state: State<'_, AppState>, session: Option<Uuid>, id: Uuid) -> CommandResult<tauri::ipc::Response> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let (_, mut bytes) = store.attachment_content(id).await.map_err(CommandError::from)?;
    state.security.admit_webview(session).map_err(CommandError::from)?;
    Ok(tauri::ipc::Response::new(std::mem::take(&mut *bytes)))
}

#[tauri::command]
pub(super) async fn export_attachment(state: State<'_, AppState>, session: Option<Uuid>, id: Uuid, path: String) -> CommandResult<()> {
    let result: Result<()> = async {
        let mut store = state.store_for(session).await?;
        let (mime, bytes) = store.attachment_content(id).await?;
        let path = std::path::PathBuf::from(path);
        let extension = path.extension().and_then(|x| x.to_str()).unwrap_or_default().to_ascii_lowercase();
        if !matches!((mime.as_str(), extension.as_str()), ("application/pdf", "pdf") | ("image/png", "png") | ("image/jpeg", "jpg" | "jpeg")) {
            return Err("La extensión del destino no corresponde al comprobante.".into());
        }
        let parent = path.parent().ok_or("Selecciona una carpeta válida.")?;
        state.security.admit_webview(session)?;
        crate::security::replace(parent, &path, &bytes)
    }.await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub(super) async fn recurrences(state: State<'_, AppState>, session: Option<Uuid>) -> CommandResult<Vec<crate::store::RecurrenceItem>> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store.recurrences().await.map_err(CommandError::from)?;
    state.security.admit_webview(session).map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn compare_periods(state: State<'_, AppState>, session: Option<Uuid>, filters: Query, first: (String, String), second: (String, String)) -> CommandResult<[crate::store::ComparisonPeriod; 2]> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store.compare_periods(filters, first, second).await.map_err(CommandError::from)?;
    state.security.admit_webview(session).map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn day_review(state: State<'_, AppState>, session: Option<Uuid>, date: String) -> CommandResult<crate::store::DayReview> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store.day_review(&date).await.map_err(CommandError::from)?;
    state.security.admit_webview(session).map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn saved_queries(state: State<'_, AppState>, session: Option<Uuid>) -> CommandResult<Vec<crate::store::SavedQueryResult>> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store.saved_queries().await.map_err(CommandError::from)?;
    state.security.admit_webview(session).map_err(CommandError::from)?;
    Ok(result)
}
use crate::{
    domain::{
        Audit, BookView, HistoryPage, HistoryQuery, HistoryRecoveryPreview,
        HistoryRecoverySelection, Query, Result,
    },
    store::{
        Action, CashCountPage, CashCountSnapshot, MovementTemplate, ReportKind, ReportPreferences,
    },
    CommandError, CommandResult,
};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, State};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

#[tauri::command]
pub async fn movement_templates(
    state: State<'_, AppState>,
    session: Option<Uuid>,
) -> CommandResult<Vec<MovementTemplate>> {
    let result: Result<_> =
        async { state.store_for(session).await?.movement_templates().await }.await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn cash_count_snapshot(
    state: State<'_, AppState>,
    session: Option<Uuid>,
) -> CommandResult<CashCountSnapshot> {
    let result: Result<_> =
        async { state.store_for(session).await?.cash_count_snapshot().await }.await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn cash_count_history(
    state: State<'_, AppState>,
    before: Option<i64>,
    session: Option<Uuid>,
) -> CommandResult<CashCountPage> {
    let result: Result<_> = async {
        state
            .store_for(session)
            .await?
            .cash_count_history(before)
            .await
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn get_book(
    state: State<'_, AppState>,
    query: Query,
    session: Option<Uuid>,
) -> CommandResult<BookView> {
    let result: Result<_> = async {
        let mut store = state.store_for(session).await?;
        let started = std::time::Instant::now();
        let result = store.view(query).await;
        let elapsed = started.elapsed().as_micros();
        drop(store);
        if result.is_ok() && !state.first_query_logged.swap(true, Ordering::SeqCst) {
            if let Ok(mut log) = tokio::fs::OpenOptions::new()
                .append(true)
                .open(state.data_dir.join("startup.log"))
                .await
            {
                let _ = log
                    .write_all(format!("Primera consulta: {elapsed} µs\n").as_bytes())
                    .await;
            }
        }
        let book = result?;
        state.security.admit_webview(session)?;
        Ok(book)
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn mutate(
    app: AppHandle,
    state: State<'_, AppState>,
    action: Action,
    session: Option<Uuid>,
) -> CommandResult<String> {
    let result: Result<_> = async {
        if matches!(action, Action::ImportMovements { .. }) { return Err("Usa el asistente de importación.".into()); }
        state.licensing.admit_edit(&app).await?;
        let mut store = state.store_for(session).await?;
        state.writable()?;
        state.licensing.require_edit()?;
        store.mutate(action).await
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn mutate_and_get_book(
    app: AppHandle,
    state: State<'_, AppState>,
    session: Option<Uuid>,
    action: Action,
    query: Query,
) -> CommandResult<BookView> {
    let result: Result<_> = async {
        if matches!(action, Action::ImportMovements { .. }) { return Err("Usa el asistente de importación.".into()); }
        state.licensing.admit_edit(&app).await?;
        let mut store = state.store_for(session).await?;
        state.writable()?;
        state.licensing.require_edit()?;
        store.mutate_and_view(action, query).await
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn history(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    query: HistoryQuery,
) -> CommandResult<HistoryPage> {
    let result: Result<_> =
        async { state.store_for(session).await?.query_history(query).await }.await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn history_order(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    operation: String,
) -> CommandResult<Vec<Audit>> {
    let result = async {
        state
            .store_for(session)
            .await?
            .history_order(&operation)
            .await
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn preview_history_recovery(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    selection: HistoryRecoverySelection,
) -> CommandResult<HistoryRecoveryPreview> {
    let result = async {
        state
            .store_for(session)
            .await?
            .preview_history_recovery(selection)
            .await
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn report_preferences(
    state: State<'_, AppState>,
    session: Option<Uuid>,
) -> CommandResult<Option<ReportPreferences>> {
    let result: Result<_> =
        async { state.store_for(session).await?.report_preferences().await }.await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn report_snapshot(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    query: Query,
    ids: Option<Vec<String>>,
    report_kind: ReportKind,
    include_notes: Option<bool>,
) -> CommandResult<BookView> {
    let result: Result<_> = async {
        let mut book = state
            .store_for(session)
            .await?
            .report_with_kind(query, ids, report_kind)
            .await?;
        if include_notes == Some(false) {
            book.discard_notes();
        }
        state.security.admit_webview(session)?;
        Ok(book)
    }
    .await;
    result.map_err(CommandError::from)
}

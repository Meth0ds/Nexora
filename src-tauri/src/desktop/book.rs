use super::AppState;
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

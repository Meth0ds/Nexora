use super::AppState;
use crate::{
    domain::Result,
    store::{CashCountPage, CashCountSnapshot, MovementTemplate},
};
use crate::{
    domain::{
        Audit, HistoryPage, HistoryQuery, HistoryRecoveryPreview, HistoryRecoverySelection, Query,
    },
    CommandError, CommandResult,
};
use tauri::State;
use uuid::Uuid;

#[tauri::command]
pub(super) async fn recurrences(
    state: State<'_, AppState>,
    session: Option<Uuid>,
) -> CommandResult<Vec<crate::store::RecurrenceItem>> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store.recurrences().await.map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn compare_periods(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    filters: Query,
    first: (String, String),
    second: (String, String),
) -> CommandResult<[crate::store::ComparisonPeriod; 2]> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store
        .compare_periods(filters, first, second)
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn day_review(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    date: String,
) -> CommandResult<crate::store::DayReview> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store.day_review(&date).await.map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn saved_queries(
    state: State<'_, AppState>,
    session: Option<Uuid>,
) -> CommandResult<Vec<crate::store::SavedQueryResult>> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store.saved_queries().await.map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}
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

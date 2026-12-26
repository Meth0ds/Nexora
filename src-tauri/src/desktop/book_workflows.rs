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

#[tauri::command]
pub(super) async fn possible_duplicate(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    candidate: crate::store::DuplicateCandidate,
) -> CommandResult<bool> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let duplicate = store
        .possible_duplicate(candidate)
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(duplicate)
}

#[tauri::command]
pub(super) async fn preview_correction(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    draft: crate::store::Correction,
) -> CommandResult<crate::store::CorrectionPreview> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store
        .preview_correction(&draft)
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn correction_links(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    id: String,
) -> CommandResult<Vec<crate::store::CorrectionLink>> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store
        .correction_links(&id)
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn review_items(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    query: Query,
) -> CommandResult<Vec<crate::store::ReviewItem>> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store
        .review_items(query)
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn voided_movements(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    text: String,
    offset: i64,
    size: i64,
) -> CommandResult<crate::store::VoidedPage> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store
        .voided_movements(&text, offset, size)
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn recycle_list(
    state: State<'_, AppState>,
    session: Option<Uuid>,
) -> CommandResult<crate::store::RecycleList> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store.recycle_list().await.map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn book_control(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    pair: Option<[String; 2]>,
    check: Option<bool>,
) -> CommandResult<serde_json::Value> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store
        .book_control(pair, check.unwrap_or(false))
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn operations(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    scope: crate::store::Scope,
) -> CommandResult<serde_json::Value> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store.operations(scope).await.map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

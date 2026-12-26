use super::AppState;
use crate::{domain::Result, CommandError, CommandResult};
use crate::{
    domain::{BookView, Query},
    store::{Action, Store},
};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, State};
use tokio::{io::AsyncWriteExt, sync::MappedMutexGuard};
use uuid::Uuid;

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
        let book = result?;
        log_first_book_query(&state, &store.data_dir, elapsed).await;
        state.security.admit_webview(session)?;
        Ok(book)
    }
    .await;
    result.map_err(CommandError::from)
}

async fn log_first_book_query(state: &AppState, directory: &std::path::Path, elapsed: u128) {
    if !state.first_query_logged.swap(true, Ordering::SeqCst) {
        if let Ok(mut log) = tokio::fs::OpenOptions::new()
            .append(true)
            .open(directory.join("startup.log"))
            .await
        {
            let _ = log
                .write_all(format!("Primera consulta: {elapsed} µs\n").as_bytes())
                .await;
        }
    }
}

#[tauri::command]
pub(super) async fn open_ledger(
    newest: Option<bool>,
    state: State<'_, AppState>,
    query: Query,
    session: Option<Uuid>,
    request: Option<Uuid>,
) -> CommandResult<crate::store::LedgerOpen> {
    let result: Result<_> = async {
        let admitted = state.admit_book_job(session)?;
        let job = request
            .map(|id| {
                state
                    .book_jobs
                    .start(admitted, id, super::book_jobs::JobKind::Ledger)
            })
            .transpose()?;
        let mut store = state.store_for(session).await?;
        let started = std::time::Instant::now();
        let book = store
            .open_ledger_checked(query, newest.unwrap_or(false), || {
                state.admit_book_job(session)?;
                job.as_ref().map_or(Ok(()), |job| job.check())
            })
            .await?;
        let elapsed = started.elapsed().as_micros();
        log_first_book_query(&state, &store.data_dir, elapsed).await;
        state.security.admit_webview(session)?;
        Ok(book)
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub(super) async fn cancel_book_job(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    request: Uuid,
) -> CommandResult<()> {
    let admitted = state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    state
        .book_jobs
        .cancel(admitted, request)
        .map_err(CommandError::from)
}

#[tauri::command]
pub(super) async fn ledger_page(
    state: State<'_, AppState>,
    view: Uuid,
    target: crate::store::LedgerTarget,
    session: Option<Uuid>,
) -> CommandResult<crate::store::LedgerPage> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store
        .ledger_page_checked(view, target, || {
            state.security.admit_webview(session).map(|_| ())
        })
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn pending_allocations(
    state: State<'_, AppState>,
    view: Uuid,
    after: Option<String>,
    session: Option<Uuid>,
) -> CommandResult<crate::store::PendingAllocationsPage> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store
        .pending_allocations_checked(view, after, || {
            state.security.admit_webview(session).map(|_| ())
        })
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn ledger_entry(
    state: State<'_, AppState>,
    id: String,
    session: Option<Uuid>,
) -> CommandResult<crate::domain::Entry> {
    let result = state
        .store_for(session)
        .await
        .map_err(CommandError::from)?
        .ledger_entry(&id)
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn update_ledger_selection(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    view: Uuid,
    change: crate::store::SelectionChange,
    page_ids: Vec<String>,
) -> CommandResult<crate::store::LedgerSelection> {
    let result = state
        .store_for(session)
        .await
        .map_err(CommandError::from)?
        .update_ledger_selection(view, change, page_ids)
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn review_ledger_selection(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    view: Uuid,
    version: Uuid,
    start: usize,
) -> CommandResult<crate::store::SelectionPage> {
    let result = state
        .store_for(session)
        .await
        .map_err(CommandError::from)?
        .review_ledger_selection(view, version, start)
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

async fn writable_ledger<'a>(
    app: &AppHandle,
    state: &'a AppState,
    session: Option<Uuid>,
    action: &Action,
) -> Result<MappedMutexGuard<'a, Store>> {
    if matches!(action, Action::ImportMovements { .. }) {
        return Err("Usa el asistente de importación.".into());
    }
    state.licensing.admit_edit(app).await?;
    let store = state.store_for(session).await?;
    state.writable()?;
    state.licensing.require_edit()?;
    Ok(store)
}

#[tauri::command]
pub(super) async fn mutate_and_open_ledger(
    newest: Option<bool>,
    app: AppHandle,
    state: State<'_, AppState>,
    session: Option<Uuid>,
    action: Action,
    query: Query,
) -> CommandResult<crate::store::LedgerOpen> {
    let result: Result<_> = async {
        let mut store = writable_ledger(&app, &state, session, &action).await?;
        let book = store
            .mutate_and_open_ordered_ledger(action, query, newest.unwrap_or(false))
            .await?;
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
        let mut store = writable_ledger(&app, &state, session, &action).await?;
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
        let mut store = writable_ledger(&app, &state, session, &action).await?;
        store.mutate_and_view(action, query).await
    }
    .await;
    result.map_err(CommandError::from)
}

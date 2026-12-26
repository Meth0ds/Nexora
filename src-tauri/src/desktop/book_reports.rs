use super::AppState;
use crate::{domain::Result, CommandError, CommandResult};
use crate::{
    domain::{BookView, Query},
    store::{ReportKind, ReportPreferences},
};
use tauri::State;
use uuid::Uuid;

#[tauri::command]
pub async fn named_reports(
    state: State<'_, AppState>,
    session: Option<Uuid>,
) -> CommandResult<crate::store::NamedReports> {
    let result: Result<_> = async { state.store_for(session).await?.named_reports().await }.await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn monthly_budget(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    month: String,
) -> CommandResult<crate::store::MonthlyBudget> {
    let result: Result<_> = async {
        let budget = state
            .store_for(session)
            .await?
            .monthly_budget(&month)
            .await?;
        state.security.admit_webview(session)?;
        Ok(budget)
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
    compact: Option<bool>,
) -> CommandResult<BookView> {
    let result: Result<_> = async {
        let include_notes = include_notes != Some(false);
        let mut store = state.store_for(session).await?;
        let book = if ids.is_some() {
            let mut selected = store.report_with_kind(query, ids, report_kind).await?;
            if !include_notes {
                selected.discard_notes();
            }
            selected
        } else {
            let compact = compact == Some(true)
                && matches!(
                    report_kind,
                    ReportKind::Daily | ReportKind::Monthly | ReportKind::Boxes
                );
            store
                .report_period(query, report_kind, include_notes, !compact)
                .await?
        };
        state.security.admit_webview(session)?;
        Ok(book)
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub(super) async fn prepare_report_pages(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    query: Query,
    report_kind: ReportKind,
    include_notes: bool,
    request: Uuid,
    selection: Option<Uuid>,
) -> CommandResult<crate::store::PreparedReportPages> {
    let admitted = state.admit_book_job(session).map_err(CommandError::from)?;
    let job = state
        .book_jobs
        .start(admitted, request, super::book_jobs::JobKind::Report)
        .map_err(CommandError::from)?;
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let check = || {
        state.admit_book_job(session)?;
        job.check()
    };
    let result = if let Some(selection) = selection {
        store
            .prepare_selection_report_pages(query, report_kind, include_notes, selection, check)
            .await
    } else {
        store
            .prepare_report_pages(query, report_kind, include_notes, check)
            .await
    }
    .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn report_page(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    id: Uuid,
    chunk: usize,
) -> CommandResult<Vec<crate::domain::EntryView>> {
    let result = state
        .store_for(session)
        .await
        .map_err(CommandError::from)?
        .report_page(id, chunk)
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn release_report_pages(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    id: Uuid,
) -> CommandResult<()> {
    state
        .store_for(session)
        .await
        .map_err(CommandError::from)?
        .release_report_pages(id);
    Ok(())
}

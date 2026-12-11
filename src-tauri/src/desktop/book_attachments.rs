use super::AppState;
use crate::{domain::Result, CommandError, CommandResult};
use tauri::State;
use uuid::Uuid;

#[tauri::command]
pub(super) async fn movement_attachments(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    entry: String,
) -> CommandResult<Vec<crate::store::AttachmentInfo>> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let result = store
        .movement_attachments(&entry)
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn attachment_bytes(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    id: Uuid,
) -> CommandResult<tauri::ipc::Response> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    let (_, mut bytes) = store
        .attachment_content(id)
        .await
        .map_err(CommandError::from)?;
    state
        .security
        .admit_webview(session)
        .map_err(CommandError::from)?;
    Ok(tauri::ipc::Response::new(std::mem::take(&mut *bytes)))
}

#[tauri::command]
pub(super) async fn export_attachment(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    id: Uuid,
    path: String,
) -> CommandResult<()> {
    let result: Result<()> = async {
        let mut store = state.store_for(session).await?;
        let (mime, bytes) = store.attachment_content(id).await?;
        let path = std::path::PathBuf::from(path);
        let extension = path
            .extension()
            .and_then(|x| x.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !matches!(
            (mime.as_str(), extension.as_str()),
            ("application/pdf", "pdf") | ("image/png", "png") | ("image/jpeg", "jpg" | "jpeg")
        ) {
            return Err("La extensión del destino no corresponde al comprobante.".into());
        }
        let parent = path.parent().ok_or("Selecciona una carpeta válida.")?;
        state.security.admit_webview(session)?;
        crate::security::replace(parent, &path, &bytes)
    }
    .await;
    result.map_err(CommandError::from)
}

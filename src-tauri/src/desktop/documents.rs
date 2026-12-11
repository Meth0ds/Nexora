use super::AppState;
use crate::{domain::Result, CommandError, CommandResult};
use std::path::PathBuf;
use tauri::{Manager, State};
use uuid::Uuid;

async fn document_session<'a>(
    state: &'a AppState,
    session: Option<Uuid>,
) -> Result<tokio::sync::MappedMutexGuard<'a, crate::store::Store>> {
    let store = state.store().await?;
    state.security.admit_webview(session)?;
    Ok(store)
}

fn session_header(request: &tauri::ipc::Request<'_>) -> Option<Uuid> {
    request
        .headers()
        .get("x-nexora-session")
        .and_then(|h| h.to_str().ok())
        .and_then(|s| Uuid::parse_str(s).ok())
}
#[tauri::command]
pub async fn write_export(
    state: State<'_, AppState>,
    path: String,
    format: String,
    bytes: Vec<u8>,
    session: Option<Uuid>,
) -> Result<()> {
    let _store = document_session(&state, session).await?;
    crate::exports::write_export_as(PathBuf::from(path), &format, bytes).await
}
fn raw_bytes(request: &tauri::ipc::Request<'_>) -> Result<Vec<u8>> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        _ => Err("Envía el archivo como contenido binario.".into()),
    }
}
#[tauri::command]
pub(super) async fn begin_stream_export(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    id: Uuid,
    path: String,
    format: String,
) -> CommandResult<Uuid> {
    let mut store = state.store_for(session).await.map_err(CommandError::from)?;
    state.writable().map_err(CommandError::from)?;
    store.begin_stream_export(id, PathBuf::from(path), &format).map_err(CommandError::from)
}

#[tauri::command]
pub(super) async fn write_csv_block(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> CommandResult<()> {
    let result: Result<()> = async {
        let token = request.headers().get("x-nexora-export").and_then(|value| value.to_str().ok())
            .and_then(|value| Uuid::parse_str(value).ok()).ok_or("Falta identificar la exportación.")?;
        let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
            return Err("Envía el bloque como contenido binario.".into());
        };
        if bytes.len() > 1024 * 1024 {
            return Err("El bloque de CSV supera el tamaño admitido.".into());
        }
        state.store_for(session_header(&request)).await?.stream_export(token)?.csv(bytes)
    }.await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub(super) async fn begin_xlsx_sheet(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    token: Uuid,
    plan: crate::exports::stream::SheetPlan,
) -> CommandResult<()> {
    state.store_for(session).await.map_err(CommandError::from)?
        .stream_export(token).and_then(|export| export.sheet(plan)).map_err(CommandError::from)
}

#[tauri::command]
pub(super) async fn write_xlsx_rows(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    token: Uuid,
    rows: Vec<Vec<crate::exports::stream::Cell>>,
) -> CommandResult<()> {
    if rows.len() > 500 {
        return Err(CommandError::from("Envía como máximo 500 filas por bloque.".to_owned()));
    }
    state.store_for(session).await.map_err(CommandError::from)?
        .stream_export(token).and_then(|export| export.rows(rows)).map_err(CommandError::from)
}

#[tauri::command]
pub(super) async fn finish_stream_export(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    token: Uuid,
    commit: bool,
) -> CommandResult<()> {
    let result: Result<()> = async {
        let _transition = state.security.exclusive.try_lock().map_err(|_| crate::security::BUSY)?;
        let mut store = state.store_for(session).await?;
        let export = store.end_stream_export(token)?;
        if commit {
            state.writable()?;
            tokio::task::spawn_blocking(move || export.finish()).await.map_err(|error| error.to_string())??;
        }
        Ok(())
    }.await;
    result.map_err(CommandError::from)
}
fn decode_path(value: &str) -> Result<String> {
    let mut decoded = Vec::with_capacity(value.len());
    let mut bytes = value.as_bytes().iter().copied();
    while let Some(c) = bytes.next() {
        if c == b'%' {
            let high = bytes
                .next()
                .and_then(|v| (v as char).to_digit(16))
                .ok_or("Ruta codificada inválida.")?;
            let low = bytes
                .next()
                .and_then(|v| (v as char).to_digit(16))
                .ok_or("Ruta codificada inválida.")?;
            decoded.push((high * 16 + low) as u8);
        } else {
            decoded.push(c);
        }
    }
    String::from_utf8(decoded).map_err(|_| "Ruta UTF-8 inválida.".into())
}

#[tauri::command]
pub async fn write_export_binary(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> CommandResult<()> {
    let result: Result<()> = async {
        let _store = document_session(&state, session_header(&request)).await?;
        let path = request
            .headers()
            .get("x-nexora-path")
            .and_then(|v| v.to_str().ok())
            .ok_or("Falta la ruta de exportación.")?;
        let path = PathBuf::from(decode_path(path)?);
        let format = request
            .headers()
            .get("x-nexora-format")
            .and_then(|v| v.to_str().ok())
            .ok_or("Falta el formato de exportación.")?
            .to_owned();
        let bytes = raw_bytes(&request)?;
        crate::exports::write_export_as(path, &format, bytes).await
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn write_encrypted_pdf(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> CommandResult<()> {
    let result: Result<()> = async {
        let session = session_header(&request).ok_or(crate::security::LOCKED)?;
        state.security.admit_webview(Some(session))?;
        let path = request
            .headers()
            .get("x-nexora-path")
            .and_then(|value| value.to_str().ok())
            .ok_or("Falta la ruta de exportación.")?;
        let path = PathBuf::from(decode_path(path)?);
        crate::exports::validate_export_format(&path, "pdf")?;
        let tauri::ipc::InvokeBody::Raw(payload) = request.body() else {
            return Err("Envía el PDF como contenido binario.".into());
        };
        let (password, pdf) = crate::exports::pdf::protected_pdf_request(payload)?;
        let encrypted = tokio::task::spawn_blocking(move || {
            crate::exports::pdf::encrypt_report(&pdf, &password)
        })
        .await
        .map_err(|_| "No se ha podido cifrar este PDF.")??;

        // Allow the book to lock during encryption. Publication and a
        // successful session check share the security transition guard.
        let _transition = state
            .security
            .exclusive
            .try_lock()
            .map_err(|_| crate::security::BUSY)?;
        let _store = state.store_for(Some(session)).await?;
        state.writable()?;
        crate::exports::write_export_as(path, "pdf", encrypted).await
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn print_pdf_binary(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> CommandResult<bool> {
    let result: Result<bool> = async {
        let session = session_header(&request);
        state.security.admit_webview(session)?;
        run_print(app, raw_bytes(&request)?, session).await
    }.await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub async fn print_pdf(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    bytes: Vec<u8>,
    session: Option<Uuid>,
) -> Result<bool> {
    state.security.admit_webview(session)?;
    run_print(app, bytes, session).await
}

async fn run_print(app: tauri::AppHandle, bytes: Vec<u8>, session: Option<Uuid>) -> Result<bool> {
    let bytes = zeroize::Zeroizing::new(bytes);
    #[cfg(target_os = "macos")]
    {
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let current = app.clone();
        app.run_on_main_thread(move || {
            let state = current.state::<AppState>();
            let result = state.security.admit_webview(session).and_then(|_| {
                crate::printing::print_pdf(std::path::Path::new(""), &bytes, 0)
            });
            let _ = sender.send(result);
        })
        .map_err(|e| format!("No se ha podido abrir la impresión: {e}"))?;
        receiver
            .await
            .map_err(|_| "La impresión se ha cerrado antes de completarse.".to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let resource = app.path().resource_dir().map_err(|e| e.to_string())?;
        #[cfg(target_os = "windows")]
        let owner = app
            .get_webview_window("main")
            .and_then(|w| w.hwnd().ok())
            .map_or(0, |hwnd| hwnd.0 as usize);
        #[cfg(not(target_os = "windows"))]
        let owner = 0;
        tauri::async_runtime::spawn_blocking(move || {
            app.state::<AppState>().security.admit_webview(session)?;
            crate::printing::print_pdf(&resource, &bytes, owner)
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

#[cfg(test)]
mod binary_tests {
    use super::decode_path;
    #[test]
    fn binary_headers_preserve_unicode_windows_and_macos_paths() {
        assert_eq!(
            decode_path("C%3A%5CInformes%20de%20Nexora%5CCaja%20%C3%91%201%25.pdf").unwrap(),
            r"C:\Informes de Nexora\Caja Ñ 1%.pdf"
        );
        assert_eq!(
            decode_path("%2FUsers%2FPrueba%2FCaja%20%C3%91.pdf").unwrap(),
            "/Users/Prueba/Caja Ñ.pdf"
        );
        for invalid in ["%", "%XZ", "%FF"] {
            assert!(decode_path(invalid).is_err());
        }
    }
}

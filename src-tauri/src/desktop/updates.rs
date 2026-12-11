use super::AppState;
use crate::{domain::Result, CommandError, CommandResult};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::State;

// A cancelled preparation must release the reservation just like a failed one.
pub(super) struct UpdatePreparation<'a>(Option<&'a AtomicBool>);

impl<'a> UpdatePreparation<'a> {
    pub(super) fn from_reservation(updating: &'a AtomicBool) -> Self {
        Self(Some(updating))
    }
    fn reserve(updating: &'a AtomicBool) -> Result<Self> {
        if updating.swap(true, Ordering::SeqCst) {
            return Err("Ya hay una instalación en curso.".into());
        }
        Ok(Self(Some(updating)))
    }

    fn hand_off(mut self) {
        self.0 = None;
    }
}

impl Drop for UpdatePreparation<'_> {
    fn drop(&mut self) {
        if let Some(updating) = self.0 {
            updating.store(false, Ordering::SeqCst);
        }
    }
}
#[cfg(test)]
#[test]
fn update_reservation_releases_on_drop_and_survives_successful_handoff() {
    let updating = AtomicBool::new(false);
    let reservation = UpdatePreparation::reserve(&updating).unwrap();
    assert!(UpdatePreparation::reserve(&updating).is_err());
    drop(reservation);
    assert!(!updating.load(Ordering::SeqCst));

    UpdatePreparation::reserve(&updating).unwrap().hand_off();
    assert!(updating.load(Ordering::SeqCst));
}

#[tauri::command]
pub async fn prepare_update(state: State<'_, AppState>) -> CommandResult<String> {
    let result: Result<_> = async {
        let reservation = UpdatePreparation::reserve(&state.updating)?;
        let mut store = state.store().await?;
        let path = if store.settings().await?.is_none() {
            String::new()
        } else {
            store.validate_book().await?;
            store.recovery_backup().await?.to_string_lossy().into()
        };
        reservation.hand_off();
        Ok(path)
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub fn finish_update(state: State<'_, AppState>) {
    state.updating.store(false, Ordering::SeqCst);
}

#[tauri::command]
pub fn restart_app(app: tauri::AppHandle) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let bundle = exe
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .ok_or("No se ha podido localizar la aplicación instalada.")?;
        let pid = std::process::id();
        let path = bundle.to_string_lossy().replace('\'', r"'\''");
        std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(format!(
                "while kill -0 {pid} 2>/dev/null; do sleep 0.2; done; /usr/bin/open -n '{path}'"
            ))
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub async fn update_event(state: State<'_, AppState>, event: String, detail: String) -> Result<()> {
    use std::io::Write;
    if ![
        "checking",
        "available",
        "current",
        "platform_unavailable",
        "check_failed",
        "download_started",
        "download_verified",
        "download_failed",
        "backup_started",
        "backup_failed",
        "restart_failed",
        "install_started",
        "install_failed",
    ]
    .contains(&event.as_str())
    {
        return Err("Evento de actualización inválido.".into());
    }
    let directory = &state.data_dir();
    std::fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let path = directory.join("updates.log");
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > 512_000) {
        let _ = std::fs::rename(&path, directory.join("updates.previous.log"));
    }
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    let detail = detail
        .replace(['\r', '\n'], " ")
        .chars()
        .take(1000)
        .collect::<String>();
    writeln!(
        file,
        "{} | {} | {}",
        chrono::Utc::now().to_rfc3339(),
        event,
        detail
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_configured(app: tauri::AppHandle) -> bool {
    !cfg!(feature = "license-pilot")
        && app.config().plugins.0.get("updater").is_some_and(|v| {
            v.get("endpoints")
                .and_then(|v| v.as_array())
                .is_some_and(|v| !v.is_empty())
        })
}

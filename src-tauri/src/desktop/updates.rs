mod cache;
mod policy;
pub(super) mod coordinator;
mod download;
#[cfg(target_os = "macos")]
mod macos;
use coordinator::Coordinator;
use tauri::{Emitter, Manager};

#[cfg(target_os = "macos")]
pub(super) fn installing(app: &tauri::AppHandle) -> bool {
    app.state::<Coordinator>().installing.load(Ordering::SeqCst)
}

pub(super) fn intercept_exit(app: &tauri::AppHandle) -> bool {
    let c = app.state::<Coordinator>();
    if c.installing.load(Ordering::SeqCst) || c.exit_pending.load(Ordering::SeqCst) {
        return true;
    }
    if c.scheduled.swap(false, Ordering::SeqCst) {
        super::show_main_window(app);
        c.exit_pending.store(true, Ordering::SeqCst);
        if app.emit("nexora:update-exit", ()).is_err() {
            c.exit_pending.store(false, Ordering::SeqCst);
        }
        return true;
    }
    false
}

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
pub async fn prepare_update(
    state: State<'_, AppState>,
    c: State<'_, Coordinator>,
) -> CommandResult<String> {
    let result: Result<_> = async {
        let reservation = UpdatePreparation::reserve(&state.updating)?;
        let mut store = state.store().await?;
        let path = if store.settings().await?.is_none() {
            String::new()
        } else {
            store.validate_book().await?;
            store.recovery_backup().await?.to_string_lossy().into()
        };
        c.legacy.store(true, Ordering::SeqCst);
        reservation.hand_off();
        Ok(path)
    }
    .await;
    result.map_err(CommandError::from)
}

#[tauri::command]
pub fn finish_update(state: State<'_, AppState>, c: State<'_, Coordinator>) {
    // Book switching also uses AppState.updating. Only release our own reservation.
    if c.legacy.swap(false, Ordering::SeqCst)
        || (c.restarting.load(Ordering::SeqCst) && c.installing.swap(false, Ordering::SeqCst))
    {
        state.updating.store(false, Ordering::SeqCst);
    }
}

#[tauri::command]
pub fn restart_app(app: tauri::AppHandle, exit_only: Option<bool>) -> Result<()> {
    if exit_only == Some(true) {
        app.exit(0);
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let c = app.state::<Coordinator>();
        let bundle = match c.bundle.get() {
            Some(path) => path.clone(),
            None => macos::bundle(&std::env::current_exe().map_err(|e| e.to_string())?)?.to_owned(),
        };
        if !bundle.join("Contents/MacOS/nexora").is_file() {
            return Err("No se pudo localizar Nexora para reiniciar.".into());
        }
        std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(
                r#"while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; exec /usr/bin/open -n "$2""#,
            )
            .arg("nexora-relaunch")
            .arg(std::process::id().to_string())
            .arg(bundle)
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
    record(
        &state,
        &event,
        if matches!(
            event.as_str(),
            "available" | "install_started" | "download_verified" | "download_started"
        ) && semver::Version::parse(&detail).is_ok()
        {
            &detail
        } else {
            ""
        },
    )
}

fn record(state: &AppState, event: &str, detail: &str) -> Result<()> {
    use std::io::Write;
    let directory = &state.catalog_root;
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
    plugin_enabled(app.config())
        && app.config().plugins.0.get("updater").is_some_and(|v| {
            v.get("endpoints")
                .and_then(|v| v.as_array())
                .is_some_and(|v| !v.is_empty())
        })
}

pub(super) fn plugin_enabled(config: &tauri::Config) -> bool {
    !cfg!(any(feature = "license-pilot", feature = "commercial-licenses"))
        && config.plugins.0.contains_key("updater")
}

#[cfg(all(test, target_os = "macos", feature = "verify-updater"))]
mod upgrade_macos;

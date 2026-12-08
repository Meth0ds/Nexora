use crate::{domain::Result, CommandError, CommandResult};
use serde::Serialize;
use tauri::{AppHandle, State};

const PILOT_IDENTIFIER: &str = "com.nexora.cashbook.license-pilot";
#[cfg(feature = "license-pilot")]
const STABLE_IDENTIFIER: &str = "com.nexora.cashbook";

pub(super) fn uses_stable_updater(config: &tauri::Config) -> bool {
    config.identifier != PILOT_IDENTIFIER
        && config.plugins.0.get("updater").is_some_and(|updater| {
            updater
                .get("endpoints")
                .and_then(|endpoints| endpoints.as_array())
                .is_some_and(|endpoints| !endpoints.is_empty())
        })
}

#[cfg(feature = "license-pilot")]
fn supports_license_scope(scope: &str) -> bool {
    scope == PILOT_IDENTIFIER || (cfg!(feature = "license-stable") && scope == STABLE_IDENTIFIER)
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Status {
    required: bool,
    state: &'static str,
    can_write: bool,
    device: Option<String>,
    license_id: Option<String>,
    protection: Option<Protection>,
    expires: Option<i64>,
    license_expires_at: Option<i64>,
    seat_usage: Option<SeatUsage>,
    can_refresh: bool,
    transfer_available: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "license-pilot", derive(serde::Deserialize))]
struct SeatUsage {
    total: u8,
    occupied: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "license-pilot", derive(serde::Deserialize))]
#[serde(rename_all = "snake_case")]
enum Protection {
    #[cfg(feature = "license-pilot")]
    Hardware,
    #[cfg(feature = "license-pilot")]
    Software,
}
#[cfg(feature = "license-pilot")]
const REQUIRED: &str =
    "NEXORA_LICENSE_REQUIRED:Activa o actualiza la licencia para modificar el libro.";
const DISABLED: &str = "NEXORA_LICENSE_CONFIG:Esta compilación no admite activación.";

#[cfg(feature = "license-pilot")]
mod device;
#[cfg(feature = "license-pilot")]
mod pilot;
#[cfg(feature = "license-pilot")]
pub(super) use pilot::monitor;
#[cfg(feature = "license-pilot")]
pub(super) use pilot::Licensing;
#[cfg(feature = "license-pilot")]
use pilot::{DEVICE, STORAGE};

#[cfg(not(feature = "license-pilot"))]
#[derive(Default)]
pub(super) struct Licensing;
#[cfg(not(feature = "license-pilot"))]
impl Licensing {
    pub fn status(&self) -> Status {
        Status {
            state: "disabled",
            can_write: true,
            ..Status::default()
        }
    }

    pub fn require_edit(&self) -> Result<()> {
        Ok(())
    }

    pub async fn admit_edit(&self, _: &AppHandle) -> Result<()> {
        Ok(())
    }

    pub async fn run(
        &self,
        _: &AppHandle,
        _: &str,
        _: Option<zeroize::Zeroizing<String>>,
    ) -> Result<()> {
        Err(DISABLED.into())
    }

    pub fn transfer_code(&self) -> Option<String> {
        None
    }
}

#[tauri::command]
pub(super) fn license_status(state: State<'_, super::AppState>) -> Status {
    state.licensing.status()
}

#[tauri::command]
pub(super) async fn license_activate(
    app: AppHandle,
    state: State<'_, super::AppState>,
    code: String,
) -> CommandResult<Status> {
    state
        .licensing
        .run(&app, "activate", Some(zeroize::Zeroizing::new(code)))
        .await
        .map_err(CommandError::from)?;
    Ok(state.licensing.status())
}

#[tauri::command]
pub(super) async fn license_refresh(
    app: AppHandle,
    state: State<'_, super::AppState>,
) -> CommandResult<Status> {
    state
        .licensing
        .run(&app, "refresh", None)
        .await
        .map_err(CommandError::from)?;
    Ok(state.licensing.status())
}

#[tauri::command]
pub(super) async fn license_deactivate(
    app: AppHandle,
    state: State<'_, super::AppState>,
) -> CommandResult<Status> {
    state
        .licensing
        .run(&app, "deactivate", None)
        .await
        .map_err(CommandError::from)?;
    Ok(state.licensing.status())
}

#[tauri::command]
pub(super) fn license_transfer_code(state: State<'_, super::AppState>) -> CommandResult<String> {
    state.licensing.transfer_code().ok_or_else(|| {
        CommandError::from(String::from(
            "NEXORA_LICENSE_REQUIRED:No hay un código de traslado disponible en este equipo.",
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updating_uses_the_stable_application_identifier() {
        let mut config: tauri::Config =
            serde_json::from_str(include_str!("../../../tauri.conf.json")).unwrap();
        assert!(uses_stable_updater(&config));
        config.identifier = PILOT_IDENTIFIER.into();
        assert!(!uses_stable_updater(&config));
    }

    #[cfg(feature = "license-pilot")]
    #[test]
    fn license_scopes_are_bound_to_their_application_variant() {
        assert!(supports_license_scope(PILOT_IDENTIFIER));
        assert!(!supports_license_scope("com.nexora.other"));
        assert_eq!(
            supports_license_scope(STABLE_IDENTIFIER),
            cfg!(feature = "license-stable")
        );
    }
}

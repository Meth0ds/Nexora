//! Commercial IPC adapter. A missing configuration never falls back to the pilot.
use super::AppState;
use crate::{
    commercial::{self, DeviceKey, PlatformKey, Trust},
    domain::Result,
    CommandError, CommandResult,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::Write,
    path::PathBuf,
    sync::RwLock,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

const STORAGE: &str = "NEXORA_LICENSE_STORAGE:No se pudo guardar la autorización.";
const NETWORK: &str = "NEXORA_LICENSE_NETWORK:No se pudo contactar con el servicio de licencias.";
const RESPONSE: &str = "NEXORA_LICENSE_RESPONSE:La respuesta de autorización no es válida.";
const RATE_LIMIT: &str = "NEXORA_LICENSE_NETWORK:Demasiadas solicitudes al servicio de licencias. Espera un momento y vuelve a intentarlo.";
const DEVICE: &str = "NEXORA_LICENSE_DEVICE:No se pudo usar la clave protegida de este equipo.";
const CONFIG: &str = "NEXORA_LICENSE_CONFIG:Falta configurar la edición comercial.";
const LOCKED: &str = "NEXORA_LICENSE_REQUIRED:Activa la licencia para editar el libro.";

fn device_error(error: commercial::Refusal) -> &'static str {
    match error {
        #[cfg(target_os = "macos")]
        commercial::Refusal::DevicePermission => "NEXORA_LICENSE_DEVICE:Esta copia de Nexora no tiene permiso para usar el llavero protegido de macOS. Instala una compilación firmada y aprovisionada para Nexora Comercial.",
        #[cfg(target_os = "macos")]
        commercial::Refusal::DeviceLocked => "NEXORA_LICENSE_DEVICE:El llavero protegido no está disponible en esta sesión. Desbloquea tu sesión de macOS y vuelve a intentarlo.",
        #[cfg(target_os = "macos")]
        commercial::Refusal::DeviceHardware => "NEXORA_LICENSE_DEVICE:El Secure Enclave no está disponible. Nexora Comercial necesita un Mac compatible para proteger la clave de este equipo.",
        #[cfg(target_os = "windows")]
        commercial::Refusal::DeviceHardware => "NEXORA_LICENSE_DEVICE:El TPM de Windows no está disponible o no admite la operación necesaria. Comprueba su estado en Seguridad de Windows o consulta con el administrador del equipo.",
        #[cfg(target_os = "windows")]
        commercial::Refusal::DeviceMissing => "NEXORA_LICENSE_DEVICE:Windows no encuentra la clave protegida de la instalación. Comprueba que has iniciado sesión con la cuenta que activó Nexora; si se perdió la clave, solicita una invitación nueva.",
        #[cfg(target_os = "windows")]
        commercial::Refusal::DeviceWindowsAccess => "NEXORA_LICENSE_DEVICE:Windows no permitió usar la clave protegida en esta sesión. Vuelve a abrir Nexora con la cuenta que activó el equipo.",
        _ => DEVICE,
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

// Retrying the same one-use invitation or releasing the same binding must
// converge on one operation even if the previous HTTP response was lost.
fn stable_operation(kind: &str, value: &str) -> Uuid {
    let digest = Sha256::digest(format!("nexora-commercial-v1/{kind}/{value}"));
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x80;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Uuid::from_bytes(bytes)
}

struct Config {
    http: reqwest::Client,
    origin: String,
    scope: String,
    audience: String,
    kid: String,
    key: Vec<u8>,
}
impl Config {
    fn load() -> Option<Self> {
        let origin = option_env!("NEXORA_COMMERCIAL_ORIGIN")?
            .trim_end_matches('/')
            .to_owned();
        let parsed = url::Url::parse(&origin).ok()?;
        if parsed.scheme() != "https" || parsed.origin().ascii_serialization() != origin {
            return None;
        }
        let scope = option_env!("NEXORA_COMMERCIAL_ENV")?.to_owned();
        if !matches!(scope.as_str(), "production" | "staging") {
            return None;
        }
        let key = B64
            .decode(option_env!("NEXORA_COMMERCIAL_ROOT_POINT")?)
            .ok()?;
        if key.len() != 65 || key[0] != 4 {
            return None;
        }
        let _ = rustls::crypto::ring::default_provider().install_default();
        let http = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(12))
            .build()
            .ok()?;
        Some(Self {
            http,
            origin,
            audience: format!("nexora.cashbook.{scope}"),
            scope,
            kid: option_env!("NEXORA_COMMERCIAL_ROOT_KID")?.to_string(),
            key,
        })
    }
    async fn post(&self, path: &str, data: &Value) -> Result<Value> {
        let mut response = self
            .http
            .post(format!("{}/v1/{path}", self.origin))
            .json(data)
            .send()
            .await
            .map_err(|_| NETWORK)?;
        if response.status().is_server_error() {
            return Err(NETWORK.into());
        }
        if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
            return Err(RATE_LIMIT.into());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
            if bytes.len() + chunk.len() > 16384 {
                return Err(RESPONSE.into());
            }
            bytes.extend_from_slice(&chunk);
        }
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| RESPONSE)?;
        if !response.status().is_success() {
            return Err(if value["error"]=="capacity"{"NEXORA_LICENSE_REQUIRED:No hay plazas disponibles. Solicita una ampliación."}else{"NEXORA_LICENSE_REQUIRED:No se autorizó la solicitud. Comprueba la invitación y el equipo."}.into());
        }
        Ok(value)
    }
    async fn request(&self, key: &(impl DeviceKey + Sync), mut body: Value) -> Result<Value> {
        let point = key.public_point().map_err(device_error)?;
        if matches!(body["intent"].as_str(), Some("status" | "renew")) {
            body["version"] = json!(env!("CARGO_PKG_VERSION"));
        }
        body["key"] = json!({"kty":"EC","crv":"P-256","x":B64.encode(&point[1..33]),"y":B64.encode(&point[33..])});
        body["key"].as_object_mut().unwrap().sort_keys();
        body.as_object_mut().unwrap().sort_keys();
        let hash = B64.encode(Sha256::digest(body.to_string().as_bytes()));
        let challenge = self.post("challenge", &body).await?;
        let id = challenge["challenge"].as_str().ok_or(RESPONSE)?;
        Uuid::parse_str(id).map_err(|_| RESPONSE)?;
        let message = format!("nexora-device-v1.{}.{id}.{hash}", self.audience);
        if challenge["message"] != message {
            return Err(RESPONSE.into());
        }
        let signature = B64.encode(key.sign(message.as_bytes()).map_err(device_error)?);
        self.post(
            "prove",
            &json!({"challenge":id,"request":body,"signature":signature}),
        )
        .await
    }
}

#[derive(Default, Serialize, Deserialize, Clone)]
struct Cache {
    binding: String,
    license: String,
    generation: u64,
    grant: Option<String>,
    directory: Option<String>,
    #[serde(default)]
    revision: u64,
    checked: u64,
    state: String,
    ends: Option<u64>,
    seats: u32,
    used: u32,
    target_seats: Option<u32>,
    reduction_at: Option<u64>,
    reserved_until: Option<u64>,
}
#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct Status {
    commercial: bool,
    required: bool,
    state: String,
    can_write: bool,
    device: Option<String>,
    license_id: Option<String>,
    protection: Option<&'static str>,
    expires: Option<u64>,
    license_expires_at: Option<u64>,
    seat_usage: Option<Value>,
    reserved_until: Option<u64>,
    can_refresh: bool,
    transfer_available: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Remote {
    iss: String,
    aud: String,
    sub: String,
    operation: Uuid,
    thumbprint: String,
    binding: String,
    license: String,
    device: String,
    generation: u64,
    expired: bool,
    server_time: u64,
    seats: u32,
    used: u32,
    target_seats: Option<u32>,
    reduction_at: Option<u64>,
    reserved_until: Option<u64>,
    ends: Option<u64>,
}
struct View {
    status: Status,
    anchor: Instant,
    at: u64,
    refresh: u64,
}
impl View {
    fn new(state: &str) -> Self {
        Self {
            status: Status {
                commercial: true,
                required: true,
                state: state.into(),
                ..Default::default()
            },
            at: now(),
            anchor: Instant::now(),
            refresh: 0,
        }
    }
    fn read(&self) -> Status {
        let mut status = self.status.clone();
        let clock = now();
        let elapsed = self.at.saturating_add(self.anchor.elapsed().as_secs());
        if status.can_write {
            if clock.saturating_add(120) < elapsed {
                status.can_write = false;
                status.state = "clock".into()
            } else if status.expires.is_none_or(|exp| exp <= clock.max(elapsed)) {
                status.can_write = false;
                status.state = "expired".into()
            }
        }
        status
    }
}
pub(super) struct Licensing {
    config: Option<Config>,
    path: PathBuf,
    view: RwLock<View>,
    serial: tokio::sync::Mutex<()>,
}
impl Licensing {
    pub fn new(_: &str, root: PathBuf) -> Self {
        let config = Config::load();
        let path = root.join(format!(
            "commercial-{}.json",
            config.as_ref().map_or("unset", |c| c.scope.as_str())
        ));
        let service = Self {
            config,
            path,
            view: RwLock::new(View::new("configuration")),
            serial: Default::default(),
        };
        if let Some(c) = &service.config {
            let view = match service.cache() {
                Ok(None) => View::new("inactive"),
                Ok(Some(cache)) => match PlatformKey::open(&c.scope, false) {
                    Ok(key) => service.evaluate(c, &cache, &key),
                    Err(_) => View::new("storage_error"),
                },
                Err(_) => View::new("storage_error"),
            };
            service.set(view);
        }
        service
    }
    fn cache(&self) -> Result<Option<Cache>> {
        match std::fs::read(&self.path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|_| STORAGE.into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(STORAGE.into()),
        }
    }
    fn set(&self, view: View) {
        *self.view.write().unwrap_or_else(|e| e.into_inner()) = view
    }
    fn evaluate(&self, c: &Config, cache: &Cache, key: &(impl DeviceKey + Sync)) -> View {
        let mut v = View::new(&cache.state);
        let s = &mut v.status;
        s.license_id = Some(cache.license.clone());
        s.device = Some(cache.binding.clone());
        s.can_refresh = !matches!(cache.state.as_str(), "transferred" | "revoked");
        s.protection = Some("hardware");
        s.license_expires_at = cache.ends;
        s.reserved_until = cache.reserved_until;
        if cache.seats > 0 {
            s.seat_usage = Some(json!({
                "total":cache.seats,"occupied":cache.used,
                "target":cache.target_seats,"reductionAt":cache.reduction_at
            }))
        }
        if cache.checked > now().saturating_add(120) {
            s.state = "clock".into();
            return v;
        }
        if let Some(token) = &cache.grant {
            let Ok(ring) = commercial::Keyring::validate(
                cache.directory.as_deref().unwrap_or_default(),
                (&c.kid, &c.key),
                &c.audience,
                cache.revision,
                now(),
            ) else {
                s.state = "validation_required".into();
                return v;
            };
            let keys = ring.keys();
            let trust = Trust {
                keys: &keys,
                audience: &c.audience,
                license: &cache.license,
                binding: &cache.binding,
                generation: cache.generation,
            };
            match commercial::verify(token, &trust, key, now()) {
                Ok(permit) => {
                    v.refresh = permit.refresh;
                    s.can_write = true;
                    s.expires = Some(permit.expires.min(ring.expires));
                    s.state = if permit.expires.saturating_sub(now()) <= 14400 {
                        "renew_soon"
                    } else {
                        "active"
                    }
                    .into()
                }
                Err(commercial::Refusal::Time) => s.state = "expired".into(),
                Err(_) => s.state = "validation_required".into(),
            }
        }
        v
    }
    fn persist(&self, c: &Config, cache: &Cache, key: &(impl DeviceKey + Sync)) -> Result<()> {
        let view = self.evaluate(c, cache, key);
        let dir = self.path.parent().ok_or(STORAGE)?;
        let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|_| STORAGE)?;
        file.write_all(&serde_json::to_vec(cache).map_err(|_| STORAGE)?)
            .map_err(|_| STORAGE)?;
        file.as_file().sync_all().map_err(|_| STORAGE)?;
        file.persist(&self.path).map_err(|_| STORAGE)?;
        self.set(view);
        Ok(())
    }
    pub fn status(&self) -> Status {
        self.view.read().unwrap_or_else(|e| e.into_inner()).read()
    }
    pub fn require_edit(&self) -> Result<()> {
        if self.status().can_write {
            Ok(())
        } else {
            Err(LOCKED.into())
        }
    }
    pub async fn admit_edit(&self, _: &AppHandle) -> Result<()> {
        self.require_edit()
    }
    async fn sync(&self, app: &AppHandle, action: &str, code: Option<String>) -> Result<Status> {
        let _guard = self.serial.lock().await;
        let c = self.config.as_ref().ok_or(CONFIG)?;
        let key = PlatformKey::open(&c.scope, code.is_some()).map_err(device_error)?;
        let result = self.sync_device(c, &key, action, code).await;
        let _ = app.emit("nexora:license", ());
        result
    }
    async fn sync_device(
        &self,
        c: &Config,
        key: &(impl DeviceKey + Sync),
        action: &str,
        code: Option<String>,
    ) -> Result<Status> {
        let mut cache = if let Some(code) = code {
            if self.status().can_write {
                return Err("Retira primero el equipo activo.".into());
            }
            let platform = std::env::consts::OS;
            let alias = format!(
                "{} · {}",
                if cfg!(windows) { "Windows" } else { "Mac" },
                &commercial::thumbprint(&key.public_point().map_err(device_error)?)
                    .map_err(|_| DEVICE)?[..6]
            );
            let request = json!({
                "intent":"register",
                "op":stable_operation("register",code.trim()),
                "code":code.trim(),
                "platform":platform,
                "alias":alias
            });
            let reply = c.request(key, request).await?;
            let cache = Cache {
                binding: reply["binding"].as_str().ok_or(RESPONSE)?.into(),
                license: reply["licenseId"].as_str().ok_or(RESPONSE)?.into(),
                state: "pending_approval".into(),
                ..Default::default()
            };
            self.persist(c, &cache, key)?;
            cache
        } else {
            self.cache()?.ok_or(LOCKED)?
        };
        if action == "release" {
            let receipt = c.request(
                key,
                json!({"intent":"release","binding":cache.binding,"op":stable_operation("release",&cache.binding)}),
            )
            .await?;
            if receipt["id"].as_str() != Some(cache.binding.as_str())
                || !matches!(receipt["state"].as_str(), Some("retiring" | "retired"))
            {
                return Err(RESPONSE.into());
            }
            cache.reserved_until = receipt["reservedUntil"].as_u64();
            cache.state = "transferred".into();
            cache.grant = None;
            self.set(View::new("transferred"));
            self.persist(c, &cache, key)?;
            return Ok(self.status());
        }
        let op = Uuid::new_v4();
        let reply = c
            .request(
                key,
                json!({"intent":"status","binding":cache.binding,"op":op}),
            )
            .await?;
        let directory = reply["directory"].as_str().ok_or(RESPONSE)?;
        let ring = commercial::Keyring::validate(
            directory,
            (&c.kid, &c.key),
            &c.audience,
            cache.revision,
            now(),
        )
        .map_err(|_| RESPONSE)?;
        if cache.revision == ring.revision && cache.directory.as_deref() != Some(directory) {
            return Err(RESPONSE.into());
        }
        cache.directory = Some(directory.into());
        cache.revision = ring.revision;
        let remote: Remote = commercial::signed(
            reply["status"].as_str().ok_or(RESPONSE)?,
            &ring.keys(),
            "nexora-status+jwt",
        )
        .map_err(|_| RESPONSE)?;
        if remote.iss != "nexora-authority"
            || remote.aud != c.audience
            || remote.operation != op
            || remote.binding != cache.binding
            || remote.sub != cache.license
            || remote.thumbprint
                != commercial::thumbprint(&key.public_point().map_err(device_error)?)
                    .map_err(|_| DEVICE)?
        {
            return Err(RESPONSE.into());
        }
        cache.checked = remote.server_time;
        cache.ends = remote.ends;
        cache.seats = remote.seats;
        cache.used = remote.used;
        cache.target_seats = remote.target_seats;
        cache.reduction_at = remote.reduction_at;
        cache.reserved_until = remote.reserved_until;
        let state = if remote.license == "revoked" {
            "revoked"
        } else if remote.license == "suspended" {
            "suspended"
        } else if remote.license != "active" {
            "validation_required"
        } else if remote.expired {
            "license_expired"
        } else if remote.device == "pending" {
            "pending_approval"
        } else if remote.device != "active" {
            "transferred"
        } else {
            "active"
        };
        if state != "active" || cache.generation != remote.generation {
            cache.grant = None;
            cache.state = if state == "active" {
                "validation_required"
            } else {
                state
            }
            .into();
            self.set(View::new(&cache.state));
        }
        cache.generation = remote.generation;
        self.persist(c, &cache, key)?;
        if state == "active" {
            let due = self.view.read().unwrap_or_else(|e| e.into_inner()).refresh <= now();
            if action != "poll" || due {
                let reply = c
                    .request(
                        key,
                        json!({"intent":"renew","binding":cache.binding,"op":Uuid::new_v4()}),
                    )
                    .await?;
                cache.grant = Some(reply["token"].as_str().ok_or(RESPONSE)?.to_string());
                if !self.evaluate(c, &cache, key).status.can_write {
                    return Err(RESPONSE.into());
                }
                self.persist(c, &cache, key)?;
            }
        }
        Ok(self.status())
    }
}
pub(super) async fn monitor(app: AppHandle) {
    let mut next = Instant::now();
    let mut previous = String::new();
    let mut delay = 30u64;
    loop {
        let service = &app.state::<AppState>().licensing;
        let status = service.status();
        let pending = status.state == "pending_approval";
        if status.can_refresh && (Instant::now() >= next || (pending && previous != status.state)) {
            let result = service.sync(&app, "poll", None).await;
            let seconds = if result.is_err() {
                let wait = delay;
                delay = (delay * 2).min(900);
                wait
            } else {
                delay = 30;
                if service.status().state == "pending_approval" {
                    60
                } else {
                    840 + u64::from(Uuid::new_v4().as_bytes()[0]) % 61
                }
            };
            next = Instant::now() + Duration::from_secs(seconds);
        }
        let current = service.status();
        if current.state != previous {
            let _ = app.emit("nexora:license", ());
            previous = current.state;
        }
        tokio::time::sleep(Duration::from_secs(15)).await;
    }
}

#[tauri::command]
pub(super) fn license_status(state: State<'_, AppState>) -> Status {
    state.licensing.status()
}
#[tauri::command]
pub(super) async fn license_activate(
    app: AppHandle,
    state: State<'_, AppState>,
    code: String,
) -> CommandResult<Status> {
    state
        .licensing
        .sync(&app, "activate", Some(code))
        .await
        .map_err(CommandError::from)
}
#[tauri::command]
pub(super) async fn license_refresh(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<Status> {
    state
        .licensing
        .sync(&app, "refresh", None)
        .await
        .map_err(CommandError::from)
}
#[tauri::command]
pub(super) async fn license_deactivate(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<Status> {
    state
        .licensing
        .sync(&app, "release", None)
        .await
        .map_err(CommandError::from)
}
#[tauri::command]
pub(super) fn license_transfer_code() -> CommandResult<String> {
    Err(CommandError::from(
        "Solicita una invitación al administrador.".to_owned(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn active_view_stops_writes_on_expiry_and_clock_rollback() {
        let mut view = View::new("active");
        view.status.can_write = true;
        view.status.expires = Some(now() + 600);
        assert!(view.read().can_write);
        view.at = now() + 180;
        assert_eq!(view.read().state, "clock");
        assert!(!view.read().can_write);
        view.at = now();
        view.status.expires = Some(now());
        assert_eq!(view.read().state, "expired");
        assert!(!view.read().can_write);
    }
    #[test]
    fn retry_operations_are_scoped() {
        let id = stable_operation("register", "test");
        assert_eq!(id, stable_operation("register", "test"));
        assert_ne!(id, stable_operation("release", "test"));
        assert_ne!(id, stable_operation("register", "test2"));
    }
}

#[cfg(test)]
impl Default for Licensing {
    fn default() -> Self {
        Self {
            config: None,
            path: PathBuf::new(),
            view: RwLock::new(View::new("configuration")),
            serial: Default::default(),
        }
    }
}

#[cfg(test)]
#[path = "commercial_roundtrip.rs"]
mod roundtrip;

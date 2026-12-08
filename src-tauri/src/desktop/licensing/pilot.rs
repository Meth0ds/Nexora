use super::{device, Protection, Result, SeatUsage, Status, REQUIRED};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use reqwest::{Client, Response, StatusCode, Url};
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    error::Error,
    fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

pub(super) const DEVICE: &str = "NEXORA_LICENSE_DEVICE:No se pudo usar la clave de este equipo.";
pub(super) const STORAGE: &str =
    "NEXORA_LICENSE_STORAGE:No se pudo acceder al almacenamiento protegido de la licencia.";
const NETWORK: &str = "NEXORA_LICENSE_NETWORK:No se pudo contactar con el servicio de licencias. Vuelve a intentarlo.";
const SIGNATURE: &str = "NEXORA_LICENSE_RESPONSE:La respuesta de activación no se pudo verificar.";
const CODE: &str = "NEXORA_LICENSE_CODE:Comprueba el código de activación e inténtalo de nuevo.";
const APPROVAL: &str = "NEXORA_LICENSE_APPROVAL:La solicitud está pendiente de aprobación.";
const NO_SEATS: &str = "NEXORA_LICENSE_SEATS:La licencia tiene todas sus plazas ocupadas. Libera una o contacta con soporte.";
const EXPIRED: &str = "NEXORA_LICENSE_EXPIRED:La licencia ha caducado. Solicita una renovación y vuelve a comprobarla.";
const VALIDATION_REQUIRED: &str = "NEXORA_LICENSE_REQUIRED:El servicio no pudo validar el permiso. Actualiza la licencia para modificar el libro.";
const UNLINKED: &str =
    "NEXORA_LICENSE_UNLINKED:El equipo ya no figura en esta licencia. Para activarlo de nuevo, usa un código válido o solicita uno a soporte.";
const CLOCK: i64 = 300;
const DAY: i64 = 86_400;
const GRANT: i64 = 30 * DAY;
const REVOCATION_INTERVAL: Duration = Duration::from_secs(15);
const SEAT_RECHECK_INTERVAL: Duration = Duration::from_secs(60);
const REVOCATION_TIMEOUT: Duration = Duration::from_millis(1500);
const REVALIDATE_ON_RESTART: &str = "license-revalidation-pending";

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum GrantState {
    Active,
    Expired,
    Revoked,
    Transferred,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Grant {
    v: u8,
    product: String,
    license: Uuid,
    device: String,
    protection: Protection,
    state: GrantState,
    issued: i64,
    expires: i64,
    license_expires_at: Option<i64>,
    checked_at: i64,
    operation_id: Uuid,
    status_for: Option<String>,
    seat_usage: Option<SeatUsage>,
}

fn verify(keys: &HashMap<String, [u8; 32]>, token: &str) -> Result<Grant> {
    if token.len() > 4096 {
        return Err(SIGNATURE.into());
    }
    let signed = || SIGNATURE.to_string();
    let (message, signature) = token.rsplit_once('.').ok_or_else(signed)?;
    let (prefix, rest) = message.split_once('.').ok_or_else(signed)?;
    let (kid, payload) = rest.split_once('.').ok_or_else(signed)?;
    let key = keys
        .get(kid)
        .filter(|_| prefix == "NX1")
        .ok_or_else(signed)?;
    let signature = B64.decode(signature).map_err(|_| SIGNATURE)?;
    UnparsedPublicKey::new(&ED25519, key)
        .verify(message.as_bytes(), &signature)
        .map_err(|_| SIGNATURE)?;
    let decoded = B64.decode(payload).map_err(|_| SIGNATURE)?;
    let grant: Grant = serde_json::from_slice(&decoded).map_err(|_| SIGNATURE)?;
    let expected_expiry = grant.issued.checked_add(GRANT).map(|limit| {
        grant
            .license_expires_at
            .map_or(limit, |deadline| deadline.min(limit))
    });
    if !matches!(grant.v, 1..=3)
        || (grant.v == 1
            && (grant.license_expires_at.is_some() || grant.state == GrantState::Expired))
        || grant
            .license_expires_at
            .is_some_and(|deadline| !(1..=253_402_300_800).contains(&deadline))
        || (grant.state == GrantState::Expired
            && grant
                .license_expires_at
                .is_none_or(|deadline| deadline > grant.issued))
        || (grant.v < 3 && (grant.status_for.is_some() || grant.seat_usage.is_some()))
        || (grant.v == 3
            && (grant
                .status_for
                .as_ref()
                .is_none_or(|hash| !B64.decode(hash).is_ok_and(|bytes| bytes.len() == 32))
                || match grant.state {
                    GrantState::Active | GrantState::Expired => {
                        !grant.seat_usage.as_ref().is_some_and(valid_seats)
                    }
                    GrantState::Revoked => grant.seat_usage.is_some(),
                    GrantState::Transferred => true,
                }))
        || grant.product != "nexora"
        || !B64
            .decode(&grant.device)
            .is_ok_and(|bytes| bytes.len() == 32)
        || grant.issued <= 0
        || grant.checked_at < grant.issued
        || (grant.state == GrantState::Active
            && (expected_expiry != Some(grant.expires) || grant.checked_at >= grant.expires))
        || (grant.state != GrantState::Active && grant.expires != grant.issued)
    {
        return Err(SIGNATURE.into());
    }
    Ok(grant)
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Cache {
    token: Option<String>,
    watermark: i64,
    transfer: Option<Uuid>,
    transfer_code: Option<String>,
    activation: Option<PendingActivation>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    server_rejected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    seat_usage: Option<SeatUsage>,
}

impl Cache {
    fn check_startup(&mut self, grant: Option<&Grant>, directory: &Path, legacy: bool) -> bool {
        let needs_confirmation = legacy || revalidation_pending(directory);
        if needs_confirmation && grant.is_some_and(|grant| grant.state == GrantState::Active) {
            self.server_rejected = true;
        }
        needs_confirmation
    }
}

fn revalidation_pending(directory: &Path) -> bool {
    !matches!(
        fs::symlink_metadata(directory.join(REVALIDATE_ON_RESTART)),
        Err(error) if error.kind() == io::ErrorKind::NotFound
    )
}

fn mark_revalidation_pending(directory: &Path) {
    // The marker contains no authorization or credentials. Startup will ask
    // the service to confirm the saved permit before allowing edits.
    if !revalidation_pending(directory) && fs::create_dir_all(directory).is_ok() {
        let marker = directory.join(REVALIDATE_ON_RESTART);
        let _ = crate::security::replace(directory, &marker, b"revalidate\n");
    }
}

fn persist_cache(
    directory: &Path,
    restricts_existing_permit: bool,
    save_protected: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let marker = directory.join(REVALIDATE_ON_RESTART);
    if restricts_existing_permit {
        mark_revalidation_pending(directory);
    }
    save_protected()?;
    if fs::remove_file(marker).is_ok() {
        let _ = crate::security::sync_directory(directory);
    }
    Ok(())
}

#[derive(Clone, Serialize, Deserialize)]
struct PendingActivation {
    code: String,
    device: String,
    protection: Protection,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    waiting_for_seat: bool,
}

impl Drop for PendingActivation {
    fn drop(&mut self) {
        self.code.zeroize();
    }
}

#[cfg(target_os = "macos")]
fn system_elapsed() -> Option<Duration> {
    let mut time = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // Darwin's raw monotonic clock includes time spent asleep.
    if unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC_RAW, &mut time) } != 0 {
        return None;
    }
    Some(Duration::new(
        time.tv_sec.try_into().ok()?,
        time.tv_nsec.try_into().ok()?,
    ))
}

#[cfg(target_os = "windows")]
fn system_elapsed() -> Option<Duration> {
    use windows_sys::Win32::System::SystemInformation::GetTickCount64;
    // This counter includes sleep and hibernation and is unaffected by UTC adjustments.
    Some(Duration::from_millis(unsafe { GetTickCount64() }))
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn system_elapsed() -> Option<Duration> {
    None
}

struct ObservedTime {
    utc: i64,
    instant: Instant,
    system_elapsed: Option<Duration>,
}

impl ObservedTime {
    fn new(utc: i64) -> Self {
        Self {
            utc,
            instant: Instant::now(),
            system_elapsed: system_elapsed(),
        }
    }

    fn estimate(&self, process_elapsed: Duration, system_now: Option<Duration>) -> i64 {
        let system_elapsed = system_now
            .zip(self.system_elapsed)
            .and_then(|(now, start)| now.checked_sub(start))
            .unwrap_or_default();
        let seconds = process_elapsed.max(system_elapsed).as_secs();
        self.utc
            .saturating_add(i64::try_from(seconds).unwrap_or(i64::MAX))
    }
}

#[derive(Default)]
struct Current {
    cache: Cache,
    grant: Option<Grant>,
    device: Option<(String, Protection)>,
    requested_license: Option<Uuid>,
    observed: Option<ObservedTime>,
    clock_error: bool,
    storage_error: bool,
    dirty: bool,
}

impl Current {
    fn needs_storage_reload(&self) -> bool {
        self.storage_error && self.grant.is_none() && !self.dirty
    }

    fn time(&self, wall: i64) -> (i64, bool) {
        let monotonic = self.observed.as_ref().map_or(0, |observed| {
            observed.estimate(observed.instant.elapsed(), system_elapsed())
        });
        let floor = self.cache.watermark.max(monotonic);
        let clock_error = self.clock_error || wall.saturating_add(CLOCK) < floor;
        (
            if clock_error { floor } else { wall.max(floor) },
            clock_error,
        )
    }

    fn save_time_checkpoint(
        &mut self,
        wall: i64,
        interval: i64,
        persist: impl FnOnce(&Cache) -> Result<()>,
    ) -> Result<()> {
        let (time, _) = self.time(wall);
        let watermark = self
            .grant
            .as_ref()
            .filter(|grant| {
                grant.state == GrantState::Active
                    && self.cache.watermark < grant.expires
                    && (time >= grant.expires
                        || time.saturating_sub(self.cache.watermark) >= interval)
            })
            .map(|grant| time.min(grant.expires));
        if !self.dirty && watermark.is_none() {
            return Ok(());
        }
        let mut cache = self.cache.clone();
        if let Some(watermark) = watermark {
            cache.watermark = watermark;
            self.observed = Some(ObservedTime::new(time));
        }
        match persist(&cache) {
            Ok(()) => {
                self.cache = cache;
                self.dirty = false;
                self.storage_error = false;
                Ok(())
            }
            Err(error) => {
                self.dirty = true;
                self.storage_error |= watermark.is_some();
                Err(error)
            }
        }
    }

    fn forget_grant(&mut self, dirty: bool) {
        self.cache = Cache::default();
        self.grant = None;
        self.observed = None;
        self.clock_error = false;
        self.storage_error = false;
        self.dirty = dirty;
    }
}

pub(in crate::desktop) struct Licensing {
    endpoint: Option<Url>,
    keys: HashMap<String, [u8; 32]>,
    configuration_ok: bool,
    scope: String,
    directory: PathBuf,
    current: Mutex<Current>,
    operation: tokio::sync::Mutex<()>,
    client: Option<Client>,
}

impl Default for Licensing {
    fn default() -> Self {
        Self {
            endpoint: None,
            keys: HashMap::new(),
            configuration_ok: false,
            scope: String::new(),
            directory: PathBuf::new(),
            current: Mutex::default(),
            operation: tokio::sync::Mutex::new(()),
            client: None,
        }
    }
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}
fn thumbprint(device: &device::Identity) -> String {
    B64.encode(Sha256::digest(device.public))
}

fn code_license(code: &str) -> Result<Uuid> {
    if code.len() != 84 {
        return Err(CODE.into());
    }
    let (prefix, content) = code.split_once('.').ok_or(CODE)?;
    let (id, secret) = content.split_once('.').ok_or(CODE)?;
    let id_parsed = Uuid::parse_str(id).map_err(|_| CODE)?;
    if prefix != "NX1"
        || id_parsed.to_string() != id
        || !B64.decode(secret).is_ok_and(|bytes| bytes.len() == 32)
    {
        return Err(CODE.into());
    }
    Ok(id_parsed)
}

impl Licensing {
    pub fn new(scope: &str, directory: PathBuf) -> Self {
        if !super::supports_license_scope(scope) {
            return Self::default();
        }
        let endpoint = option_env!("NEXORA_LICENSE_URL")
            .and_then(|value| Url::parse(value).ok())
            .filter(|url| {
                url.scheme() == "https"
                    && url.host_str().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.path() == "/"
                    && url.query().is_none()
                    && url.fragment().is_none()
            });
        let keys: HashMap<_, _> = option_env!("NEXORA_LICENSE_PUBLIC_KEYS")
            .unwrap_or_default()
            .split(',')
            .filter_map(|row| {
                let (id, key) = row.split_once(':')?;
                if id.is_empty()
                    || id.len() > 32
                    || !id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
                {
                    return None;
                }
                Some((id.to_owned(), B64.decode(key).ok()?.try_into().ok()?))
            })
            .collect();
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(8))
            .build()
            .ok();
        let configuration_ok = endpoint.is_some() && !keys.is_empty() && client.is_some();
        let value = Self {
            endpoint,
            keys,
            configuration_ok,
            scope: scope.to_owned(),
            directory,
            client,
            ..Self::default()
        };
        if value.configuration_ok {
            let loaded = Self::load(&value.scope, &value.directory, &value.keys);
            let mut current = value.current.lock().unwrap();
            match loaded {
                Ok(loaded) => *current = loaded,
                Err(_) => current.storage_error = true,
            }
        }
        value
    }

    fn load(scope: &str, directory: &Path, keys: &HashMap<String, [u8; 32]>) -> Result<Current> {
        let Some(stored) = device::read(scope, directory)? else {
            return Ok(Current::default());
        };
        let mut cache: Cache = serde_json::from_slice(&stored.bytes).map_err(|_| STORAGE)?;
        let grant = cache
            .token
            .as_deref()
            .map(|token| verify(keys, token))
            .transpose()?;
        let activation = cache.activation.as_ref();
        let protection = grant
            .as_ref()
            .map(|grant| grant.protection)
            .or_else(|| activation.map(|activation| activation.protection));
        let key = protection
            .map(|protection| device::Identity::load(scope, Some(protection), false))
            .transpose()?
            .flatten();
        let device = key.as_ref().map(|key| (thumbprint(key), key.protection));
        if grant
            .as_ref()
            .is_some_and(|grant| device.as_ref().is_none_or(|(id, _)| id != &grant.device))
        {
            return Ok(Current::default());
        }
        if activation.is_some_and(|activation| {
            device
                .as_ref()
                .is_none_or(|(id, _)| id != &activation.device)
        }) {
            return Ok(Current::default());
        }
        let requested_license = activation
            .map(|activation| code_license(&activation.code))
            .transpose()?;
        let observed = grant.as_ref().map(|grant| {
            let floor = cache.watermark.max(grant.checked_at);
            ObservedTime::new(floor.max(now().min(grant.expires)))
        });
        let needs_confirmation = cache.check_startup(grant.as_ref(), directory, stored.legacy);
        Ok(Current {
            cache,
            grant,
            device,
            requested_license,
            observed,
            dirty: needs_confirmation,
            ..Current::default()
        })
    }

    fn persist(&self, cache: &Cache) -> Result<()> {
        self.persist_license(cache, false)
    }

    fn persist_license(&self, cache: &Cache, restricts_existing_permit: bool) -> Result<()> {
        let bytes = Zeroizing::new(serde_json::to_vec(cache).map_err(|_| STORAGE)?);
        persist_cache(&self.directory, restricts_existing_permit, || {
            device::save(&self.scope, &self.directory, &bytes)
        })
    }

    pub fn status(&self) -> Status {
        let current = self.current.lock().unwrap();
        let (timestamp, clock_error) = current.time(now());
        let grant = current.grant.as_ref();
        let state = match grant {
            _ if !self.configuration_ok => "configuration",
            _ if current.cache.transfer.is_some() => "transfer_pending",
            _ if current
                .cache
                .activation
                .as_ref()
                .is_some_and(|pending| pending.waiting_for_seat) =>
            {
                "pending_seat"
            }
            _ if current.cache.activation.is_some() => "pending_approval",
            Some(grant) if grant.state == GrantState::Revoked => "revoked",
            Some(grant) if grant.state == GrantState::Expired => "license_expired",
            Some(grant) if grant.state == GrantState::Transferred => "transferred",
            _ if current.storage_error => "storage_error",
            _ if current.cache.server_rejected => "validation_required",
            Some(_) if clock_error => "clock",
            Some(grant)
                if grant
                    .license_expires_at
                    .is_some_and(|deadline| timestamp >= deadline) =>
            {
                "license_expired"
            }
            Some(grant) if timestamp >= grant.expires => "expired",
            Some(grant) if grant.expires - timestamp <= 7 * DAY => "renew_soon",
            Some(_) => "active",
            None => "inactive",
        };
        Status {
            required: true,
            state,
            can_write: matches!(state, "active" | "renew_soon"),
            device: current.device.as_ref().map(|(id, _)| id.clone()),
            license_id: current
                .requested_license
                .or_else(|| grant.map(|grant| grant.license))
                .map(|id| id.to_string()),
            protection: current.device.as_ref().map(|(_, kind)| *kind),
            expires: grant
                .filter(|grant| grant.state == GrantState::Active)
                .map(|grant| grant.expires),
            license_expires_at: grant.and_then(|grant| grant.license_expires_at),
            seat_usage: current.cache.seat_usage,
            can_refresh: self.configuration_ok
                && (current.needs_storage_reload()
                    || current.cache.activation.is_some()
                    || grant.is_some_and(|grant| {
                        matches!(grant.state, GrantState::Active | GrantState::Expired)
                    })),
            transfer_available: state == "transferred"
                && grant.is_some_and(|grant| {
                    timestamp < grant.issued.saturating_add(GRANT)
                        && current.cache.transfer_code.is_some()
                }),
        }
    }

    pub fn require_edit(&self) -> Result<()> {
        let status = self.status();
        match status.state {
            _ if status.can_write => Ok(()),
            "storage_error" => Err(STORAGE.into()),
            "validation_required" => Err(VALIDATION_REQUIRED.into()),
            "license_expired" => Err(EXPIRED.into()),
            _ => Err(REQUIRED.into()),
        }
    }

    pub async fn admit_edit(&self, app: &AppHandle) -> Result<()> {
        self.require_edit()?;
        let _operation = self.operation.lock().await;
        self.require_edit()?;
        self.check_online_status(app).await;
        self.require_edit()?;
        // Make the newest whole-second floor durable before allowing an accounting write.
        self.checkpoint(1)?;
        self.require_edit()
    }

    async fn check_online_status(&self, app: &AppHandle) {
        let Some(endpoint) = &self.endpoint else {
            return;
        };
        let (token, prior) = {
            let current = self.current.lock().unwrap();
            let (time, _) = current.time(now());
            let Some(grant) = &current.grant else { return };
            if grant.state != GrantState::Active
                || time >= grant.expires
                || current.cache.transfer.is_some()
            {
                return;
            }
            let Some(token) = &current.cache.token else {
                return;
            };
            (token.clone(), grant.clone())
        };
        let operation_id = Uuid::new_v4();
        let timestamp = now();
        let token_hash = B64.encode(Sha256::digest(&token));
        let message = format!("NX-LICENSE-STATUS-V4\n{token_hash}\n{operation_id}\n{timestamp}");
        let scope = self.scope.clone();
        let protection = prior.protection;
        let expected = prior.device.clone();
        let signed = tokio::task::spawn_blocking(move || {
            let identity = device::Identity::open_for_status(&scope, protection)?;
            if thumbprint(&identity) != expected {
                return Err(DEVICE.into());
            }
            Ok::<_, String>((identity.public, identity.sign(message.as_bytes())?))
        })
        .await;
        let Ok(Ok((public, proof))) = signed else {
            self.suspend_unverified(app);
            return;
        };
        let body = serde_json::json!({
            "permit": token, "operationId": operation_id, "timestamp": timestamp,
            "publicKey": B64.encode(public), "proof": B64.encode(proof),
        });
        let reply = match self.post_status(endpoint, &body).await {
            Ok(reply) => reply,
            Err(error) if error == NETWORK => return,
            Err(_) => {
                self.suspend_unverified(app);
                return;
            }
        };
        let Ok(grant) = verify(&self.keys, &reply.permit) else {
            self.suspend_unverified(app);
            return;
        };
        if !matches_status_update(&prior, &grant, operation_id, &token_hash, timestamp) {
            self.suspend_unverified(app);
            return;
        }
        if grant.state == GrantState::Active && grant.license_expires_at == prior.license_expires_at
        {
            if self.confirm_current_grant(&grant) {
                let _ = app.emit("nexora:license", ());
            }
        } else {
            let seats = grant.seat_usage;
            let _ = self.save_grant(grant, reply.permit, None, seats);
            let _ = app.emit("nexora:license", ());
        }
    }

    fn confirm_current_grant(&self, grant: &Grant) -> bool {
        let mut current = self.current.lock().unwrap();
        let seats_changed = current.cache.seat_usage != grant.seat_usage;
        let verification_required = current.cache.server_rejected || current.storage_error;
        let clock_error = now().abs_diff(grant.checked_at) > CLOCK as u64;
        let clock_changed = current.clock_error != clock_error;
        current.clock_error = clock_error;
        if grant.checked_at > current.time(0).0 {
            current.observed = Some(ObservedTime::new(grant.checked_at));
        }
        if seats_changed || verification_required {
            current.cache.seat_usage = grant.seat_usage;
            current.cache.server_rejected = false;
            current.dirty = self.persist(&current.cache).is_err();
            current.storage_error = verification_required && current.dirty;
        }
        seats_changed || verification_required || clock_changed
    }

    fn suspend_unverified(&self, app: &AppHandle) {
        let mut current = self.current.lock().unwrap();
        if current.cache.server_rejected {
            return;
        }
        current.cache.server_rejected = true;
        current.dirty = self.persist_license(&current.cache, true).is_err();
        drop(current);
        let _ = app.emit("nexora:license", ());
    }

    pub fn transfer_code(&self) -> Option<String> {
        if !self.status().transfer_available {
            return None;
        }
        self.current.lock().unwrap().cache.transfer_code.clone()
    }

    pub async fn run(
        &self,
        app: &AppHandle,
        operation: &str,
        code: Option<Zeroizing<String>>,
    ) -> Result<()> {
        let _operation = self
            .operation
            .try_lock()
            .map_err(|_| "NEXORA_LICENSE_BUSY:Espera a que termine la comprobación en curso.")?;
        let retry_storage = operation == "refresh"
            && self.configuration_ok
            && self.current.lock().unwrap().needs_storage_reload();
        if retry_storage {
            let scope = self.scope.clone();
            let directory = self.directory.clone();
            let keys = self.keys.clone();
            let loaded = tokio::task::spawn_blocking(move || Self::load(&scope, &directory, &keys))
                .await
                .map_err(|_| STORAGE)??;
            *self.current.lock().unwrap() = loaded;
            self.check_online_status(app).await;
            let _ = app.emit("nexora:license", ());
            return Ok(());
        }
        let resumed = if operation == "refresh" {
            self.current.lock().unwrap().cache.activation.clone()
        } else {
            None
        };
        let operation = if resumed.is_some() {
            "activate"
        } else {
            operation
        };
        let code = code
            .as_deref()
            .map(String::as_str)
            .or_else(|| resumed.as_ref().map(|pending| pending.code.as_str()));
        let result = match self.exchange(operation, code).await {
            Err(error)
                if operation == "activate" && self.record_activation_result(code, &error) =>
            {
                Ok(())
            }
            result => result,
        };
        if operation != "activate" && result.as_ref().err().is_some_and(|error| error == UNLINKED) {
            let mut current = self.current.lock().unwrap();
            let dirty = self.persist_license(&Cache::default(), true).is_err();
            current.forget_grant(dirty);
        } else if operation == "refresh"
            && result
                .as_ref()
                .err()
                .is_some_and(|error| error == VALIDATION_REQUIRED || error == SIGNATURE)
        {
            self.suspend_unverified(app);
        }
        let _ = app.emit("nexora:license", ());
        result
    }

    fn record_activation_result(&self, code: Option<&str>, error: &str) -> bool {
        let mut current = self.current.lock().unwrap();
        let Some(pending) = current
            .cache
            .activation
            .as_mut()
            .filter(|pending| Some(pending.code.as_str()) == code)
        else {
            return false;
        };
        match error {
            NO_SEATS | APPROVAL => {
                let waiting_for_seat = error == NO_SEATS;
                if pending.waiting_for_seat != waiting_for_seat {
                    pending.waiting_for_seat = waiting_for_seat;
                    current.dirty = self.persist(&current.cache).is_err();
                }
                true
            }
            CODE | EXPIRED => {
                current.cache.activation = None;
                current.requested_license = None;
                current.dirty = self.persist(&current.cache).is_err();
                false
            }
            _ => false,
        }
    }

    async fn exchange(&self, operation: &str, code: Option<&str>) -> Result<()> {
        let endpoint = self
            .endpoint
            .as_ref()
            .filter(|_| self.configuration_ok)
            .ok_or(super::DISABLED)?;
        let (license, required, pending, old_grant) = {
            let current = self.current.lock().unwrap();
            let grant = current.grant.as_ref();
            if operation == "activate" && current.cache.transfer.is_some() {
                return Err("NEXORA_LICENSE_BUSY:Termina primero el traslado pendiente.".into());
            }
            if operation == "activate"
                && grant.is_some_and(|grant| grant.state == GrantState::Active)
                && code_license(code.ok_or(CODE)?)? != grant.unwrap().license
            {
                return Err("NEXORA_LICENSE_BUSY:Desactiva primero la licencia existente.".into());
            }
            let license = if operation == "activate" {
                code_license(code.ok_or(CODE)?)?
            } else {
                grant
                    .filter(|grant| matches!(grant.state, GrantState::Active | GrantState::Expired))
                    .ok_or(REQUIRED)?
                    .license
            };
            (
                license,
                grant.map(|grant| grant.protection).or_else(|| {
                    current
                        .cache
                        .activation
                        .as_ref()
                        .map(|pending| pending.protection)
                }),
                current.cache.transfer,
                grant.cloned(),
            )
        };
        let actual_operation = if pending.is_some() {
            "deactivate"
        } else {
            operation
        };
        let operation_id = pending.unwrap_or_else(Uuid::new_v4);
        let scope = self.scope.clone();
        let create = actual_operation == "activate" && required.is_none();
        let identity =
            tokio::task::spawn_blocking(move || device::Identity::load(&scope, required, create))
                .await
                .map_err(|_| DEVICE)??
                .ok_or(DEVICE)?;
        let id = thumbprint(&identity);
        if old_grant.as_ref().is_some_and(|grant| grant.device != id) {
            return Err(DEVICE.into());
        }
        {
            let mut current = self.current.lock().unwrap();
            current.device = Some((id.clone(), identity.protection));
            current.requested_license = Some(license);
            if let Some(code) = code {
                let mut cache = current.cache.clone();
                if old_grant
                    .as_ref()
                    .is_none_or(|grant| grant.state != GrantState::Active)
                    && cache
                        .activation
                        .as_ref()
                        .is_none_or(|pending| pending.code != code)
                {
                    cache.activation = Some(PendingActivation {
                        code: code.to_owned(),
                        device: id.clone(),
                        protection: identity.protection,
                        waiting_for_seat: false,
                    });
                    self.persist(&cache)?;
                    current.cache = cache;
                }
            }
        }
        let mut base = serde_json::json!({
            "operation": actual_operation, "license": license,
            "publicKey": B64.encode(identity.public), "operationId": operation_id,
        });
        if let Some(code) = code {
            base["code"] = code.into();
        }
        let Challenge { challenge } = self.post(endpoint, "/v2/challenge", &base).await?;
        if !B64.decode(&challenge).is_ok_and(|bytes| bytes.len() == 32) {
            return Err(SIGNATURE.into());
        }
        let protection = identity.protection;
        let kind = match protection {
            Protection::Hardware => "hardware",
            Protection::Software => "software",
        };
        let code_hash = code.map_or_else(String::new, |code| B64.encode(Sha256::digest(code)));
        let proof = format!("NX-LICENSE-PROOF-V1\n{actual_operation}\n{license}\n{id}\n{challenge}\n{operation_id}\n{kind}\n{code_hash}");
        let signature = tokio::task::spawn_blocking(move || identity.sign(proof.as_bytes()))
            .await
            .map_err(|_| DEVICE)??;
        if actual_operation == "deactivate" && pending.is_none() {
            let mut current = self.current.lock().unwrap();
            let mut cache = current.cache.clone();
            cache.transfer = Some(operation_id);
            self.persist(&cache)?;
            current.cache = cache;
        }
        let mut signed = base;
        signed["challenge"] = challenge.into();
        signed["signature"] = B64.encode(signature).into();
        signed["protection"] = serde_json::to_value(protection).map_err(|_| SIGNATURE)?;
        let Reply {
            permit,
            transfer_code,
            seat_usage,
        } = self.post(endpoint, "/v2/prove", &signed).await?;
        let grant = verify(&self.keys, &permit)?;
        if grant.v != 2
            || grant.operation_id != operation_id
            || grant.license != license
            || grant.device != id
            || grant.protection != protection
            || (grant.state == GrantState::Transferred
                && (actual_operation != "deactivate"
                    || code_license(transfer_code.as_deref().ok_or(SIGNATURE)?).ok()
                        != Some(license)))
            || (actual_operation == "deactivate" && grant.state == GrantState::Active)
            || (actual_operation == "activate" && grant.state != GrantState::Active)
        {
            return Err(SIGNATURE.into());
        }
        self.save_grant(grant, permit, transfer_code, parse_seat_usage(seat_usage))
    }

    fn save_grant(
        &self,
        grant: Grant,
        permit: String,
        transfer_code: Option<String>,
        usage: Option<SeatUsage>,
    ) -> Result<()> {
        let mut current = self.current.lock().unwrap();
        let seat_usage = if matches!(grant.state, GrantState::Active | GrantState::Expired) {
            usage.or_else(|| {
                current
                    .grant
                    .as_ref()
                    .filter(|prior| prior.license == grant.license)
                    .and(current.cache.seat_usage)
            })
        } else {
            None
        };
        let cache = Cache {
            token: Some(permit),
            watermark: grant.checked_at,
            transfer: None,
            transfer_code: transfer_code.filter(|_| grant.state == GrantState::Transferred),
            activation: None,
            server_rejected: false,
            seat_usage,
        };
        let persisted = self.persist_license(&cache, grant.state != GrantState::Active);
        let storage_error = persisted.is_err() && grant.state == GrantState::Active;
        current.clock_error = now().abs_diff(grant.checked_at) > CLOCK as u64;
        current.observed = Some(ObservedTime::new(grant.checked_at));
        current.grant = Some(grant);
        current.cache = cache;
        current.storage_error = storage_error;
        current.dirty = persisted.is_err();
        persisted
    }

    async fn post<T: serde::de::DeserializeOwned>(
        &self,
        endpoint: &Url,
        path: &str,
        input: &serde_json::Value,
    ) -> Result<T> {
        let response = self
            .client
            .as_ref()
            .ok_or(NETWORK)?
            .post(endpoint.join(path).map_err(|_| NETWORK)?)
            .json(input)
            .send()
            .await
            .map_err(transport_error)?;
        let status = response.status();
        if status.is_server_error() {
            return Err(NETWORK.into());
        }
        let data = response_body(response).await?;
        if !status.is_success() {
            let problem = serde_json::from_slice::<Problem>(&data).ok();
            return Err(service_error(status, problem.as_ref()).into());
        }
        serde_json::from_slice(&data).map_err(|_| SIGNATURE.into())
    }

    async fn post_status(&self, endpoint: &Url, input: &serde_json::Value) -> Result<StatusReply> {
        let response = self
            .client
            .as_ref()
            .ok_or(SIGNATURE)?
            .post(endpoint.join("/v4/status").map_err(|_| SIGNATURE)?)
            .json(input)
            .timeout(REVOCATION_TIMEOUT)
            .send()
            .await
            .map_err(transport_error)?;
        status_http_result(response.status())?;
        let data = response_body(response).await?;
        serde_json::from_slice(&data).map_err(|_| SIGNATURE.into())
    }

    fn checkpoint(&self, interval: i64) -> Result<()> {
        let mut current = self.current.lock().unwrap();
        let result = current.save_time_checkpoint(now(), interval, |cache| self.persist(cache));
        if result.is_err() && current.storage_error {
            mark_revalidation_pending(&self.directory);
        }
        result
    }

    pub fn checkpoint_on_exit(&self) {
        // Cache updates share the state lock, even while a request holds the
        // operation lock. There is no need to wait for the service on exit.
        let _ = self.checkpoint(1);
    }
}

#[derive(Deserialize)]
struct Challenge {
    challenge: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reply {
    permit: String,
    transfer_code: Option<String>,
    seat_usage: Option<serde_json::Value>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StatusReply {
    permit: String,
}

fn invalid_transport(error: &(dyn Error + 'static)) -> bool {
    let mut cause = Some(error);
    while let Some(error) = cause {
        if error.is::<rustls::Error>() {
            return true;
        }
        if let Some(io) = error.downcast_ref::<io::Error>() {
            if io.kind() == io::ErrorKind::InvalidData {
                return true;
            }
            // io::Error may forward source() past its custom payload.
            if let Some(inner) = io.get_ref() {
                cause = Some(inner);
                continue;
            }
        }
        cause = error.source();
    }
    false
}

fn transport_error(error: reqwest::Error) -> &'static str {
    if invalid_transport(&error) {
        SIGNATURE
    } else if error.is_connect() || error.is_timeout() {
        NETWORK
    } else {
        SIGNATURE
    }
}

async fn response_body(mut response: Response) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(transport_error)? {
        if data.len() + chunk.len() > 8192 {
            return Err(SIGNATURE.into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

fn status_http_result(status: StatusCode) -> Result<()> {
    if status == StatusCode::OK {
        Ok(())
    } else if status.is_server_error() {
        Err(NETWORK.into())
    } else {
        Err(VALIDATION_REQUIRED.into())
    }
}

fn valid_seats(usage: &SeatUsage) -> bool {
    (1..=100).contains(&usage.total) && (1..=usage.total).contains(&usage.occupied)
}

fn parse_seat_usage(value: Option<serde_json::Value>) -> Option<SeatUsage> {
    let usage: SeatUsage = serde_json::from_value(value?).ok()?;
    valid_seats(&usage).then_some(usage)
}

fn matches_status_update(
    prior: &Grant,
    grant: &Grant,
    operation_id: Uuid,
    token_hash: &str,
    timestamp: i64,
) -> bool {
    grant.v == 3
        && grant.status_for.as_deref() == Some(token_hash)
        && grant.operation_id == operation_id
        && grant.license == prior.license
        && grant.device == prior.device
        && grant.protection == prior.protection
        && grant.checked_at >= prior.checked_at
        && grant.checked_at.abs_diff(timestamp) <= CLOCK as u64
        && match grant.state {
            GrantState::Revoked | GrantState::Expired => true,
            GrantState::Active => grant.issued == prior.issued,
            GrantState::Transferred => false,
        }
}
#[derive(Deserialize)]
struct Problem {
    code: String,
}

fn service_error(status: reqwest::StatusCode, problem: Option<&Problem>) -> &'static str {
    if status.is_server_error() {
        return NETWORK;
    }
    match (status.as_u16(), problem.map(|value| value.code.as_str())) {
        (403, Some("UNKNOWN_DEVICE")) => UNLINKED,
        (403, Some("INVALID_CODE")) => CODE,
        (403, Some("LICENSE_EXPIRED")) => EXPIRED,
        (403, Some("INVALID_PERMIT" | "EXPIRED_PERMIT" | "INVALID_PROOF" | "STATUS_CLOCK" | "UPDATE_REQUIRED")) => VALIDATION_REQUIRED,
        (409, Some("PERMIT_WINDOW_CLOSED")) => VALIDATION_REQUIRED,
        (403, Some("APPROVAL_REQUIRED")) => APPROVAL,
        (409, Some("NO_SEATS")) => NO_SEATS,
        (409, Some("REACTIVATION_PENDING")) => "NEXORA_LICENSE_BUSY:La vinculación anterior acaba de finalizar. Vuelve a intentarlo en unos segundos.",
        (409, Some("CHALLENGE_EXPIRED")) => "NEXORA_LICENSE_BUSY:La comprobación ha caducado. Vuelve a intentarlo.",
        (429, Some("RATE_LIMITED")) => "NEXORA_LICENSE_BUSY:Demasiadas comprobaciones. Espera dos minutos e inténtalo de nuevo.",
        _ => SIGNATURE,
    }
}

pub(in crate::desktop) async fn monitor(app: AppHandle) {
    let mut next = Instant::now();
    let mut next_seat_check = Instant::now();
    let mut displayed = None;
    let mut needs_verification = false;
    loop {
        let state = app.state::<crate::desktop::AppState>();
        let licensing = &state.licensing;
        let _ = licensing.checkpoint(CLOCK);
        let status = licensing.status();
        if displayed.as_ref() != Some(&status) {
            displayed = Some(status.clone());
            let _ = app.emit("nexora:license", ());
        }
        {
            let _operation = licensing.operation.lock().await;
            licensing.check_online_status(&app).await;
        }
        let status = licensing.status();
        let rejected = status.state == "validation_required";
        if rejected && !needs_verification {
            next = Instant::now();
        }
        needs_verification = rejected;
        if status.state == "pending_approval" {
            let _ = licensing.run(&app, "refresh", None).await;
        } else if status.state == "pending_seat" {
            if Instant::now() >= next_seat_check {
                let _ = licensing.run(&app, "refresh", None).await;
                next_seat_check = Instant::now() + SEAT_RECHECK_INTERVAL;
            }
        } else if status.can_refresh
            && (status.state != "storage_error" || status.license_id.is_some())
            && Instant::now() >= next
        {
            let result = licensing.run(&app, "refresh", None).await;
            next = Instant::now()
                + if result.is_ok() {
                    Duration::from_secs(6 * 3600)
                } else {
                    Duration::from_secs(15 * 60)
                };
        }
        tokio::time::sleep(REVOCATION_INTERVAL).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    fn test_token(fields: serde_json::Value) -> (HashMap<String, [u8; 32]>, String) {
        let signer = Ed25519KeyPair::from_seed_unchecked(&[7; 32]).unwrap();
        let key = signer.public_key().as_ref().try_into().unwrap();
        let payload = B64.encode(serde_json::to_vec(&fields).unwrap());
        let signed = format!("NX1.pilot.{payload}");
        let signature = B64.encode(signer.sign(signed.as_bytes()).as_ref());
        (
            HashMap::from([("pilot".into(), key)]),
            format!("{signed}.{signature}"),
        )
    }

    fn claims(timestamp: i64) -> serde_json::Value {
        serde_json::json!({
            "v": 1, "product": "nexora", "license": Uuid::new_v4(),
            "device": B64.encode([8; 32]), "protection": "hardware", "state": "active",
            "issued": timestamp, "expires": timestamp + GRANT, "checkedAt": timestamp,
            "operationId": Uuid::new_v4(),
        })
    }

    #[test]
    fn only_a_trusted_signature_can_supply_well_formed_claims() {
        let timestamp = now();
        let mut valid = claims(timestamp);
        let (keys, good) = test_token(valid.clone());
        assert_eq!(verify(&keys, &good).unwrap().expires, timestamp + GRANT);
        assert!(verify(&HashMap::new(), &good).is_err());
        let wrong_id = good.replacen("NX1.pilot.", "NX1.other.", 1);
        assert!(verify(&keys, &wrong_id).is_err());
        let (signed, sig) = good.rsplit_once('.').unwrap();
        let mut bytes = B64.decode(sig).unwrap();
        bytes[0] ^= 1;
        assert!(verify(&keys, &format!("{signed}.{}", B64.encode(bytes))).is_err());
        valid["expires"] = (timestamp + GRANT + 1).into();
        assert!(verify(&keys, &test_token(valid).1).is_err());
        let mut foreign = claims(timestamp);
        foreign["product"] = "another-app".into();
        assert!(verify(&keys, &test_token(foreign).1).is_err());
    }

    #[test]
    fn an_unavailable_keychain_offers_retry_while_edits_are_denied() {
        let licensing = Licensing {
            configuration_ok: true,
            ..Licensing::default()
        };
        let mut current = licensing.current.lock().unwrap();
        current.storage_error = true;
        drop(current);
        let status = licensing.status();
        assert_eq!(status.state, "storage_error");
        assert!(status.can_refresh);
        assert_eq!(licensing.require_edit().unwrap_err(), STORAGE);
    }

    #[test]
    fn authorization_expires_and_a_clock_rollback_never_extends_it() {
        let timestamp = now();
        let (keys, good) = test_token(claims(timestamp - GRANT - 1));
        let licensing = Licensing {
            configuration_ok: true,
            ..Licensing::default()
        };
        {
            let mut current = licensing.current.lock().unwrap();
            current.grant = Some(verify(&keys, &good).unwrap());
            current.cache.watermark = timestamp - 1;
        }
        assert_eq!(licensing.status().state, "expired");
        assert!(licensing.require_edit().is_err());
        {
            let mut current = licensing.current.lock().unwrap();
            current.grant = Some(verify(&keys, &test_token(claims(timestamp)).1).unwrap());
            current.cache.watermark = timestamp + CLOCK + 30;
        }
        assert_eq!(licensing.status().state, "clock");
        assert!(licensing.require_edit().is_err());
        licensing.current.lock().unwrap().cache.watermark = timestamp;
        assert!(licensing.require_edit().is_ok());
        licensing.current.lock().unwrap().cache.transfer = Some(Uuid::new_v4());
        assert_eq!(licensing.status().state, "transfer_pending");
        assert!(licensing.require_edit().is_err());
    }

    #[test]
    fn observed_time_includes_sleep_and_ignores_invalid_elapsed_samples() {
        let timestamp = now();
        let observed = ObservedTime {
            utc: timestamp,
            instant: Instant::now(),
            system_elapsed: Some(Duration::from_secs(12_000)),
        };
        let awake = Duration::from_secs(5);
        assert_eq!(
            observed.estimate(awake, Some(Duration::from_secs(15_600))),
            timestamp + 3600,
        );
        assert_eq!(observed.estimate(awake, None), timestamp + 5);
        assert_eq!(
            observed.estimate(awake, Some(Duration::from_secs(11_999))),
            timestamp + 5,
        );
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        assert!(system_elapsed().is_some());
    }

    #[test]
    fn editing_records_the_time_floor_before_allowing_progress_and_retries_storage_errors() {
        let timestamp = now();
        let earlier = timestamp - CLOCK * 2;
        let (keys, permit) = test_token(claims(earlier));
        let grant = verify(&keys, &permit).unwrap();
        let mut current = Current {
            cache: Cache {
                watermark: earlier,
                token: Some(permit),
                ..Cache::default()
            },
            grant: Some(grant.clone()),
            ..Current::default()
        };
        let result = current.save_time_checkpoint(timestamp, 1, |cache| {
            assert_eq!(cache.watermark, timestamp);
            Err(STORAGE.into())
        });
        assert_eq!(result.unwrap_err(), STORAGE);
        assert_eq!(current.cache.watermark, earlier);
        assert!(current.dirty && current.storage_error);

        let mut serialized = Vec::new();
        current
            .save_time_checkpoint(timestamp, 1, |cache| {
                serialized = serde_json::to_vec(cache).unwrap();
                Ok(())
            })
            .unwrap();
        assert!(!current.dirty && !current.storage_error);
        let mut reopened = Current {
            cache: serde_json::from_slice(&serialized).unwrap(),
            grant: Some(grant.clone()),
            ..Current::default()
        };
        let recorded = reopened.cache.watermark;
        assert!(recorded >= timestamp);
        reopened
            .save_time_checkpoint(recorded, 1, |_| panic!("The timestamp is already durable"))
            .unwrap();
        assert!(reopened.time(earlier).1);
        assert_eq!(reopened.time(recorded), (recorded, false));

        reopened.observed = Some(ObservedTime::new(grant.expires));
        reopened
            .save_time_checkpoint(earlier, CLOCK, |cache| {
                assert_eq!(cache.watermark, grant.expires);
                Ok(())
            })
            .unwrap();
        assert_eq!(reopened.cache.watermark, grant.expires);
    }

    #[test]
    fn exit_records_the_time_advanced_since_the_last_periodic_checkpoint() {
        let previous = now();
        let (keys, permit) = test_token(claims(previous));
        let grant = verify(&keys, &permit).unwrap();
        let mut current = Current {
            cache: Cache {
                watermark: previous,
                token: Some(permit.clone()),
                ..Cache::default()
            },
            grant: Some(grant),
            ..Current::default()
        };
        let closing = previous + CLOCK / 2;
        current
            .save_time_checkpoint(closing, CLOCK, |_| panic!("Periodic write is not due"))
            .unwrap();

        let mut protected = Vec::new();
        current
            .save_time_checkpoint(closing, 1, |cache| {
                protected = serde_json::to_vec(cache).unwrap();
                Ok(())
            })
            .unwrap();
        let reopened: Cache = serde_json::from_slice(&protected).unwrap();
        assert_eq!(reopened.watermark, closing);
        assert_eq!(reopened.token.as_deref(), Some(permit.as_str()));
    }

    #[test]
    fn a_signed_revocation_denies_writes_even_with_a_future_local_watermark() {
        let timestamp = now();
        let mut fields = claims(timestamp);
        fields["expires"] = timestamp.into();
        fields["state"] = "revoked".into();
        let (keys, permit) = test_token(fields);
        let licensing = Licensing {
            configuration_ok: true,
            ..Licensing::default()
        };
        let mut current = licensing.current.lock().unwrap();
        current.grant = Some(verify(&keys, &permit).unwrap());
        current.cache.watermark = timestamp + 3600;
        drop(current);
        assert_eq!(licensing.status().state, "revoked");
        assert!(licensing.require_edit().is_err());
    }

    #[test]
    fn a_revocation_must_match_the_equipment_and_the_current_check() {
        let timestamp = now();
        let claims = claims(timestamp);
        let (keys, permit) = test_token(claims.clone());
        let prior = verify(&keys, &permit).unwrap();
        let token_hash = B64.encode(Sha256::digest(&permit));
        let operation = Uuid::new_v4();
        let mut reply = claims;
        reply["v"] = 3.into();
        reply["expires"] = timestamp.into();
        reply["state"] = "revoked".into();
        reply["statusFor"] = token_hash.clone().into();
        reply["operationId"] = operation.to_string().into();
        let revoked = verify(&keys, &test_token(reply.clone()).1).unwrap();
        assert!(matches_status_update(
            &prior,
            &revoked,
            operation,
            &token_hash,
            timestamp
        ));
        assert!(!matches_status_update(
            &prior,
            &revoked,
            Uuid::new_v4(),
            &token_hash,
            timestamp
        ));
        reply["device"] = B64.encode([9; 32]).into();
        let other = verify(&keys, &test_token(reply).1).unwrap();
        assert!(!matches_status_update(
            &prior,
            &other,
            operation,
            &token_hash,
            timestamp
        ));
    }

    #[test]
    fn a_dated_permit_can_never_authorize_past_the_signed_license_deadline() {
        let timestamp = now() - 120;
        let deadline = timestamp + 60;
        let mut dated = claims(timestamp);
        dated["v"] = 2.into();
        dated["licenseExpiresAt"] = deadline.into();
        dated["expires"] = deadline.into();
        let (keys, permit) = test_token(dated.clone());
        let token_hash = B64.encode(Sha256::digest(&permit));
        let grant = verify(&keys, &permit).unwrap();
        assert_eq!(grant.license_expires_at, Some(deadline));

        let licensing = Licensing {
            configuration_ok: true,
            ..Licensing::default()
        };
        licensing.current.lock().unwrap().grant = Some(grant.clone());
        let status = licensing.status();
        assert!(!status.can_write);
        assert!(status.can_refresh);
        assert_eq!(status.state, "license_expired");
        assert_eq!(status.license_expires_at, Some(deadline));

        dated["expires"] = (deadline + 1).into();
        assert!(verify(&keys, &test_token(dated.clone()).1).is_err());
        dated["expires"] = deadline.into();
        dated["v"] = 1.into();
        assert!(verify(&keys, &test_token(dated).1).is_err());

        let operation = Uuid::new_v4();
        let mut ended = claims(timestamp + 90);
        ended["license"] = grant.license.to_string().into();
        ended["v"] = 3.into();
        ended["state"] = "expired".into();
        ended["expires"] = (timestamp + 90).into();
        ended["licenseExpiresAt"] = deadline.into();
        ended["operationId"] = operation.to_string().into();
        ended["statusFor"] = token_hash.clone().into();
        ended["seatUsage"] = serde_json::json!({ "total": 1, "occupied": 1 });
        let closed = verify(&keys, &test_token(ended.clone()).1).unwrap();
        assert!(matches_status_update(
            &grant,
            &closed,
            operation,
            &token_hash,
            timestamp + 90
        ));
        ended["licenseExpiresAt"] = (timestamp + 91).into();
        assert!(verify(&keys, &test_token(ended).1).is_err());
    }

    #[test]
    fn a_positive_online_check_must_be_signed_for_the_current_permit() {
        let timestamp = now() - 10;
        let mut fields = claims(timestamp);
        let (keys, permit) = test_token(fields.clone());
        let prior = verify(&keys, &permit).unwrap();
        let token_hash = B64.encode(Sha256::digest(&permit));
        let operation = Uuid::new_v4();
        fields["v"] = 3.into();
        fields["operationId"] = operation.to_string().into();
        fields["checkedAt"] = now().into();
        fields["seatUsage"] = serde_json::json!({ "total": 2, "occupied": 1 });
        assert!(verify(&keys, &test_token(fields.clone()).1).is_err());
        fields["statusFor"] = token_hash.clone().into();
        let confirmation = verify(&keys, &test_token(fields.clone()).1).unwrap();
        assert!(matches_status_update(
            &prior,
            &confirmation,
            operation,
            &token_hash,
            now()
        ));
        assert_eq!(confirmation.expires, prior.expires);
        assert!(!matches_status_update(
            &prior,
            &confirmation,
            operation,
            &B64.encode([2; 32]),
            now()
        ));
        assert!(!matches_status_update(
            &prior,
            &confirmation,
            operation,
            &token_hash,
            now() + CLOCK + 10
        ));
        fields["seatUsage"] = serde_json::json!({ "total": 1, "occupied": 2 });
        assert!(verify(&keys, &test_token(fields).1).is_err());
        assert!(serde_json::from_str::<StatusReply>(
            r#"{"permit":null,"seatUsage":{"total":2,"occupied":1}}"#
        )
        .is_err());
    }

    #[test]
    fn an_http_rejection_does_not_count_as_disconnection() {
        assert!(status_http_result(StatusCode::OK).is_ok());
        assert_eq!(
            status_http_result(StatusCode::SERVICE_UNAVAILABLE).unwrap_err(),
            NETWORK
        );
        for status in [
            StatusCode::NO_CONTENT,
            StatusCode::FOUND,
            StatusCode::BAD_REQUEST,
            StatusCode::UNAUTHORIZED,
            StatusCode::FORBIDDEN,
            StatusCode::NOT_FOUND,
            StatusCode::TOO_MANY_REQUESTS,
        ] {
            assert_eq!(status_http_result(status).unwrap_err(), VALIDATION_REQUIRED);
        }
    }

    #[test]
    fn invalid_tls_is_recognized_even_inside_an_io_error() {
        let certificate =
            rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer);
        assert!(invalid_transport(&certificate));
        let nested = io::Error::other(certificate);
        assert!(invalid_transport(&nested));
        assert!(invalid_transport(&io::Error::from(
            io::ErrorKind::InvalidData
        )));
        assert!(!invalid_transport(&io::Error::from(
            io::ErrorKind::ConnectionRefused
        )));
        assert!(!invalid_transport(&io::Error::from(
            io::ErrorKind::TimedOut
        )));
    }

    #[tokio::test]
    async fn tls_handshake_failure_suspends_validation_but_connection_refusal_stays_offline() {
        let provider = rustls::crypto::ring::default_provider();
        let _ = provider.clone().install_default();
        let config = rustls::ServerConfig::builder_with_provider(provider.into())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_cert_resolver(std::sync::Arc::new(
                rustls::server::ResolvesServerCertUsingSni::new(),
            ));
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("https://{}/", listener.local_addr().unwrap())).unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            drop(listener);
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            stream
                .set_write_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut connection = rustls::ServerConnection::new(config.into()).unwrap();
            // This local endpoint cannot authenticate any hostname.
            connection.complete_io(&mut stream).unwrap_err();
        });
        let licensing = Licensing {
            client: Some(
                Client::builder()
                    .no_proxy()
                    .timeout(Duration::from_secs(3))
                    .build()
                    .unwrap(),
            ),
            ..Licensing::default()
        };
        let input = serde_json::json!({});
        let error = licensing.post_status(&url, &input).await.err().unwrap();
        server.join().unwrap();
        assert_eq!(error, SIGNATURE);
        assert_eq!(
            licensing.post_status(&url, &input).await.err().unwrap(),
            NETWORK
        );
    }

    #[test]
    fn a_saved_pending_activation_has_no_authorization_to_edit() {
        let legacy = serde_json::from_str::<Cache>(
            r#"{"token":null,"watermark":0,"transfer":null,"transferCode":null}"#,
        )
        .unwrap();
        assert!(legacy.activation.is_none());
        let license = Uuid::new_v4();
        let code = format!("NX1.{license}.{}", B64.encode([9; 32]));
        let cache = Cache {
            activation: Some(PendingActivation {
                code,
                device: B64.encode([8; 32]),
                protection: Protection::Hardware,
                waiting_for_seat: false,
            }),
            ..Cache::default()
        };
        let encoded = Zeroizing::new(serde_json::to_vec(&cache).unwrap());
        let cache: Cache = serde_json::from_slice(&encoded).unwrap();
        assert_eq!(
            code_license(&cache.activation.as_ref().unwrap().code).unwrap(),
            license
        );
        let licensing = Licensing {
            configuration_ok: true,
            ..Licensing::default()
        };
        licensing.current.lock().unwrap().cache = cache;
        assert_eq!(licensing.status().state, "pending_approval");
        assert!(licensing.status().can_refresh);
        assert!(licensing.require_edit().is_err());
        licensing
            .current
            .lock()
            .unwrap()
            .cache
            .activation
            .as_mut()
            .unwrap()
            .waiting_for_seat = true;
        assert_eq!(licensing.status().state, "pending_seat");
        assert!(licensing.status().can_refresh);
        assert!(licensing.require_edit().is_err());
    }

    #[test]
    fn seat_counts_are_optional_metadata_and_must_be_consistent() {
        assert_eq!(parse_seat_usage(None), None);
        for value in [
            serde_json::json!({"total": 2, "occupied": 3}),
            serde_json::json!({"total": 101, "occupied": 1}),
            serde_json::json!({"total": 2, "occupied": -1}),
            serde_json::json!("unavailable"),
        ] {
            assert_eq!(parse_seat_usage(Some(value)), None);
        }
        let usage = parse_seat_usage(Some(serde_json::json!({"total": 2, "occupied": 1})));
        assert_eq!(
            usage,
            Some(SeatUsage {
                total: 2,
                occupied: 1
            })
        );
        let cache = Cache {
            seat_usage: usage,
            ..Cache::default()
        };
        let stored = serde_json::to_string(&cache).unwrap();
        assert_eq!(
            serde_json::from_str::<Cache>(&stored).unwrap().seat_usage,
            usage
        );
    }

    #[test]
    fn a_denied_permit_stays_read_only_after_the_cache_is_loaded_again() {
        let denied = Problem {
            code: "INVALID_PERMIT".into(),
        };
        assert_eq!(
            service_error(reqwest::StatusCode::FORBIDDEN, Some(&denied)),
            VALIDATION_REQUIRED
        );
        assert_eq!(
            service_error(reqwest::StatusCode::SERVICE_UNAVAILABLE, Some(&denied)),
            NETWORK
        );
        let (keys, permit) = test_token(claims(now()));
        let licensing = Licensing {
            configuration_ok: true,
            ..Licensing::default()
        };
        let mut current = licensing.current.lock().unwrap();
        current.grant = Some(verify(&keys, &permit).unwrap());
        current.cache.token = Some(permit);
        assert!(!serde_json::to_string(&current.cache)
            .unwrap()
            .contains("serverRejected"));
        current.cache.server_rejected = true;
        current.cache =
            serde_json::from_slice(&serde_json::to_vec(&current.cache).unwrap()).unwrap();
        drop(current);
        let status = licensing.status();
        assert_eq!(status.state, "validation_required");
        assert!(status.can_refresh);
        assert_eq!(licensing.require_edit().unwrap_err(), VALIDATION_REQUIRED);
    }

    #[test]
    fn a_migrated_active_grant_waits_for_online_confirmation_without_losing_its_identity() {
        let (keys, permit) = test_token(claims(now()));
        let grant = verify(&keys, &permit).unwrap();
        let license = grant.license.to_string();
        let mut cache = Cache {
            token: Some(permit),
            watermark: grant.checked_at,
            ..Cache::default()
        };
        assert!(cache.check_startup(Some(&grant), Path::new(""), true));
        let licensing = Licensing {
            configuration_ok: true,
            current: Mutex::new(Current {
                cache,
                grant: Some(grant),
                ..Current::default()
            }),
            ..Licensing::default()
        };
        let status = licensing.status();
        assert_eq!(status.state, "validation_required");
        assert_eq!(status.license_id.as_deref(), Some(license.as_str()));
        assert!(status.can_refresh);
        assert!(!status.can_write);
    }

    #[test]
    fn only_a_definitive_device_rejection_can_clear_a_pending_transfer() {
        let problem = Problem {
            code: "UNKNOWN_DEVICE".into(),
        };
        assert_eq!(
            service_error(reqwest::StatusCode::FORBIDDEN, Some(&problem)),
            UNLINKED
        );
        assert_eq!(
            service_error(reqwest::StatusCode::SERVICE_UNAVAILABLE, Some(&problem)),
            NETWORK
        );
        assert_eq!(
            service_error(reqwest::StatusCode::FORBIDDEN, None),
            SIGNATURE
        );
        let (keys, permit) = test_token(claims(now()));
        let licensing = Licensing {
            configuration_ok: true,
            ..Licensing::default()
        };
        {
            let mut current = licensing.current.lock().unwrap();
            current.grant = Some(verify(&keys, &permit).unwrap());
            current.cache.token = Some(permit);
            current.cache.transfer = Some(Uuid::new_v4());
        }
        assert_eq!(licensing.status().state, "transfer_pending");
        licensing.current.lock().unwrap().forget_grant(true);
        let status = licensing.status();
        assert_eq!(status.state, "inactive");
        assert!(!status.can_write && !status.can_refresh && !status.transfer_available);
        let current = licensing.current.lock().unwrap();
        assert!(current.cache.token.is_none() && current.cache.transfer.is_none() && current.dirty);
    }

    #[test]
    fn a_failed_protected_write_requires_online_confirmation_after_reopening() {
        let directory = tempfile::tempdir().unwrap();
        let directory = directory.path();
        let (keys, permit) = test_token(claims(now()));
        let grant = verify(&keys, &permit).unwrap();
        let mut protected = Cache {
            token: Some(permit),
            watermark: grant.checked_at,
            ..Cache::default()
        };
        assert!(!protected.check_startup(Some(&grant), directory, false));
        assert_eq!(
            persist_cache(directory, true, || Err(STORAGE.into())).unwrap_err(),
            STORAGE,
        );
        assert!(revalidation_pending(directory));
        let mut reopened = protected.clone();
        assert!(reopened.check_startup(Some(&grant), directory, false));
        let licensing = Licensing {
            configuration_ok: true,
            current: Mutex::new(Current {
                cache: reopened,
                grant: Some(grant.clone()),
                ..Current::default()
            }),
            ..Licensing::default()
        };
        assert_eq!(licensing.require_edit().unwrap_err(), VALIDATION_REQUIRED);
        assert!(licensing.status().can_refresh);

        assert!(persist_cache(directory, false, || Err(STORAGE.into())).is_err());
        assert!(revalidation_pending(directory));
        persist_cache(directory, false, || Ok(())).unwrap();
        assert!(!protected.check_startup(Some(&grant), directory, false));
    }
}

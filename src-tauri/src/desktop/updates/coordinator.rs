use super::{cache::*, download, AppState, UpdatePreparation};
use crate::domain::Result;
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::{watch, Mutex};

#[derive(Default)]
pub(crate) struct Coordinator {
    current: Mutex<Option<Update>>,
    stop: watch::Sender<bool>,
    pub(super) scheduled: AtomicBool,
    pub(super) installing: AtomicBool,
    pub(super) restarting: AtomicBool,
    pub(super) exit_pending: AtomicBool,
    #[cfg(target_os = "macos")]
    pub(super) bundle: std::sync::OnceLock<PathBuf>,
}
#[derive(Serialize)]
pub(crate) struct Release {
    version: String,
    notes: String,
    phase: &'static str,
    received: u64,
    total: u64,
}
fn release(update: &Update, phase: &'static str, received: u64, total: u64) -> Release {
    Release {
        version: update.version.clone(),
        notes: update.body.clone().unwrap_or_default(),
        phase,
        received,
        total,
    }
}
fn directory(app: &AppHandle) -> Result<PathBuf> {
    if !super::update_configured(app.clone()) {
        return Err("Canal de actualizaciones no disponible.".into());
    }
    let path = app
        .path()
        .app_local_data_dir()
        .map_err(|_| DISK)?
        .join("updater-v1");
    std::fs::create_dir_all(&path).map_err(|_| DISK)?;
    Ok(path)
}
fn busy() -> String {
    "Ya hay una operación de actualización en curso.".into()
}
fn stale() -> String {
    "La versión ha cambiado. Busca actualizaciones de nuevo.".into()
}
fn metric(app: &AppHandle, event: &str, start: Instant) {
    let _ = super::record(
        &app.state::<AppState>(),
        event,
        &format!("{} ms", start.elapsed().as_millis()),
    );
}
#[tauri::command]
pub(crate) async fn check_release(
    app: AppHandle,
    c: State<'_, Coordinator>,
) -> Result<Option<Release>> {
    let start = Instant::now();
    let dir = directory(&app)?;
    let mut slot = c.current.try_lock().map_err(|_| busy())?;
    let found = app
        .updater_builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    metric(&app, "check_duration", start);
    let Some(update) = found else {
        clear(&dir)?;
        *slot = None;
        return Ok(None);
    };
    if !super::policy::allowed(&dir, &update, None)? {
        clear(&dir)?;
        *slot = None;
        return Ok(None);
    }
    let previous = read::<Cache>(&dir, META)
        .and_then(|v| app.updater().ok()?.restore_update(v.manifest).ok()?);
    if !previous.is_some_and(|p| {
        p.signature == update.signature
            && p.version == update.version
            && p.download_url == update.download_url
    }) {
        clear(&dir)?;
        save(
            &dir,
            META,
            &Cache {
                manifest: update.raw_json.clone(),
                etag: None,
                total: None,
            },
        )?;
    }
    let mut metadata = read::<Cache>(&dir, META).ok_or(DISK)?;
    metadata.manifest = update.raw_json.clone();
    save(&dir, META, &metadata)?;
    let status = if verified(&dir, READY, &update).is_ok() {
        "downloaded"
    } else {
        "available"
    };
    let received = if status == "downloaded" {
        size(&dir, READY)
    } else {
        size(&dir, PART)
    };
    let total = read::<Cache>(&dir, META).and_then(|c| c.total).unwrap_or(0);
    let result = release(&update, status, received, total);
    *slot = Some(update);
    Ok(Some(result))
}
#[tauri::command]
pub(crate) async fn restore_release(
    app: AppHandle,
    c: State<'_, Coordinator>,
) -> Result<Option<Release>> {
    let dir = directory(&app)?;
    let mut slot = c.current.try_lock().map_err(|_| busy())?;
    if dir.join(ATTEMPT).exists() && read::<Attempt>(&dir, ATTEMPT).is_none() {
        return Err(
            "No se pudo leer el intento de instalación. Conserva tus copias y solicita asistencia."
                .into(),
        );
    }
    let current = app.package_info().version.to_string();
    if let Some(attempt) = read::<Attempt>(&dir, ATTEMPT) {
        if let Some(phase) = attempt.outcome(&current) {
            let notes = read::<Cache>(&dir, META)
                .and_then(|v| v.manifest.get("notes")?.as_str().map(str::to_owned))
                .unwrap_or_default();
            let phase = if phase == "installed" {
                record_attempt(&dir, &attempt, "pending", None)?;
                "pending"
            } else {
                record_attempt(&dir, &attempt, phase, None)?;
                if phase != "interrupted" {
                    clear(&dir)?;
                }
                remove(&dir, ATTEMPT)?;
                phase
            };
            let _ = super::record(
                &app.state::<AppState>(),
                phase,
                &format!(
                    "{} ms",
                    chrono::Utc::now()
                        .timestamp_millis()
                        .saturating_sub(attempt.started)
                ),
            );
            return Ok(Some(Release {
                phase,
                version: attempt.target,
                notes,
                received: 0,
                total: 0,
            }));
        }
    }
    let Some(meta) = read::<Cache>(&dir, META) else {
        clear(&dir)?;
        return Ok(None);
    };
    let Ok(Some(update)) = app
        .updater()
        .map_err(|e| e.to_string())?
        .restore_update(meta.manifest)
    else {
        clear(&dir)?;
        return Ok(None);
    };
    // An expired authorization is not a broken download: a fresh check replaces it.
    if !super::policy::allowed(&dir, &update, None).unwrap_or(false) {
        clear(&dir)?;
        return Ok(None);
    }
    if size(&dir, READY) > 0 {
        if verified(&dir, READY, &update).is_err() {
            clear(&dir)?;
            return Err(INVALID.into());
        }
        let n = size(&dir, READY);
        let result = release(&update, "downloaded", n, n);
        *slot = Some(update);
        return Ok(Some(result));
    }
    // A resumed request must get its URL from a fresh online check.
    if size(&dir, PART) > 0 {
        return Ok(Some(release(
            &update,
            "paused",
            size(&dir, PART),
            meta.total.unwrap_or(0),
        )));
    }
    Ok(None)
}
#[tauri::command]
pub(crate) async fn download_release(
    app: AppHandle,
    c: State<'_, Coordinator>,
    version: String,
) -> Result<Release> {
    let dir = directory(&app)?;
    let slot = c.current.try_lock().map_err(|_| busy())?;
    let update = slot
        .as_ref()
        .filter(|v| v.version == version)
        .ok_or_else(stale)?;
    if !super::policy::allowed(&dir, update, None)? {
        return Err(stale());
    }
    let mut rx = c.stop.subscribe();
    let start = Instant::now();
    tokio::select! {
        biased;
        _ = rx.changed() => {
            if *rx.borrow() {
                remove(&dir, PART)?;
                return Ok(release(update, "available", 0, 0));
            }
            let total = read::<Cache>(&dir, META).and_then(|v| v.total).unwrap_or(0);
            return Ok(release(update, "paused", size(&dir, PART), total));
        }
        result = download::receive(&app, &dir, update) => result?,
    }
    metric(&app, "download_duration", start);
    let start = Instant::now();
    if let Err(e) = verified(&dir, PART, update) {
        clear(&dir)?;
        return Err(e);
    }
    metric(&app, "verify_duration", start);
    remove(&dir, READY)?;
    std::fs::rename(dir.join(PART), dir.join(READY)).map_err(|_| DISK)?;
    crate::security::sync_directory(&dir).map_err(|_| DISK)?;
    let n = size(&dir, READY);
    Ok(release(update, "downloaded", n, n))
}
#[tauri::command]
pub(crate) fn stop_download(c: State<'_, Coordinator>, cancel: bool) -> Result<()> {
    c.stop
        .send(cancel)
        .map_err(|_| "La descarga ya ha terminado.".into())
}
#[tauri::command]
pub(crate) async fn discard_release(app: AppHandle, c: State<'_, Coordinator>) -> Result<()> {
    let mut slot = c.current.try_lock().map_err(|_| busy())?;
    clear(&directory(&app)?)?;
    *slot = None;
    c.scheduled.store(false, Ordering::SeqCst);
    Ok(())
}
#[tauri::command]
pub(crate) fn schedule_update(c: State<'_, Coordinator>, enabled: bool) {
    c.exit_pending.store(false, Ordering::SeqCst);
    c.scheduled.store(enabled, Ordering::SeqCst)
}

#[tauri::command]
pub(crate) async fn install_release(
    app: AppHandle,
    c: State<'_, Coordinator>,
    state: State<'_, AppState>,
    session: Option<uuid::Uuid>,
    version: String,
    restart: bool,
) -> Result<()> {
    let dir = directory(&app)?;
    let slot = c.current.try_lock().map_err(|_| busy())?;
    let update = slot
        .as_ref()
        .filter(|u| u.version == version)
        .ok_or_else(stale)?
        .clone()
        .restart_after_install(restart);
    if c.restarting.load(Ordering::SeqCst) {
        return Err("Reinicia Nexora para usar la versión instalada.".into());
    }
    let install_guard = UpdatePreparation::reserve(&c.installing)?;
    let bytes = verified(&dir, READY, &update)?;
    if !super::policy::allowed(&dir, &update, Some(&bytes))? {
        return Err(stale());
    }
    let exe = std::env::current_exe().map_err(|_| DISK)?;
    #[cfg(not(target_os = "macos"))]
    let parent = exe.parent().ok_or(DISK)?;
    #[cfg(target_os = "macos")]
    let parent = {
        let location = super::macos::location(&exe)?;
        // Once the bundle is exchanged, current_exe can refer to the displaced binary.
        let _ = c.bundle.set(super::macos::bundle(&exe)?.to_owned());
        location
    };
    #[cfg(windows)]
    tempfile::NamedTempFile::new_in(parent).map_err(|_| {
        "Windows no permite actualizar en esta carpeta. Revisa los permisos de instalación."
    })?;

    let reservation = UpdatePreparation::reserve(&state.updating)?;
    let _transition = state.security.exclusive.try_lock().map_err(|_| busy())?;
    let _mirror = state.backup_mirror.try_lock().map_err(|_| busy())?;
    let active = state.security.admit_webview(session)?;
    if session != Some(active) {
        return Err(crate::security::LOCKED.into());
    }
    let mut store = state.store_for(session).await?;
    check_space(
        parent,
        &std::env::temp_dir(),
        &store.data_dir,
        bytes.len() as u64,
        store.update_space(),
    )?;
    if dir.join(ATTEMPT).exists() {
        return Err("Completa la verificación del libro anterior antes de instalar.".into());
    }
    let mut attempt = Attempt {
        id: uuid::Uuid::new_v4(),
        from: update.current_version.clone(),
        target: version,
        stage: "handoff".into(),
        restart,
        started: chrono::Utc::now().timestamp_millis(),
    };
    let start = Instant::now();
    if store.settings().await?.is_some() {
        store
            .validate_book()
            .await
            .map_err(|_| "No se pudo validar el libro. Revisa el libro antes de actualizar.")?;
        let id = store.protect_update(attempt.id).await.map_err(|_| {
            "No se pudo crear la copia de recuperación. Revisa el espacio disponible."
        })?;
        record_attempt(&dir, &attempt, "protected", Some(id))?;
    }
    metric(&app, "backup_duration", start);
    if state.security.admit_webview(session)? != active {
        return Err(crate::security::LOCKED.into());
    }
    record_attempt(&dir, &attempt, "handoff", None)?;
    save(&dir, ATTEMPT, &attempt)?;
    c.scheduled.store(false, Ordering::SeqCst);
    let _ = app.emit("nexora:update-installing", ());
    let _ = super::record(&state, "install_started", &attempt.target);
    if let Err(e) = update.install(bytes) {
        record_attempt(&dir, &attempt, "interrupted", None)?;
        remove(&dir, ATTEMPT)?;
        return Err(format!("No se ha podido instalar la actualización. {e}"));
    }
    // Windows exits inside install. macOS must reopen the replaced bundle explicitly.
    attempt.stage = "installed".into();
    let _ = save(&dir, ATTEMPT, &attempt);
    c.restarting.store(true, Ordering::SeqCst);
    install_guard.hand_off();
    reservation.hand_off();
    Ok(())
}

const HISTORY: &str = "history.json";
#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct HistoryEntry {
    id: uuid::Uuid,
    from: String,
    target: String,
    phase: String,
    started: i64,
    updated: i64,
    book: Option<uuid::Uuid>,
}
fn history(dir: &std::path::Path) -> Result<Vec<HistoryEntry>> {
    if !dir.join(HISTORY).exists() {
        return Ok(vec![]);
    }
    read(dir, HISTORY).ok_or_else(|| "No se pudo leer el historial de actualizaciones.".into())
}
fn record_attempt(
    dir: &std::path::Path,
    a: &Attempt,
    phase: &str,
    book: Option<uuid::Uuid>,
) -> Result<()> {
    let mut entries = history(dir)?;
    let book = book.or_else(|| entries.iter().find(|h| h.id == a.id).and_then(|h| h.book));
    entries.retain(|h| h.id != a.id);
    entries.insert(
        0,
        HistoryEntry {
            id: a.id,
            from: a.from.clone(),
            target: a.target.clone(),
            phase: phase.into(),
            started: a.started,
            updated: chrono::Utc::now().timestamp_millis(),
            book,
        },
    );
    entries.truncate(100);
    save(dir, HISTORY, &entries)
}
#[tauri::command]
pub(crate) async fn update_history(app: AppHandle) -> Result<Vec<HistoryEntry>> {
    history(&directory(&app)?)
}
#[tauri::command]
pub(crate) async fn confirm_update(
    app: AppHandle,
    c: State<'_, Coordinator>,
    state: State<'_, AppState>,
    session: Option<uuid::Uuid>,
) -> Result<()> {
    let dir = directory(&app)?;
    let _slot = c.current.try_lock().map_err(|_| busy())?;
    let attempt = read::<Attempt>(&dir, ATTEMPT).ok_or_else(stale)?;
    if attempt.outcome(&app.package_info().version.to_string()) != Some("installed") {
        return Err(stale());
    }
    let _transition = state.security.exclusive.try_lock().map_err(|_| busy())?;
    let admitted = state.security.admit_webview(session)?;
    let mut store = state.store_for(session).await?;
    let id = crate::store::Store::book_identity(&mut store.conn).await?;
    let expected = history(&dir)?
        .iter()
        .find(|h| h.id == attempt.id)
        .and_then(|h| h.book);
    if expected.is_some_and(|book| book != id) {
        return Err(
            "Abre el libro desde el que se inició la actualización para completar la comprobación."
                .into(),
        );
    }
    if store.update_health().await.is_err() {
        record_attempt(&dir, &attempt, "recovery", None)?;
        return Err("No se pudo validar el libro. Conserva los archivos actuales y revisa Copias recientes antes de restaurar.".into());
    }
    if state.security.admit_webview(session)? != admitted {
        return Err(crate::security::LOCKED.into());
    }
    record_attempt(&dir, &attempt, "installed", Some(id))?;
    clear(&dir)?;
    remove(&dir, ATTEMPT)?;
    let _ = super::record(&state, "health_confirmed", &attempt.id.to_string());
    Ok(())
}

#[cfg(unix)]
fn volume(path: &std::path::Path) -> Result<u64> {
    use std::os::unix::fs::MetadataExt;
    Ok(std::fs::metadata(path).map_err(|_| DISK)?.dev())
}
#[cfg(windows)]
fn volume(path: &std::path::Path) -> Result<Vec<u16>> {
    use std::os::windows::ffi::OsStrExt;
    let input: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut output = vec![0u16; 32768];
    // SAFETY: input is NUL terminated, output is writable for the supplied capacity.
    if unsafe {
        windows_sys::Win32::Storage::FileSystem::GetVolumePathNameW(
            input.as_ptr(),
            output.as_mut_ptr(),
            output.len() as u32,
        )
    } == 0
    {
        return Err(DISK.into());
    }
    output.truncate(output.iter().position(|v| *v == 0).ok_or(DISK)?);
    Ok(output)
}
fn check_space(
    install: &std::path::Path,
    tmp: &std::path::Path,
    data: &std::path::Path,
    bytes: u64,
    book: u64,
) -> Result<()> {
    let mut totals = std::collections::HashMap::new();
    for (path, need) in [
        (install, bytes * 3 + 32 * 1024 * 1024),
        (tmp, bytes + 16 * 1024 * 1024),
        (data, book),
    ] {
        let total = totals.entry(volume(path)?).or_insert(0u64);
        *total = total.saturating_add(need);
        space(path, *total)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restart_preserves_book_and_does_not_duplicate_attempt() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let id = uuid::Uuid::new_v4();
        let a = Attempt {
            id: uuid::Uuid::new_v4(),
            from: "1.7.2".into(),
            target: "1.7.3".into(),
            stage: "handoff".into(),
            restart: true,
            started: 0,
        };
        for phase in [
            "protected",
            "handoff",
            "pending",
            "pending",
            "recovery",
            "installed",
        ] {
            record_attempt(dir, &a, phase, (phase == "protected").then_some(id)).unwrap();
            clear(dir).unwrap();
            let log = history(dir).unwrap();
            assert_eq!(log.len(), 1);
            assert_eq!(log[0].book, Some(id));
            assert_eq!(log[0].phase, phase);
        }
        std::fs::write(dir.join(HISTORY), b"{").unwrap();
        assert!(history(dir).is_err());
        assert!(check_space(dir, dir, dir, 2048, u64::MAX).is_err());
    }
}

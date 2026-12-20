use super::cache::*;
use crate::domain::Result;
use reqwest::{header, StatusCode};
use std::{
    path::Path,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::Update;
use tokio::io::AsyncWriteExt;
const NETWORK: &str = "No se pudo completar la descarga. Comprueba Internet y pulsa Reanudar.";
const BAD_RANGE: &str = "El servidor ha cambiado el paquete. Reinicia la descarga.";
fn accepts_range(range: &str, offset: u64, total: u64) -> bool {
    total > offset && range == format!("bytes {offset}-{}/{}", total - 1, total)
}
pub async fn receive<R: tauri::Runtime>(
    app: &AppHandle<R>,
    dir: &Path,
    update: &Update,
) -> Result<()> {
    let mut reset = false;
    for retry in 0..=3 {
        let mut delay = None;
        match receive_once(app, dir, update, &mut delay).await {
            Err(e) if e == BAD_RANGE && !reset && retry < 3 => {
                remove(dir, PART)?;
                reset = true;
            }
            Err(e) if e == NETWORK && retry < 3 => {
                let seconds = delay.unwrap_or(1 << retry);
                if seconds > 60 {
                    return Err(e);
                }
                let jitter = uuid::Uuid::new_v4().as_u128() as u64 % 500;
                tokio::time::sleep(Duration::from_millis(seconds * 1000 + jitter)).await;
            }
            result => return result,
        }
    }
    Err(NETWORK.into())
}
async fn receive_once<R: tauri::Runtime>(
    app: &AppHandle<R>,
    dir: &Path,
    update: &Update,
    delay: &mut Option<u64>,
) -> Result<()> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(45))
        .user_agent("Nexora-Updater")
        .build()
        .map_err(|_| NETWORK)?;
    let mut cache: Cache = read(dir, META).ok_or(BAD_RANGE)?;
    let mut offset = size(dir, PART);
    let mut request = client
        .get(update.download_url.clone())
        .header(header::ACCEPT_ENCODING, "identity");
    if let (Some(tag), Some(total)) = (&cache.etag, cache.total) {
        if offset > 0 && offset < total && total <= MAX_BYTES && !tag.starts_with("W/") {
            request = request
                .header(header::RANGE, format!("bytes={offset}-"))
                .header(header::IF_RANGE, tag);
        } else {
            offset = 0
        }
    } else {
        offset = 0
    }
    let mut response = request.send().await.map_err(|_| NETWORK)?;
    let tag = response
        .headers()
        .get(header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    match response.status() {
        StatusCode::OK => offset = 0,
        StatusCode::PARTIAL_CONTENT | StatusCode::RANGE_NOT_SATISFIABLE => {
            let range = response
                .headers()
                .get(header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            if response.status() != StatusCode::PARTIAL_CONTENT
                || offset == 0
                || tag != cache.etag
                || !accepts_range(range, offset, cache.total.unwrap_or(0))
            {
                remove(dir, PART)?;
                return Err(BAD_RANGE.into());
            }
        }
        status if status.is_server_error() || matches!(status.as_u16(), 408 | 429) => {
            *delay = response
                .headers()
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| {
                    v.parse().ok().or_else(|| {
                        chrono::DateTime::parse_from_rfc2822(v)
                            .ok()
                            .map(|t| (t.timestamp() - chrono::Utc::now().timestamp()).max(0) as u64)
                    })
                });
            return Err(NETWORK.into());
        }
        _ => return Err("El servidor rechazó la descarga. Busca una versión disponible.".into()),
    }
    let total = if offset > 0 {
        cache.total
    } else {
        response.content_length()
    };
    if total.is_some_and(|n| n > MAX_BYTES || n == 0) {
        return Err("Tamaño del paquete no válido.".into());
    }
    space(
        dir,
        total.unwrap_or(0).saturating_sub(offset) + 16 * 1024 * 1024,
    )?;
    if offset == 0 {
        remove(dir, PART)?
    }
    cache.etag = tag;
    cache.total = total;
    save(dir, META, &cache)?;
    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(PART))
        .await
        .map_err(|_| DISK)?;
    let start = Instant::now();
    let mut last = None::<Instant>;
    let mut received = offset;
    let mut checkpoint = offset;
    while let Some(bytes) = response.chunk().await.map_err(|_| NETWORK)? {
        received += bytes.len() as u64;
        if received > total.unwrap_or(MAX_BYTES) {
            remove(dir, PART)?;
            return Err(BAD_RANGE.into());
        }
        file.write_all(&bytes).await.map_err(|_| DISK)?;
        if received - checkpoint >= 4 * 1024 * 1024 {
            file.flush().await.map_err(|_| DISK)?;
            file.sync_data().await.map_err(|_| DISK)?;
            space(
                dir,
                total.unwrap_or(0).saturating_sub(received) + 16 * 1024 * 1024,
            )?;
            checkpoint = received;
        }
        if last.is_none_or(|t| t.elapsed() >= Duration::from_millis(250)) {
            let speed = if start.elapsed().as_secs() >= 1 {
                (received - offset) as f64 / start.elapsed().as_secs_f64()
            } else {
                0.0
            };
            let _ = app.emit(
                "nexora:update-progress",
                serde_json::json!({"received":received,"total":total.unwrap_or(0),"speed":speed}),
            );
            last = Some(Instant::now());
        }
    }
    file.flush().await.map_err(|_| DISK)?;
    file.sync_all().await.map_err(|_| DISK)?;
    drop(file);
    if total.is_some_and(|n| n != received) {
        return Err(NETWORK.into());
    }
    let _ = app.emit(
        "nexora:update-progress",
        serde_json::json!({"received":received,"total":received,"verifying":true}),
    );
    Ok(())
}
#[cfg(test)]
#[test]
fn accepts_only_complete_matching_ranges() {
    assert!(accepts_range("bytes 5-9/10", 5, 10));
    for r in ["bytes 0-9/10", "bytes 5-9/11", "bytes 5-7/10", ""] {
        assert!(!accepts_range(r, 5, 10));
    }
}

#[cfg(all(test, feature = "verify-updater"))]
#[tokio::test]
#[ignore = "Descarga pública en perfil temporal, sin ejecutar el paquete"]
async fn public_release_round_trip() -> std::result::Result<(), Box<dyn std::error::Error>> {
    use tauri_plugin_updater::UpdaterExt;
    let profile = tempfile::tempdir()?;
    let dir = profile.path();
    let config: serde_json::Value = serde_json::from_str(include_str!("../../../tauri.conf.json"))?;
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().identifier = "com.nexora.temporary-updater-test".into();
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".into(), config["plugins"]["updater"].clone());
    context.package_info_mut().version = "1.0.0".parse()?;
    let app = tauri::test::mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)?;
    let executable = dir.join("Nexora.app/Contents/MacOS/nexora");
    std::fs::create_dir_all(executable.parent().unwrap())?;
    std::fs::write(&executable, b"previous")?;
    let updater = app
        .updater_builder()
        .executable_path(&executable)
        .timeout(Duration::from_secs(30))
        .build()?;
    let started = Instant::now();
    let update = updater.check().await?.ok_or("Falta versión pública")?;
    println!(
        "Consulta: {:?}, versión {}",
        started.elapsed(),
        update.version
    );
    save(
        dir,
        META,
        &Cache {
            manifest: update.raw_json.clone(),
            etag: None,
            total: None,
        },
    )?;
    let started = Instant::now();
    receive(app.handle(), dir, &update).await?;
    let n = size(dir, PART);
    println!("Descarga: {n} bytes en {:?}", started.elapsed());
    let meta = read::<Cache>(dir, META).unwrap();
    let cached = updater.restore_update(meta.manifest)?.unwrap();
    let started = Instant::now();
    let mut bytes = verified(dir, PART, &cached)?;
    println!("Verificación sin conexión: {:?}", started.elapsed());
    bytes[0] ^= 1;
    assert!(cached.verify(&bytes).is_err());
    if meta.etag.is_some() && meta.total.is_some() {
        std::fs::OpenOptions::new()
            .write(true)
            .open(dir.join(PART))?
            .set_len(n / 2)?;
        receive(app.handle(), dir, &update).await?;
        assert_eq!(size(dir, PART), n);
        verified(dir, PART, &cached)?;
    }
    #[cfg(target_os = "macos")]
    {
        assert_eq!(
            tauri_plugin_updater::extract_path_from_executable(&executable)?,
            dir.join("Nexora.app")
        );
        let started = Instant::now();
        cached.install(verified(dir, PART, &cached)?)?;
        assert!(executable.metadata()?.len() > 8);
        assert!(dir.join("Nexora.app/Contents/Info.plist").is_file());
        println!(
            "Sustitución aislada sin ejecutar la aplicación: {:?}",
            started.elapsed()
        );
    }
    Ok(())
}

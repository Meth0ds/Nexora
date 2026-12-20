use crate::domain::Result;
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::Path};
use tauri_plugin_updater::Update;

pub const MAX_BYTES: u64 = 512 * 1024 * 1024;
pub const DISK: &str =
    "No se pudo guardar la actualización. Comprueba los permisos y el espacio disponible.";
pub const INVALID: &str =
    "No se ha podido verificar la firma de la actualización. Busca otra versión.";
pub const META: &str = "release.json";
pub const PART: &str = "download.part";
pub const READY: &str = "verified.bin";
pub const ATTEMPT: &str = "attempt.json";

#[derive(Serialize, Deserialize)]
pub struct Cache {
    pub manifest: serde_json::Value,
    pub etag: Option<String>,
    pub total: Option<u64>,
}

#[derive(Serialize, Deserialize)]
pub struct Attempt {
    pub id: uuid::Uuid,
    pub from: String,
    pub target: String,
    pub stage: String,
    pub restart: bool,
    pub started: i64,
}

impl Attempt {
    pub fn outcome(&self, running: &str) -> Option<&'static str> {
        let target = semver::Version::parse(&self.target).ok()?;
        let current = semver::Version::parse(running).ok()?;
        Some(match current.cmp_precedence(&target) {
            std::cmp::Ordering::Equal => "installed",
            std::cmp::Ordering::Greater => "superseded",
            std::cmp::Ordering::Less => "interrupted",
        })
    }
}

pub fn save(dir: &Path, name: &str, data: &impl Serialize) -> Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|_| DISK)?;
    serde_json::to_writer(&mut file, data).map_err(|_| DISK)?;
    file.flush().map_err(|_| DISK)?;
    file.as_file().sync_all().map_err(|_| DISK)?;
    file.persist(dir.join(name)).map_err(|_| DISK)?;
    crate::security::sync_directory(dir).map_err(|_| DISK)?;
    Ok(())
}
pub fn read<T: serde::de::DeserializeOwned>(dir: &Path, name: &str) -> Option<T> {
    let path = dir.join(name);
    if fs::metadata(&path).ok()?.len() > 1024 * 1024 {
        return None;
    }
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}
pub fn remove(dir: &Path, name: &str) -> Result<()> {
    match fs::remove_file(dir.join(name)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        _ => Err(DISK.into()),
    }
}
pub fn clear(dir: &Path) -> Result<()> {
    for name in [READY, PART, META] {
        remove(dir, name)?
    }
    Ok(())
}
pub fn size(dir: &Path, name: &str) -> u64 {
    fs::metadata(dir.join(name)).map_or(0, |m| m.len())
}
pub fn verified(dir: &Path, name: &str, update: &Update) -> Result<Vec<u8>> {
    if !(1..=MAX_BYTES).contains(&size(dir, name)) {
        return Err(INVALID.into());
    }
    let bytes = fs::read(dir.join(name)).map_err(|_| DISK)?;
    update.verify(&bytes).map_err(|_| INVALID)?;
    Ok(bytes)
}
pub fn space(dir: &Path, required: u64) -> Result<()> {
    #[cfg(target_os = "macos")]
    let free = {
        use std::{ffi::CString, os::unix::ffi::OsStrExt};
        let path = CString::new(dir.as_os_str().as_bytes()).map_err(|_| DISK)?;
        // SAFETY: path is NUL terminated and stats is initialized on success.
        unsafe {
            let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
            if libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) != 0 {
                return Err(DISK.into());
            }
            let stats = stats.assume_init();
            (stats.f_bavail as u64).saturating_mul(stats.f_frsize)
        }
    };
    #[cfg(windows)]
    let free = {
        use std::os::windows::ffi::OsStrExt;
        let path: Vec<u16> = dir.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut available = 0;
        // SAFETY: path is terminated and the output pointer is valid for this call.
        if unsafe {
            windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
                path.as_ptr(),
                &mut available,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        } == 0
        {
            return Err(DISK.into());
        }
        available
    };
    #[cfg(not(any(windows, target_os = "macos")))]
    let free = u64::MAX;
    if free < required {
        return Err(
            "Espacio insuficiente para la actualización. Libera espacio y vuelve a intentarlo."
                .into(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reconcile_matches_native_version_and_survives_cache_cleanup() {
        let d = tempfile::tempdir().unwrap();
        let a = Attempt {
            id: uuid::Uuid::new_v4(),
            from: "1.6.4".into(),
            target: "1.7.0".into(),
            stage: "handoff".into(),
            restart: true,
            started: 0,
        };
        save(d.path(), ATTEMPT, &a).unwrap();
        save(d.path(), META, &a).unwrap();
        clear(d.path()).unwrap();
        let attempt = read::<Attempt>(d.path(), ATTEMPT).unwrap();
        assert_eq!(attempt.outcome("1.6.4"), Some("interrupted"));
        assert_eq!(attempt.outcome("1.7.0"), Some("installed"));
        assert_eq!(attempt.outcome("1.8.0"), Some("superseded"));
        assert!(read::<Attempt>(d.path(), META).is_none());
        fs::write(d.path().join(ATTEMPT), b"{").unwrap();
        assert!(read::<Attempt>(d.path(), ATTEMPT).is_none());
    }
}

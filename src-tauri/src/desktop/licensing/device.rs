use super::{Protection, Result, DEVICE, STORAGE};
use std::path::Path;
use zeroize::Zeroizing;

#[cfg(all(target_os = "macos", not(feature = "local-macos-license-pilot")))]
mod macos;
#[cfg(all(target_os = "macos", feature = "local-macos-license-pilot"))]
mod macos_local;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(all(target_os = "macos", not(feature = "local-macos-license-pilot")))]
use macos as platform;
#[cfg(all(target_os = "macos", feature = "local-macos-license-pilot"))]
use macos_local as platform;
#[cfg(target_os = "windows")]
use windows as platform;

pub(super) struct Identity {
    key: platform::Key,
    pub public: [u8; 65],
    pub protection: Protection,
}

impl Identity {
    pub fn load(scope: &str, required: Option<Protection>, create: bool) -> Result<Option<Self>> {
        let kinds = [Protection::Hardware, Protection::Software];
        // An existing installation keeps its original identity, even after a TPM
        // becomes available. A saved lease never authorizes switching providers.
        for protection in kinds
            .into_iter()
            .filter(|kind| required.is_none_or(|value| value == *kind))
        {
            if let Some(key) = platform::Key::open(scope, protection, false)? {
                return Self::verified_key(key, protection).map(Some);
            }
        }
        if create && required.is_none() {
            for protection in kinds {
                if let Some(key) = platform::Key::open(scope, protection, true)? {
                    return Self::verified_key(key, protection).map(Some);
                }
            }
            return Err(DEVICE.into());
        }
        Ok(None)
    }

    fn from_key(key: platform::Key, protection: Protection) -> Result<Self> {
        let public = key.public()?;
        Ok(Self {
            key,
            public,
            protection,
        })
    }

    fn verified_key(key: platform::Key, protection: Protection) -> Result<Self> {
        let identity = Self::from_key(key, protection)?;
        let mut nonce = [0; 32];
        getrandom::fill(&mut nonce).map_err(|_| DEVICE)?;
        identity.sign(&nonce)?;
        Ok(identity)
    }

    pub fn open_for_status(scope: &str, protection: Protection) -> Result<Self> {
        // The freshly signed status message doubles as the local possession check.
        let key = platform::Key::open(scope, protection, false)?.ok_or(DEVICE)?;
        Self::from_key(key, protection)
    }

    pub fn sign(&self, challenge: &[u8]) -> Result<[u8; 64]> {
        let proof = self.key.sign(challenge)?;
        ring::signature::UnparsedPublicKey::new(
            &ring::signature::ECDSA_P256_SHA256_FIXED,
            self.public,
        )
        .verify(challenge, &proof)
        .map_err(|_| DEVICE)?;
        Ok(proof)
    }
}

pub(super) struct StoredCache {
    pub bytes: Zeroizing<Vec<u8>>,
    pub legacy: bool,
}

pub(super) fn read(scope: &str, directory: &Path) -> Result<Option<StoredCache>> {
    #[cfg(target_os = "windows")]
    {
        platform::read(scope, directory)
    }
    #[cfg(target_os = "macos")]
    {
        Ok(platform::read(scope, directory)?.map(|bytes| StoredCache {
            bytes: Zeroizing::new(bytes),
            legacy: false,
        }))
    }
}

pub(super) fn save(scope: &str, directory: &Path, bytes: &[u8]) -> Result<()> {
    if bytes.len() > 16_384 {
        return Err(STORAGE.into());
    }
    platform::save(scope, directory, bytes)
}

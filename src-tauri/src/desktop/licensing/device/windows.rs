use super::{Protection, Result, StoredCache, DEVICE, STORAGE};
use sha2::{Digest, Sha256};
use std::{
    io::Read,
    path::Path,
    ptr::{self, null, null_mut, NonNull},
};
use windows_sys::Win32::{
    Foundation::{
        GetLastError, LocalFree, ERROR_NOT_FOUND, NTE_BAD_KEYSET, NTE_EXISTS, NTE_NOT_FOUND,
        NTE_NOT_SUPPORTED,
    },
    Security::{
        Credentials::{
            CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_MAX_CREDENTIAL_BLOB_SIZE,
            CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
        },
        Cryptography::*,
    },
};
use zeroize::{Zeroize, Zeroizing};

const LEGACY_CACHE_FILE: &str = "license.dpapi";
const LEGACY_CACHE_LIMIT: u64 = 32_768;
const KEY_POLICY: &str = "NEXORA_LICENSE_DEVICE:Windows no pudo confirmar la protección de la clave de licencia de este equipo.";

pub(super) struct Key(usize);
impl Drop for Key {
    fn drop(&mut self) {
        if self.0 != 0 {
            // A provider handle and a key handle both use NCryptFreeObject.
            unsafe { NCryptFreeObject(self.0) };
        }
    }
}

impl Key {
    pub fn open(scope: &str, protection: Protection, create: bool) -> Result<Option<Self>> {
        let hardware = protection == Protection::Hardware;
        let provider_name = if hardware {
            MS_PLATFORM_CRYPTO_PROVIDER
        } else {
            MS_KEY_STORAGE_PROVIDER
        };
        let name: Vec<u16> = format!("{scope}.licensing.v1")
            .encode_utf16()
            .chain([0])
            .collect();
        let mut provider = Self(0);
        let mut key = Self(0);
        // All buffers below remain live for the duration of their synchronous CNG calls.
        unsafe {
            let opened = NCryptOpenStorageProvider(&mut provider.0, provider_name, 0);
            if opened != 0 {
                return if hardware {
                    Ok(None)
                } else {
                    Err(DEVICE.into())
                };
            }
            if hardware
                && provider.property(NCRYPT_IMPL_TYPE_PROPERTY)? & NCRYPT_IMPL_HARDWARE_FLAG == 0
            {
                return Err(KEY_POLICY.into());
            }
            let opened =
                NCryptOpenKey(provider.0, &mut key.0, name.as_ptr(), 0, NCRYPT_SILENT_FLAG);
            if opened == 0 {
                key.require_non_exportable()?;
                return Ok(Some(key));
            }
            if !matches!(opened, NTE_BAD_KEYSET | NTE_NOT_FOUND) {
                return if hardware && opened == NTE_NOT_SUPPORTED {
                    Ok(None)
                } else {
                    Err(DEVICE.into())
                };
            }
            if !create {
                return Ok(None);
            }
            let created = NCryptCreatePersistedKey(
                provider.0,
                &mut key.0,
                NCRYPT_ECDSA_P256_ALGORITHM,
                name.as_ptr(),
                0,
                NCRYPT_SILENT_FLAG,
            );
            if created == NTE_EXISTS {
                return Self::open(scope, protection, false)?
                    .map(Some)
                    .ok_or_else(|| DEVICE.into());
            }
            if created != 0 {
                return if hardware {
                    Ok(None)
                } else {
                    Err(DEVICE.into())
                };
            }
            // The TPM keys omit the provider's migration password, which makes them non-exportable.
            if !hardware {
                key.set_property(NCRYPT_EXPORT_POLICY_PROPERTY, 0)?;
                key.set_property(NCRYPT_KEY_USAGE_PROPERTY, NCRYPT_ALLOW_SIGNING_FLAG)?;
            }
            if NCryptFinalizeKey(key.0, NCRYPT_SILENT_FLAG) != 0 {
                return if hardware {
                    Ok(None)
                } else {
                    Err(DEVICE.into())
                };
            }
        }
        key.require_non_exportable()?;
        Ok(Some(key))
    }

    fn property(&self, name: *const u16) -> Result<u32> {
        let mut bytes = [0; 4];
        let mut written = 0;
        // These CNG properties return exactly one DWORD.
        let status = unsafe {
            NCryptGetProperty(
                self.0,
                name,
                bytes.as_mut_ptr(),
                4,
                &mut written,
                NCRYPT_SILENT_FLAG,
            )
        };
        if status != 0 || written != 4 {
            return Err(KEY_POLICY.into());
        }
        Ok(u32::from_le_bytes(bytes))
    }

    fn set_property(&self, name: *const u16, value: u32) -> Result<()> {
        let bytes = value.to_le_bytes();
        let status =
            unsafe { NCryptSetProperty(self.0, name, bytes.as_ptr(), 4, NCRYPT_SILENT_FLAG) };
        if status != 0 {
            return Err(KEY_POLICY.into());
        }
        Ok(())
    }

    fn require_non_exportable(&self) -> Result<()> {
        if self.property(NCRYPT_EXPORT_POLICY_PROPERTY)? != 0 {
            return Err(KEY_POLICY.into());
        }
        Ok(())
    }

    pub fn public(&self) -> Result<[u8; 65]> {
        let mut blob = [0_u8; 72];
        let mut written = 0;
        let status = unsafe {
            NCryptExportKey(
                self.0,
                0,
                BCRYPT_ECCPUBLIC_BLOB,
                null(),
                blob.as_mut_ptr(),
                72,
                &mut written,
                NCRYPT_SILENT_FLAG,
            )
        };
        if status != 0
            || written != 72
            || blob[..4] != BCRYPT_ECDSA_PUBLIC_P256_MAGIC.to_le_bytes()
            || blob[4..8] != 32_u32.to_le_bytes()
        {
            return Err(DEVICE.into());
        }
        let mut public = [4; 65];
        public[1..].copy_from_slice(&blob[8..]);
        Ok(public)
    }

    pub fn sign(&self, data: &[u8]) -> Result<[u8; 64]> {
        let digest = Sha256::digest(data);
        let mut signature = [0; 64];
        let mut written = 0;
        let status = unsafe {
            NCryptSignHash(
                self.0,
                null(),
                digest.as_ptr(),
                32,
                signature.as_mut_ptr(),
                64,
                &mut written,
                NCRYPT_SILENT_FLAG,
            )
        };
        if status == 0 && written == 64 {
            Ok(signature)
        } else {
            Err(DEVICE.into())
        }
    }
}

fn blob(bytes: &[u8]) -> Result<CRYPT_INTEGER_BLOB> {
    Ok(CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into().map_err(|_| STORAGE)?,
        pbData: bytes.as_ptr().cast_mut(),
    })
}

fn dpapi(input: &[u8], entropy: Option<&[u8]>, encrypt: bool) -> Result<Zeroizing<Vec<u8>>> {
    let input = blob(input)?;
    let entropy = entropy.map(blob).transpose()?;
    let entropy = entropy.as_ref().map_or_else(null, ptr::from_ref);
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // DPAPI allocates output with LocalAlloc. Free it on all successful paths.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 || output.pbData.is_null() {
            return Err(STORAGE.into());
        }
        let returned = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let result = if returned.len() as u64 <= LEGACY_CACHE_LIMIT {
            Ok(Zeroizing::new(returned.to_vec()))
        } else {
            Err(STORAGE.into())
        };
        returned.zeroize();
        LocalFree(output.pbData.cast());
        result
    }
}

fn credential_target(scope: &str) -> Vec<u16> {
    format!("{scope}.licensing.cache.v2")
        .encode_utf16()
        .chain([0])
        .collect()
}

fn cache_entropy(scope: &str) -> String {
    format!("Nexora Windows license cache v2: {scope}")
}

struct Credential(NonNull<CREDENTIALW>);

impl Drop for Credential {
    fn drop(&mut self) {
        // CredReadW transfers ownership of this allocation and its blob.
        unsafe { CredFree(self.0.as_ptr().cast()) }
    }
}

fn read_credential(scope: &str) -> Result<Option<Zeroizing<Vec<u8>>>> {
    let target = credential_target(scope);
    let mut raw = null_mut();
    // The target and output pointer are live for the duration of the call.
    unsafe {
        if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut raw) == 0 {
            return if GetLastError() == ERROR_NOT_FOUND {
                Ok(None)
            } else {
                Err(STORAGE.into())
            };
        }
    }
    let credential = Credential(NonNull::new(raw).ok_or(STORAGE)?);
    let data = unsafe { credential.0.as_ref() };
    if data.CredentialBlob.is_null()
        || !(1..=CRED_MAX_CREDENTIAL_BLOB_SIZE).contains(&data.CredentialBlobSize)
        || data.Persist != CRED_PERSIST_LOCAL_MACHINE
    {
        return Err(STORAGE.into());
    }
    // The Credential owner keeps the blob alive throughout DPAPI verification.
    let bytes = unsafe {
        std::slice::from_raw_parts(data.CredentialBlob, data.CredentialBlobSize as usize)
    };
    dpapi(bytes, Some(cache_entropy(scope).as_bytes()), false).map(Some)
}

pub(super) fn read(scope: &str, directory: &Path) -> Result<Option<StoredCache>> {
    if let Some(bytes) = read_credential(scope)? {
        return Ok(Some(StoredCache {
            bytes,
            legacy: false,
        }));
    }
    let file = match std::fs::File::open(directory.join(LEGACY_CACHE_FILE)) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(STORAGE.into()),
    };
    let mut bytes = Vec::new();
    file.take(LEGACY_CACHE_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| STORAGE)?;
    if bytes.len() as u64 > LEGACY_CACHE_LIMIT {
        return Err(STORAGE.into());
    }
    let bytes = dpapi(&bytes, None, false)?;
    Ok(Some(StoredCache {
        bytes,
        legacy: true,
    }))
}

fn write_credential(scope: &str, sealed: &mut [u8]) -> Result<()> {
    let mut target = credential_target(scope);
    let len = u32::try_from(sealed.len()).map_err(|_| STORAGE)?;
    if len == 0 || len > CRED_MAX_CREDENTIAL_BLOB_SIZE {
        return Err(STORAGE.into());
    }
    // The optional strings, attributes and flags are omitted. CredWriteW
    // consumes the caller's buffers synchronously.
    let credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: target.as_mut_ptr(),
        CredentialBlob: sealed.as_mut_ptr(),
        CredentialBlobSize: len,
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..unsafe { std::mem::zeroed() }
    };
    if unsafe { CredWriteW(&credential, 0) } == 0 {
        return Err(STORAGE.into());
    }
    Ok(())
}

pub(super) fn save(scope: &str, _: &Path, bytes: &[u8]) -> Result<()> {
    let mut sealed = dpapi(bytes, Some(cache_entropy(scope).as_bytes()), true)?;
    write_credential(scope, &mut sealed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_FIXED};
    use windows_sys::Win32::Security::Credentials::CredDeleteW;

    struct TestKey(Key);

    impl Drop for TestKey {
        fn drop(&mut self) {
            let key = &mut self.0;
            // NCryptDeleteKey releases the handle on success. This key is unique to the test.
            if unsafe { NCryptDeleteKey(key.0, NCRYPT_SILENT_FLAG) } == 0 {
                key.0 = 0;
            }
        }
    }

    #[test]
    fn a_software_signing_key_keeps_its_identity_and_export_policy_after_reopening() {
        let scope = format!("com.nexora.license-test.{}", uuid::Uuid::new_v4());
        let key = TestKey(
            Key::open(&scope, Protection::Software, true)
                .unwrap()
                .unwrap(),
        );
        let expected = key.0.public().unwrap();
        let reopened =
            super::super::Identity::open_for_status(&scope, Protection::Software).unwrap();
        assert_eq!(
            reopened
                .key
                .property(NCRYPT_EXPORT_POLICY_PROPERTY)
                .unwrap(),
            0
        );
        assert_eq!(
            reopened.key.property(NCRYPT_KEY_USAGE_PROPERTY).unwrap(),
            NCRYPT_ALLOW_SIGNING_FLAG
        );
        assert_eq!(reopened.public, expected);
        let message = b"Nexora key continuity";
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, expected)
            .verify(message, &reopened.sign(message).unwrap())
            .unwrap();
    }

    #[test]
    fn dpapi_detects_damage_to_the_legacy_license() {
        let directory = tempfile::tempdir().unwrap();
        let directory = directory.path();
        let scope = format!("com.nexora.license-test.{}", uuid::Uuid::new_v4());
        let cache = b"temporary legacy cache";
        assert!(read(&scope, directory).unwrap().is_none());
        let path = directory.join(LEGACY_CACHE_FILE);
        let mut protected = dpapi(cache, None, true).unwrap();
        std::fs::write(&path, &*protected).unwrap();
        assert!(!protected.windows(cache.len()).any(|part| part == cache));
        let stored = read(&scope, directory).unwrap().unwrap();
        assert!(stored.legacy);
        assert_eq!(stored.bytes.as_slice(), cache);

        let truncated_length = protected.len() / 2;
        protected.truncate(truncated_length);
        std::fs::write(path, &*protected).unwrap();
        assert!(read(&scope, directory).is_err());
    }

    struct TestCredential(String);

    impl Drop for TestCredential {
        fn drop(&mut self) {
            let target = credential_target(&self.0);
            // This target is unique to the test and contains only fixture data.
            unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) };
        }
    }

    #[test]
    fn the_current_credential_survives_replacing_the_application_folder() {
        let scope = TestCredential(format!("com.nexora.license-test.{}", uuid::Uuid::new_v4()));
        let original = tempfile::tempdir().unwrap();
        let restored = tempfile::tempdir().unwrap();
        let legacy = dpapi(b"old license cache", None, true).unwrap();
        std::fs::write(restored.path().join(LEGACY_CACHE_FILE), &*legacy).unwrap();

        assert!(read(&scope.0, restored.path()).unwrap().unwrap().legacy);
        save(&scope.0, original.path(), b"current license cache").unwrap();
        assert!(!original.path().join(LEGACY_CACHE_FILE).exists());

        let stored = read(&scope.0, restored.path()).unwrap().unwrap();
        assert!(!stored.legacy);
        assert_eq!(stored.bytes.as_slice(), b"current license cache");

        write_credential(&scope.0, &mut b"damaged credential".to_vec()).unwrap();
        assert!(read(&scope.0, restored.path()).is_err());
    }

    #[test]
    fn a_dpapi_credential_is_scoped_to_its_application_identity() {
        let bytes = b"credential fixture";
        let sealed = dpapi(bytes, Some(cache_entropy("test-nexora").as_bytes()), true).unwrap();
        assert_eq!(
            dpapi(
                &sealed,
                Some(cache_entropy("test-nexora").as_bytes()),
                false
            )
            .unwrap()
            .as_slice(),
            bytes
        );
        assert!(dpapi(
            &sealed,
            Some(cache_entropy("another-app").as_bytes()),
            false
        )
        .is_err());
    }
}

use super::{DeviceKey, Refusal};
use sha2::{Digest, Sha256};
use std::ptr::null;
use windows_sys::Win32::Foundation::{
    NTE_BAD_KEYSET, NTE_DEVICE_NOT_FOUND, NTE_DEVICE_NOT_READY, NTE_EXISTS, NTE_PERM,
    NTE_SILENT_CONTEXT, TBS_E_TPM_NOT_FOUND, TPM_E_PCP_AUTHENTICATION_FAILED,
    TPM_E_PCP_DEVICE_NOT_READY, TPM_E_PCP_NOT_SUPPORTED,
};
use windows_sys::Win32::Security::Cryptography::*;
struct Handle(usize);
impl Drop for Handle {
    fn drop(&mut self) {
        if self.0 != 0 {
            unsafe {
                NCryptFreeObject(self.0);
            }
        }
    }
}
pub struct PlatformKey {
    key: Handle,
    _provider: Handle,
}
fn check(status: i32) -> Result<(), Refusal> {
    match status {
        0 => Ok(()),
        NTE_DEVICE_NOT_FOUND
        | NTE_DEVICE_NOT_READY
        | TBS_E_TPM_NOT_FOUND
        | TPM_E_PCP_DEVICE_NOT_READY
        | TPM_E_PCP_NOT_SUPPORTED => Err(Refusal::DeviceHardware),
        NTE_BAD_KEYSET => Err(Refusal::DeviceMissing),
        NTE_PERM | NTE_SILENT_CONTEXT | TPM_E_PCP_AUTHENTICATION_FAILED => {
            Err(Refusal::DeviceWindowsAccess)
        }
        _ => Err(Refusal::Device),
    }
}
impl PlatformKey {
    pub fn open(scope: &str, create: bool) -> Result<Self, Refusal> {
        if !matches!(scope, "staging" | "production") {
            return Err(Refusal::Scope);
        }
        let name: Vec<u16> = format!("Nexora.Commercial.v1.{scope}\0")
            .encode_utf16()
            .collect();
        let mut provider = Handle(0);
        let mut key = Handle(0);
        // Keep the provider alive until the key is closed. No machine-wide or overwrite flag.
        unsafe {
            check(NCryptOpenStorageProvider(
                &mut provider.0,
                MS_PLATFORM_CRYPTO_PROVIDER,
                0,
            ))?;
            let status =
                NCryptOpenKey(provider.0, &mut key.0, name.as_ptr(), 0, NCRYPT_SILENT_FLAG);
            if create && status == NTE_BAD_KEYSET {
                let creation = NCryptCreatePersistedKey(
                    provider.0,
                    &mut key.0,
                    NCRYPT_ECDSA_P256_ALGORITHM,
                    name.as_ptr(),
                    0,
                    0,
                );
                if creation == NTE_EXISTS {
                    // Another caller already registered this name. Reopen without replacing it.
                    check(NCryptOpenKey(
                        provider.0,
                        &mut key.0,
                        name.as_ptr(),
                        0,
                        NCRYPT_SILENT_FLAG,
                    ))?;
                } else {
                    check(creation)?;
                    check(NCryptFinalizeKey(key.0, NCRYPT_SILENT_FLAG))?;
                }
            } else {
                check(status)?;
            }
        }
        Ok(Self {
            key,
            _provider: provider,
        })
    }
}

#[cfg(test)]
#[test]
fn platform_codes_keep_missing_key_separate_from_tpm_and_access_errors() {
    assert_eq!(check(NTE_BAD_KEYSET), Err(Refusal::DeviceMissing));
    assert_eq!(check(NTE_DEVICE_NOT_READY), Err(Refusal::DeviceHardware));
    assert_eq!(check(TBS_E_TPM_NOT_FOUND), Err(Refusal::DeviceHardware));
    assert_eq!(check(NTE_SILENT_CONTEXT), Err(Refusal::DeviceWindowsAccess));
    assert_eq!(check(NTE_EXISTS), Err(Refusal::Device));
}
impl DeviceKey for PlatformKey {
    fn public_point(&self) -> Result<[u8; 65], Refusal> {
        let mut blob = [0u8; 72];
        let mut size = 0;
        unsafe {
            check(NCryptExportKey(
                self.key.0,
                0,
                BCRYPT_ECCPUBLIC_BLOB,
                null(),
                blob.as_mut_ptr(),
                72,
                &mut size,
                NCRYPT_SILENT_FLAG,
            ))?;
        }
        if size != 72
            || blob[..4] != BCRYPT_ECDSA_PUBLIC_P256_MAGIC.to_le_bytes()
            || blob[4..8] != 32u32.to_le_bytes()
        {
            return Err(Refusal::Device);
        }
        let mut point = [4; 65];
        point[1..].copy_from_slice(&blob[8..]);
        Ok(point)
    }
    fn sign(&self, message: &[u8]) -> Result<[u8; 64], Refusal> {
        let digest = Sha256::digest(message);
        let mut sig = [0; 64];
        let mut size = 0;
        unsafe {
            check(NCryptSignHash(
                self.key.0,
                null(),
                digest.as_ptr(),
                32,
                sig.as_mut_ptr(),
                64,
                &mut size,
                NCRYPT_SILENT_FLAG,
            ))?;
        }
        if size != 64 {
            return Err(Refusal::Device);
        }
        Ok(sig)
    }
}

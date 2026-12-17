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
        Self::open_named(&format!("Nexora.Commercial.v1.{scope}"), create)
    }

    fn open_named(name: &str, create: bool) -> Result<Self, Refusal> {
        let name: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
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

#[cfg(test)]
#[test]
#[ignore = "Requires Windows with an initialized TPM"]
fn windows_tpm_reopens_the_same_key_and_verifies_a_signature() {
    struct ProbeKey(String);

    impl ProbeKey {
        fn remove(&self) -> Result<(), Refusal> {
            let mut key = match PlatformKey::open_named(&self.0, false) {
                Ok(key) => key,
                Err(Refusal::DeviceMissing) => return Ok(()),
                Err(error) => return Err(error),
            };
            check(unsafe { NCryptDeleteKey(key.key.0, NCRYPT_SILENT_FLAG) })?;
            key.key.0 = 0; // A successful deletion also frees the handle.
            Ok(())
        }
    }

    impl Drop for ProbeKey {
        fn drop(&mut self) {
            let _ = self.remove();
        }
    }

    let name = ProbeKey(format!("Nexora.QA.Tpm.{}", uuid::Uuid::new_v4()));
    let first =
        PlatformKey::open_named(&name.0, true).expect("Could not create the probe key in the TPM");
    let point = first.public_point().unwrap();
    drop(first);
    let reopened = PlatformKey::open_named(&name.0, false).unwrap();
    assert_eq!(reopened.public_point().unwrap(), point);
    let message = b"Nexora Windows TPM smoke test";
    let signature = reopened.sign(message).unwrap();
    let verify = |digest: &[u8]| unsafe {
        NCryptVerifySignature(
            reopened.key.0,
            null(),
            digest.as_ptr(),
            digest.len() as u32,
            signature.as_ptr(),
            signature.len() as u32,
            NCRYPT_SILENT_FLAG,
        )
    };
    assert_eq!(verify(&Sha256::digest(message)), 0);
    assert_eq!(
        verify(&Sha256::digest(b"Different message")),
        windows_sys::Win32::Foundation::NTE_BAD_SIGNATURE
    );
    drop(reopened);
    name.remove().unwrap();
    assert!(matches!(
        PlatformKey::open_named(&name.0, false),
        Err(Refusal::DeviceMissing)
    ));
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

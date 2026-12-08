use super::{Protection, Result, DEVICE, STORAGE};
use std::{
    ffi::{c_char, c_void, CString},
    path::Path,
    ptr::{self, NonNull},
};
use zeroize::Zeroizing;

const CACHE_LIMIT: usize = 16_384;

extern "C" {
    fn nexora_local_license_open(scope: *const c_char, create: i32, key: *mut *mut c_void) -> i32;
    fn nexora_local_license_release(key: *mut c_void);
    fn nexora_local_license_public(key: *mut c_void, output: *mut u8) -> i32;
    fn nexora_local_license_sign(
        key: *mut c_void,
        message: *const u8,
        length: usize,
        output: *mut u8,
    ) -> i32;
    fn nexora_local_license_read(scope: *const c_char, output: *mut u8, capacity: usize) -> i32;
    fn nexora_local_license_save(scope: *const c_char, input: *const u8, length: usize) -> i32;
}

pub(super) struct Key(NonNull<c_void>);

// The retained Swift object is immutable and its SecureEnclave signing key is Sendable.
// Rust owns the only reference and releases it after all synchronous calls return.
unsafe impl Send for Key {}

impl Drop for Key {
    fn drop(&mut self) {
        // The success path in open transfers one retained reference to this owner.
        unsafe { nexora_local_license_release(self.0.as_ptr()) }
    }
}

impl Key {
    pub fn open(scope: &str, protection: Protection, create: bool) -> Result<Option<Self>> {
        if protection != Protection::Hardware {
            return Ok(None);
        }
        let scope = CString::new(scope).map_err(|_| DEVICE)?;
        let mut key = ptr::null_mut();
        // scope and the out-parameter are valid for the duration of this call.
        match unsafe { nexora_local_license_open(scope.as_ptr(), i32::from(create), &mut key) } {
            0 => NonNull::new(key)
                .map(|key| Some(Self(key)))
                .ok_or_else(|| DEVICE.into()),
            1 => Ok(None),
            _ => Err(DEVICE.into()),
        }
    }

    pub fn public(&self) -> Result<[u8; 65]> {
        let mut public = [0; 65];
        // The native function writes exactly 65 bytes on success.
        let status = unsafe { nexora_local_license_public(self.0.as_ptr(), public.as_mut_ptr()) };
        (status == 0).then_some(public).ok_or_else(|| DEVICE.into())
    }

    pub fn sign(&self, challenge: &[u8]) -> Result<[u8; 64]> {
        let mut signature = [0; 64];
        // These buffers are live for the call and the signature has the fixed P1363 length.
        let status = unsafe {
            nexora_local_license_sign(
                self.0.as_ptr(),
                challenge.as_ptr(),
                challenge.len(),
                signature.as_mut_ptr(),
            )
        };
        (status == 0)
            .then_some(signature)
            .ok_or_else(|| DEVICE.into())
    }
}

pub(super) fn read(scope: &str, _: &Path) -> Result<Option<Vec<u8>>> {
    let scope = CString::new(scope).map_err(|_| STORAGE)?;
    let mut buffer = Zeroizing::new(vec![0; CACHE_LIMIT]);
    // The bridge checks capacity before writing the authenticated plaintext.
    let written =
        unsafe { nexora_local_license_read(scope.as_ptr(), buffer.as_mut_ptr(), buffer.len()) };
    match written {
        0 => Ok(None),
        1..=16_384 => {
            buffer.truncate(written as usize);
            Ok(Some(std::mem::take(&mut *buffer)))
        }
        _ => Err(STORAGE.into()),
    }
}

pub(super) fn save(scope: &str, _: &Path, bytes: &[u8]) -> Result<()> {
    let scope = CString::new(scope).map_err(|_| STORAGE)?;
    // The bridge reads this slice synchronously and never keeps its pointer.
    let status = unsafe { nexora_local_license_save(scope.as_ptr(), bytes.as_ptr(), bytes.len()) };
    (status == 0).then_some(()).ok_or_else(|| STORAGE.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_FIXED};
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    struct TestItems(String);

    impl Drop for TestItems {
        fn drop(&mut self) {
            let service = format!("{}.local-license.v1", self.0);
            let _ = delete_generic_password(&service, "permit");
            let _ = delete_generic_password(&service, "identity");
        }
    }

    #[test]
    #[ignore = "Requires Secure Enclave and an unlocked macOS login keychain"]
    fn hardware_identity_reopens_and_authenticates_the_cached_license() {
        let scope = TestItems(format!("com.nexora.license-test.{}", uuid::Uuid::new_v4()));
        let dir = Path::new("");
        assert!(read(&scope.0, dir).unwrap().is_none());
        assert!(save(&scope.0, dir, b"unissued").is_err());
        let public = Key::open(&scope.0, Protection::Hardware, true)
            .unwrap()
            .unwrap()
            .public()
            .unwrap();
        let reopened =
            super::super::Identity::open_for_status(&scope.0, Protection::Hardware).unwrap();
        assert_eq!(public, reopened.public);
        let nonce = b"NX-LICENSE-STATUS-V4\nlocal test challenge";
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, public)
            .verify(nonce, &reopened.sign(nonce).unwrap())
            .unwrap();

        save(&scope.0, dir, b"first permit").unwrap();
        save(&scope.0, dir, b"replacement permit").unwrap();
        assert_eq!(read(&scope.0, dir).unwrap().unwrap(), b"replacement permit");
        let service = format!("{}.local-license.v1", scope.0);
        let mut sealed = get_generic_password(&service, "permit").unwrap();
        assert_eq!(sealed.len(), b"replacement permit".len() + 28);
        sealed[12] ^= 1;
        set_generic_password(&service, "permit", &sealed).unwrap();
        assert!(read(&scope.0, dir).is_err());
    }
}

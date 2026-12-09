use super::{Protection, Result, DEVICE, STORAGE};
use core_foundation::{
    base::{CFEqual, ToVoid},
    boolean::CFBoolean,
    dictionary::CFMutableDictionary,
    error::CFError,
    number::CFNumber,
    string::{CFString, CFStringRef},
};
use security_framework::{
    access_control::{ProtectionMode, SecAccessControl},
    item::{ItemClass, ItemSearchOptions, KeyClass, Location, Reference, SearchResult},
    key::{Algorithm, GenerateKeyOptions, KeyType, SecKey, Token},
    os::macos::keychain::SecKeychain,
    passwords::{generic_password, set_generic_password_options, PasswordOptions},
};
use security_framework_sys::{
    access_control::kSecAccessControlPrivateKeyUsage,
    base::{errSecAuthFailed, errSecItemNotFound},
    item::{
        kSecAttrCanDerive, kSecAttrCanSign, kSecAttrIsPermanent, kSecAttrKeySizeInBits,
        kSecAttrKeyType, kSecAttrKeyTypeECSECPrimeRandom, kSecAttrLabel, kSecAttrTokenID,
        kSecAttrTokenIDSecureEnclave, kSecPrivateKeyAttrs, kSecUseKeychain,
    },
};
use std::path::Path;

// security-framework-sys does not expose errSecMissingEntitlement.
const MISSING_ENTITLEMENT: isize = -34018;
const SIGNING: &str = "NEXORA_LICENSE_STORAGE:macOS no concede a esta compilación acceso al Llavero protegido. Abre una copia de Nexora Piloto firmada con los permisos de Apple para activar el equipo.";
const KEY_DENIED: &str = "NEXORA_LICENSE_DEVICE:macOS denegó el uso de la clave de este equipo. Cierra Nexora Piloto y vuelve a abrir la compilación instalada.";

unsafe extern "C" {
    static kSecAttrIsExtractable: CFStringRef;
}

fn generate_software_key(
    label: &str,
    keychain: Option<&SecKeychain>,
) -> std::result::Result<SecKey, CFError> {
    let yes = CFBoolean::true_value();
    let no = CFBoolean::false_value();
    let label = CFString::new(label);
    let size = CFNumber::from(256_i32);
    // Security.framework retains these constants and all dictionary values during generation.
    let private = CFMutableDictionary::from_CFType_pairs(&unsafe {
        [
            (kSecAttrIsPermanent.cast(), yes.to_void()),
            (kSecAttrCanSign.cast(), yes.to_void()),
            (kSecAttrCanDerive.cast(), no.to_void()),
        ]
    });
    let mut parameters = CFMutableDictionary::from_CFType_pairs(&unsafe {
        [
            (
                kSecAttrKeyType.cast(),
                kSecAttrKeyTypeECSECPrimeRandom.cast(),
            ),
            (kSecAttrKeySizeInBits.cast(), size.to_void()),
            (kSecAttrLabel.cast(), label.to_void()),
            // The file-based Keychain reads this policy from the top-level dictionary.
            (kSecAttrIsExtractable.cast(), no.to_void()),
            (kSecPrivateKeyAttrs.cast(), private.to_void()),
        ]
    });
    if let Some(keychain) = keychain {
        parameters.set(unsafe { kSecUseKeychain.cast() }, keychain.to_void());
    }
    // GenerateKeyOptions cannot express a private key export policy.
    #[allow(deprecated)]
    SecKey::generate(parameters.to_immutable())
}

fn keychain_error(code: isize, fallback: &'static str) -> String {
    if code == MISSING_ENTITLEMENT {
        SIGNING.into()
    } else {
        fallback.into()
    }
}

pub(super) struct Key(SecKey);

impl Key {
    pub fn open(scope: &str, protection: Protection, create: bool) -> Result<Option<Self>> {
        let hardware = protection == Protection::Hardware;
        let label = format!(
            "{scope}.licensing.{}",
            if hardware { "enclave" } else { "software" }
        );
        let mut search = ItemSearchOptions::new();
        search
            .class(ItemClass::key())
            .key_class(KeyClass::private())
            .label(&label)
            .load_refs(true)
            .limit(1);
        if hardware {
            search.ignore_legacy_keychains();
        }
        match search.search() {
            Ok(items) => {
                if let Some(SearchResult::Ref(Reference::Key(key))) = items.into_iter().next() {
                    return Self::from_key(key, hardware).map(Some);
                }
                return Err(DEVICE.into());
            }
            Err(error) if error.code() == errSecItemNotFound => {}
            Err(error) => return Err(keychain_error(error.code() as isize, DEVICE)),
        }
        if !create {
            return Ok(None);
        }
        if !hardware {
            return generate_software_key(&label, None)
                .map(|key| Some(Self(key)))
                .map_err(|error| keychain_error(error.code(), DEVICE));
        }
        let mut options = GenerateKeyOptions::default();
        options
            .set_key_type(KeyType::ec_sec_prime_random())
            .set_size_in_bits(256)
            .set_label(label)
            .set_token(Token::SecureEnclave)
            .set_location(Location::DataProtectionKeychain)
            .set_access_control(
                SecAccessControl::create_with_protection(
                    Some(ProtectionMode::AccessibleWhenUnlockedThisDeviceOnly),
                    kSecAccessControlPrivateKeyUsage,
                )
                .map_err(|_| DEVICE)?,
            );
        match SecKey::new(&options) {
            Ok(key) => Self::from_key(key, hardware).map(Some),
            Err(error) if matches!(error.code(), -25291 | -4) => Ok(None),
            Err(error) => Err(keychain_error(error.code(), DEVICE)),
        }
    }

    fn from_key(key: SecKey, hardware: bool) -> Result<Self> {
        if hardware {
            // Both values are Core Foundation objects owned by the dictionary
            // or by Security.framework for the duration of CFEqual.
            let attributes = key.attributes();
            let is_enclave = unsafe {
                attributes
                    .find(kSecAttrTokenID.cast())
                    .is_some_and(|token| CFEqual(*token, kSecAttrTokenIDSecureEnclave.cast()) != 0)
            };
            if !is_enclave {
                return Err(DEVICE.into());
            }
        }
        Ok(Self(key))
    }

    pub fn public(&self) -> Result<[u8; 65]> {
        self.0
            .public_key()
            .and_then(|key| key.external_representation())
            .ok_or_else(|| DEVICE.to_string())?
            .bytes()
            .try_into()
            .map_err(|_| DEVICE.into())
    }

    pub fn sign(&self, message: &[u8]) -> Result<[u8; 64]> {
        let der = self
            .0
            .create_signature(Algorithm::ECDSASignatureMessageX962SHA256, message)
            .map_err(|error| {
                if error.code() == errSecAuthFailed as isize {
                    KEY_DENIED.into()
                } else {
                    keychain_error(error.code(), DEVICE)
                }
            })?;
        fixed_signature(&der).ok_or_else(|| DEVICE.into())
    }
}

// Security.framework emits short-form DER integers for the two P-256 scalars.
// The wire protocol uses the fixed-width IEEE P1363 representation.
fn fixed_signature(der: &[u8]) -> Option<[u8; 64]> {
    fn integer<'a>(input: &mut &'a [u8]) -> Option<&'a [u8]> {
        let [2, length, rest @ ..] = *input else {
            return None;
        };
        let (value, remaining) = rest.split_at_checked(*length as usize)?;
        let (first, tail) = value.split_first()?;
        let value = match *first {
            0 if tail.first().is_some_and(|byte| *byte >= 128) => tail,
            1..=127 => value,
            _ => return None,
        };
        *input = remaining;
        (value.len() <= 32).then_some(value)
    }
    let [0x30, size, rest @ ..] = der else {
        return None;
    };
    let mut rest = rest;
    if usize::from(*size) != rest.len() {
        return None;
    }
    let r = integer(&mut rest)?;
    let s = integer(&mut rest)?;
    if !rest.is_empty() {
        return None;
    }
    let mut output = [0; 64];
    output[32 - r.len()..32].copy_from_slice(r);
    output[64 - s.len()..].copy_from_slice(s);
    Some(output)
}

fn password(scope: &str) -> PasswordOptions {
    let mut options = PasswordOptions::new_generic_password(scope, "nexora-license-v1");
    options.use_protected_keychain();
    options.set_access_synchronized(Some(false));
    options
}

pub(super) fn read(scope: &str, _: &Path) -> Result<Option<Vec<u8>>> {
    match generic_password(password(scope)) {
        Ok(value) if value.len() <= 16_384 => Ok(Some(value)),
        Err(error) if error.code() == errSecItemNotFound => Ok(None),
        Err(error) => Err(keychain_error(error.code() as isize, STORAGE)),
        Ok(_) => Err(STORAGE.into()),
    }
}

pub(super) fn save(scope: &str, _: &Path, bytes: &[u8]) -> Result<()> {
    set_generic_password_options(bytes, password(scope))
        .map_err(|error| keychain_error(error.code() as isize, STORAGE))
}

#[cfg(test)]
mod tests {
    use super::*;
    use core_foundation::base::TCFType;
    use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_FIXED};
    use security_framework::os::macos::keychain::CreateOptions;
    use security_framework_sys::base::SecKeychainRef;

    struct TestKeychain(SecKeychain);

    impl Drop for TestKeychain {
        fn drop(&mut self) {
            unsafe extern "C" {
                fn SecKeychainDelete(keychain: SecKeychainRef) -> i32;
            }
            // Only the isolated keychain created for this test is deleted.
            unsafe { SecKeychainDelete(self.0.as_concrete_TypeRef()) };
        }
    }

    #[test]
    fn new_software_identity_stays_non_exportable_after_reopening_the_keychain() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("nexora-test.keychain");
        let keychain = TestKeychain(
            CreateOptions::new()
                .password("test keychain")
                .create(path)
                .unwrap(),
        );
        let label = "Nexora test license";
        let key = Key(generate_software_key(label, Some(&keychain.0)).unwrap());
        let expected = key.public().unwrap();
        assert!(key.0.external_representation().is_none());
        drop(key);

        let results = ItemSearchOptions::new()
            .keychains(std::slice::from_ref(&keychain.0))
            .class(ItemClass::key())
            .key_class(KeyClass::private())
            .label(label)
            .load_refs(true)
            .limit(1)
            .search()
            .unwrap();
        let [SearchResult::Ref(Reference::Key(key))] = &results[..] else {
            panic!("The protected private key must be recoverable by label");
        };
        assert!(key.external_representation().is_none());
        let key = Key(key.clone());
        assert_eq!(key.public().unwrap(), expected);
        let message = b"Nexora key continuity";
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, expected)
            .verify(message, &key.sign(message).unwrap())
            .unwrap();
    }

    #[test]
    fn missing_keychain_entitlement_reports_signing_requirements() {
        let error = keychain_error(MISSING_ENTITLEMENT, DEVICE);
        let ipc_error = crate::CommandError::from(error);
        assert_eq!(ipc_error.code, "LICENSE_STORAGE");
        assert!(ipc_error.message.contains("Llavero protegido"));
        assert!(!ipc_error.committed);
        assert_eq!(keychain_error(errSecAuthFailed as isize, STORAGE), STORAGE);
    }

    #[test]
    fn security_framework_signatures_match_the_fixed_width_device_protocol() {
        let mut options = GenerateKeyOptions::default();
        options
            .set_key_type(KeyType::ec_sec_prime_random())
            .set_size_in_bits(256);
        let key = Key(SecKey::new(&options).unwrap());
        let mut identity = super::super::Identity::from_key(key, Protection::Software).unwrap();
        let public = UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, identity.public);
        for sample in 0_u8..16 {
            let challenge = [sample; 32];
            let signature = identity.sign(&challenge).unwrap();
            public.verify(&challenge, &signature).unwrap();
        }
        let other = Key(SecKey::new(&options).unwrap());
        identity.public = other.public().unwrap();
        assert_eq!(identity.sign(b"status").unwrap_err(), DEVICE);
    }

    #[test]
    #[ignore = "Requiere un Mac con Secure Enclave"]
    fn secure_enclave_proves_device_key_possession_with_a_temporary_key() {
        let access_control = SecAccessControl::create_with_protection(
            Some(ProtectionMode::AccessibleWhenUnlockedThisDeviceOnly),
            kSecAccessControlPrivateKeyUsage,
        )
        .unwrap();
        let mut options = GenerateKeyOptions::default();
        options
            .set_key_type(KeyType::ec_sec_prime_random())
            .set_size_in_bits(256)
            .set_token(Token::SecureEnclave)
            .set_access_control(access_control);
        let key = Key::from_key(SecKey::new(&options).unwrap(), true).unwrap();
        let public = UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, key.public().unwrap());
        let challenge = b"Comprobacion temporal de la clave de Nexora";
        public
            .verify(challenge, &key.sign(challenge).unwrap())
            .unwrap();
    }
}

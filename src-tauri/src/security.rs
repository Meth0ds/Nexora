use crate::domain::Result;
use argon2::{Algorithm, Argon2, Block, Params, Version};
use chacha20poly1305::{
    aead::{AeadInPlace, KeyInit},
    Tag, XChaCha20Poly1305, XNonce,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use unicode_normalization::{is_nfc_quick, is_nfd_quick, IsNormalized, UnicodeNormalization};
use uuid::Uuid;
use zeroize::Zeroizing;

pub(crate) type Key = Zeroizing<[u8; 32]>;
const VERSION: u8 = 1;
const NFC_ENVELOPE: u8 = 2;
const MAX_PASSWORD_BYTES: usize = 1024;
const MAX_PASSWORD_INPUT_BYTES: usize = MAX_PASSWORD_BYTES * 4;
#[cfg(any(feature = "desktop", test))]
const PASSWORD_LENGTH: &str =
    "La contraseña debe tener al menos 15 caracteres y ocupar como máximo 1024 bytes.";
const ACTIVE: &str = "book-protection.json";
#[cfg(any(feature = "desktop", test))]
const INTENT: &str = "book-protection-pending.json";
const MAGIC: &[u8; 8] = b"NXBK\r\n\x1a\n";
const MAX_METADATA: usize = 4096;
#[cfg(any(feature = "desktop", test))]
const LEGACY_FILES: [&str; 4] = [
    "nexora.sqlite-wal",
    "nexora.sqlite-shm",
    "nexora.sqlite-journal",
    "nexora.sqlite",
];
const LEGACY_GUARD: &[u8] =
    b"Este libro requiere una version de Nexora compatible con la proteccion del libro.\n";
pub(crate) const LOCKED: &str = "NEXORA_BOOK_LOCKED:Desbloquea el libro para continuar.";
#[cfg(feature = "desktop")]
pub(crate) const BUSY: &str = "NEXORA_SECURITY_BUSY:Espera a que termine la operación en curso.";
pub(crate) const BAD_CREDENTIAL: &str =
    "NEXORA_BAD_CREDENTIAL:La contraseña o clave de emergencia no es correcta.";
pub(crate) const CREDENTIAL_REQUIRED: &str =
    "NEXORA_CREDENTIAL_REQUIRED:Introduce la contraseña o clave de emergencia de esta copia.";
pub(crate) const DAMAGED: &str =
    "NEXORA_SECURITY_DAMAGED:El archivo está incompleto o dañado. Selecciona una copia válida.";
pub(crate) const FORMAT: &str =
    "NEXORA_SECURITY_FORMAT:Actualiza Nexora para abrir este formato de protección.";
#[cfg(feature = "desktop")]
pub(crate) const COMMITTED_CLEANUP: &str =
    "NEXORA_WRITE_COMMITTED:Se guardó el cambio. Reinicia Nexora para completar la limpieza de los archivos anteriores.";
#[cfg(feature = "desktop")]
pub(crate) const CANCELLED: &str = "NEXORA_SECURITY_CANCELLED:Se ha cancelado la operación.";

pub(crate) fn io_error(error: io::Error) -> String {
    let hint = match error.kind() {
        io::ErrorKind::PermissionDenied => {
            "Revisa los permisos de la carpeta y cierra otros programas que utilicen el archivo."
        }
        io::ErrorKind::StorageFull => "Libera espacio en el disco y vuelve a intentarlo.",
        io::ErrorKind::NotFound => "Comprueba que el archivo y su carpeta siguen disponibles.",
        _ => "Comprueba el espacio libre, los permisos y la conexión con la unidad.",
    };
    format!("NEXORA_SECURITY_IO:{hint} ({:?})", error.kind())
}

pub(crate) fn storage_error(error: String) -> String {
    if error.starts_with("NEXORA_") {
        return error;
    }
    match sqlite_primary_code(&error) {
        Some(13) => "NEXORA_SECURITY_IO:Libera espacio en el disco y vuelve a intentarlo.",
        Some(5 | 6) => "NEXORA_SECURITY_IO:Otro proceso está utilizando el libro. Cierra la otra aplicación y vuelve a intentarlo.",
        Some(3 | 8 | 10 | 14) => "NEXORA_SECURITY_IO:Revisa los permisos, el espacio y la carpeta de datos.",
        _ => DAMAGED,
    }.into()
}

fn sqlite_primary_code(error: &str) -> Option<u32> {
    error
        .split_once("(code: ")
        .and_then(|(_, rest)| rest.split_once(')'))
        .and_then(|(code, _)| code.parse::<u32>().ok())
        .map(|code| code & 0xff)
}

#[cfg(feature = "desktop")]
pub(crate) fn confirms_book_damage(error: &str) -> bool {
    error == DAMAGED
        || error.starts_with("NEXORA_INVALID_DATA:")
        || matches!(sqlite_primary_code(error), Some(11 | 26))
}

#[cfg(feature = "desktop")]
pub(crate) fn recovery_read_error(error: String) -> String {
    match storage_error(error) {
        error if error == DAMAGED => "NEXORA_SECURITY_IO:No se pudo comprobar el libro actual. Revisa el acceso a la carpeta y vuelve a intentarlo.".into(),
        error => error,
    }
}

#[cfg(any(feature = "desktop", test))]
pub(crate) fn random<const N: usize>() -> Result<Zeroizing<[u8; N]>> {
    let mut value = Zeroizing::new([0; N]);
    getrandom::fill(&mut *value)
        .map_err(|_| "No se ha podido obtener aleatoriedad segura del sistema.")?;
    Ok(value)
}

fn write_password(
    characters: impl Iterator<Item = char>,
    buffer: &mut [u8; MAX_PASSWORD_BYTES],
) -> Option<&str> {
    let mut length = 0;
    for character in characters {
        let next = length + character.len_utf8();
        character.encode_utf8(buffer.get_mut(length..next)?);
        length = next;
    }
    std::str::from_utf8(&buffer[..length]).ok()
}

fn nfc_password<'a>(value: &'a str, buffer: &'a mut [u8; MAX_PASSWORD_BYTES]) -> Option<&'a str> {
    if is_nfc_quick(value.chars()) == IsNormalized::Yes {
        return (value.len() <= MAX_PASSWORD_BYTES).then_some(value);
    }
    write_password(value.nfc(), buffer)
}

fn password_key(value: &str, salt: &[u8; 16]) -> Result<Key> {
    if value.len() > MAX_PASSWORD_BYTES || value.is_empty() {
        return Err(BAD_CREDENTIAL.into());
    }
    let parameters =
        Params::new(64 * 1024, 3, 4, Some(32)).map_err(|_| "Perfil de cifrado inválido.")?;
    let count = parameters.block_count();
    let mut memory = Zeroizing::new(Vec::new());
    memory.try_reserve_exact(count).map_err(|_| {
        "NEXORA_SECURITY_IO:Cierra otras aplicaciones para liberar memoria y vuelve a intentarlo."
    })?;
    memory.resize(count, Block::default());
    let mut key = Zeroizing::new([0; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, parameters)
        .hash_password_into_with_memory(value.as_bytes(), salt, &mut *key, memory.as_mut_slice())
        .map_err(|_| "No se ha podido verificar la contraseña.")?;
    Ok(key)
}

#[cfg(any(feature = "desktop", test))]
fn hex(bytes: &[u8]) -> Zeroizing<String> {
    use std::fmt::Write as _;
    let mut encoded = Zeroizing::new(String::with_capacity(bytes.len() * 2));
    for byte in bytes {
        write!(&mut *encoded, "{byte:02X}").expect("writing to String");
    }
    encoded
}

pub(crate) fn sqlcipher_key(key: &Key) -> Zeroizing<[u8; 67]> {
    const DIGITS: &[u8; 16] = b"0123456789ABCDEF";
    let mut encoded = Zeroizing::new([0; 67]);
    encoded[..2].copy_from_slice(b"x'");
    encoded[66] = b'\'';
    for (pair, &byte) in encoded[2..66]
        .as_chunks_mut::<2>()
        .0
        .iter_mut()
        .zip(key.iter())
    {
        pair[0] = DIGITS[usize::from(byte >> 4)];
        pair[1] = DIGITS[usize::from(byte & 0x0f)];
    }
    encoded
}

fn recovery_checksum(key: &[u8; 32]) -> [u8; 2] {
    let mut hash = Sha256::new();
    hash.update(b"Nexora recovery code v1");
    hash.update(key);
    let digest = Zeroizing::new(<[u8; 32]>::from(hash.finalize()));
    [digest[0], digest[1]]
}

#[cfg(any(feature = "desktop", test))]
pub(crate) fn recovery_code() -> Result<Zeroizing<String>> {
    let key = random::<32>()?;
    let encoded = hex(&*key);
    let check = hex(&recovery_checksum(&key));
    let mut code = Zeroizing::new(String::with_capacity(84));
    for chunk in encoded.as_bytes().as_chunks::<4>().0 {
        code.push_str(std::str::from_utf8(chunk).expect("hex"));
        code.push('-');
    }
    code.push_str(&check);
    Ok(code)
}

fn recovery_key(code: &str) -> Result<Key> {
    if code.len() > 160 {
        return Err(BAD_CREDENTIAL.into());
    }
    let mut cleaned = Zeroizing::new([0u8; 68]);
    let mut count = 0;
    for byte in code
        .bytes()
        .filter(|b| *b != b'-' && !b.is_ascii_whitespace())
    {
        let digit = (byte as char).to_digit(16).ok_or(BAD_CREDENTIAL)?;
        *cleaned.get_mut(count).ok_or(BAD_CREDENTIAL)? = digit as u8;
        count += 1;
    }
    if count != cleaned.len() {
        return Err(BAD_CREDENTIAL.into());
    }
    let mut key = Zeroizing::new([0; 32]);
    for (byte, digits) in key.iter_mut().zip(cleaned.as_chunks::<2>().0) {
        *byte = (digits[0] << 4) | digits[1];
    }
    let checksum = recovery_checksum(&key);
    if checksum
        != [
            (cleaned[64] << 4) | cleaned[65],
            (cleaned[66] << 4) | cleaned[67],
        ]
    {
        return Err(BAD_CREDENTIAL.into());
    }
    Ok(key)
}

#[cfg(feature = "desktop")]
pub(crate) fn recovery_fingerprint(code: &str) -> Result<[u8; 32]> {
    let key = recovery_key(code)?;
    let mut hash = Sha256::new();
    hash.update(b"Nexora temporary recovery confirmation v1");
    hash.update(key.as_slice());
    Ok(hash.finalize().into())
}

#[cfg(feature = "desktop")]
pub(crate) fn confirm_recovery(expected: &str, actual: &str) -> Result<()> {
    const MISMATCH: &str = "La clave de emergencia no coincide con la que guardaste.";
    let actual = recovery_key(actual).map_err(|_| MISMATCH)?;
    if recovery_key(expected)? != actual {
        return Err(MISMATCH.into());
    }
    Ok(())
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Slot {
    nonce: [u8; 24],
    wrapped: Vec<u8>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Envelope {
    version: u8,
    id: Uuid,
    salt: [u8; 16],
    password: Slot,
    recovery: Slot,
}

impl Envelope {
    fn aad(&self, recovery: bool) -> Vec<u8> {
        let mut context = b"Nexora book key".to_vec();
        context.extend([self.version, u8::from(recovery)]);
        context.extend_from_slice(self.id.as_bytes());
        context.extend_from_slice(&self.salt);
        context
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) fn new(password: &str, code: &str) -> Result<(Self, Key)> {
        if password.len() > MAX_PASSWORD_INPUT_BYTES {
            return Err(BAD_CREDENTIAL.into());
        }
        let mut buffer = Zeroizing::new([0; MAX_PASSWORD_BYTES]);
        let password = nfc_password(password, &mut buffer).ok_or(PASSWORD_LENGTH)?;
        if password.chars().count() < 15 {
            return Err(PASSWORD_LENGTH.into());
        }
        Self::seal(password, code, NFC_ENVELOPE)
    }

    #[cfg(any(feature = "desktop", test))]
    fn seal(password: &str, code: &str, version: u8) -> Result<(Self, Key)> {
        let key = random::<32>()?;
        let mut envelope = Self {
            version,
            id: Uuid::new_v4(),
            salt: *random()?,
            password: Slot {
                nonce: *random()?,
                wrapped: Vec::new(),
            },
            recovery: Slot {
                nonce: *random()?,
                wrapped: Vec::new(),
            },
        };
        for (recovery, wrapping) in [
            (false, password_key(password, &envelope.salt)?),
            (true, recovery_key(code)?),
        ] {
            let aad = envelope.aad(recovery);
            let slot = if recovery {
                &mut envelope.recovery
            } else {
                &mut envelope.password
            };
            let mut encrypted = key.clone();
            let tag = XChaCha20Poly1305::new((&*wrapping).into())
                .encrypt_in_place_detached(XNonce::from_slice(&slot.nonce), &aad, &mut *encrypted)
                .map_err(|_| "No se ha podido proteger la clave del libro.")?;
            slot.wrapped.reserve_exact(encrypted.len() + tag.len());
            slot.wrapped.extend_from_slice(&*encrypted);
            slot.wrapped.extend_from_slice(&tag);
        }
        Ok((envelope, key))
    }

    fn validate(&self) -> Result<()> {
        if !matches!(self.version, VERSION | NFC_ENVELOPE) {
            return Err(FORMAT.into());
        }
        if self.password.wrapped.len() != 48 || self.recovery.wrapped.len() != 48 {
            return Err(DAMAGED.into());
        }
        Ok(())
    }

    pub(crate) fn unlock(&self, credential: &str, recovery: bool) -> Result<Key> {
        self.validate()?;
        if recovery {
            return self.unwrap_key(recovery_key(credential)?, true);
        }
        if credential.len() > MAX_PASSWORD_INPUT_BYTES {
            return Err(BAD_CREDENTIAL.into());
        }

        if self.version == NFC_ENVELOPE {
            let mut buffer = Zeroizing::new([0; MAX_PASSWORD_BYTES]);
            let password = nfc_password(credential, &mut buffer).ok_or(BAD_CREDENTIAL)?;
            return self.unwrap_key(password_key(password, &self.salt)?, false);
        }

        // Version 1 used raw input. Try it first to preserve all existing passwords,
        // then try the common canonical forms used when typing on another platform.
        let exact =
            password_key(credential, &self.salt).and_then(|key| self.unwrap_key(key, false));
        if exact
            .as_ref()
            .err()
            .is_none_or(|error| error != BAD_CREDENTIAL)
        {
            return exact;
        }
        let mut nfc_buffer = Zeroizing::new([0; MAX_PASSWORD_BYTES]);
        let nfc = nfc_password(credential, &mut nfc_buffer);
        if let Some(password) = nfc.filter(|password| *password != credential) {
            let result =
                password_key(password, &self.salt).and_then(|key| self.unwrap_key(key, false));
            if result
                .as_ref()
                .err()
                .is_none_or(|error| error != BAD_CREDENTIAL)
            {
                return result;
            }
        }
        if is_nfd_quick(credential.chars()) != IsNormalized::Yes {
            let mut nfd_buffer = Zeroizing::new([0; MAX_PASSWORD_BYTES]);
            if let Some(password) = write_password(credential.nfd(), &mut nfd_buffer)
                .filter(|password| *password != credential && Some(*password) != nfc)
            {
                return self.unwrap_key(password_key(password, &self.salt)?, false);
            }
        }
        exact
    }

    fn unwrap_key(&self, wrapping: Key, recovery: bool) -> Result<Key> {
        let slot = if recovery {
            &self.recovery
        } else {
            &self.password
        };
        let mut key = Zeroizing::new([0; 32]);
        // The envelope was validated before either slot reached this method.
        let (ciphertext, tag) = slot.wrapped.split_at(key.len());
        key.copy_from_slice(ciphertext);
        XChaCha20Poly1305::new((&*wrapping).into())
            .decrypt_in_place_detached(
                XNonce::from_slice(&slot.nonce),
                &self.aad(recovery),
                &mut *key,
                Tag::from_slice(tag),
            )
            .map_err(|_| BAD_CREDENTIAL)?;
        Ok(key)
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Generation {
    version: u8,
    id: Uuid,
    pub(crate) envelope: Option<Envelope>,
}

impl Generation {
    #[cfg(any(feature = "desktop", test))]
    pub(crate) fn record_pending(&self, directory: &Path) -> Result<()> {
        // Keep the previous intent until its unpublished files have been removed.
        // Explicit recovery can replace damaged metadata without guessing which file it referenced.
        if let Ok(current) = Self::load(directory) {
            Self::resume(directory, current.as_ref())?;
        }
        let bytes = serde_json::to_vec(&self.id).map_err(|_| DAMAGED)?;
        replace(directory, &directory.join(INTENT), &bytes).map_err(|error| {
            if error.starts_with("NEXORA_WRITE_COMMITTED:") {
                "NEXORA_SECURITY_IO:No se ha podido confirmar el inicio del cambio. Vuelve a intentarlo.".into()
            } else {
                error
            }
        })
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) fn finish_pending(directory: &Path) -> Result<()> {
        remove(&directory.join(INTENT))?;
        sync_directory(directory).map_err(io_error)
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) fn resume(directory: &Path, current: Option<&Self>) -> Result<Option<&'static str>> {
        let file = match File::open(directory.join(INTENT)) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(io_error(e)),
        };
        let mut bytes = Vec::new();
        file.take(80).read_to_end(&mut bytes).map_err(io_error)?;
        let id = serde_json::from_slice(&bytes).map_err(|_| DAMAGED)?;
        if let Some(generation) = current.filter(|generation| generation.id == id) {
            // Confirm that the published file is present before deleting its predecessor.
            generation.check_published_image(directory)?;
            generation.sync_image(directory)?;
            File::options()
                .write(true)
                .open(directory.join(ACTIVE))
                .and_then(|file| sync_file_durable(&file))
                .map_err(io_error)?;
            sync_directory(directory).map_err(io_error)?;
            generation.cleanup(directory)?;
            Self::finish_pending(directory)?;
            return Ok(Some(
                "Se guardó el último cambio de seguridad antes de que Nexora se cerrara.",
            ));
        }
        Self {
            id,
            version: VERSION,
            envelope: None,
        }
        .rollback(directory)?;
        Ok(Some(
            "La última operación de seguridad se interrumpió. Se conserva el libro anterior.",
        ))
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) fn new(envelope: Option<Envelope>) -> Self {
        Self {
            version: VERSION,
            id: Uuid::new_v4(),
            envelope,
        }
    }

    pub(crate) fn load(directory: &Path) -> Result<Option<Self>> {
        let file = match File::open(directory.join(ACTIVE)) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                if File::open(directory.join("nexora.sqlite"))
                    .ok()
                    .is_some_and(|file| {
                        let mut bytes = Vec::new();
                        file.take(LEGACY_GUARD.len() as u64 + 1)
                            .read_to_end(&mut bytes)
                            .is_ok()
                            && bytes == LEGACY_GUARD
                    })
                {
                    return Err(DAMAGED.into());
                }
                return Ok(None);
            }
            Err(error) => return Err(io_error(error)),
        };
        let mut bytes = Vec::new();
        file.take(MAX_METADATA as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(io_error)?;
        if bytes.len() > MAX_METADATA {
            return Err(DAMAGED.into());
        }
        let value: Self = decode_metadata(&bytes, &[VERSION])?;
        if let Some(envelope) = &value.envelope {
            envelope.validate()?;
        }
        Ok(Some(value))
    }

    pub(crate) fn path(&self, directory: &Path) -> PathBuf {
        directory.join(format!("book-{}.sqlite", self.id))
    }

    // At startup a corrupt database may be impossible to export through
    // SQLite. Preserve its raw files and metadata before replacing it.
    #[cfg(feature = "desktop")]
    pub(crate) fn preserve_recovery_source(directory: &Path) -> Result<()> {
        let recovery = directory.join("recovery");
        fs::create_dir_all(&recovery).map_err(io_error)?;
        let stage = tempfile::Builder::new()
            .prefix("libro-original-")
            .tempdir_in(&recovery)
            .map_err(io_error)?;
        for item in fs::read_dir(directory).map_err(io_error)? {
            let item = item.map_err(io_error)?;
            let filename = item.file_name();
            let Some(name) = filename.to_str() else {
                continue;
            };
            let generation = name
                .strip_prefix("book-")
                .and_then(|name| name.split_once(".sqlite"))
                .is_some_and(|(id, suffix)| {
                    Uuid::parse_str(id).is_ok()
                        && ["", "-wal", "-shm", "-journal"].contains(&suffix)
                });
            if name != ACTIVE && !LEGACY_FILES.contains(&name) && !generation {
                continue;
            }
            if !item.file_type().map_err(io_error)?.is_file() {
                return Err(DAMAGED.into());
            }
            let destination = stage.path().join(filename);
            fs::copy(item.path(), &destination).map_err(io_error)?;
            let file = File::options()
                .write(true)
                .open(destination)
                .map_err(io_error)?;
            sync_file_durable(&file).map_err(io_error)?;
        }
        sync_directory(stage.path()).map_err(io_error)?;
        let _ = stage.keep();
        sync_directory(&recovery).map_err(io_error)
    }

    #[cfg(any(feature = "desktop", test))]
    fn check_published_image(&self, directory: &Path) -> Result<()> {
        let mut file = File::open(self.path(directory)).map_err(io_error)?;
        let size = file.metadata().map_err(io_error)?.len();
        let mut header = [0; 16];
        file.read_exact(&mut header).map_err(|_| DAMAGED)?;
        if size < 4096
            || size % 4096 != 0
            || header == [0; 16]
            || (header == *b"SQLite format 3\0") == self.envelope.is_some()
        {
            return Err(DAMAGED.into());
        }
        Ok(())
    }

    #[cfg(any(feature = "desktop", test))]
    fn sync_image(&self, directory: &Path) -> Result<()> {
        File::options()
            .write(true)
            .open(self.path(directory))
            .and_then(|file| sync_file_durable(&file))
            .map_err(io_error)
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) fn publish(&self, directory: &Path) -> Result<()> {
        self.sync_image(directory)?;
        sync_directory(directory).map_err(io_error)?;
        let bytes = serde_json::to_vec(self).map_err(|_| DAMAGED)?;
        replace(directory, &directory.join(ACTIVE), &bytes)
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) fn rollback(&self, directory: &Path) -> Result<()> {
        self.discard(directory)?;
        Self::finish_pending(directory)
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) fn discard(&self, directory: &Path) -> Result<()> {
        let file = self.path(directory);
        for suffix in ["-wal", "-shm", "-journal"] {
            let mut path = file.as_os_str().to_os_string();
            path.push(suffix);
            remove(Path::new(&path))?;
        }
        remove(&file)
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) fn cleanup(&self, directory: &Path) -> Result<()> {
        let legacy = directory.join("nexora.sqlite");
        for path in LEGACY_FILES.iter().take(3) {
            remove(&directory.join(path))?;
        }
        let mut header = [0; LEGACY_GUARD.len()];
        let guarded = File::open(&legacy)
            .ok()
            .is_some_and(|mut file| file.read_exact(&mut header).is_ok() && header == LEGACY_GUARD);
        if !guarded {
            replace(directory, &legacy, LEGACY_GUARD)?;
        }
        for entry in fs::read_dir(directory).map_err(io_error)? {
            let path = entry.map_err(io_error)?.path();
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default();
            let Some((id, suffix)) = name
                .strip_prefix("book-")
                .and_then(|n| n.split_once(".sqlite"))
            else {
                continue;
            };
            if Uuid::parse_str(id).is_ok_and(|id| id != self.id)
                && ["", "-wal", "-shm", "-journal"].contains(&suffix)
            {
                remove(&path)?;
            }
        }
        sync_directory(directory).map_err(io_error)
    }
}

#[cfg(any(feature = "desktop", test))]
fn remove(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(io_error(error)),
    }
}

fn decode_metadata<T: serde::de::DeserializeOwned>(bytes: &[u8], versions: &[u8]) -> Result<T> {
    let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| DAMAGED)?;
    match value.get("version").and_then(serde_json::Value::as_u64) {
        Some(version)
            if versions
                .iter()
                .any(|allowed| u64::from(*allowed) == version) => {}
        Some(_) => return Err(FORMAT.into()),
        None => return Err(DAMAGED.into()),
    }
    serde_json::from_value(value).map_err(|_| DAMAGED.into())
}

pub(crate) fn sync_file_durable(file: &File) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        // The descriptor belongs to the borrowed file for the duration of the call.
        loop {
            if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_FULLFSYNC) } == 0 {
                return Ok(());
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                return Err(error);
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    file.sync_all()
}

#[cfg(unix)]
pub(crate) fn sync_directory(directory: &Path) -> io::Result<()> {
    File::open(directory)?.sync_all()
}
#[cfg(not(unix))]
pub(crate) fn sync_directory(_: &Path) -> io::Result<()> {
    Ok(())
}

pub(crate) fn replace(directory: &Path, target: &Path, bytes: &[u8]) -> Result<()> {
    let mut temporary = tempfile::NamedTempFile::new_in(directory).map_err(io_error)?;
    temporary
        .write_all(bytes)
        .and_then(|()| sync_file_durable(temporary.as_file()))
        .map_err(io_error)?;
    move_file(temporary.path(), target)?;
    if sync_directory(directory).is_err() {
        return Err("NEXORA_WRITE_COMMITTED:El cambio quedó visible, pero no se pudo confirmar su persistencia. Reinicia Nexora para comprobar el estado.".into());
    }
    Ok(())
}

#[cfg(not(windows))]
pub(crate) fn move_file(source: &Path, target: &Path) -> Result<()> {
    fs::rename(source, target).map_err(io_error)
}
#[cfg(windows)]
pub(crate) fn move_file(source: &Path, target: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>()
    };
    // The null-terminated path buffers remain valid for the duration of the call.
    let result = unsafe {
        MoveFileExW(
            wide(source).as_ptr(),
            wide(target).as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if result == 0 {
        Err(io_error(io::Error::last_os_error()))
    } else {
        Ok(())
    }
}

pub(crate) fn read_backup(file: &mut File) -> Result<Option<Envelope>> {
    let mut magic = [0; MAGIC.len()];
    match file.read_exact(&mut magic) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Err(DAMAGED.into()),
        Err(e) => return Err(io_error(e)),
    }
    if &magic != MAGIC {
        return Ok(None);
    }
    let mut size = [0; 4];
    file.read_exact(&mut size).map_err(|_| DAMAGED)?;
    let size = u32::from_le_bytes(size) as usize;
    if size > MAX_METADATA {
        return Err(DAMAGED.into());
    }
    let mut bytes = vec![0; size];
    file.read_exact(&mut bytes).map_err(|_| DAMAGED)?;
    let envelope: Envelope = decode_metadata(&bytes, &[VERSION, NFC_ENVELOPE])?;
    envelope.validate()?;
    Ok(Some(envelope))
}

pub(crate) fn pack_backup(
    stage: tempfile::TempDir,
    destination: &Path,
    envelope: &Envelope,
) -> Result<()> {
    let header = backup_header(envelope)?;
    let packed = write_backup(&stage, destination, &header)?;
    move_file(packed.path(), destination)?;
    sync_directory(destination.parent().unwrap()).map_err(io_error)
}

#[cfg(feature = "desktop")]
pub(crate) fn content_hash(reader: &mut impl Read) -> Result<[u8; 32]> {
    let mut digest = Sha256::new();
    let mut buffer = Zeroizing::new(vec![0; 64 * 1024]);
    loop {
        let count = reader.read(&mut buffer).map_err(io_error)?;
        if count == 0 {
            return Ok(digest.finalize().into());
        }
        digest.update(&buffer[..count]);
    }
}

#[cfg(feature = "desktop")]
pub(crate) struct VerifiedBackup {
    file: tempfile::NamedTempFile,
    destination: PathBuf,
    hash: [u8; 32],
}

#[cfg(feature = "desktop")]
impl VerifiedBackup {
    pub(crate) fn publish(self) -> Result<[u8; 32]> {
        self.file
            .persist_noclobber(&self.destination)
            .map_err(|error| io_error(error.error))?;
        sync_directory(self.destination.parent().unwrap()).map_err(io_error)?;
        Ok(self.hash)
    }
}

#[cfg(feature = "desktop")]
pub(crate) fn prepare_verified_backup(
    stage: tempfile::TempDir,
    destination: PathBuf,
    envelope: &Envelope,
) -> Result<VerifiedBackup> {
    let header = backup_header(envelope)?;
    let file = write_backup(&stage, &destination, &header)?;
    let hash = content_hash(&mut file.reopen().map_err(io_error)?)?;
    let image = File::open(stage.path().join("snapshot.sqlite")).map_err(io_error)?;
    if hash != content_hash(&mut header.as_slice().chain(image))? {
        return Err(DAMAGED.into());
    }
    Ok(VerifiedBackup {
        file,
        destination,
        hash,
    })
}

fn backup_header(envelope: &Envelope) -> Result<Vec<u8>> {
    let metadata = serde_json::to_vec(envelope).map_err(|_| DAMAGED)?;
    let mut header = Vec::with_capacity(MAGIC.len() + 4 + metadata.len());
    header.extend_from_slice(MAGIC);
    header.extend_from_slice(&(metadata.len() as u32).to_le_bytes());
    header.extend_from_slice(&metadata);
    Ok(header)
}

fn write_backup(
    stage: &tempfile::TempDir,
    destination: &Path,
    header: &[u8],
) -> Result<tempfile::NamedTempFile> {
    for filename in ["snapshot.sqlite-wal", "snapshot.sqlite-journal"] {
        if stage.path().join(filename).try_exists().map_err(io_error)? {
            return Err(
                "NEXORA_SECURITY_IO:La copia temporal todavía contiene un diario de SQLite.".into(),
            );
        }
    }
    let mut source = File::open(stage.path().join("snapshot.sqlite")).map_err(io_error)?;
    let mut packed =
        tempfile::NamedTempFile::new_in(destination.parent().expect("backup directory"))
            .map_err(io_error)?;
    packed
        .write_all(header)
        .and_then(|_| io::copy(&mut source, &mut packed))
        .and_then(|_| sync_file_durable(packed.as_file()))
        .map_err(io_error)?;
    Ok(packed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(feature = "desktop")]
    fn recovery_preserves_the_original_database_wal_and_metadata() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let generation = Generation::new(None);
        let filename = generation.path(root).file_name().unwrap().to_os_string();
        let wal = format!("{}-wal", filename.to_string_lossy());
        fs::write(root.join(&filename), b"base original danada").unwrap();
        fs::write(root.join(&wal), b"cambios recientes").unwrap();
        fs::write(root.join(ACTIVE), b"metadatos originales").unwrap();
        Generation::preserve_recovery_source(root).unwrap();
        let preserved = fs::read_dir(root.join("recovery"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert_eq!(
            fs::read(preserved.join(&filename)).unwrap(),
            b"base original danada"
        );
        assert_eq!(
            fs::read(preserved.join(&wal)).unwrap(),
            b"cambios recientes"
        );
        assert_eq!(
            fs::read(preserved.join(ACTIVE)).unwrap(),
            b"metadatos originales"
        );
        assert!(root.join(filename).is_file());
    }

    #[test]
    fn password_formats_accept_canonical_input_and_keep_legacy_exact_bytes() {
        let composed = "La contraseña es ñandú, pingüino y café";
        let decomposed: String = composed.nfd().collect();
        let code = recovery_code().unwrap();
        let (current, key) = Envelope::new(&decomposed, &code).unwrap();
        assert_eq!(current.version, NFC_ENVELOPE);
        assert_eq!(current.unlock(composed, false).unwrap(), key);
        assert_eq!(current.unlock(&decomposed, false).unwrap(), key);
        assert_eq!(current.unlock(&code, true).unwrap(), key);

        for password in [composed, &decomposed] {
            let (legacy, key) = Envelope::seal(password, &code, VERSION).unwrap();
            assert_eq!(legacy.unlock(composed, false).unwrap(), key);
            assert_eq!(legacy.unlock(&decomposed, false).unwrap(), key);
        }
        assert_eq!(
            current
                .unlock("La contrasena es nandu, pinguino y cafe", false)
                .unwrap_err(),
            BAD_CREDENTIAL
        );
        assert!(Envelope::new(&"n\u{303}".repeat(14), &code).is_err());
    }

    #[test]
    fn canonical_password_limit_uses_normalized_bytes_and_preserves_wrapped_key_format() {
        use chacha20poly1305::aead::{Aead, Payload};

        let composed = "ñ".repeat(MAX_PASSWORD_BYTES / 2);
        let decomposed: String = composed.nfd().collect();
        assert!(decomposed.len() > MAX_PASSWORD_BYTES);
        let code = recovery_code().unwrap();
        let (envelope, key) = Envelope::new(&decomposed, &code).unwrap();
        assert_eq!(envelope.unlock(&composed, false).unwrap(), key);
        assert_eq!(envelope.unlock(&decomposed, false).unwrap(), key);
        let too_long = format!("{decomposed}n\u{303}");
        assert!(matches!(Envelope::new(&too_long, &code), Err(error) if error == PASSWORD_LENGTH));
        assert_eq!(
            envelope.unlock(&too_long, false).unwrap_err(),
            BAD_CREDENTIAL
        );

        let recovery = &envelope.recovery;
        let wrapping = recovery_key(&code).unwrap();
        let previous_format = XChaCha20Poly1305::new((&*wrapping).into())
            .encrypt(
                XNonce::from_slice(&recovery.nonce),
                Payload {
                    msg: &*key,
                    aad: &envelope.aad(true),
                },
            )
            .unwrap();
        assert_eq!(recovery.wrapped, previous_format);
        assert_eq!(envelope.unlock(&code, true).unwrap(), key);
    }

    #[test]
    fn packaging_refuses_a_staged_database_with_a_pending_journal() {
        let root = tempfile::tempdir().unwrap();
        let stage = tempfile::tempdir_in(root.path()).unwrap();
        fs::write(stage.path().join("snapshot.sqlite"), b"image").unwrap();
        fs::write(stage.path().join("snapshot.sqlite-wal"), b"journal").unwrap();
        let (envelope, _) =
            Envelope::new("Una contraseña ficticia", &recovery_code().unwrap()).unwrap();
        let path = root.path().join("copy.nexora");
        let error = pack_backup(stage, &path, &envelope).unwrap_err();
        assert!(error.contains("diario de SQLite"));
        assert!(!path.exists());
    }

    #[test]
    fn an_incomplete_published_image_keeps_the_predecessor_and_intent() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path();
        let previous = Generation::new(None);
        fs::write(previous.path(directory), b"previous").unwrap();
        previous.publish(directory).unwrap();
        let next = Generation::new(None);
        next.record_pending(directory).unwrap();
        fs::write(next.path(directory), vec![0; 4096]).unwrap();
        next.publish(directory).unwrap();
        let active = Generation::load(directory).unwrap().unwrap();
        assert_eq!(
            Generation::resume(directory, Some(&active)).unwrap_err(),
            DAMAGED
        );
        assert!(directory.join(INTENT).is_file());
        assert_eq!(fs::read(previous.path(directory)).unwrap(), b"previous");
    }

    #[test]
    fn sqlite_storage_errors_keep_their_cause_instead_of_reporting_corruption() {
        let full = storage_error("SQLite (code: 13)".into());
        assert!(full.contains("Libera espacio"));
        let read_only = storage_error("SQLite (code: 1544)".into());
        assert!(read_only.starts_with("NEXORA_SECURITY_IO:"));
        assert_eq!(storage_error("SQLite (code: 26)".into()), DAMAGED);
        assert_eq!(storage_error(FORMAT.into()), FORMAT);
    }

    #[test]
    fn an_unremovable_candidate_keeps_its_intent_and_blocks_overwriting_it() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path();
        let current = Generation::new(None);
        fs::write(current.path(directory), b"libro activo").unwrap();
        current.publish(directory).unwrap();
        let abandoned = Generation::new(None);
        abandoned.record_pending(directory).unwrap();
        let obstacle = abandoned.path(directory);
        fs::create_dir(&obstacle).unwrap();

        assert!(abandoned.rollback(directory).is_err());
        let next = Generation::new(None);
        assert!(next.record_pending(directory).is_err());
        let saved: Uuid =
            serde_json::from_slice(&fs::read(directory.join(INTENT)).unwrap()).unwrap();
        assert_eq!(saved, abandoned.id);
        assert_eq!(fs::read(current.path(directory)).unwrap(), b"libro activo");

        fs::remove_dir(obstacle).unwrap();
        next.record_pending(directory).unwrap();
        let saved: Uuid =
            serde_json::from_slice(&fs::read(directory.join(INTENT)).unwrap()).unwrap();
        assert_eq!(saved, next.id);
    }
}

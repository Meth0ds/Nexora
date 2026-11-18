use crate::domain::Result;
use argon2::{Algorithm, Argon2, Block, Params, Version};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    XChaCha20Poly1305, XNonce,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;
use zeroize::Zeroizing;

pub(crate) type Key = Zeroizing<[u8; 32]>;
const VERSION: u8 = 1;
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
    let sqlite_code = error
        .split_once("(code: ")
        .and_then(|(_, rest)| rest.split_once(')'))
        .and_then(|(code, _)| code.parse::<u32>().ok())
        .map(|code| code & 0xff);
    match sqlite_code {
        Some(13) => "NEXORA_SECURITY_IO:Libera espacio en el disco y vuelve a intentarlo.",
        Some(5 | 6) => "NEXORA_SECURITY_IO:Otro proceso está utilizando el libro. Cierra la otra aplicación y vuelve a intentarlo.",
        Some(3 | 8 | 10 | 14) => "NEXORA_SECURITY_IO:Revisa los permisos, el espacio y la carpeta de datos.",
        _ => DAMAGED,
    }.into()
}

#[cfg(any(feature = "desktop", test))]
pub(crate) fn random<const N: usize>() -> Result<Zeroizing<[u8; N]>> {
    let mut value = Zeroizing::new([0; N]);
    getrandom::fill(&mut *value)
        .map_err(|_| "No se ha podido obtener aleatoriedad segura del sistema.")?;
    Ok(value)
}

#[cfg(any(feature = "desktop", test))]
pub(crate) fn password_valid(value: &str) -> Result<()> {
    if value.len() > 1024 || value.chars().count() < 15 {
        return Err(
            "La contraseña debe tener al menos 15 caracteres y ocupar como máximo 1024 bytes."
                .into(),
        );
    }
    Ok(())
}

fn password_key(value: &str, salt: &[u8; 16]) -> Result<Key> {
    if value.len() > 1024 || value.is_empty() {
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

fn hex(bytes: &[u8]) -> Zeroizing<String> {
    use std::fmt::Write as _;
    let mut encoded = Zeroizing::new(String::with_capacity(bytes.len() * 2));
    for byte in bytes {
        write!(&mut *encoded, "{byte:02X}").expect("writing to String");
    }
    encoded
}

pub(crate) fn sqlcipher_key(key: &Key) -> Zeroizing<String> {
    let mut result = Zeroizing::new(String::with_capacity(67));
    result.push_str("x'");
    result.push_str(&hex(&**key));
    result.push('\'');
    result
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
        password_valid(password)?;
        let key = random::<32>()?;
        let mut envelope = Self {
            version: VERSION,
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
            slot.wrapped = XChaCha20Poly1305::new((&*wrapping).into())
                .encrypt(
                    XNonce::from_slice(&slot.nonce),
                    Payload {
                        msg: &*key,
                        aad: &aad,
                    },
                )
                .map_err(|_| "No se ha podido proteger la clave del libro.")?;
        }
        Ok((envelope, key))
    }

    fn validate(&self) -> Result<()> {
        if self.version != VERSION {
            return Err(FORMAT.into());
        }
        if self.password.wrapped.len() != 48 || self.recovery.wrapped.len() != 48 {
            return Err(DAMAGED.into());
        }
        Ok(())
    }

    pub(crate) fn unlock(&self, credential: &str, recovery: bool) -> Result<Key> {
        self.validate()?;
        let (wrapping, slot) = if recovery {
            (recovery_key(credential)?, &self.recovery)
        } else {
            (password_key(credential, &self.salt)?, &self.password)
        };
        let mut key = Zeroizing::new(
            XChaCha20Poly1305::new((&*wrapping).into())
                .decrypt(
                    XNonce::from_slice(&slot.nonce),
                    Payload {
                        msg: &slot.wrapped,
                        aad: &self.aad(recovery),
                    },
                )
                .map_err(|_| BAD_CREDENTIAL)?,
        );
        let mut value = Zeroizing::new([0; 32]);
        value.copy_from_slice(&key);
        zeroize::Zeroize::zeroize(&mut *key);
        Ok(value)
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
        if current.is_some_and(|generation| generation.id == id) {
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
        let value: Self = decode_metadata(&bytes)?;
        if let Some(envelope) = &value.envelope {
            envelope.validate()?;
        }
        Ok(Some(value))
    }

    pub(crate) fn path(&self, directory: &Path) -> PathBuf {
        directory.join(format!("book-{}.sqlite", self.id))
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) fn publish(&self, directory: &Path) -> Result<()> {
        File::options()
            .write(true)
            .open(self.path(directory))
            .and_then(|file| file.sync_all())
            .map_err(io_error)?;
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

fn decode_metadata<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| DAMAGED)?;
    match value.get("version").and_then(serde_json::Value::as_u64) {
        Some(version) if version == u64::from(VERSION) => {}
        Some(_) => return Err(FORMAT.into()),
        None => return Err(DAMAGED.into()),
    }
    serde_json::from_value(value).map_err(|_| DAMAGED.into())
}

#[cfg(unix)]
fn sync_directory(directory: &Path) -> io::Result<()> {
    File::open(directory)?.sync_all()
}
#[cfg(not(unix))]
fn sync_directory(_: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(any(feature = "desktop", test))]
fn replace(directory: &Path, target: &Path, bytes: &[u8]) -> Result<()> {
    let mut temporary = tempfile::NamedTempFile::new_in(directory).map_err(io_error)?;
    temporary
        .write_all(bytes)
        .and_then(|()| temporary.as_file().sync_all())
        .map_err(io_error)?;
    move_file(temporary.path(), target)?;
    if sync_directory(directory).is_err() {
        return Err("NEXORA_WRITE_COMMITTED:El cambio quedó visible, pero no se pudo confirmar su persistencia. Reinicia Nexora para comprobar el estado.".into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn move_file(source: &Path, target: &Path) -> Result<()> {
    fs::rename(source, target).map_err(io_error)
}
#[cfg(windows)]
fn move_file(source: &Path, target: &Path) -> Result<()> {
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
    let envelope: Envelope = decode_metadata(&bytes)?;
    envelope.validate()?;
    Ok(Some(envelope))
}

pub(crate) fn pack_backup(source: &Path, destination: &Path, envelope: &Envelope) -> Result<()> {
    let mut source = File::open(source).map_err(io_error)?;
    let mut packed =
        tempfile::NamedTempFile::new_in(destination.parent().expect("backup directory"))
            .map_err(io_error)?;
    let metadata = serde_json::to_vec(envelope).map_err(|_| DAMAGED)?;
    packed
        .write_all(MAGIC)
        .and_then(|_| packed.write_all(&(metadata.len() as u32).to_le_bytes()))
        .and_then(|_| packed.write_all(&metadata))
        .and_then(|_| io::copy(&mut source, &mut packed))
        .and_then(|_| packed.as_file().sync_all())
        .map_err(io_error)?;
    move_file(packed.path(), destination)?;
    sync_directory(destination.parent().unwrap()).map_err(io_error)
}

#[cfg(test)]
mod tests {
    use super::*;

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

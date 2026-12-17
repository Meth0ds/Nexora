//! Commercial protocol, independent of the legacy pilot and the updater.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_FIXED};
use serde::Deserialize;
use sha2::{Digest, Sha256};

#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    Format,
    Signature,
    Scope,
    Time,
    Device,
    #[cfg(target_os = "macos")]
    DevicePermission,
    #[cfg(target_os = "macos")]
    DeviceLocked,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    DeviceHardware,
    #[cfg(target_os = "windows")]
    DeviceMissing,
    #[cfg(target_os = "windows")]
    DeviceWindowsAccess,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Header {
    alg: String,
    typ: String,
    kid: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Confirmation {
    jkt: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Claims {
    iss: String,
    aud: String,
    sub: String,
    device: String,
    cnf: Confirmation,
    generation: u64,
    jti: String,
    v: u8,
    rights: Vec<String>,
    iat: u64,
    nbf: u64,
    exp: u64,
    refresh: u64,
}

pub struct Trust<'a> {
    pub audience: &'a str,
    pub license: &'a str,
    pub binding: &'a str,
    pub generation: u64,
    pub keys: &'a [(&'a str, &'a [u8])],
}

#[derive(Debug, PartialEq, Eq)]
pub struct Permit {
    pub expires: u64,
    pub refresh: u64,
    pub id: String,
}

pub trait DeviceKey {
    /// Uncompressed SEC1 P-256 point. The private key remains in the OS provider.
    fn public_point(&self) -> Result<[u8; 65], Refusal>;
    fn sign(&self, message: &[u8]) -> Result<[u8; 64], Refusal>;
}

fn decode<T: serde::de::DeserializeOwned>(part: &str) -> Result<T, Refusal> {
    serde_json::from_slice(&B64.decode(part).map_err(|_| Refusal::Format)?)
        .map_err(|_| Refusal::Format)
}

pub fn thumbprint(point: &[u8; 65]) -> Result<String, Refusal> {
    if point[0] != 4 {
        return Err(Refusal::Device);
    }
    let x = B64.encode(&point[1..33]);
    let y = B64.encode(&point[33..]);
    let canonical = format!(r#"{{"crv":"P-256","kty":"EC","x":"{x}","y":"{y}"}}"#);
    Ok(B64.encode(Sha256::digest(canonical.as_bytes())))
}

pub fn verify(
    token: &str,
    trust: &Trust<'_>,
    device: &dyn DeviceKey,
    now: u64,
) -> Result<Permit, Refusal> {
    let c: Claims = signed(token, trust.keys, "nexora-grant+jwt")?;
    if c.v != 1
        || c.iss != "nexora-authority"
        || c.aud != trust.audience
        || c.sub != trust.license
        || c.device != trust.binding
        || c.generation != trust.generation
        || c.rights != ["edit"]
        || c.jti.is_empty()
    {
        return Err(Refusal::Scope);
    }
    if c.iat != c.nbf
        || c.nbf > now
        || now >= c.exp
        || c.exp - c.iat > 168 * 3600
        || c.refresh < c.iat
        || c.refresh > c.exp
    {
        return Err(Refusal::Time);
    }
    let point = device.public_point()?;
    if thumbprint(&point)? != c.cnf.jkt {
        return Err(Refusal::Device);
    }
    let mut challenge = [0u8; 32];
    getrandom::fill(&mut challenge).map_err(|_| Refusal::Device)?;
    let proof = device.sign(&challenge)?;
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, point)
        .verify(&challenge, &proof)
        .map_err(|_| Refusal::Device)?;
    Ok(Permit {
        expires: c.exp,
        refresh: c.refresh,
        id: c.jti,
    })
}

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use windows::PlatformKey;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::PlatformKey;

pub(crate) fn signed<T: serde::de::DeserializeOwned>(
    token: &str,
    keys: &[(&str, &[u8])],
    kind: &str,
) -> Result<T, Refusal> {
    if token.len() > 8192 {
        return Err(Refusal::Format);
    }
    let (message, signature) = token.rsplit_once('.').ok_or(Refusal::Format)?;
    let (head, body) = message.split_once('.').ok_or(Refusal::Format)?;
    let h: Header = decode(head)?;
    if h.alg != "ES256" || h.typ != kind {
        return Err(Refusal::Format);
    }
    let key = keys
        .iter()
        .find(|(kid, _)| *kid == h.kid)
        .ok_or(Refusal::Signature)?
        .1;
    let sig = B64.decode(signature).map_err(|_| Refusal::Format)?;
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, key)
        .verify(message.as_bytes(), &sig)
        .map_err(|_| Refusal::Signature)?;
    decode(body)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Directory {
    aud: String,
    revision: u64,
    nbf: u64,
    exp: u64,
    keys: std::collections::BTreeMap<String, String>,
}
#[derive(Debug)]
pub struct Keyring {
    pub revision: u64,
    pub expires: u64,
    points: Vec<(String, Vec<u8>)>,
}
impl Keyring {
    pub fn validate(
        token: &str,
        root: (&str, &[u8]),
        audience: &str,
        minimum: u64,
        now: u64,
    ) -> Result<Self, Refusal> {
        let list: Directory = signed(token, &[root], "nexora-keys+jwt")?;
        if list.aud != audience
            || list.revision < minimum.max(1)
            || list.keys.is_empty()
            || list.keys.len() > 8
        {
            return Err(Refusal::Scope);
        }
        if list.nbf > now || list.exp <= now {
            return Err(Refusal::Time);
        }
        let mut points = Vec::new();
        for (id, encoded) in list.keys {
            let bytes = B64.decode(encoded).map_err(|_| Refusal::Format)?;
            if id.is_empty()
                || id == root.0
                || bytes.len() != 65
                || bytes[0] != 4
                || bytes == root.1
            {
                return Err(Refusal::Format);
            }
            points.push((id, bytes))
        }
        Ok(Self {
            revision: list.revision,
            expires: list.exp,
            points,
        })
    }
    pub fn keys(&self) -> Vec<(&str, &[u8])> {
        self.points
            .iter()
            .map(|(id, key)| (id.as_str(), key.as_slice()))
            .collect()
    }
}

// The signed payload is carried as text: no implicit JSON reserialization in the verifier.
use super::cache::{read, save, MAX_BYTES};
use crate::domain::Result;
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::Path;
use tauri_plugin_updater::Update;

const ERROR: &str = "Firma o política de publicación no válida. Vuelve a buscar actualizaciones.";
const STATE: &str = "channel.json";

#[derive(Deserialize)]
struct Policy {
    product: String,
    channel: String,
    version: String,
    notes: String,
    sequence: i64,
    expires: i64,
    rollout: u8,
    revoked: bool,
    packages: std::collections::BTreeMap<String, Package>,
}
#[derive(Deserialize)]
struct Package {
    url: String,
    signature: String,
    size: u64,
    sha256: String,
}
#[derive(Serialize, Deserialize)]
struct Channel {
    sequence: i64,
    digest: String,
    cohort: u8,
}

fn decode(text: &str) -> Result<String> {
    String::from_utf8(STANDARD.decode(text.trim()).map_err(|_| ERROR)?).map_err(|_| ERROR.into())
}
fn authenticated(raw: &serde_json::Value, key: &str) -> Result<(Policy, String)> {
    let text = raw["policy"].as_str().ok_or(ERROR)?;
    let signature = decode(raw["policy_signature"].as_str().ok_or(ERROR)?)?;
    PublicKey::decode(&decode(key)?)
        .map_err(|_| ERROR)?
        .verify(
            text.as_bytes(),
            &Signature::decode(&signature).map_err(|_| ERROR)?,
            false,
        )
        .map_err(|_| ERROR)?;
    Ok((
        serde_json::from_str(text).map_err(|_| ERROR)?,
        format!("{:x}", Sha256::digest(text.as_bytes())),
    ))
}
fn eligible(dir: &Path, policy: &Policy, digest: String, now: i64) -> Result<bool> {
    if policy.product != "com.nexora.cashbook"
        || policy.channel != "stable"
        || policy.sequence <= 0
        || policy.rollout > 100
        || policy.expires <= now
        || policy.sequence > now + 300
        || policy.expires <= policy.sequence
        || policy.expires - policy.sequence > 90 * 86400
    {
        return Err(ERROR.into());
    }
    let mut channel = if dir.join(STATE).exists() {
        read::<Channel>(dir, STATE).ok_or(ERROR)?
    } else {
        Channel {
            sequence: 0,
            digest: String::new(),
            cohort: (uuid::Uuid::new_v4().as_u128() % 100) as u8,
        }
    };
    if channel.sequence > policy.sequence
        || (channel.sequence == policy.sequence && channel.digest != digest)
    {
        return Err(ERROR.into());
    }
    if channel.sequence < policy.sequence {
        channel.sequence = policy.sequence;
        channel.digest = digest;
        save(dir, STATE, &channel)?;
    }
    Ok(!policy.revoked && channel.cohort < policy.rollout)
}

pub(super) fn allowed(dir: &Path, update: &Update, bytes: Option<&[u8]>) -> Result<bool> {
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../../../tauri.conf.json")).map_err(|_| ERROR)?;
    let (p, digest) = authenticated(
        &update.raw_json,
        config["plugins"]["updater"]["pubkey"]
            .as_str()
            .ok_or(ERROR)?,
    )?;
    let platform = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "darwin-aarch64",
        ("windows", "x86_64") => "windows-x86_64",
        _ => return Err(ERROR.into()),
    };
    let pkg = p.packages.get(platform).ok_or(ERROR)?;
    if p.version != update.version
        || p.notes != update.body.as_deref().unwrap_or_default()
        || pkg.url != update.download_url.as_str()
        || pkg.signature != update.signature
        || !(1..=MAX_BYTES).contains(&pkg.size)
        || update.download_url.scheme() != "https"
    {
        return Err(ERROR.into());
    }
    if let Some(data) = bytes {
        if data.len() as u64 != pkg.size
            || format!("sha256:{:x}", Sha256::digest(data)) != pkg.sha256
        {
            return Err(ERROR.into());
        }
    }
    eligible(dir, &p, digest, chrono::Utc::now().timestamp())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rollout_revocation_and_sequence_survive_restart() {
        let d = tempfile::tempdir().unwrap();
        let mut p = Policy {
            product: "com.nexora.cashbook".into(),
            channel: "stable".into(),
            version: "2.0.0".into(),
            notes: String::new(),
            sequence: 1,
            expires: 100,
            rollout: 100,
            revoked: false,
            packages: Default::default(),
        };
        let check = |p: &Policy, text: &str| eligible(d.path(), p, text.into(), 5);
        assert!(check(&p, "a").unwrap());
        assert!(check(&p, "b").is_err());
        p.sequence = 2;
        p.revoked = true;
        assert!(!check(&p, "b").unwrap());
        p.sequence = 1;
        p.revoked = false;
        assert!(check(&p, "a").is_err());
        p.sequence = 3;
        p.rollout = 0;
        assert!(!check(&p, "c").unwrap());
        p.expires = 5;
        assert!(check(&p, "c").is_err());
        p.expires = 100;
        p.product.push_str(".commercial");
        assert!(check(&p, "c").is_err());
        assert!(authenticated(
            &serde_json::json!({"policy":"{}","policy_signature":"invalid"}),
            ""
        )
        .is_err());
    }
}

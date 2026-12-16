use super::*;
use crate::commercial::Refusal;
use ring::{
    rand::SystemRandom,
    signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING},
};
use std::{
    io::{BufRead, BufReader},
    process::{Child, ChildStdout, Command, Stdio},
};

struct Key(EcdsaKeyPair);
impl Key {
    fn new() -> Self {
        let alg = &ECDSA_P256_SHA256_FIXED_SIGNING;
        let rng = SystemRandom::new();
        let doc = EcdsaKeyPair::generate_pkcs8(alg, &rng).unwrap();
        Self(EcdsaKeyPair::from_pkcs8(alg, doc.as_ref(), &rng).unwrap())
    }
}
impl DeviceKey for Key {
    fn public_point(&self) -> std::result::Result<[u8; 65], Refusal> {
        Ok(self.0.public_key().as_ref().try_into().unwrap())
    }
    fn sign(&self, data: &[u8]) -> std::result::Result<[u8; 64], Refusal> {
        Ok(self
            .0
            .sign(&SystemRandom::new(), data)
            .unwrap()
            .as_ref()
            .try_into()
            .unwrap())
    }
}
struct Lab {
    process: Child,
    output: BufReader<ChildStdout>,
}
impl Lab {
    fn start() -> Self {
        let mut process = Command::new("node")
            .arg("../commercial/authority/test/native-service.mjs")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let output = BufReader::new(process.stdout.take().unwrap());
        Self { process, output }
    }
    fn line(&mut self) -> String {
        let mut line = String::new();
        assert!(self.output.read_line(&mut line).unwrap() > 0);
        line.trim().to_owned()
    }
    fn change(&mut self, action: &str) {
        writeln!(self.process.stdin.as_mut().unwrap(), "{action}").unwrap();
        assert_eq!(self.line(), "ok")
    }
}
impl Drop for Lab {
    fn drop(&mut self) {
        drop(self.process.stdin.take());
        let _ = self.process.wait();
    }
}
#[tokio::test]
async fn native_device_and_postgres_authority_agree_on_lifecycle() {
    lifecycle(false).await
}
#[tokio::test]
async fn native_device_and_postgres_keep_release_receipt_after_restart() {
    lifecycle(true).await
}
async fn lifecycle(release: bool) {
    let mut lab = Lab::start();
    let fixture: Value = serde_json::from_str(&lab.line()).unwrap();
    let _ = rustls::crypto::ring::default_provider().install_default();
    let origin = fixture["origin"].as_str().unwrap();
    assert!(origin.starts_with("http://127.0.0.1:"));
    let c = Config {
        origin: origin.to_owned(),
        http: reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(8))
            .build()
            .unwrap(),
        scope: "test".into(),
        audience: "nexora.cashbook.test".into(),
        kid: "root".into(),
        key: B64.decode(fixture["root"].as_str().unwrap()).unwrap(),
    };
    let key = Key::new();
    let dir = tempfile::tempdir().unwrap();
    let service = Licensing {
        path: dir.path().join("test.json"),
        ..Default::default()
    };
    let code = fixture["invitation"].as_str().unwrap();
    let pending = service
        .sync_device(&c, &key, "activate", Some(code.into()))
        .await
        .unwrap();
    assert_eq!(pending.state, "pending_approval");
    assert!(service.require_edit().is_err());
    assert!(!std::fs::read_to_string(&service.path)
        .unwrap()
        .contains(code));
    lab.change("approve");
    let active = service.sync_device(&c, &key, "poll", None).await.unwrap();
    assert!(active.can_write);
    let cached = service.cache().unwrap().unwrap();
    assert!(service.evaluate(&c, &cached, &key).read().can_write);
    assert!(!service.evaluate(&c, &cached, &Key::new()).read().can_write);
    if release {
        let retired = service
            .sync_device(&c, &key, "release", None)
            .await
            .unwrap();
        assert_eq!(retired.state, "transferred");
        assert!(!retired.can_write && !retired.can_refresh);
        assert!(retired.reserved_until.is_some());
        assert_eq!(retired.reserved_until, active.expires);
        let saved = service.cache().unwrap().unwrap();
        assert!(saved.grant.is_none());
        let restored = service.evaluate(&c, &saved, &key).read();
        assert_eq!(restored.reserved_until, retired.reserved_until);
        assert!(!restored.can_write);
        return;
    }
    lab.change("suspend");
    let suspended = service.sync_device(&c, &key, "poll", None).await.unwrap();
    assert_eq!(suspended.state, "suspended");
    assert!(suspended.can_refresh && !suspended.can_write);
    assert!(service.cache().unwrap().unwrap().grant.is_none());
    lab.change("resume");
    assert!(
        service
            .sync_device(&c, &key, "poll", None)
            .await
            .unwrap()
            .can_write
    );
    lab.change("revoke");
    let revoked = service.sync_device(&c, &key, "poll", None).await.unwrap();
    assert_eq!(revoked.state, "revoked");
    assert!(!revoked.can_refresh);
    assert!(service.require_edit().is_err());
}

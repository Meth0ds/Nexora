#![cfg(feature = "commercial-licenses")]
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use nexora_lib::commercial::{verify, DeviceKey, Refusal, Trust};
use ring::{
    rand::SystemRandom,
    signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING},
};
use std::process::Command;

struct SyntheticDevice(EcdsaKeyPair);
impl SyntheticDevice {
    fn new() -> Self {
        let alg = &ECDSA_P256_SHA256_FIXED_SIGNING;
        let rng = SystemRandom::new();
        let doc = EcdsaKeyPair::generate_pkcs8(alg, &rng).unwrap();
        Self(EcdsaKeyPair::from_pkcs8(alg, doc.as_ref(), &rng).unwrap())
    }
}
impl DeviceKey for SyntheticDevice {
    fn public_point(&self) -> Result<[u8; 65], Refusal> {
        Ok(self.0.public_key().as_ref().try_into().unwrap())
    }
    fn sign(&self, message: &[u8]) -> Result<[u8; 64], Refusal> {
        Ok(self
            .0
            .sign(&SystemRandom::new(), message)
            .unwrap()
            .as_ref()
            .try_into()
            .unwrap())
    }
}

#[test]
fn accepts_authority_grant_only_for_intended_device_scope_and_time() {
    let device = SyntheticDevice::new();
    let output = Command::new("node")
        .args([
            "../commercial/authority/test/rust-fixture.mjs",
            &B64.encode(device.public_point().unwrap()),
        ])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let fixture: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    let key = B64.decode(fixture["key"].as_str().unwrap()).unwrap();
    let token = fixture["token"].as_str().unwrap();
    let root = B64.decode(fixture["root"].as_str().unwrap()).unwrap();
    let directory = fixture["directory"].as_str().unwrap();
    let validate = |min, time| {
        nexora_lib::commercial::Keyring::validate(
            directory,
            ("root", &root),
            "nexora.cashbook.test",
            min,
            time,
        )
    };
    let ring = validate(2, 1000).unwrap();
    assert_eq!(ring.keys()[0].1, key);
    assert_eq!(validate(3, 1000).unwrap_err(), Refusal::Scope);
    assert_eq!(validate(2, 5000).unwrap_err(), Refusal::Time);
    let mut trust = Trust {
        audience: "nexora.cashbook.test",
        license: "test-license",
        binding: "test-binding",
        generation: 3,
        keys: &ring.keys(),
    };
    assert_eq!(verify(token, &trust, &device, 1000).unwrap().expires, 4600);
    assert_eq!(verify(token, &trust, &device, 4600), Err(Refusal::Time));
    assert_eq!(verify(token, &trust, &device, 999), Err(Refusal::Time));
    assert_eq!(
        verify(token, &trust, &SyntheticDevice::new(), 1100),
        Err(Refusal::Device)
    );
    trust.generation = 4;
    assert_eq!(verify(token, &trust, &device, 1100), Err(Refusal::Scope));
    trust.generation = 3;
    trust.audience = "nexora.cashbook.production";
    assert_eq!(verify(token, &trust, &device, 1100), Err(Refusal::Scope));
}

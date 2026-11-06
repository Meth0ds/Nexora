use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
fn main() {
    let args: Vec<_> = std::env::args().collect();
    assert_eq!(
        args.len(),
        3,
        "Uso: verify_update instalador.exe instalador.exe.sig"
    );
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let public_text = String::from_utf8(
        STANDARD
            .decode(config["plugins"]["updater"]["pubkey"].as_str().unwrap())
            .unwrap(),
    )
    .unwrap();
    let key = PublicKey::decode(&public_text).unwrap();
    let signature_text = String::from_utf8(
        STANDARD
            .decode(std::fs::read_to_string(&args[2]).unwrap().trim())
            .unwrap(),
    )
    .unwrap();
    let signature = Signature::decode(&signature_text).unwrap();
    let mut bytes = std::fs::read(&args[1]).unwrap();
    key.verify(&bytes, &signature, false).expect("Firma válida");
    let mid = bytes.len() / 2;
    bytes[mid] ^= 1;
    assert!(
        key.verify(&bytes, &signature, false).is_err(),
        "Debe rechazarse un instalador modificado"
    );
    println!("Firma del instalador verificada; modificación rechazada correctamente.");
}

//! Non-installing end-to-end check of the official update channel.
//! Uses Tauri's real updater and an isolated mock runtime; never opens the user's book.
use tauri_plugin_updater::UpdaterExt;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))?;
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().identifier = "com.nexora.updater-verification".into();
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".into(), config["plugins"]["updater"].clone());
    context.package_info_mut().name = "Nexora verification".into();
    context.package_info_mut().version = "1.0.0".parse()?;
    let app = tauri::test::mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)?;
    let updater = app
        .updater_builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()?;
    let update = updater
        .check()
        .await?
        .ok_or("No newer published update was found")?;
    println!("Versión pública detectada: {}", update.version);
    let mut downloaded = 0;
    let bytes = update
        .download(|count, _| downloaded += count, || {})
        .await?;
    assert_eq!(downloaded, bytes.len());
    update.verify(&bytes)?;
    let mut tampered = bytes.clone();
    let index = tampered.len() / 2;
    tampered[index] ^= 1;
    assert!(
        update.verify(&tampered).is_err(),
        "A modified update must be rejected"
    );
    println!("Descarga pública completa: {} bytes. Firma y rechazo de alteraciones comprobados por el actualizador real. No se ha instalado ni modificado ningún dato.", bytes.len());
    Ok(())
}

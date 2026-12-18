//! Optional end-to-end harness for two signed, isolated QA packages.
//! It never targets an installed copy or uses a production profile.
use super::cache::*;
use crate::{domain::Query, store::Store};
use std::{fs, path::Path, process::Command, time::Instant};
use tauri_plugin_updater::UpdaterExt;

#[test]
#[ignore = "Requiere dos paquetes locales de pruebas para Apple Silicon"]
fn signed_bridge_and_candidate() {
    run_upgrade(false);
    run_upgrade(true);
}

fn run_upgrade(protected: bool) {
    const PASSWORD: &str = "Contraseña temporal del ensayo aislado de actualización";
    let packages = std::env::var_os("NEXORA_TEST_BUNDLES").expect("Falta NEXORA_TEST_BUNDLES");
    let input = Path::new(&packages);
    let key = fs::read_to_string(input.join("testkey.pub")).unwrap();
    let identity = "com.nexora.cashbook.review.bridge";
    let profile = tempfile::tempdir().unwrap();
    let home = profile.path();
    let data = home.join("Library/Application Support").join(identity);
    let cache = data.join("updater-v1");
    fs::create_dir_all(&cache).unwrap();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    if protected {
        runtime.block_on(Store::seed_protected_v164(&data, PASSWORD));
    } else {
        runtime.block_on(Store::seed_v164_book(&data, "Muestra de actualización"));
    }
    let bundle = home.join("Nexora.app");
    let exe = bundle.join("Contents/MacOS/nexora");
    fs::create_dir_all(exe.parent().unwrap()).unwrap();
    fs::write(&exe, b"previous").unwrap();
    let real = std::env::var("HOME").unwrap();
    let deny = serde_json::to_string(&format!(
        "{real}/Library/Application Support/com.nexora.cashbook"
    ))
    .unwrap();
    let sandbox=format!("(version 1)(allow default)(deny file-read* file-write* (subpath {deny}))(deny network-outbound)");
    let mut previous_copy = None;
    for (from, to) in [("1.6.4", "1.6.5"), ("1.6.5", "1.6.6")] {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().identifier = identity.to_string();
        context.package_info_mut().version = from.parse().unwrap();
        context.config_mut().plugins.0.insert("updater".into(),serde_json::json!({"pubkey":key.trim(),"requireSignedVersion":true,"endpoints":["https://example.invalid/qa"]}));
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let updater = app.updater_builder().executable_path(&exe).build().unwrap();
        let signature = fs::read_to_string(input.join(format!("{to}.tar.gz.sig"))).unwrap();
        let manifest = serde_json::json!({"version":to,"notes":"QA","platforms":{"darwin-aarch64":{"url":"https://example.invalid/qa.tar.gz","signature":signature.trim()}}});
        let update = updater.restore_update(manifest.clone()).unwrap().unwrap();
        save(
            &cache,
            META,
            &Cache {
                manifest,
                etag: None,
                total: None,
            },
        )
        .unwrap();
        fs::copy(input.join(format!("{to}.tar.gz")), cache.join(READY)).unwrap();
        let bytes = verified(&cache, READY, &update).unwrap();
        let attempt = Attempt {
            id: uuid::Uuid::new_v4(),
            from: from.into(),
            target: to.into(),
            stage: "handoff".into(),
            restart: !protected,
            started: chrono::Utc::now().timestamp_millis(),
        };
        save(&cache, ATTEMPT, &attempt).unwrap();
        let start = Instant::now();
        assert_eq!(
            tauri_plugin_updater::extract_path_from_executable(&exe).unwrap(),
            bundle
        );
        update
            .restart_after_install(!protected)
            .install(bytes)
            .unwrap();
        let plist = bundle.join("Contents/Info.plist");
        for (field, expected) in [
            ("CFBundleIdentifier", identity),
            ("CFBundleShortVersionString", to),
        ] {
            let result = Command::new("/usr/bin/plutil")
                .args(["-extract", field, "raw", "-o", "-"])
                .arg(&plist)
                .output()
                .unwrap();
            assert!(result.status.success());
            assert_eq!(String::from_utf8_lossy(&result.stdout).trim(), expected);
        }
        let marker = data.join("startup.log");
        let _ = fs::remove_file(&marker);
        let mut process = Command::new("/usr/bin/sandbox-exec")
            .args(["-p", &sandbox])
            .arg(&exe)
            .env("HOME", home)
            .env("CFFIXED_USER_HOME", home)
            .spawn()
            .unwrap();
        let mut ok = false;
        while start.elapsed().as_secs() < 45 {
            if process.try_wait().unwrap().is_some() {
                break;
            }
            if (protected
                || fs::read_to_string(&marker).is_ok_and(|s| s.contains("Primera consulta:")))
                && if protected {
                    cache.join(ATTEMPT).exists()
                        && fs::read_to_string(cache.join("history.json"))
                            .is_ok_and(|s| s.contains("pending"))
                } else {
                    !cache.join(ATTEMPT).exists()
                }
            {
                ok = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        let _ = process.kill();
        let _ = process.wait();
        assert!(
            ok,
            "El paquete no completó la primera lectura y la confirmación"
        );
        assert!(fs::read_to_string(data.join("updates.log"))
            .unwrap()
            .lines()
            .any(|l| l.contains(if protected {
                " | pending | "
            } else {
                " | health_confirmed | "
            })));
        assert_eq!(cache.join(READY).exists(), protected);
        println!(
            "{from} → {to} cifrado={protected} aplicado y reabierto en {:?}",
            start.elapsed()
        );
        runtime.block_on(async {
            let mut store = if protected {
                assert!(!data.join("nexora.sqlite").exists());
                assert!(!fs::read_to_string(&marker)
                    .unwrap_or_default()
                    .contains("Primera consulta:"));
                let generation = crate::security::Generation::load(&data).unwrap().unwrap();
                let key = generation
                    .envelope
                    .as_ref()
                    .unwrap()
                    .unlock(PASSWORD, false)
                    .unwrap();
                Store::open_generation(data.clone(), Some(&generation), Some(key))
                    .await
                    .unwrap()
                    .0
            } else {
                Store::open(data.clone()).await.unwrap()
            };
            assert_eq!(
                store
                    .view(Query::default())
                    .await
                    .unwrap()
                    .totals
                    .closing_cents,
                "48050"
            );
            store.close().await.unwrap();
        });
        let copies: Vec<_> = Store::recent_backups(&data)
            .into_iter()
            .filter(|v| v.before_migration)
            .collect();
        assert_eq!(copies.len(), 1);
        assert_eq!(copies[0].encrypted, protected);
        let bytes = fs::read(&copies[0].path).unwrap();
        if let Some(original) = previous_copy.as_ref() {
            assert_eq!(original, &bytes)
        }
        previous_copy = Some(bytes);
    }
}

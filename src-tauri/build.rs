fn main() {
    #[cfg(feature = "desktop")]
    verify_commercial_bundle();
    #[cfg(feature = "commercial-licenses")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        commercial_bridge();
    }
    // Rust can still emit a separate PDB on MSVC when stripping the executable.
    // Target the Windows release binary only, including when cross-compiling.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
        && std::env::var("PROFILE").as_deref() == Ok("release")
    {
        println!("cargo:rustc-link-arg-bin=nexora=/DEBUG:NONE");
    }

    #[cfg(all(target_os = "macos", feature = "local-macos-license-pilot"))]
    build_local_mac_license();
    // Console verification examples need the same Common Controls v6 activation
    // as the desktop executable when linking the real Tauri updater on Windows.
    #[cfg(all(target_os = "windows", feature = "verify-updater"))]
    {
        println!("cargo:rustc-link-arg-examples=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-examples=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");
    }
    #[cfg(feature = "desktop")]
    tauri_build::build();
}

#[cfg(feature = "desktop")]
fn verify_commercial_bundle() {
    println!("cargo:rerun-if-env-changed=TAURI_CONFIG");
    let overlay = std::env::var("TAURI_CONFIG").ok().map(|config| {
        serde_json::from_str::<serde_json::Value>(&config).expect("Invalid TAURI_CONFIG")
    });
    let bundle_id = overlay
        .as_ref()
        .and_then(|config| config["identifier"].as_str());
    let is_commercial_bundle = bundle_id == Some("com.nexora.cashbook.commercial");
    let is_commercial_build = cfg!(feature = "commercial-licenses");
    let is_release = std::env::var("PROFILE").as_deref() == Ok("release");

    // Plain debug builds are used by cargo test without a Tauri overlay.
    if is_release || overlay.is_some() {
        assert_eq!(is_commercial_build, is_commercial_bundle,
            "Use --features commercial-licenses and --config src-tauri/tauri.commercial.conf.json together");
    }
}

#[cfg(all(target_os = "macos", feature = "local-macos-license-pilot"))]
fn build_local_mac_license() {
    use std::{env, path::PathBuf, process::Command};

    let source = "src/desktop/licensing/device/macos_local.swift";
    println!("cargo:rerun-if-changed={source}");
    let target = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64-apple-macosx12.0",
        Ok("x86_64") => "x86_64-apple-macosx12.0",
        _ => panic!("Unsupported architecture for the macOS license pilot"),
    };
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let object = output.join("macos-local-license.o");
    let archive = output.join("libnexora_macos_local_license.a");
    let swift = Command::new("xcrun")
        .args([
            "swiftc",
            "-target",
            target,
            "-parse-as-library",
            "-emit-object",
            "-module-name",
            "NexoraLocalLicense",
            source,
            "-o",
        ])
        .arg(&object)
        .status()
        .expect("Install the Apple Command Line Tools to build the local macOS license pilot");
    assert!(
        swift.success(),
        "Compiling the local macOS licensing bridge failed"
    );
    let library = Command::new("xcrun")
        .args(["libtool", "-static", "-o"])
        .arg(&archive)
        .arg(&object)
        .status()
        .expect("Could not run libtool");
    assert!(
        library.success(),
        "Archiving the local macOS licensing bridge failed"
    );
    let sdk = Command::new("xcrun")
        .args(["--sdk", "macosx", "--show-sdk-path"])
        .output()
        .expect("Could not locate the macOS SDK");
    assert!(sdk.status.success(), "Could not locate the macOS SDK");
    let sdk = String::from_utf8(sdk.stdout).unwrap();
    let compiler = Command::new("xcrun")
        .args(["--find", "swiftc"])
        .output()
        .expect("Could not locate the Swift toolchain");
    assert!(
        compiler.status.success(),
        "Could not locate the Swift toolchain"
    );
    let compiler = String::from_utf8(compiler.stdout).unwrap();
    let toolchain = PathBuf::from(compiler.trim())
        .parent()
        .and_then(std::path::Path::parent)
        .unwrap()
        .join("lib/swift/macosx");
    println!("cargo:rustc-link-search=native={}", output.display());
    println!(
        "cargo:rustc-link-search=native={}/usr/lib/swift",
        sdk.trim()
    );
    println!("cargo:rustc-link-search=native={}", toolchain.display());
    println!("cargo:rustc-link-lib=static=nexora_macos_local_license");
}

#[cfg(feature = "commercial-licenses")]
fn commercial_bridge() {
    use std::{env, path::PathBuf, process::Command};
    let source = "src/commercial/Enclave.swift";
    println!("cargo:rerun-if-changed={source}");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let target = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64-apple-macosx11.0",
        "x86_64" => "x86_64-apple-macosx11.0",
        _ => panic!("Unsupported Mac architecture"),
    };
    let status = Command::new("xcrun")
        .args([
            "swiftc",
            "-parse-as-library",
            "-emit-library",
            "-static",
            "-target",
            target,
            "-module-name",
            "CommercialEnclave",
            source,
            "-o",
        ])
        .arg(out.join("libCommercialEnclave.a"))
        .status()
        .unwrap();
    assert!(status.success(), "Could not build Secure Enclave bridge");
    let sdk = Command::new("xcrun")
        .arg("--show-sdk-path")
        .output()
        .unwrap();
    assert!(sdk.status.success());
    println!(
        "cargo:rustc-link-search=native={}/usr/lib/swift",
        String::from_utf8(sdk.stdout).unwrap().trim()
    );
    println!("cargo:rustc-link-search=native={}", out.display());
    let output = Command::new("xcrun")
        .args(["--find", "swiftc"])
        .output()
        .unwrap();
    let compiler = String::from_utf8(output.stdout).unwrap();
    let libs = PathBuf::from(compiler.trim())
        .ancestors()
        .nth(2)
        .unwrap()
        .join("lib/swift/macosx");
    println!("cargo:rustc-link-search=native={}", libs.display());
    println!("cargo:rustc-link-lib=static=CommercialEnclave");
}

fn main() {
    if std::env::var("PROFILE").as_deref() == Ok("release") && cfg!(feature = "license-stable") {
        for name in ["NEXORA_LICENSE_URL", "NEXORA_LICENSE_PUBLIC_KEYS"] {
            println!("cargo:rerun-if-env-changed={name}");
            assert!(
                std::env::var(name).is_ok_and(|value| !value.trim().is_empty()),
                "Missing {name} for the licensed release"
            );
        }
    }

    // Rust can still emit a separate PDB on MSVC when stripping the executable.
    // Target the Windows release binary only, including when cross-compiling.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
        && std::env::var("PROFILE").as_deref() == Ok("release")
    {
        println!("cargo:rustc-link-arg-bin=nexora=/DEBUG:NONE");
    }

    #[cfg(all(target_os = "macos", feature = "macos-enclave-storage"))]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_local_mac_license();
    }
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

#[cfg(all(target_os = "macos", feature = "macos-enclave-storage"))]
fn build_local_mac_license() {
    use std::{env, path::PathBuf, process::Command};

    let source = "src/desktop/licensing/device/macos_local.swift";
    println!("cargo:rerun-if-changed={source}");
    let target = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64-apple-macosx12.0",
        Ok("x86_64") => "x86_64-apple-macosx12.0",
        _ => panic!("Unsupported architecture for the macOS license storage"),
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
        .expect("Install the Apple Command Line Tools to build the local macOS license storage");
    assert!(
        swift.success(),
        "Compiling the macOS licensing bridge failed"
    );
    let library = Command::new("xcrun")
        .args(["libtool", "-static", "-o"])
        .arg(&archive)
        .arg(&object)
        .status()
        .expect("Could not run libtool");
    assert!(
        library.success(),
        "Archiving the macOS licensing bridge failed"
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

fn main() {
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

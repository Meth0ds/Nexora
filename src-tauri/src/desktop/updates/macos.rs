use crate::domain::Result;
use std::path::Path;
pub(super) fn bundle(exe: &Path) -> Result<&Path> {
    exe.ancestors()
        .nth(3)
        .filter(|p| p.extension().is_some_and(|s| s == "app"))
        .ok_or_else(|| "Abre la aplicación instalada para actualizar.".into())
}
pub(super) fn location(exe: &Path) -> Result<&Path> {
    let path = bundle(exe)?;
    let parent = path
        .parent()
        .ok_or("No se pudo localizar la carpeta de instalación.")?;
    if std::fs::metadata(parent)
        .map_err(|_| "No se pudo acceder a la aplicación.")?
        .permissions()
        .readonly()
        || path
            .components()
            .any(|c| c.as_os_str() == "AppTranslocation")
    {
        return Err("Instala Nexora en Aplicaciones antes de actualizar.".into());
    }
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let name = CString::new(parent.as_os_str().as_bytes()).map_err(|_| "Ruta inválida")?;
    // SAFETY: name is NUL terminated and stats is only read after success.
    unsafe {
        let mut stats = std::mem::MaybeUninit::<libc::statfs>::uninit();
        if libc::statfs(name.as_ptr(), stats.as_mut_ptr()) != 0
            || stats.assume_init().f_flags & libc::MNT_RDONLY as u32 != 0
        {
            return Err(
                "La aplicación está en un volumen de solo lectura. Instala Nexora en Aplicaciones."
                    .into(),
            );
        }
    }
    Ok(parent)
}
#[test]
fn exact_path() {
    let exe = Path::new("/Users/test/Aplicaciones con espacios/Nexora.app/Contents/MacOS/nexora");
    assert_eq!(
        bundle(exe).unwrap(),
        Path::new("/Users/test/Aplicaciones con espacios/Nexora.app")
    );
    assert!(bundle(Path::new("/tmp/debug/nexora")).is_err());
}

#[test]
fn rejects_translocation_and_read_only_install_locations() {
    let root = tempfile::tempdir().unwrap();
    let app = "Nexora.app/Contents/MacOS/nexora";
    let moved = root.path().join("AppTranslocation");
    std::fs::create_dir(&moved).unwrap();
    assert!(location(&moved.join(app)).is_err());

    let user = root.path().join("Mis aplicaciones");
    std::fs::create_dir(&user).unwrap();
    assert_eq!(location(&user.join(app)).unwrap(), user);
    let original = std::fs::metadata(&user).unwrap().permissions();
    let mut restricted = original.clone();
    restricted.set_readonly(true);
    std::fs::set_permissions(&user, restricted).unwrap();
    let result = location(&user.join(app)).map(Path::to_owned);
    std::fs::set_permissions(&user, original).unwrap();
    assert!(result.is_err());
}

#[test]
#[ignore = "Requiere el DMG de Nexora montado en solo lectura"]
fn rejects_mounted_dmg() {
    let mount = std::env::var_os("NEXORA_TEST_DMG").expect("Falta NEXORA_TEST_DMG");
    let exe = Path::new(&mount).join("Nexora.app/Contents/MacOS/nexora");
    assert!(exe.is_file());
    assert!(location(&exe).is_err());
}

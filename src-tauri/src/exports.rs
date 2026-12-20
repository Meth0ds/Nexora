//! Atomic document export, independently testable without a desktop runtime.
use crate::domain::Result;
use std::{
    future::Future,
    path::{Path, PathBuf},
};

#[cfg(any(feature = "desktop", test))]
pub(crate) mod pdf;
#[cfg(any(feature = "desktop", test))]
pub(crate) mod stream;

pub async fn write_export_file(target: PathBuf, bytes: Vec<u8>) -> Result<()> {
    write_with(target, bytes, tokio::fs::write).await
}
pub async fn write_export_as(target: PathBuf, format: &str, bytes: Vec<u8>) -> Result<()> {
    validate_export_format(&target, format)?;
    write_export_file(target, bytes).await
}

pub(crate) fn validate_export_format(target: &Path, format: &str) -> Result<()> {
    if !matches!(format, "pdf" | "xlsx" | "csv" | "zip")
        || !target
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case(format))
    {
        return Err(
            "La extensión del archivo debe coincidir con el formato de exportación elegido.".into(),
        );
    }
    Ok(())
}

async fn write_with<W, F>(target: PathBuf, bytes: Vec<u8>, writer: W) -> Result<()>
where
    W: FnOnce(PathBuf, Vec<u8>) -> F,
    F: Future<Output = std::io::Result<()>>,
{
    let extension = target
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(extension.as_str(), "pdf" | "xlsx" | "csv" | "zip") {
        return Err("Selecciona un archivo PDF, XLSX, ZIP o CSV.".into());
    }
    let temp = target.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    if let Err(error) = writer(temp.clone(), bytes).await {
        let _ = tokio::fs::remove_file(&temp).await;
        return Err(format!("No se ha guardado el archivo: {error}"));
    }
    // A successful write is not necessarily durable until the file is synced.
    let sync = async {
        let file = tokio::fs::OpenOptions::new()
            .write(true)
            .open(&temp)
            .await?;
        file.sync_all().await
    }
    .await;
    if let Err(error) = sync {
        let _ = tokio::fs::remove_file(&temp).await;
        return Err(format!("No se ha guardado el archivo: {error}"));
    }
    if let Err(error) = tokio::fs::rename(&temp, &target).await {
        let _ = tokio::fs::remove_file(&temp).await;
        return Err(format!("No se ha guardado el archivo: {error}"));
    }
    #[cfg(unix)]
    {
        let parent = target
            .parent()
            .unwrap_or_else(|| std::path::Path::new("."))
            .to_owned();
        tokio::task::spawn_blocking(move || std::fs::File::open(parent)?.sync_all())
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| {
                format!("El archivo se escribió, pero no se ha podido sincronizar su carpeta: {e}")
            })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn format_mismatch_leaves_the_existing_document_intact() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("informe.pdf");
        std::fs::write(&path, b"PDF original").unwrap();
        assert!(write_export_as(path.clone(), "xlsx", b"Excel".to_vec())
            .await
            .is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"PDF original");
    }
    #[tokio::test]
    async fn extensions_and_replacement_preserve_exact_bytes() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            "informe.XLSX",
            "informe.CSV",
            "informe.PDF",
            "minusculas.xlsx",
            "paquete.zip",
        ] {
            let target = dir.path().join(name);
            std::fs::write(&target, b"anterior").unwrap();
            write_export_file(target.clone(), b"nuevo documento".to_vec())
                .await
                .unwrap();
            assert_eq!(std::fs::read(target).unwrap(), b"nuevo documento");
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 5);
    }
    #[tokio::test]
    async fn partial_write_failure_preserves_original_and_removes_temporary_file() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("informe.xlsx");
        std::fs::write(&target, b"original").unwrap();
        let result = write_with(
            target.clone(),
            b"documento".to_vec(),
            |path, _| async move {
                tokio::fs::write(path, b"parcial").await?;
                Err(std::io::Error::other("Disco lleno simulado"))
            },
        )
        .await;
        assert!(result.unwrap_err().contains("Disco lleno"));
        assert_eq!(std::fs::read(target).unwrap(), b"original");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
    #[tokio::test]
    async fn invalid_extension_and_missing_directory_fail_without_creating_files() {
        let dir = tempfile::tempdir().unwrap();
        assert!(write_export_file(dir.path().join("datos.sqlite"), vec![1])
            .await
            .is_err());
        assert!(
            write_export_file(dir.path().join("ausente/informe.xlsx"), vec![1])
                .await
                .is_err()
        );
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }
    #[cfg(windows)]
    #[tokio::test]
    async fn locked_destination_preserves_original_and_cleans_temporary_file() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("abierto.xlsx");
        std::fs::write(&target, b"original").unwrap();
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&target)
            .unwrap();
        let result = write_export_file(target.clone(), b"reemplazo".to_vec()).await;
        assert!(result.is_err());
        drop(lock);
        assert_eq!(std::fs::read(target).unwrap(), b"original");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}

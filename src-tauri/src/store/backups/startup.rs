//! Recovery of a book that cannot be opened, resumable after an interruption.
use super::*;

impl Store {
    #[cfg(feature = "desktop")]
    pub(crate) async fn guard_plain_startup_recovery(
        data_dir: &Path,
        generation: Option<&security::Generation>,
        store: Option<&mut Self>,
    ) -> Result<()> {
        let checked = if let Some(store) = store {
            store.validate_book().await
        } else {
            let path = generation.map_or_else(
                || data_dir.join(BOOK_FILES[0]),
                |generation| generation.path(data_dir),
            );
            match std::fs::metadata(&path) {
                Ok(metadata) if metadata.is_file() => Self::inspect(&path).await.map(|_| ()),
                Ok(_) => return Err("NEXORA_SECURITY_IO:La ruta del libro no apunta a un archivo. Revisa la carpeta de datos.".into()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(error) => return Err(security::io_error(error)),
            }
        };
        match checked {
            Ok(()) => {
                Err("El libro está en buen estado. Utiliza Restaurar copia desde Ajustes.".into())
            }
            Err(error) if security::confirms_book_damage(&error) => Ok(()),
            Err(error) => Err(security::recovery_read_error(error)),
        }
    }

    pub async fn recover_unopened(data_dir: &Path, source: &Path) -> Result<()> {
        Self::recover_startup(data_dir, PreparedRestore::new(data_dir, source).await?).await
    }

    pub(crate) async fn recover_startup(
        data_dir: &Path,
        mut candidate: PreparedRestore,
    ) -> Result<()> {
        let stage = tempfile::tempdir_in(candidate.directory.path()).map_err(security::io_error)?;
        let staged_book = stage.path().join("nexora.sqlite");
        candidate.export_to(&staged_book, None).await?;
        let mut store = Store::open(stage.path().to_path_buf()).await?;
        store
            .record_startup_recovery(candidate.audit_source())
            .await?;
        store.close().await?;
        tokio::fs::rename(
            staged_book,
            candidate.directory.path().join("legacy.sqlite"),
        )
        .await
        .map_err(security::io_error)?;
        candidate.key = None;
        let directory = data_dir.to_path_buf();
        tokio::task::spawn_blocking(move || Self::recover_prepared(&directory, &candidate))
            .await
            .map_err(err)?
    }

    pub fn recover_prepared(data_dir: &Path, candidate: &PreparedRestore) -> Result<()> {
        if crate::security::Generation::load(data_dir)?.is_some() {
            return Err(security::LOCKED.into());
        }
        Self::resume_startup_recovery(data_dir)?;
        if candidate.key.is_some() {
            return Err(security::LOCKED.into());
        }
        let id = Uuid::new_v4();
        let recovery = data_dir.join("recovery");
        let rescue = recovery.join(format!("previo-arranque-{id}"));
        std::fs::create_dir_all(&rescue).map_err(err)?;
        let staged = rescue.join("candidate.sqlite");
        let legacy = candidate.directory.path().join("legacy.sqlite");
        std::fs::copy(
            if legacy.is_file() {
                legacy
            } else {
                candidate.snapshot()
            },
            &staged,
        )
        .map_err(err)?;
        std::fs::OpenOptions::new()
            .write(true)
            .open(&staged)
            .and_then(|file| security::sync_file_durable(&file))
            .and_then(|_| security::sync_directory(&rescue))
            .and_then(|_| security::sync_directory(&recovery))
            .map_err(err)?;
        security::replace(
            data_dir,
            &data_dir.join(RECOVERY_INTENT),
            &serde_json::to_vec(&id).map_err(err)?,
        )
        .map_err(|error| {
            if ErrorCode::WriteCommitted.is(&error) {
                // Only the intent is visible. The book has not been installed.
                "No se pudo confirmar el registro de recuperación. Reinicia Nexora para comprobar el estado del libro.".into()
            } else {
                error
            }
        })?;
        let install = (|| -> Result<()> {
            for name in BOOK_FILES {
                let original = data_dir.join(name);
                if original.try_exists().map_err(err)? {
                    security::move_file(&original, &rescue.join(name))?;
                }
            }
            // Confirm the rescue names are durable before publishing the replacement.
            security::sync_directory(&rescue).map_err(err)?;
            security::sync_directory(data_dir).map_err(err)?;
            security::move_file(&staged, &data_dir.join(BOOK_FILES[0]))
        })();
        if let Err(error) = install {
            Self::resume_startup_recovery(data_dir)?;
            return Err(error);
        }
        Self::resume_startup_recovery(data_dir).map_err(|_| {
            "NEXORA_WRITE_COMMITTED:El libro se recuperó. Reinicia Nexora para completar la recuperación.".into()
        })
    }

    pub(in crate::store) fn resume_startup_recovery(data_dir: &Path) -> Result<()> {
        let intent = data_dir.join(RECOVERY_INTENT);
        let bytes = match std::fs::read(&intent) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(err(e)),
        };
        let id: Uuid = serde_json::from_slice(&bytes).map_err(err)?;
        let rescue = data_dir
            .join("recovery")
            .join(format!("previo-arranque-{id}"));
        let staged = rescue.join("candidate.sqlite");
        if staged.try_exists().map_err(err)? {
            for name in BOOK_FILES {
                let preserved = rescue.join(name);
                if preserved.try_exists().map_err(err)? {
                    security::move_file(&preserved, &data_dir.join(name))?;
                }
            }
            security::sync_directory(data_dir).map_err(err)?;
            security::sync_directory(&rescue).map_err(err)?;
            // Remove the intent first so interruption during cleanup cannot be mistaken for a commit.
            std::fs::remove_file(&intent).map_err(err)?;
            security::sync_directory(data_dir).map_err(err)?;
            let _ = std::fs::remove_file(staged);
            return Ok(());
        }
        if !data_dir.join(BOOK_FILES[0]).is_file() {
            return Err("La recuperación quedó incompleta. Selecciona una copia comprobada antes de abrir el libro.".into());
        }
        security::sync_directory(data_dir).map_err(err)?;
        security::sync_directory(&rescue).map_err(err)?;
        // Completing a startup rescue must never import another computer's backup path.
        security::replace(
            data_dir,
            &data_dir.join("restore-local-backup.json"),
            &serde_json::to_vec(&data_dir.join("backups")).map_err(err)?,
        )?;
        match std::fs::remove_file(data_dir.join("backup-status.json")) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(err(error)),
        }
        security::sync_directory(data_dir).map_err(err)?;
        std::fs::remove_file(intent).map_err(err)?;
        security::sync_directory(data_dir).map_err(err)
    }
}

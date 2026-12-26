//! A copy checked in a private folder before it can replace a book.
use super::*;

impl PreparedRestore {
    #[cfg(feature = "desktop")]
    pub(crate) fn book_id(&self) -> Option<Uuid> {
        self.info.book_id
    }
    #[cfg(feature = "desktop")]
    pub(crate) fn take_encrypted_snapshot(
        self,
        protection: &super::super::Protection,
    ) -> Result<(tempfile::TempDir, Envelope)> {
        if self.encrypted || self.key.as_ref() != Some(&protection.key) {
            return Err(security::DAMAGED.into());
        }
        Ok((self.directory, protection.envelope.clone()))
    }

    #[cfg(feature = "desktop")]
    pub(crate) fn is_encrypted(&self) -> bool {
        self.encrypted
    }

    pub async fn new(data_dir: &Path, source: &Path) -> Result<Self> {
        Self::with_credentials(data_dir, source, None, None).await
    }

    pub(crate) async fn with_credentials(
        data_dir: &Path,
        source: &Path,
        credential: Option<(zeroize::Zeroizing<String>, bool)>,
        destination_key: Option<&Key>,
    ) -> Result<Self> {
        let input_path = source.to_path_buf();
        let (file, envelope, created_at) = tokio::task::spawn_blocking(move || {
            if !std::fs::metadata(&input_path)
                .map_err(security::io_error)?
                .is_file()
            {
                return Err("Selecciona un archivo de copia de Nexora.".to_owned());
            }
            let mut options = std::fs::OpenOptions::new();
            options.read(true);
            #[cfg(target_os = "macos")]
            {
                use std::os::unix::fs::OpenOptionsExt;
                // Open without waiting on a special file if the path changes after the check.
                options.custom_flags(libc::O_NONBLOCK);
            }
            let mut file = options.open(&input_path).map_err(security::io_error)?;
            let metadata = file.metadata().map_err(security::io_error)?;
            if !metadata.is_file() {
                return Err("Selecciona un archivo de copia de Nexora.".to_owned());
            }
            let envelope = security::read_backup(&mut file)?;
            let created_at = envelope
                .as_ref()
                .map(|_| metadata.modified())
                .transpose()
                .map_err(security::io_error)?
                .map(|modified| chrono::DateTime::<Utc>::from(modified).to_rfc3339());
            Ok((file, envelope, created_at))
        })
        .await
        .map_err(err)??;
        std::fs::create_dir_all(data_dir).map_err(security::io_error)?;
        let directory = tempfile::Builder::new()
            .prefix(".nexora-restore-")
            .tempdir_in(data_dir)
            .map_err(security::io_error)?;
        let snapshot = directory.path().join("snapshot.sqlite");
        let encrypted = envelope.is_some();
        let key = if let Some(envelope) = envelope.clone() {
            let (secret, recovery) = credential.ok_or(security::CREDENTIAL_REQUIRED)?;
            let key = tokio::task::spawn_blocking(move || envelope.unlock(&secret, recovery))
                .await
                .map_err(|_| security::DAMAGED)??;
            let mut input = tokio::fs::File::from_std(file);
            let mut output = tokio::fs::File::create(&snapshot)
                .await
                .map_err(security::io_error)?;
            tokio::io::copy(&mut input, &mut output)
                .await
                .map_err(security::io_error)?;
            output.sync_all().await.map_err(security::io_error)?;
            Some(key)
        } else {
            drop(file);
            if let Some(key) = destination_key {
                import_plain_backup(source, &snapshot, key).await?;
            } else {
                let mut conn = Store::open_backup(source).await?;
                let copied = copy_sqlite(&mut conn, &snapshot).await;
                let closed = conn.close().await.map_err(err);
                copied.and(closed)?;
            }
            destination_key.cloned()
        };
        let migrator = sqlx::migrate!("./migrations");
        let mut info = Store::upgrade_and_inspect_copy(&snapshot, &migrator, key.as_ref())
            .await
            .map_err(|error| {
                if key.is_some() {
                    security::storage_error(error)
                } else {
                    error
                }
            })?;
        // Recent local copies keep their receipts in a folder next to them.
        if let Some(folder) = source.parent() {
            Vault::new(folder, key.as_ref().filter(|_| encrypted))
                .complete(&snapshot, key.as_ref())
                .await?;
        }
        info.path = source.to_string_lossy().into();
        info.created_at = match created_at {
            Some(created_at) => created_at,
            None => Store::backup_date(source)?,
        };
        // Only inspect the frozen, upgraded snapshot. No summary is written to
        // backup-status.json, and the original file is never opened for writing.
        let rehearsal = Self::rehearse(&snapshot, key.as_ref()).await?;
        Ok(Self {
            rehearsal,
            directory,
            info,
            token: Uuid::new_v4().to_string(),
            key,
            encrypted,
            #[cfg(feature = "desktop")]
            envelope,
        })
    }

    #[cfg(feature = "desktop")]
    pub(crate) fn backup_protection(&self) -> Option<(Envelope, Key)> {
        Some((self.envelope.clone()?, self.key.clone()?))
    }

    pub(crate) async fn export_to(&self, path: &Path, key: Option<&Key>) -> Result<()> {
        let mut source =
            open_connection(&self.snapshot(), self.key.as_ref(), false, false, false).await?;
        let exported = export_database(&mut source, path, key).await;
        let closed = source.close().await.map_err(err);
        exported.and(closed)
    }

    pub(super) async fn rehearse(path: &Path, key: Option<&Key>) -> Result<serde_json::Value> {
        use futures_util::TryStreamExt;
        use sha2::{Digest, Sha256};
        let mut db = open_connection(path, key, false, true, false).await?;
        let (active, closed, review, opening): (i64, i64, i64, String) = sqlx::query_as(
            "SELECT (SELECT count(*) FROM journal_entries WHERE voided=0),
                    (SELECT count(*) FROM day_closures WHERE status='closed'),
                    (SELECT count(*) FROM day_closures WHERE status='review'),
                    value->>'$.opening_cents' FROM settings WHERE id=1",
        )
        .fetch_one(&mut db)
        .await
        .map_err(err)?;
        let mut balance = i128::from(amount(&opening, true)?);
        let mut amounts=sqlx::query_scalar::<_,i64>(
            "SELECT CASE WHEN kind IN ('expense','other_outgoing','adjustment_negative') THEN -cents ELSE cents END
             FROM journal_entries WHERE voided=0"
        ).fetch(&mut db);
        while let Some(cents) = amounts.try_next().await.map_err(err)? {
            balance += i128::from(cents);
        }
        drop(amounts);
        let mut files = sqlx::query_as::<_, (i64, String, Vec<u8>)>(
            "SELECT size,digest,content FROM movement_attachments",
        )
        .fetch(&mut db);
        let mut attachments = 0;
        while let Some((size, digest, bytes)) = files.try_next().await.map_err(err)? {
            let bytes = zeroize::Zeroizing::new(bytes);
            if size != bytes.len() as i64 || format!("{:x}", Sha256::digest(&*bytes)) != digest {
                return Err(
                    "NEXORA_INVALID_DATA:Un adjunto de la copia no coincide con su registro."
                        .into(),
                );
            }
            attachments += 1;
        }
        drop(files);
        db.close().await.map_err(err)?;
        Ok(
            serde_json::json!({"active":active,"closed":closed,"review":review,"attachments":attachments,"balance":balance.to_string()}),
        )
    }

    pub fn preview(&self) -> RestorePreview {
        RestorePreview {
            rehearsal: self.rehearsal.clone(),
            info: self.info.clone(),
            token: self.token.clone(),
            encrypted: self.encrypted,
        }
    }

    pub(crate) fn audit_source(&self) -> String {
        let name = Path::new(&self.info.path).file_name().unwrap_or_default();
        serde_json::json!({
            "source": name.to_string_lossy(),
            "copy_created_at": self.info.created_at,
        })
        .to_string()
    }

    pub(crate) fn checked<'a>(candidate: &'a Option<Self>, token: &str) -> Result<&'a Self> {
        candidate
            .as_ref()
            .filter(|candidate| candidate.token == token)
            .ok_or_else(|| "Vuelve a comprobar la copia antes de restaurarla.".into())
    }

    pub fn take(candidate: &mut Option<Self>, token: &str) -> Result<Self> {
        Self::checked(candidate, token)?;
        Ok(candidate.take().unwrap())
    }

    #[cfg(feature = "desktop")]
    pub(crate) fn matches_encrypted_token(&self, token: &str) -> bool {
        self.encrypted && self.token == token
    }

    pub(super) fn snapshot(&self) -> PathBuf {
        self.directory.path().join("snapshot.sqlite")
    }
}

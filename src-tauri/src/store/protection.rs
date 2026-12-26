use super::{err, Store};
use crate::error_code::ErrorCode;
#[cfg(any(feature = "desktop", test))]
use crate::security::Generation;
use crate::{
    domain::Result,
    security::{self, Envelope, Key},
};
use libsqlite3_sys as sqlite;
use sqlx::{sqlite::SqliteConnectOptions, ConnectOptions, Connection, SqliteConnection};
use std::{path::Path, ptr};

#[derive(Clone)]
pub(crate) struct Protection {
    pub(super) envelope: Envelope,
    pub(crate) key: Key,
}

impl Protection {
    pub(super) fn new(envelope: Envelope, key: Key) -> Self {
        Self { envelope, key }
    }
}

pub(super) async fn open_connection(
    path: &Path,
    key: Option<&Key>,
    create: bool,
    read_only: bool,
    wal: bool,
) -> Result<SqliteConnection> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(create)
        .read_only(read_only)
        .foreign_keys(false)
        .busy_timeout(std::time::Duration::from_secs(3))
        .disable_statement_logging();
    let mut conn = SqliteConnection::connect_with(&options)
        .await
        .map_err(err)?;
    if let Some(key) = key {
        let code = {
            let mut handle = conn.lock_handle().await.map_err(err)?;
            let value = security::sqlcipher_key(key);
            // The guarded connection is idle and the key bytes outlive this call.
            unsafe {
                sqlite::sqlite3_key(
                    handle.as_raw_handle().as_ptr(),
                    value.as_ptr().cast(),
                    value.len() as i32,
                )
            }
        };
        if code != sqlite::SQLITE_OK {
            return Err(security::DAMAGED.into());
        }
        let version: Option<String> = sqlx::query_scalar("PRAGMA cipher_version")
            .fetch_optional(&mut conn)
            .await
            .map_err(err)?;
        if !version.is_some_and(|v| v.starts_with("4.")) {
            return Err(security::FORMAT.into());
        }
        sqlx::query("PRAGMA cipher_compatibility=4; PRAGMA cipher_memory_security=ON")
            .execute(&mut conn)
            .await
            .map_err(err)?;
    }
    sqlx::query("PRAGMA temp_store=MEMORY; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON")
        .execute(&mut conn)
        .await
        .map_err(err)?;
    if wal {
        #[cfg(target_os = "macos")]
        sqlx::query("PRAGMA fullfsync=ON; PRAGMA checkpoint_fullfsync=ON")
            .execute(&mut conn)
            .await
            .map_err(err)?;
        sqlx::query("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL")
            .execute(&mut conn)
            .await
            .map_err(err)?;
    }
    Ok(conn)
}

pub(super) async fn attach(
    conn: &mut SqliteConnection,
    path: &Path,
    alias: &'static str,
    key: Option<&Key>,
) -> Result<()> {
    let path = path
        .to_str()
        .filter(|value| !value.contains('\0'))
        .ok_or("La ruta seleccionada no es válida.")?;
    let path_len =
        i32::try_from(path.len()).map_err(|_| "La ruta seleccionada es demasiado larga.")?;
    let mut handle = conn.lock_handle().await.map_err(err)?;
    let mut execute = || {
        let encoded = key.map(security::sqlcipher_key);
        // An empty key explicitly selects plaintext, even on an encrypted connection.
        let key = encoded.as_ref().map_or(&[][..], |bytes| bytes.as_slice());
        let db = handle.as_raw_handle().as_ptr();
        // The guard excludes SQLx's worker. The buffers outlive finalize, so
        // SQLite can borrow the key without making a transient binding copy.
        let code = unsafe {
            let mut statement = ptr::null_mut();
            let mut code = sqlite::sqlite3_prepare_v2(
                db,
                c"ATTACH DATABASE ? AS ? KEY ?".as_ptr(),
                -1,
                &mut statement,
                ptr::null_mut(),
            );
            if code == sqlite::SQLITE_OK {
                code = sqlite::sqlite3_bind_text(
                    statement,
                    1,
                    path.as_ptr().cast(),
                    path_len,
                    sqlite::SQLITE_STATIC(),
                );
            }
            if code == sqlite::SQLITE_OK {
                code = sqlite::sqlite3_bind_text(
                    statement,
                    2,
                    alias.as_ptr().cast(),
                    alias.len() as i32,
                    sqlite::SQLITE_STATIC(),
                );
            }
            if code == sqlite::SQLITE_OK {
                code = sqlite::sqlite3_bind_blob(
                    statement,
                    3,
                    key.as_ptr().cast(),
                    key.len() as i32,
                    sqlite::SQLITE_STATIC(),
                );
            }
            if code == sqlite::SQLITE_OK {
                code = sqlite::sqlite3_step(statement);
            }
            let finalized = sqlite::sqlite3_finalize(statement);
            if code == sqlite::SQLITE_DONE {
                finalized
            } else {
                code
            }
        };
        if code == sqlite::SQLITE_OK {
            Ok(())
        } else {
            Err(handle
                .last_error()
                .map_or_else(|| err(format!("SQLite ({code})")), err))
        }
    };
    if tokio::runtime::Handle::try_current()
        .is_ok_and(|runtime| runtime.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread)
    {
        tokio::task::block_in_place(execute)
    } else {
        execute()
    }
}

pub(super) async fn export_database(
    conn: &mut SqliteConnection,
    path: &Path,
    key: Option<&Key>,
) -> Result<()> {
    std::fs::File::create_new(path).map_err(security::io_error)?;
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&mut *conn)
        .await
        .map_err(err)?;
    attach(conn, path, "nexora_snapshot", key).await?;
    let exported = async {
        let mode: String = sqlx::query_scalar("PRAGMA nexora_snapshot.journal_mode=DELETE")
            .fetch_one(&mut *conn)
            .await
            .map_err(err)?;
        if !mode.eq_ignore_ascii_case("delete") {
            return Err(
                "NEXORA_SECURITY_IO:No se ha podido preparar una copia independiente del WAL."
                    .into(),
            );
        }
        sqlx::query("SELECT sqlcipher_export('nexora_snapshot')")
            .execute(&mut *conn)
            .await
            .map_err(err)?;
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "PRAGMA nexora_snapshot.user_version={version}"
        )))
        .execute(&mut *conn)
        .await
        .map_err(err)?;
        Ok(())
    }
    .await;
    let detached = sqlx::query("DETACH DATABASE nexora_snapshot")
        .execute(&mut *conn)
        .await
        .map_err(err);
    exported.and(detached.map(|_| ()))
}

pub(super) async fn import_plain_backup(source: &Path, target: &Path, key: &Key) -> Result<()> {
    let absolute = std::path::absolute(source).map_err(security::io_error)?;
    let mut uri =
        url::Url::from_file_path(absolute).map_err(|_| "La ruta de la copia no es válida.")?;
    uri.set_query(Some("mode=ro"));
    let mut conn = open_connection(target, Some(key), true, false, false).await?;
    attach(&mut conn, Path::new(uri.as_str()), "source", None).await?;
    let version: i64 = sqlx::query_scalar("PRAGMA source.user_version")
        .fetch_one(&mut conn)
        .await
        .map_err(err)?;
    sqlx::query("SELECT sqlcipher_export('main', 'source')")
        .execute(&mut conn)
        .await
        .map_err(err)?;
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "PRAGMA main.user_version={version}"
    )))
    .execute(&mut conn)
    .await
    .map_err(err)?;
    conn.close().await.map_err(err)
}

pub(super) async fn verify_cipher(conn: &mut SqliteConnection) -> Result<()> {
    let failures: Vec<String> = sqlx::query_scalar("PRAGMA cipher_integrity_check")
        .fetch_all(conn)
        .await
        .map_err(err)?;
    if !failures.is_empty() {
        return Err(security::DAMAGED.into());
    }
    Ok(())
}

pub(super) async fn snapshot_to(
    conn: &mut SqliteConnection,
    path: &Path,
    protection: Option<&Protection>,
) -> Result<()> {
    let Some(protection) = protection else {
        sqlx::query("VACUUM main INTO ?")
            .bind(path.to_string_lossy().as_ref())
            .execute(conn)
            .await
            .map_err(err)?;
        return Ok(());
    };
    let stage = tempfile::tempdir_in(path.parent().expect("snapshot directory"))
        .map_err(security::io_error)?;
    let sqlite = stage.path().join("snapshot.sqlite");
    export_database(conn, &sqlite, Some(&protection.key)).await?;
    let output = path.to_path_buf();
    let envelope = protection.envelope.clone();
    tokio::task::spawn_blocking(move || security::pack_backup(stage, &output, &envelope))
        .await
        .map_err(err)?
}

impl Store {
    pub(crate) async fn close(self) -> Result<()> {
        self.conn.close().await.map_err(err)
    }

    #[cfg(feature = "desktop")]
    pub(crate) fn protection(&self) -> Option<&Protection> {
        self.protection.as_ref()
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) async fn stage_generation(
        &self,
        generation: &Generation,
        key: Option<Key>,
    ) -> Result<Self> {
        let mut source = open_connection(
            &self.book_path,
            self.protection.as_ref().map(|p| &p.key),
            false,
            false,
            false,
        )
        .await?;
        export_database(&mut source, &generation.path(&self.data_dir), key.as_ref()).await?;
        source.close().await.map_err(err)?;
        let (mut store, _) =
            Self::open_generation(self.data_dir.clone(), Some(generation), key).await?;
        if let Err(error) = store.verify_generation().await {
            let _ = store.close().await;
            return Err(error);
        }
        Ok(store)
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) async fn verify_generation(&mut self) -> Result<()> {
        if self.protection.is_some() {
            verify_cipher(&mut self.conn).await?;
        }
        let integrity: Vec<String> = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_all(&mut self.conn)
            .await
            .map_err(err)?;
        if integrity.as_slice() != ["ok"] {
            return Err(security::DAMAGED.into());
        }
        let (busy, _, _): (i64, i64, i64) = sqlx::query_as("PRAGMA wal_checkpoint(TRUNCATE)")
            .fetch_one(&mut self.conn)
            .await
            .map_err(err)?;
        if busy != 0 {
            return Err("NEXORA_SECURITY_IO:Otro proceso está utilizando el libro. Cierra la otra aplicación y vuelve a intentarlo.".into());
        }
        Ok(())
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) async fn initialize_protected_candidate(
        &mut self,
        action: super::Action,
    ) -> Result<()> {
        if self.protection.is_none() || !matches!(&action, super::Action::Initialize { .. }) {
            return Err(security::DAMAGED.into());
        }
        self.mutate(action).await?;
        self.verify_generation().await
    }

    #[cfg(feature = "desktop")]
    pub(crate) async fn replace_plain_generation(
        directory: &Path,
        candidate: &super::PreparedRestore,
    ) -> Result<()> {
        let generation = Generation::new(None);
        generation.record_pending(directory)?;
        let result: Result<()> = async {
            candidate
                .export_to(&generation.path(directory), None)
                .await?;
            let (mut store, _) =
                Self::open_generation(directory.to_path_buf(), Some(&generation), None).await?;
            store
                .set_restored_backup_dir(directory.join("backups").to_string_lossy().into())
                .await?;
            store
                .record_startup_recovery(candidate.audit_source())
                .await?;
            store.verify_generation().await?;
            let publication = generation.publish(directory);
            if publication.is_ok() {
                store.reset_backup_after_restore();
                store.enable_durable_backups().await;
            }
            let closed = store.close().await;
            publication?;
            closed.map_err(|_| security::COMMITTED_CLEANUP.into())
        }
        .await;
        if result
            .as_ref()
            .err()
            .is_some_and(|e| !ErrorCode::WriteCommitted.is(e))
        {
            generation.rollback(directory)?;
        }
        result?;
        generation
            .cleanup(directory)
            .and_then(|_| Generation::finish_pending(directory))
            .map_err(|_| security::COMMITTED_CLEANUP.into())
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) async fn stage_recovery(
        directory: &Path,
        candidate: &super::PreparedRestore,
        generation: &Generation,
        key: Key,
    ) -> Result<Self> {
        let path = generation.path(directory);
        candidate.export_to(&path, Some(&key)).await?;
        let (mut store, _) =
            Self::open_generation(directory.to_path_buf(), Some(generation), Some(key)).await?;
        let prepared = async {
            store
                .set_restored_backup_dir(directory.join("backups").to_string_lossy().into())
                .await?;
            store
                .record_startup_recovery(candidate.audit_source())
                .await?;
            store.verify_generation().await
        }
        .await;
        if let Err(error) = prepared {
            let _ = store.close().await;
            return Err(error);
        }
        Ok(store)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        domain::{default_boxes, CashBox, Settings},
        store::{Action, CashCountDraft, MovementTemplateDraft, PreparedRestore},
    };
    use std::{fs, path::PathBuf};
    const PASSWORD: &str = "muchas palabras en la contraseña 🔐";
    const NEW_PASSWORD: &str = "una nueva frase para abrir el libro";
    const MARKER: &str = "NEGOCIO-FICTICIO-SOLO-PARA-PRUEBAS";

    async fn initialized(path: PathBuf, backups: &Path) -> Store {
        let mut store = Store::open(path).await.unwrap();
        store
            .mutate(Action::Initialize {
                settings: Settings {
                    business: MARKER.into(),
                    opening_date: "2026-10-01".into(),
                    opening_cents: "100".into(),
                    backup_dir: backups.to_string_lossy().into(),
                    retention: 2,
                    check_updates: false,
                },
                boxes: default_boxes(),
                confirm_zero: false,
            })
            .await
            .unwrap();
        store
    }

    fn encrypted(path: &Path) {
        let bytes = fs::read(path).unwrap();
        assert!(
            !bytes.starts_with(b"SQLite format 3\0"),
            "{}",
            path.display()
        );
        assert!(
            !bytes.windows(MARKER.len()).any(|w| w == MARKER.as_bytes()),
            "{}",
            path.display()
        );
    }

    #[tokio::test]
    async fn encrypted_receipt_round_trip_preserves_bytes_and_protects_the_snapshot() {
        use crate::domain::{Entry, Kind};

        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("data");
        let copies = root.path().join("copies");
        let original = initialized(directory.clone(), &copies).await;
        let code = security::recovery_code().unwrap();
        let (envelope, key) = Envelope::new(PASSWORD, &code).unwrap();
        let generation = Generation::new(Some(envelope));
        let mut protected = original
            .stage_generation(&generation, Some(key))
            .await
            .unwrap();
        original.close().await.unwrap();
        generation.publish(&directory).unwrap();
        generation.cleanup(&directory).unwrap();
        let file = root.path().join(format!("{MARKER}.png"));
        image::RgbImage::from_pixel(8, 8, image::Rgb([17, 81, 135]))
            .save(&file)
            .unwrap();
        let entry = Entry {
            id: String::new(),
            date: "2026-10-02".into(),
            position: 0,
            kind: Kind::Expense,
            concept: "Justificante".into(),
            cents: "100".into(),
            category: String::new(),
            notes: String::new(),
            boxes: vec![],
            allocated: false,
            allocations: vec![],
            voided: false,
            version: 0,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let id = protected
            .mutate(Action::SaveEntryWithAttachments {
                operation: uuid::Uuid::new_v4(),
                entry,
                before_id: None,
                after_id: None,
                attachments: vec![file.to_string_lossy().into_owned()],
            })
            .await
            .unwrap();
        let attachment =
            serde_json::to_value(protected.movement_attachments(&id).await.unwrap()).unwrap();
        let receipt = uuid::Uuid::parse_str(attachment[0]["id"].as_str().unwrap()).unwrap();
        let backup = protected.backup(copies, false).await.unwrap();
        encrypted(Path::new(&backup.path));
        let expected = fs::read(file).unwrap();
        let bytes = fs::read(&backup.path).unwrap();
        assert!(!bytes
            .windows(expected.len())
            .any(|sequence| sequence == expected));
        let candidate = PreparedRestore::with_credentials(
            &directory,
            Path::new(&backup.path),
            Some((zeroize::Zeroizing::new(PASSWORD.into()), false)),
            None,
        )
        .await
        .unwrap();
        protected
            .mutate(Action::RemoveAttachment {
                operation: uuid::Uuid::new_v4(),
                id: receipt,
            })
            .await
            .unwrap();
        protected.restore_prepared(&candidate).await.unwrap();
        let (_, actual) = protected.attachment_content(receipt).await.unwrap();
        assert_eq!(actual.as_slice(), expected);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn encrypted_attachment_can_be_retried_on_the_same_connection() {
        let directory = tempfile::tempdir().unwrap();
        let mut source = open_connection(
            &directory.path().join("origen.sqlite"),
            None,
            true,
            false,
            false,
        )
        .await
        .unwrap();
        sqlx::query("CREATE TABLE fixture (value INTEGER); INSERT INTO fixture VALUES (42)")
            .execute(&mut source)
            .await
            .unwrap();
        let target = directory.path().join("copia de l'área.sqlite");
        let key = zeroize::Zeroizing::new(std::array::from_fn(|index| index as u8));
        assert_eq!(
            security::sqlcipher_key(&key).as_slice(),
            b"x'000102030405060708090A0B0C0D0E0F101112131415161718191A1B1C1D1E1F'"
        );
        export_database(&mut source, &target, Some(&key))
            .await
            .unwrap();
        encrypted(&target);

        let wrong_key = zeroize::Zeroizing::new([0xff; 32]);
        assert!(attach(&mut source, &target, "recovery", Some(&wrong_key))
            .await
            .is_err());
        attach(&mut source, &target, "recovery", Some(&key))
            .await
            .unwrap();
        let value: i64 = sqlx::query_scalar("SELECT value FROM recovery.fixture")
            .fetch_one(&mut source)
            .await
            .unwrap();
        assert_eq!(value, 42);
        source.close().await.unwrap();
    }

    #[tokio::test]
    async fn initializes_only_the_encrypted_candidate_and_resumes_interrupted_publication() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().join("libro");
        let backups = temp.path().join("copias");
        let action = Action::Initialize {
            settings: Settings {
                business: MARKER.into(),
                opening_date: "2026-10-01".into(),
                opening_cents: "100".into(),
                backup_dir: backups.to_string_lossy().into(),
                retention: 2,
                check_updates: false,
            },
            boxes: default_boxes(),
            confirm_zero: false,
        };
        let mut original = Store::open(data.clone()).await.unwrap();
        let code = security::recovery_code().unwrap();
        let (envelope, key) = Envelope::new(PASSWORD, &code).unwrap();
        let interrupted = Generation::new(Some(envelope.clone()));
        interrupted.record_pending(&data).unwrap();
        let mut staged = original
            .stage_generation(&interrupted, Some(key.clone()))
            .await
            .unwrap();
        staged
            .initialize_protected_candidate(action.clone())
            .await
            .unwrap();
        encrypted(&interrupted.path(&data));
        assert!(original.settings().await.unwrap().is_none());
        staged.close().await.unwrap();
        Generation::resume(&data, None).unwrap();
        assert!(!interrupted.path(&data).exists());
        assert!(original.settings().await.unwrap().is_none());

        let generation = Generation::new(Some(envelope.clone()));
        generation.record_pending(&data).unwrap();
        let mut staged = original
            .stage_generation(&generation, Some(key.clone()))
            .await
            .unwrap();
        staged.initialize_protected_candidate(action).await.unwrap();
        generation.publish(&data).unwrap();
        staged.close().await.unwrap();
        original.close().await.unwrap();

        let active = Generation::load(&data).unwrap().unwrap();
        Generation::resume(&data, Some(&active)).unwrap();
        assert_eq!(
            Store::open(data.clone()).await.err().unwrap(),
            security::LOCKED
        );
        assert_eq!(envelope.unlock(&code, true).unwrap(), key);
        let password_key = envelope.unlock(PASSWORD, false).unwrap();
        let (mut reopened, _) = Store::open_generation(data, Some(&active), Some(password_key))
            .await
            .unwrap();
        assert_eq!(reopened.settings().await.unwrap().unwrap().business, MARKER);
        assert_eq!(reopened.boxes().await.unwrap().len(), 5);
        reopened
            .mutate(Action::SaveBox {
                cash_box: CashBox {
                    id: String::new(),
                    name: "Otra caja".into(),
                    active: true,
                },
            })
            .await
            .unwrap();
        let first = fs::read_dir(backups)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert_eq!(
            first.extension().and_then(|extension| extension.to_str()),
            Some("nexora")
        );
        encrypted(&first);
    }

    #[tokio::test]
    async fn converts_rotates_recovers_and_restores_authenticated_snapshots() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().join("libro de caja");
        let backups = temp.path().join("copias");
        let mut legacy = initialized(data.clone(), &backups).await;
        let plain_backup = legacy.backup(backups.clone(), false).await.unwrap();
        let code = security::recovery_code().unwrap();
        let (envelope, key) = Envelope::new(PASSWORD, &code).unwrap();
        let generation = Generation::new(Some(envelope.clone()));
        let mut store = legacy
            .stage_generation(&generation, Some(key.clone()))
            .await
            .unwrap();
        encrypted(&generation.path(&data));
        assert!(Generation::load(&data).unwrap().is_none());
        generation.publish(&data).unwrap();
        legacy.close().await.unwrap();
        generation.cleanup(&data).unwrap();
        assert_eq!(
            Store::open(data.clone()).await.err().unwrap(),
            security::LOCKED
        );
        assert!(
            open_connection(&generation.path(&data), None, false, true, false)
                .await
                .is_ok(),
            "SQLite must defer page reads until the first query"
        );
        let mut unkeyed = open_connection(&generation.path(&data), None, false, true, false)
            .await
            .unwrap();
        assert!(sqlx::query("SELECT value FROM settings")
            .fetch_one(&mut unkeyed)
            .await
            .is_err());
        unkeyed.close().await.unwrap();
        assert_eq!(
            envelope.unlock("no es la contraseña", false).unwrap_err(),
            security::BAD_CREDENTIAL
        );
        assert_eq!(envelope.unlock(&code.to_lowercase(), true).unwrap(), key);

        let main_before = fs::read(generation.path(&data)).unwrap();
        sqlx::query(
            "UPDATE settings SET value=json_set(value, '$.business', 'Venta confirmada en el WAL')",
        )
        .execute(&mut store.conn)
        .await
        .unwrap();
        encrypted(&PathBuf::from(format!(
            "{}-wal",
            generation.path(&data).display()
        )));
        assert_eq!(fs::read(generation.path(&data)).unwrap(), main_before);
        let snapshot = store.cash_count_snapshot().await.unwrap();
        let count = CashCountDraft {
            id: snapshot.id,
            date: snapshot.date,
            counted_cents: snapshot.expected_cents.clone(),
            expected_cents: snapshot.expected_cents,
            denominations: None,
            adjustment_reason: None,
        };
        store
            .mutate(Action::RecordCashCount {
                draft: count.clone(),
            })
            .await
            .unwrap();
        let template_id = store
            .mutate(Action::SaveMovementTemplate {
                id: None,
                version: None,
                draft: MovementTemplateDraft {
                    name: "Pago periódico con datos del libro".into(),
                    kind: crate::domain::Kind::Expense,
                    concept: MARKER.into(),
                    category: "".into(),
                    notes: "".into(),
                    boxes: vec![],
                    split: false,
                    fixed_cents: Some("12500".into()),
                    allocations: vec![],
                },
            })
            .await
            .unwrap();
        let backup = store.backup(backups.clone(), false).await.unwrap();
        let automatic = store.backup(backups.clone(), true).await.unwrap();
        let updater = store.recovery_backup().await.unwrap();
        for path in [
            Path::new(&backup.path),
            Path::new(&automatic.path),
            &updater,
        ] {
            encrypted(path);
            assert_eq!(
                PreparedRestore::new(&data, path).await.err().unwrap(),
                security::CREDENTIAL_REQUIRED
            );
            use unicode_normalization::UnicodeNormalization;
            let candidate = PreparedRestore::with_credentials(
                &data,
                path,
                Some((zeroize::Zeroizing::new(PASSWORD.nfd().collect()), false)),
                None,
            )
            .await
            .unwrap();
            let preview = serde_json::to_value(candidate.preview()).unwrap();
            assert_eq!(preview["business"], "Venta confirmada en el WAL");
        }
        let tampered = backups.join("dañada.nexora");
        let mut bytes = fs::read(&backup.path).unwrap();
        let index = bytes.len() - 30;
        bytes[index] ^= 0x20;
        fs::write(&tampered, bytes).unwrap();
        assert_eq!(
            PreparedRestore::with_credentials(
                &data,
                &tampered,
                Some((zeroize::Zeroizing::new(PASSWORD.into()), false)),
                None,
            )
            .await
            .err()
            .unwrap(),
            security::DAMAGED
        );

        let new_code = security::recovery_code().unwrap();
        let (new_envelope, new_key) = Envelope::new(NEW_PASSWORD, &new_code).unwrap();
        let rotated = Generation::new(Some(new_envelope.clone()));
        let mut destination = store
            .stage_generation(&rotated, Some(new_key.clone()))
            .await
            .unwrap();
        rotated.publish(&data).unwrap();
        store.close().await.unwrap();
        rotated.cleanup(&data).unwrap();
        assert!(!generation.path(&data).exists());
        assert!(new_envelope.unlock(PASSWORD, false).is_err());
        assert!(new_envelope.unlock(&code, true).is_err());
        assert!(
            open_connection(&rotated.path(&data), Some(&key), false, false, true)
                .await
                .is_err()
        );
        assert_eq!(new_envelope.unlock(NEW_PASSWORD, false).unwrap(), new_key);

        let other_data = temp.path().join("otro equipo");
        let other_backups = temp.path().join("otras copias");
        let mut other_store = initialized(other_data.clone(), &other_backups).await;
        let candidate = PreparedRestore::with_credentials(
            &other_data,
            Path::new(&backup.path),
            Some((zeroize::Zeroizing::new(code.to_string()), true)),
            None,
        )
        .await
        .unwrap();
        other_store.restore_prepared(&candidate).await.unwrap();
        let template = other_store.movement_templates().await.unwrap().remove(0);
        assert_eq!(template.id.to_string(), template_id);
        assert_eq!(template.draft.concept, MARKER);
        assert_eq!(template.draft.fixed_cents.as_deref(), Some("12500"));
        assert_eq!(
            other_store.cash_count_history(None).await.unwrap().items[0].details,
            count
        );
        assert_eq!(
            other_store.settings().await.unwrap().unwrap().backup_dir,
            other_backups.to_string_lossy()
        );

        let old_plain = PreparedRestore::with_credentials(
            &data,
            Path::new(&plain_backup.path),
            None,
            Some(&new_key),
        )
        .await
        .unwrap();
        destination.restore_prepared(&old_plain).await.unwrap();
        encrypted(&rotated.path(&data));
        let recovered = Generation::new(Some(new_envelope));
        let mut recovered_store = Store::stage_recovery(&data, &candidate, &recovered, new_key)
            .await
            .unwrap();
        assert_eq!(
            recovered_store
                .cash_count_history(None)
                .await
                .unwrap()
                .items[0]
                .details,
            count
        );
        let template = recovered_store
            .movement_templates()
            .await
            .unwrap()
            .remove(0);
        assert_eq!(template.id.to_string(), template_id);
        let restored = &recovered_store.history(None).await.unwrap()[0];
        assert_eq!(restored.action, "recuperación al iniciar");
        let origin: serde_json::Value =
            serde_json::from_str(restored.after_json.as_deref().unwrap()).unwrap();
        assert!(origin["source"].as_str().unwrap().ends_with(".nexora"));
        assert!(origin["copy_created_at"].is_string());
        recovered_store.close().await.unwrap();
        recovered.discard(&data).unwrap();

        let unprotected = Generation::new(None);
        let ordinary = destination
            .stage_generation(&unprotected, None)
            .await
            .unwrap();
        unprotected.publish(&data).unwrap();
        destination.close().await.unwrap();
        unprotected.cleanup(&data).unwrap();
        ordinary.close().await.unwrap();
        assert!(fs::read(unprotected.path(&data))
            .unwrap()
            .starts_with(b"SQLite format 3\0"));
        assert_eq!(
            Store::open(data)
                .await
                .unwrap()
                .settings()
                .await
                .unwrap()
                .unwrap()
                .business,
            MARKER
        );
        assert!(Path::new(&backup.path).exists());
    }

    #[tokio::test]
    async fn restart_keeps_the_committed_generation_and_finishes_cleanup() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let legacy = initialized(data.clone(), &root.path().join("copies")).await;
        let next = Generation::new(None);
        let previous = Generation::new(None);
        fs::write(previous.path(&data), b"previous").unwrap();
        let previous_wal = previous.path(&data).with_extension("sqlite-wal");
        fs::write(&previous_wal, b"journal").unwrap();
        next.record_pending(&data).unwrap();
        let candidate = legacy.stage_generation(&next, None).await.unwrap();
        candidate.close().await.unwrap();
        next.publish(&data).unwrap();
        legacy.close().await.unwrap();
        let loaded = Generation::load(&data).unwrap().unwrap();
        assert!(Generation::resume(&data, Some(&loaded))
            .unwrap()
            .unwrap()
            .contains("Se guardó"));
        assert!(loaded.path(&data).is_file());
        assert!(fs::read(data.join("nexora.sqlite"))
            .unwrap()
            .starts_with(b"Este libro"));
        assert!(!previous.path(&data).exists());
        assert!(!previous_wal.exists());
        assert!(Generation::resume(&data, Some(&loaded)).unwrap().is_none());
    }

    #[tokio::test]
    #[ignore = "Medición de cifrado en modo release sobre un libro sintético de 10000 movimientos"]
    async fn measures_conversion_unlock_and_report() {
        use crate::domain::Query;
        use std::time::Instant;

        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let mut legacy = initialized(data.clone(), &root.path().join("copies")).await;
        sqlx::query(
            "WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<10000)
            INSERT INTO journal_entries(id,date,position,kind,concept,cents,notes,created_at,updated_at)
            SELECT 'bench-'||n,'2026-10-01',n,'other_income','Movimiento ficticio',100,
              printf('%0500d',n),'2026-10-01T10:00:00Z','2026-10-01T10:00:00Z' FROM numbers",
        ).execute(&mut legacy.conn).await.unwrap();
        let clock = Instant::now();
        let (envelope, key) = Envelope::new(PASSWORD, &security::recovery_code().unwrap()).unwrap();
        let generation = Generation::new(Some(envelope.clone()));
        let converted = legacy
            .stage_generation(&generation, Some(key))
            .await
            .unwrap();
        generation.publish(&data).unwrap();
        legacy.close().await.unwrap();
        generation.cleanup(&data).unwrap();
        converted.close().await.unwrap();
        let conversion = clock.elapsed();
        let clock = Instant::now();
        let key = envelope.unlock(PASSWORD, false).unwrap();
        let (mut store, _) = Store::open_generation(data, Some(&generation), Some(key))
            .await
            .unwrap();
        let unlock = clock.elapsed();
        let clock = Instant::now();
        let report = store
            .report(
                Query {
                    from: "2026-10-01".into(),
                    to: "2026-10-01".into(),
                    ..Query::default()
                },
                None,
                "custom",
            )
            .await
            .unwrap();
        let report_time = clock.elapsed();
        assert_eq!(report.entries.len(), 10_000);
        assert_eq!(report.totals.closing_cents, "1000100");
        println!("10000 movimientos: conversión {conversion:?}, desbloqueo {unlock:?}, informe {report_time:?}");
    }

    #[tokio::test]
    async fn a_failed_publish_keeps_the_previous_generation() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let previous = initialized(data.clone(), &root.path().join("copies")).await;
        let next = Generation::new(None);
        assert!(next.publish(&data).is_err());
        next.record_pending(&data).unwrap();
        let stage = previous.stage_generation(&next, None).await.unwrap();
        stage.close().await.unwrap();
        assert!(Generation::load(&data).unwrap().is_none());
        assert!(Generation::resume(&data, None)
            .unwrap()
            .unwrap()
            .contains("se interrumpió"));
        assert!(!next.path(&data).exists());
        assert!(Generation::resume(&data, None).unwrap().is_none());
        previous.close().await.unwrap();
        assert_eq!(
            Store::open(data)
                .await
                .unwrap()
                .settings()
                .await
                .unwrap()
                .unwrap()
                .business,
            MARKER
        );
    }
}

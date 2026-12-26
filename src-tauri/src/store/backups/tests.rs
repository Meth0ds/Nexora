use super::*;

#[cfg(feature = "desktop")]
#[tokio::test]
async fn legacy_copy_round_trip_verifies_encryption_and_preserves_original() {
    use std::fs;

    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("data");
    let copies = root.path().join("Copias con ñ");
    let mut store = Store::open(directory.clone()).await.unwrap();
    store
        .mutate(crate::store::Action::Initialize {
            settings: Settings {
                business: "Libro histórico".into(),
                opening_date: "2026-01-01".into(),
                opening_cents: "100".into(),
                backup_dir: copies.to_string_lossy().into(),
                retention: 2,
                check_updates: false,
            },
            boxes: default_boxes(),
            confirm_zero: false,
        })
        .await
        .unwrap();
    let backup = store.backup(copies.clone(), false).await.unwrap();
    let original = PathBuf::from(&backup.path);
    assert!(Store::matches_legacy_backup(&original).await);
    let plaintext = fs::read(&original).unwrap();
    let password = "Contraseña de prueba de Nexora";
    let (envelope, key) = Envelope::new(password, &security::recovery_code().unwrap()).unwrap();
    let protection = crate::store::Protection::new(envelope, key);
    let prepare =
        || PreparedRestore::with_credentials(&directory, &original, None, Some(&protection.key));
    let encrypted = copies.join("Verificación local.nexora");
    let (snapshot, envelope) = prepare()
        .await
        .unwrap()
        .take_encrypted_snapshot(&protection)
        .unwrap();
    let verified =
        security::prepare_verified_backup(snapshot, encrypted.clone(), &envelope).unwrap();
    assert!(!encrypted.exists());
    let hash = verified.publish().unwrap();
    let mut file = fs::File::open(&encrypted).unwrap();
    assert_eq!(security::content_hash(&mut file).unwrap(), hash);
    drop(file);
    assert!(!Store::matches_legacy_backup(&encrypted).await);
    let (snapshot, envelope) = prepare()
        .await
        .unwrap()
        .take_encrypted_snapshot(&protection)
        .unwrap();
    assert!(
        security::prepare_verified_backup(snapshot, encrypted.clone(), &envelope)
            .unwrap()
            .publish()
            .is_err()
    );
    let restored = PreparedRestore::with_credentials(
        &directory,
        &encrypted,
        Some((zeroize::Zeroizing::new(password.to_owned()), false)),
        None,
    )
    .await
    .unwrap();
    assert!(restored.is_encrypted());
    assert_eq!(restored.info.business, backup.business);
    assert_eq!(restored.info.entries, backup.entries);
    assert_eq!(fs::read(original).unwrap(), plaintext);
}

#[cfg(feature = "desktop")]
#[tokio::test]
async fn startup_recovery_cannot_replace_a_healthy_book_even_before_it_is_opened() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("data");
    Store::guard_plain_startup_recovery(&data, None, None)
        .await
        .unwrap();
    let mut store = Store::open(data.clone()).await.unwrap();
    store
        .mutate(crate::store::Action::Initialize {
            settings: Settings {
                business: "Libro protegido contra sustitución".into(),
                opening_date: "2026-11-01".into(),
                opening_cents: "100".into(),
                backup_dir: root.path().join("copies").to_string_lossy().into(),
                retention: 2,
                check_updates: false,
            },
            boxes: default_boxes(),
            confirm_zero: false,
        })
        .await
        .unwrap();
    assert!(
        Store::guard_plain_startup_recovery(&data, None, Some(&mut store))
            .await
            .is_err()
    );
    store.close().await.unwrap();
    assert!(Store::guard_plain_startup_recovery(&data, None, None)
        .await
        .is_err());
    let generation = security::Generation::new(None);
    std::fs::rename(data.join(BOOK_FILES[0]), generation.path(&data)).unwrap();
    assert!(
        Store::guard_plain_startup_recovery(&data, Some(&generation), None)
            .await
            .is_err()
    );
}

#[tokio::test]
#[cfg(feature = "desktop")]
async fn startup_recovery_requires_damage_rather_than_an_unavailable_book() {
    let directory = tempfile::tempdir().unwrap();
    let data = directory.path();
    let path = data.join(BOOK_FILES[0]);
    let mut connection = open_connection(&path, None, true, false, false)
        .await
        .unwrap();
    sqlx::query("BEGIN EXCLUSIVE")
        .execute(&mut connection)
        .await
        .unwrap();
    let busy = Store::guard_plain_startup_recovery(data, None, None)
        .await
        .unwrap_err();
    assert!(busy.contains("Otro proceso"), "{busy}");
    sqlx::query("ROLLBACK; PRAGMA user_version=99999999")
        .execute(&mut connection)
        .await
        .unwrap();
    connection.close().await.unwrap();
    let future = Store::guard_plain_startup_recovery(data, None, None)
        .await
        .unwrap_err();
    assert_eq!(future, security::FORMAT);
    std::fs::write(&path, b"Nexora synthetic invalid book image").unwrap();
    Store::guard_plain_startup_recovery(data, None, None)
        .await
        .unwrap();
}

#[tokio::test]
async fn restore_preview_rejects_a_directory_without_creating_a_snapshot() {
    let directory = tempfile::tempdir().unwrap();
    let staging = directory.path().join("data");
    let result = PreparedRestore::new(&staging, directory.path()).await;
    assert_eq!(
        result.err().as_deref(),
        Some("Selecciona un archivo de copia de Nexora.")
    );
    assert!(!staging.exists());
}

#[tokio::test]
async fn a_plain_copy_can_be_previewed_encrypted_and_restored_into_a_plain_book() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("data");
    let destination = root.path().join("copies");
    let mut store = Store::open(data.clone()).await.unwrap();
    store
        .mutate(crate::store::Action::Initialize {
            settings: Settings {
                business: "Prueba temporal".into(),
                opening_date: "2026-11-01".into(),
                opening_cents: "100".into(),
                backup_dir: destination.to_string_lossy().into(),
                retention: 2,
                check_updates: false,
            },
            boxes: default_boxes(),
            confirm_zero: false,
        })
        .await
        .unwrap();
    let copy = store.backup(destination.clone(), true).await.unwrap();
    let ephemeral = security::random::<32>().unwrap();
    let candidate =
        PreparedRestore::with_credentials(&data, Path::new(&copy.path), None, Some(&ephemeral))
            .await
            .unwrap();
    let snapshot = candidate.snapshot();
    assert!(!std::fs::read(&snapshot)
        .unwrap()
        .starts_with(b"SQLite format 3\0"));
    assert!(!candidate.preview().encrypted);
    store.restore_prepared(&candidate).await.unwrap();
    assert!(store.auto_day.is_none());
    assert_eq!(
        store.settings().await.unwrap().unwrap().business,
        "Prueba temporal"
    );
    assert!(std::fs::read(&store.book_path)
        .unwrap()
        .starts_with(b"SQLite format 3\0"));
    drop(candidate);
    assert!(!snapshot.exists());
}

#[tokio::test]
async fn an_older_copy_is_migrated_only_in_a_temporary_snapshot() {
    let root = tempfile::tempdir().unwrap();
    let mut store = Store::open(root.path().join("data")).await.unwrap();
    store
        .mutate(crate::store::Action::Initialize {
            settings: Settings {
                business: "Libro anterior".into(),
                opening_date: "2026-11-01".into(),
                opening_cents: "100".into(),
                backup_dir: root.path().join("backups").to_string_lossy().into(),
                retention: 2,
                check_updates: false,
            },
            boxes: default_boxes(),
            confirm_zero: false,
        })
        .await
        .unwrap();
    let copy = store
        .backup(root.path().join("backups"), false)
        .await
        .unwrap();
    let path = PathBuf::from(&copy.path);
    let original = std::fs::read(&path).unwrap();

    let migrations = tempfile::tempdir().unwrap();
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
    for file in std::fs::read_dir(source).unwrap() {
        let file = file.unwrap();
        if file.path().extension().is_some_and(|ext| ext == "sql") {
            std::fs::copy(file.path(), migrations.path().join(file.file_name())).unwrap();
        }
    }
    let installed = sqlx::migrate!("./migrations");
    let next = installed
        .iter()
        .map(|migration| migration.version)
        .max()
        .unwrap()
        + 1;
    std::fs::write(
        migrations.path().join(format!("{next:04}_example.sql")),
        format!("CREATE TABLE test_only (id INTEGER); PRAGMA user_version = {next};"),
    )
    .unwrap();
    let newer = Migrator::new(migrations.path()).await.unwrap();
    let inspected = Store::inspect_with_migrator(&path, &newer).await.unwrap();
    assert_eq!(inspected.path, copy.path);
    assert_eq!(inspected.business, "Libro anterior");
    assert_eq!(std::fs::read(&path).unwrap(), original);

    let stage = root.path().join("stage.sqlite");
    std::fs::copy(&path, &stage).unwrap();
    Store::upgrade_and_inspect_copy(&stage, &newer, None)
        .await
        .unwrap();
    assert!(Store::inspect(&stage).await.is_err());
    assert!(Store::inspect(&path).await.is_ok());
}

#[test]
fn startup_recovery_resumes_at_each_rename_boundary() {
    for moved in 0..=BOOK_FILES.len() + 1 {
        let root = tempfile::tempdir().unwrap();
        let data = root.path();
        let id = Uuid::new_v4();
        let rescue = data.join("recovery").join(format!("previo-arranque-{id}"));
        std::fs::create_dir_all(&rescue).unwrap();
        write_status(&data.join(RECOVERY_INTENT), &id).unwrap();
        for name in BOOK_FILES {
            std::fs::write(data.join(name), name.as_bytes()).unwrap();
        }
        let stage = rescue.join("candidate.sqlite");
        std::fs::write(&stage, b"restored").unwrap();
        for name in BOOK_FILES.iter().take(moved) {
            std::fs::rename(data.join(name), rescue.join(name)).unwrap();
        }
        let installed = moved > BOOK_FILES.len();
        if installed {
            std::fs::rename(&stage, data.join(BOOK_FILES[0])).unwrap();
        }
        Store::resume_startup_recovery(data).unwrap();
        Store::resume_startup_recovery(data).unwrap();
        assert!(!data.join(RECOVERY_INTENT).exists());
        assert!(!stage.exists());
        if installed {
            assert_eq!(
                std::fs::read(data.join(BOOK_FILES[0])).unwrap(),
                b"restored"
            );
            assert!(data.join("restore-local-backup.json").is_file());
        }
        for name in BOOK_FILES {
            let root = if installed { &rescue } else { data };
            assert_eq!(std::fs::read(root.join(name)).unwrap(), name.as_bytes());
        }
    }
}

#[tokio::test]
async fn internal_retention_never_deletes_manual_copies() {
    let directory = tempfile::tempdir().unwrap();
    for n in 0..35 {
        std::fs::write(
            directory
                .path()
                .join(format!("nexora-internal-{n:03}.sqlite")),
            b"preserved",
        )
        .unwrap();
    }
    let manual = directory.path().join("nexora-manual-000.sqlite");
    std::fs::write(&manual, b"manual").unwrap();
    prune_backups(
        directory.path().to_owned(),
        "nexora-internal-".into(),
        30,
        directory.path().join("nexora-internal-034.sqlite"),
    )
    .await;
    assert!(manual.is_file());
    assert!(!directory.path().join("nexora-internal-004.sqlite").exists());
    assert!(directory.path().join("nexora-internal-005.sqlite").exists());
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 31);
}

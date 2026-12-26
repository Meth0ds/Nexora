use super::{protection::open_connection, *};
use crate::error_code::ErrorCode;
use crate::security::Envelope;
use crate::security::{self, Generation, Key};
use sqlx::AssertSqlSafe;
use sqlx::Connection;
use std::{fs, io, path::Path};

const RELEASE_1_6_4_SCHEMA: i64 = 8;
const RELEASE_1_6_1_SCHEMA: i64 = 6;
const PASSWORD: &str = "Frase ficticia de prueba para el libro de Nexora";

async fn initialize_legacy(path: &Path, key: Option<&Key>, version: i64) -> SqliteConnection {
    let mut conn = open_connection(path, key, true, false, true).await.unwrap();
    sqlx::migrate!("./migrations")
        .run_to(version, &mut conn)
        .await
        .unwrap();
    sqlx::query("INSERT INTO settings (id,value) VALUES (1,?)")
        .bind(
            serde_json::to_string(&Settings {
                business: "Negocio ficticio para probar actualizaciones".into(),
                opening_date: "2026-11-01".into(),
                opening_cents: "45000".into(),
                backup_dir: path
                    .parent()
                    .unwrap()
                    .join("Copias anteriores")
                    .to_string_lossy()
                    .into(),
                retention: 30,
                check_updates: false,
            })
            .unwrap(),
        )
        .execute(&mut conn)
        .await
        .unwrap();
    sqlx::raw_sql(
        "PRAGMA wal_autocheckpoint=0;
         INSERT INTO cash_boxes VALUES ('1','Caja 1',1),('2','Caja 2',0);
         INSERT INTO journal_entries
            (id,date,position,kind,concept,cents,category,notes,allocated,voided,version,created_at,updated_at)
         VALUES ('00000000-0000-4000-8000-000000000001','2026-11-07',0,'collection','Recaudación',3050,'Ventas','Cierre del sábado',1,0,2,'2026-11-07','2026-11-07'),
                ('00000000-0000-4000-8000-000000000002','2026-11-07',1,'expense','Gasto anulado',999,'Compras','Conservar histórico',0,1,3,'2026-11-07','2026-11-08');
         INSERT INTO entry_box_members VALUES ('00000000-0000-4000-8000-000000000001','1'),('00000000-0000-4000-8000-000000000001','2');
         INSERT INTO entry_allocations VALUES ('00000000-0000-4000-8000-000000000001','1',1900),('00000000-0000-4000-8000-000000000001','2',1150);
         INSERT INTO audit_events (entry_id,occurred_at,action) VALUES ('00000000-0000-4000-8000-000000000001','2026-11-07T18:05:00Z','alta');
         INSERT INTO report_profiles (id,value) VALUES (1,'{\"kind\":\"detailed\",\"paper\":\"A4\",\"landscape\":false,\"corporate\":true,\"notes\":true,\"breakdown\":false}');",
    ).execute(&mut conn).await.unwrap();
    if version >= 4 {
        sqlx::query(
            "INSERT INTO backup_revision VALUES (1,'00000000-0000-4000-8000-000000000005')",
        )
        .execute(&mut conn)
        .await
        .unwrap();
    }
    if version >= 5 {
        sqlx::query("INSERT INTO cash_counts (id,recorded_at,details) VALUES (?,'2026-11-07T20:00:00Z',?)")
            .bind("00000000-0000-4000-8000-000000000003")
            .bind(r#"{"id":"00000000-0000-4000-8000-000000000003","date":"2026-11-07","expected_cents":"48050","counted_cents":"48050"}"#)
            .execute(&mut conn).await.unwrap();
    }
    if version >= 6 {
        sqlx::query("INSERT INTO movement_templates (id,name_key,version,details) VALUES (?,'cuota',2,?)")
            .bind("00000000-0000-4000-8000-000000000004")
            .bind(r#"{"name":"Cuota","kind":"expense","concept":"Internet","category":"Servicios","notes":"Pago mensual","boxes":[],"allocations":[],"split":false,"fixed_cents":"1200"}"#)
            .execute(&mut conn).await.unwrap();
    }
    if version == RELEASE_1_6_4_SCHEMA {
        // Populate every workflow table shipped in v1.6.4, including binary content.
        sqlx::raw_sql(r#"
          INSERT INTO day_closures VALUES ('2026-11-07','closed',1,45000,48050,48050,
            '00000000-0000-4000-8000-000000000003','2026-11-07T20:00:00Z','Cierre');
          INSERT INTO saved_queries VALUES ('00000000-0000-4000-8000-000000000005','ventas',
            '{"id":"00000000-0000-4000-8000-000000000005","name":"Ventas","pinned":true,"period":"fixed","query":{"category":"Ventas"},"revision":1}');
          INSERT INTO workflow_operations VALUES ('00000000-0000-4000-8000-000000000006','request','result');
          INSERT INTO recurring_movements VALUES ('00000000-0000-4000-8000-000000000007',
            '00000000-0000-4000-8000-000000000004','{"start":"2026-11-07","end":null,"frequency":"monthly","paused":true}',1,NULL,1);
          INSERT INTO recurrence_history VALUES ('00000000-0000-4000-8000-000000000007',0,
            '2026-11-07','2026-11-07','00000000-0000-4000-8000-000000000002');
          INSERT INTO import_batches VALUES ('00000000-0000-4000-8000-000000000008',
            'Importación histórica','hash','2026-11-07T19:00:00Z',NULL);
          INSERT INTO import_members VALUES ('00000000-0000-4000-8000-000000000008',
            '00000000-0000-4000-8000-000000000001',2,'fuente-01','REF-01');
        "#).execute(&mut conn).await.unwrap();
        use sha2::{Digest, Sha256};
        let bytes = b"%PDF-1.4\n%\x00\xff\n%%EOF";
        sqlx::query(
            "INSERT INTO movement_attachments VALUES (?,?, 'ticket.pdf','application/pdf',?,?,?)",
        )
        .bind("00000000-0000-4000-8000-000000000009")
        .bind("00000000-0000-4000-8000-000000000001")
        .bind(bytes.len() as i64)
        .bind(format!("{:x}", Sha256::digest(bytes)))
        .bind(bytes.as_slice())
        .execute(&mut conn)
        .await
        .unwrap();
    }
    conn
}

#[cfg(feature = "desktop")]
impl Store {
    #[cfg(all(target_os = "macos", feature = "verify-updater"))]
    pub(crate) async fn seed_protected_v164(directory: &Path, password: &str) {
        let (envelope, key) = Envelope::new(password, &security::recovery_code().unwrap()).unwrap();
        let generation = Generation::new(Some(envelope));
        let book = initialize_legacy(
            &generation.path(directory),
            Some(&key),
            RELEASE_1_6_4_SCHEMA,
        )
        .await;
        book.close().await.unwrap();
        generation.publish(directory).unwrap();
    }

    pub(crate) async fn seed_v164_book(directory: &Path, name: &str) {
        let path = directory.join("nexora.sqlite");
        let mut book = initialize_legacy(&path, None, RELEASE_1_6_4_SCHEMA).await;
        sqlx::query("UPDATE settings SET value=json_set(value, '$.business', ?) WHERE id=1")
            .bind(name)
            .execute(&mut book)
            .await
            .unwrap();
        book.close().await.unwrap();
    }
}

type LegacyLayout = Vec<(String, Vec<String>)>;

async fn legacy_layout(conn: &mut SqliteConnection) -> LegacyLayout {
    let tables: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*'
         AND name <> '_sqlx_migrations' ORDER BY name",
    )
    .fetch_all(&mut *conn)
    .await
    .unwrap();
    let mut layout = Vec::new();
    for table in tables {
        let columns = sqlx::query_scalar("SELECT name FROM pragma_table_info(?) ORDER BY cid")
            .bind(&table)
            .fetch_all(&mut *conn)
            .await
            .unwrap();
        layout.push((table, columns));
    }
    layout
}

async fn legacy_rows(conn: &mut SqliteConnection, layout: &LegacyLayout) -> Vec<Vec<String>> {
    let mut dump = Vec::new();
    for (table, columns) in layout {
        let fields = columns
            .iter()
            .map(|column| format!("quote(\"{}\")", column.replace('"', "\"\"")))
            .collect::<Vec<_>>()
            .join(",");
        let table = table.replace('"', "\"\"");
        let sql = AssertSqlSafe(format!(
            "SELECT json_array({fields}) FROM \"{table}\" ORDER BY 1"
        ));
        dump.push(sqlx::query_scalar(sql).fetch_all(&mut *conn).await.unwrap());
    }
    dump
}

async fn schema(conn: &mut SqliteConnection) -> i64 {
    sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(conn)
        .await
        .unwrap()
}

#[tokio::test]
async fn upgrades_preserve_records_and_recovery_copies_from_each_older_schema() {
    let migrations = sqlx::migrate!("./migrations");
    let versions: Vec<_> = migrations
        .iter()
        .filter(|migration| !migration.migration_type.is_down_migration())
        .map(|migration| migration.version)
        .collect();
    let (&latest, previous_versions) = versions.split_last().unwrap();
    let others: Vec<_> = previous_versions
        .iter()
        .copied()
        .filter(|v| *v != RELEASE_1_6_4_SCHEMA)
        .collect();
    check_migrations(&others, latest).await;
}

#[tokio::test]
async fn v164_plain_and_encrypted_preserve_all_tables_and_pre_upgrade_copy() {
    let latest = sqlx::migrate!("./migrations")
        .iter()
        .map(|m| m.version)
        .max()
        .unwrap();
    check_migrations(&[RELEASE_1_6_4_SCHEMA], latest).await;
}

async fn check_migrations(previous_versions: &[i64], latest: i64) {
    let (envelope, key) = Envelope::new(PASSWORD, &security::recovery_code().unwrap()).unwrap();
    for (&previous, encrypted) in previous_versions
        .iter()
        .flat_map(|version| [(version, false), (version, true)])
    {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path();
        let protected = encrypted.then(|| Generation::new(Some(envelope.clone())));
        let book_path = protected.as_ref().map_or_else(
            || directory.join("nexora.sqlite"),
            |generation| generation.path(directory),
        );
        let mut original = initialize_legacy(&book_path, encrypted.then_some(&key), previous).await;
        let layout = legacy_layout(&mut original).await;
        let expected = legacy_rows(&mut original, &layout).await;
        assert_eq!(schema(&mut original).await, previous);
        if let Some(generation) = &protected {
            generation.publish(directory).unwrap();
        }
        let generation = Generation::load(directory).unwrap();
        let key = generation.as_ref().map(|value| {
            value
                .envelope
                .as_ref()
                .unwrap()
                .unlock(PASSWORD, false)
                .unwrap()
        });
        let (mut current, _) =
            Store::open_generation(directory.into(), generation.as_ref(), key.clone())
                .await
                .unwrap();
        assert_eq!(
            legacy_rows(&mut current.conn, &layout).await,
            expected,
            "esquema {previous}, cifrado {encrypted}"
        );
        assert_eq!(schema(&mut current.conn).await, latest);
        let ledger = current.view(Query::default()).await.unwrap();
        assert_eq!(ledger.totals.closing_cents, "48050");
        if previous == RELEASE_1_6_4_SCHEMA {
            assert_eq!(
                current.saved_queries().await.unwrap()[0].item.name,
                "Ventas"
            );
            assert_eq!(current.recurrences().await.unwrap().len(), 1);
            assert_eq!(current.import_batches().await.unwrap().len(), 1);
            let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
                .fetch_one(&mut current.conn)
                .await
                .unwrap();
            assert_eq!(integrity, "ok");
            assert!(sqlx::query("PRAGMA foreign_key_check")
                .fetch_all(&mut current.conn)
                .await
                .unwrap()
                .is_empty());
            let display = current
                .open_ordered_ledger(Query::default(), true)
                .await
                .unwrap();
            assert_eq!(
                display.summary.totals.closing_cents,
                ledger.totals.closing_cents
            );
        }
        if previous >= 6 {
            assert_eq!(
                current.movement_templates().await.unwrap()[0]
                    .draft
                    .fixed_cents
                    .as_deref(),
                Some("1200")
            );
        }
        let copies: Vec<_> = fs::read_dir(directory.join("recovery"))
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect();
        assert_eq!(copies.len(), 1);
        let visible = Store::recent_backups(directory);
        assert_eq!(visible.len(), 1);
        assert_eq!(Path::new(&visible[0].path), copies[0]);
        assert!(visible[0].before_migration);
        assert_eq!(visible[0].encrypted, encrypted);
        let snapshot = if encrypted {
            let mut file = fs::File::open(&copies[0]).unwrap();
            let envelope = security::read_backup(&mut file).unwrap().unwrap();
            assert_eq!(
                envelope.unlock(PASSWORD, false).unwrap(),
                key.clone().unwrap()
            );
            let path = directory.join("copia-cifrada-temporal.sqlite");
            io::copy(&mut file, &mut fs::File::create(&path).unwrap()).unwrap();
            path
        } else {
            copies[0].clone()
        };
        let mut backup = open_connection(&snapshot, key.as_ref(), false, true, false)
            .await
            .unwrap();
        assert_eq!(schema(&mut backup).await, previous);
        assert_eq!(legacy_rows(&mut backup, &layout).await, expected);
        backup.close().await.unwrap();
        original.close().await.unwrap();
        current.close().await.unwrap();
        let (mut reopened, _) = Store::open_generation(directory.into(), generation.as_ref(), key)
            .await
            .unwrap();
        assert_eq!(legacy_rows(&mut reopened.conn, &layout).await, expected);
        assert_eq!(fs::read_dir(directory.join("recovery")).unwrap().count(), 1);
        reopened.close().await.unwrap();
    }
}

#[tokio::test]
async fn upgrade_stops_without_a_snapshot_and_rolls_back_if_a_later_migration_fails() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path();
    let path = directory.join("nexora.sqlite");
    let mut original = initialize_legacy(&path, None, RELEASE_1_6_1_SCHEMA).await;
    let layout = legacy_layout(&mut original).await;
    let expected = legacy_rows(&mut original, &layout).await;
    let recovery = directory.join("recovery");
    fs::write(
        &recovery,
        b"this file prevents creating the backup directory",
    )
    .unwrap();
    let error = Store::open(directory.into()).await.err().unwrap();
    assert!(error.contains("no se pudo verificar su copia previa"));
    assert_eq!(schema(&mut original).await, RELEASE_1_6_1_SCHEMA);
    assert_eq!(legacy_rows(&mut original, &layout).await, expected);
    fs::remove_file(recovery).unwrap();

    // The conflict is in migration 8. Migration 7 must also be rolled back.
    sqlx::query("CREATE TABLE movement_attachments (conflict TEXT)")
        .execute(&mut original)
        .await
        .unwrap();
    let error = Store::open(directory.into()).await.err().unwrap();
    assert!(error.contains("No se ha podido migrar el libro"));
    assert_eq!(schema(&mut original).await, RELEASE_1_6_1_SCHEMA);
    let closure_exists: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='day_closures')")
            .fetch_one(&mut original)
            .await
            .unwrap();
    assert!(!closure_exists);
    assert_eq!(legacy_rows(&mut original, &layout).await, expected);
    sqlx::query("DROP TABLE movement_attachments")
        .execute(&mut original)
        .await
        .unwrap();

    let settings: String = sqlx::query_scalar("SELECT value FROM settings WHERE id=1")
        .fetch_one(&mut original)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE settings SET value=json_set(value, '$.opening_date', 'fecha inválida') WHERE id=1",
    )
    .execute(&mut original)
    .await
    .unwrap();
    let invalid = legacy_rows(&mut original, &layout).await;
    let error = Store::open(directory.into()).await.err().unwrap();
    assert!(ErrorCode::InvalidData.is(&error));
    assert_eq!(schema(&mut original).await, RELEASE_1_6_1_SCHEMA);
    assert_eq!(legacy_rows(&mut original, &layout).await, invalid);
    sqlx::query("UPDATE settings SET value=? WHERE id=1")
        .bind(settings)
        .execute(&mut original)
        .await
        .unwrap();

    let mut upgraded = Store::open(directory.into()).await.unwrap();
    assert_eq!(legacy_rows(&mut upgraded.conn, &layout).await, expected);
    original.close().await.unwrap();
    upgraded.close().await.unwrap();

    let recoverable = Store::recent_backups(directory)
        .into_iter()
        .filter(|copy| copy.before_migration)
        .map(|copy| PathBuf::from(copy.path));
    let mut verified = None;
    for path in recoverable {
        if Store::inspect(&path).await.is_ok() {
            verified = Some(path);
            break;
        }
    }
    let verified = verified.expect("a verified pre-migration copy must be recoverable");
    let original_backup = fs::read(&verified).unwrap();
    // Missing data with a migration rescue copy must never start a fresh book.
    fs::rename(
        &path,
        directory.join("libro-apartado-para-la-prueba.sqlite"),
    )
    .unwrap();
    let error = Store::open(directory.into()).await.err().unwrap();
    assert!(ErrorCode::InvalidData.is(&error));
    assert!(!path.exists());

    Store::recover_unopened(directory, &verified).await.unwrap();
    let mut recovered = Store::open(directory.into()).await.unwrap();
    assert_eq!(
        recovered
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "48050"
    );
    let recovered_rows = legacy_rows(&mut recovered.conn, &layout).await;
    assert_eq!(
        recovered.settings().await.unwrap().unwrap().backup_dir,
        directory.join("backups").to_string_lossy(),
    );
    for ((table, _), (before, after)) in layout.iter().zip(expected.iter().zip(&recovered_rows)) {
        if table == "audit_events" {
            assert!(before.iter().all(|row| after.contains(row)));
            let actions: Vec<String> =
                sqlx::query_scalar("SELECT action FROM audit_events ORDER BY id")
                    .fetch_all(&mut recovered.conn)
                    .await
                    .unwrap();
            assert_eq!(
                actions,
                [
                    "alta",
                    "recuperación al iniciar",
                    "carpeta de copias restaurada"
                ]
            );
        } else if !matches!(table.as_str(), "backup_revision" | "settings") {
            assert_eq!(before, after, "{table}");
        }
    }
    assert_eq!(fs::read(&verified).unwrap(), original_backup);
}

#[tokio::test]
async fn v164_refuses_unsafe_upgrade_and_rolls_back_partial_schema() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let mut original =
        initialize_legacy(&dir.join("nexora.sqlite"), None, RELEASE_1_6_4_SCHEMA).await;
    let layout = legacy_layout(&mut original).await;
    let expected = legacy_rows(&mut original, &layout).await;
    let recovery = dir.join("recovery");
    fs::write(&recovery, b"blocked").unwrap();
    assert!(Store::open(dir.into())
        .await
        .err()
        .unwrap()
        .contains("no se pudo verificar su copia previa"));
    assert_eq!(schema(&mut original).await, RELEASE_1_6_4_SCHEMA);
    assert_eq!(legacy_rows(&mut original, &layout).await, expected);
    fs::remove_file(recovery).unwrap();
    sqlx::query("CREATE TABLE recycle_items (conflict TEXT)")
        .execute(&mut original)
        .await
        .unwrap();
    assert!(Store::open(dir.into())
        .await
        .err()
        .unwrap()
        .contains("No se ha podido migrar el libro"));
    assert_eq!(schema(&mut original).await, RELEASE_1_6_4_SCHEMA);
    assert_eq!(legacy_rows(&mut original, &layout).await, expected);
    assert!(!legacy_layout(&mut original)
        .await
        .iter()
        .any(|(t, _)| t == "movement_compensations"));
    sqlx::query("DROP TABLE recycle_items")
        .execute(&mut original)
        .await
        .unwrap();
    original.close().await.unwrap();
    let mut current = Store::open(dir.into()).await.unwrap();
    assert_eq!(legacy_rows(&mut current.conn, &layout).await, expected);
}

#[cfg(feature = "desktop")]
#[tokio::test]
#[ignore = "Genera únicamente un libro ficticio para probar los instaladores"]
async fn create_v164_installer_profile() {
    let output = std::env::var_os("NEXORA_TEST_PROFILE").expect("Falta NEXORA_TEST_PROFILE");
    let dir = Path::new(&output);
    // Never seed an existing directory, even if a test variable is misconfigured.
    std::fs::create_dir(dir).unwrap();
    Store::seed_v164_book(dir, "Muestra de actualización").await;
    assert!(!dir.join("nexora.sqlite-wal").exists());
}

#[tokio::test]
async fn v164_recovery_restores_an_independent_profile_without_touching_original() {
    let source = tempfile::tempdir().unwrap();
    let destination = tempfile::tempdir().unwrap();
    let file = source.path().join("nexora.sqlite");
    let mut legacy = initialize_legacy(&file, None, RELEASE_1_6_4_SCHEMA).await;
    let layout = legacy_layout(&mut legacy).await;
    let expected = legacy_rows(&mut legacy, &layout).await;
    legacy.close().await.unwrap();
    let upgraded = Store::open(source.path().into()).await.unwrap();
    upgraded.close().await.unwrap();
    let backups = Store::recent_backups(source.path());
    let copy = Path::new(&backups.iter().find(|b| b.before_migration).unwrap().path);
    let unchanged = fs::read(&file).unwrap();
    let snapshot = fs::read(copy).unwrap();
    Store::recover_unopened(destination.path(), copy)
        .await
        .unwrap();
    let mut recovered = Store::open(destination.path().into()).await.unwrap();
    recovered.validate_book().await.unwrap();
    let actual = legacy_rows(&mut recovered.conn, &layout).await;
    for ((name, _), (before, after)) in layout.iter().zip(expected.iter().zip(&actual)) {
        match name.as_str() {
            "audit_events" => assert!(before.iter().all(|row| after.contains(row))),
            "backup_revision" | "settings" => {}
            _ => assert_eq!(before, after, "{name}"),
        }
    }
    assert_eq!(
        recovered
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "48050"
    );
    assert_eq!(
        recovered.settings().await.unwrap().unwrap().backup_dir,
        destination.path().join("backups").to_string_lossy()
    );
    recovered.close().await.unwrap();
    assert_eq!(fs::read(&file).unwrap(), unchanged);
    assert_eq!(fs::read(copy).unwrap(), snapshot);
}

#[tokio::test]
async fn migration_detects_equal_total_substitution() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = initialize_legacy(&dir.path().join("v171.sqlite"), None, 13).await;
    let before = super::migrations::Baseline::capture(&mut conn)
        .await
        .unwrap();
    sqlx::query("UPDATE journal_entries SET concept='Cambio inesperado'")
        .execute(&mut conn)
        .await
        .unwrap();
    assert!(before.verify(&mut conn).await.is_err());
}

#[cfg(feature = "desktop")]
#[tokio::test]
async fn installation_snapshot_can_be_opened_and_restored_separately() {
    let dir = tempfile::tempdir().unwrap();
    let dest = tempfile::tempdir().unwrap();
    Store::seed_v164_book(dir.path(), "Prueba de instalación").await;
    let mut store = Store::open(dir.path().into()).await.unwrap();
    let attempt = uuid::Uuid::new_v4();
    let id = store.protect_update(attempt).await.unwrap();
    store.update_health().await.unwrap();
    let copy = dir
        .path()
        .join("recovery")
        .join(format!("nexora-previa-migracion-{attempt}.sqlite"));
    let baseline = super::migrations::Baseline::capture(&mut store.conn)
        .await
        .unwrap();
    Store::recover_unopened(dest.path(), &copy).await.unwrap();
    let mut restored = Store::open(dest.path().into()).await.unwrap();
    assert_eq!(Store::book_identity(&mut restored.conn).await.unwrap(), id);
    assert_eq!(
        restored
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "48050"
    );
    baseline.verify(&mut store.conn).await.unwrap();
}

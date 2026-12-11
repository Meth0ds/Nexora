use crate::security::{self, Generation, Key};
use sqlx::AssertSqlSafe;
use super::{protection::open_connection, *};
use crate::security::Envelope;
use sqlx::Connection;
use std::{fs, io, path::Path};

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
    conn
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
    assert!(error.starts_with("NEXORA_INVALID_DATA:"));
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
    assert!(error.starts_with("NEXORA_INVALID_DATA:"));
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

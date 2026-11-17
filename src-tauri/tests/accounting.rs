use nexora_lib::{domain::*, store::*};
use sqlx::Connection;
use tempfile::TempDir;

#[tokio::test]
async fn hidden_save_returns_its_exact_id_and_intermediate_balance() {
    let (_directory, mut store) = setup().await;
    save(&mut store, entry("2026-11-05", Kind::OtherIncome, "60000")).await;
    let view = store
        .mutate_and_view(
            Action::SaveEntry {
                entry: entry("2026-11-03", Kind::Expense, "50000"),
                before_id: None,
                after_id: None,
            },
            Query {
                from: "2026-11-05".into(),
                to: "2026-11-05".into(),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(view.entries.len(), 1);
    let saved = store.entries().await.unwrap().remove(0);
    assert_eq!(view.saved_id.as_deref(), Some(saved.id.as_str()));
    assert_eq!(view.saved_balance_cents.as_deref(), Some("-5000"));
    assert_eq!(view.totals.closing_cents, "55000");
}

#[tokio::test]
async fn daily_report_preserves_real_closings_on_days_without_activity() {
    let (_directory, mut store) = setup().await;
    save(&mut store, entry("2026-11-03", Kind::OtherIncome, "30000")).await;
    save(&mut store, entry("2026-12-03", Kind::Expense, "2400")).await;
    let query = Query {
        from: "2026-12-01".into(),
        to: "2026-12-05".into(),
        show_empty: true,
        ..Default::default()
    };
    let report = store.report(query, None, "daily").await.unwrap();
    let closings: Vec<_> = report
        .days
        .iter()
        .rev()
        .map(|day| day.closing_cents.as_str())
        .collect();
    assert_eq!(closings, ["75000", "75000", "72600", "72600", "72600"]);
    assert_eq!(report.totals.closing_cents, "72600");
    assert_eq!(report.days[0].outgoing_cents, "0");
    let full = store
        .view(Query {
            show_empty: true,
            ..Default::default()
        })
        .await
        .unwrap();
    assert!(full.days.iter().any(|day| day.date == "2026-11-02"));
}

#[tokio::test]
async fn reported_voided_rows_are_visible_without_affecting_money() {
    let (_directory, mut store) = setup().await;
    let id = save(&mut store, entry("2026-11-03", Kind::Expense, "2400")).await;
    store
        .mutate(Action::VoidEntry {
            id: id.clone(),
            version: 1,
            voided: true,
        })
        .await
        .unwrap();
    let query = Query {
        include_voided: true,
        ..Default::default()
    };
    let visible = store.view(query.clone()).await.unwrap();
    assert_eq!(visible.days[0].count, 1);
    for report in [
        store.report(query, None, "detailed").await.unwrap(),
        store
            .report(Query::default(), Some(vec![id]), "custom")
            .await
            .unwrap(),
    ] {
        assert!(report.entries[0].entry.voided);
        assert_eq!(report.entries[0].balance_cents, "45000");
        assert_eq!(report.totals.query_outgoing_cents, "0");
    }
}

#[tokio::test]
async fn prepared_restore_keeps_wal_contents_and_freezes_the_preview() {
    let (directory, mut target) = setup().await;
    let original = target
        .backup(directory.path().join("baseline"), false)
        .await
        .unwrap();
    let source_dir = directory.path().join("source");
    std::fs::create_dir(&source_dir).unwrap();
    let source_path = source_dir.join("nexora.sqlite");
    std::fs::copy(original.path, &source_path).unwrap();
    let mut source = Store::open(source_dir).await.unwrap();
    let first = save(&mut source, entry("2026-11-03", Kind::OtherIncome, "30000")).await;
    assert!(source_path.with_extension("sqlite-wal").is_file());
    let candidate = PreparedRestore::new(&target.data_dir, &source_path)
        .await
        .unwrap();
    save(&mut source, entry("2026-11-04", Kind::Expense, "2400")).await;
    assert_eq!(source.entries().await.unwrap().len(), 2);
    target.restore_prepared(&candidate).await.unwrap();
    let rows = target.entries().await.unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, first);
}

#[tokio::test]
async fn incompatible_copy_and_interrupted_recovery_preserve_the_original_book() {
    let (directory, mut store) = setup().await;
    let id = save(&mut store, entry("2026-11-03", Kind::OtherIncome, "30000")).await;
    let copy = store
        .backup(directory.path().join("backup"), false)
        .await
        .unwrap();
    let mut probe = <sqlx::SqliteConnection as sqlx::Connection>::connect_with(
        &sqlx::sqlite::SqliteConnectOptions::new().filename(&copy.path),
    )
    .await
    .unwrap();
    sqlx::query("DROP TABLE _sqlx_migrations")
        .execute(&mut probe)
        .await
        .unwrap();
    <sqlx::SqliteConnection as sqlx::Connection>::close(probe)
        .await
        .unwrap();
    assert!(
        PreparedRestore::new(&store.data_dir, std::path::Path::new(&copy.path))
            .await
            .is_err()
    );

    let data = store.data_dir.clone();
    <sqlx::SqliteConnection as sqlx::Connection>::close(store.conn)
        .await
        .unwrap();
    let attempt = uuid::Uuid::new_v4();
    let rescue = data
        .join("recovery")
        .join(format!("previo-arranque-{attempt}"));
    std::fs::create_dir_all(&rescue).unwrap();
    std::fs::write(
        data.join("startup-recovery.json"),
        serde_json::to_vec(&attempt).unwrap(),
    )
    .unwrap();
    std::fs::copy(copy.path, rescue.join("candidate.sqlite")).unwrap();
    std::fs::rename(data.join("nexora.sqlite"), rescue.join("nexora.sqlite")).unwrap();
    let mut reopened = Store::open(data.clone()).await.unwrap();
    assert_eq!(reopened.entries().await.unwrap()[0].id, id);
    assert!(!data.join("startup-recovery.json").exists());
}

#[tokio::test]
async fn backup_failure_survives_restart_and_presentation_preferences_remain_editable() {
    let (directory, mut store) = setup().await;
    let mut config = settings(&directory);
    std::fs::remove_dir(&config.backup_dir).unwrap();
    std::fs::write(&config.backup_dir, "Destino inaccesible simulado").unwrap();
    let action = Action::SaveEntry {
        entry: entry("2026-11-03", Kind::OtherIncome, "30000"),
        before_id: None,
        after_id: None,
    };
    assert!(store.mutate(action).await.is_err());
    let data_dir = store.data_dir.clone();
    <sqlx::SqliteConnection as sqlx::Connection>::close(store.conn)
        .await
        .unwrap();
    let mut store = Store::open(data_dir).await.unwrap();
    assert!(store
        .view(Query::default())
        .await
        .unwrap()
        .backup_error
        .is_some());
    config.check_updates = true;
    store
        .mutate(Action::SaveSettings { settings: config })
        .await
        .unwrap();
    let preferences = Action::SaveReportPreferences {
        preferences: ReportPreferences {
            kind: "daily".into(),
            paper: "A3".into(),
            landscape: false,
            corporate: false,
            notes: true,
            breakdown: false,
        },
    };
    store.mutate(preferences.clone()).await.unwrap();
    store.mutate(preferences).await.unwrap();
    assert_eq!(
        store
            .history(None)
            .await
            .unwrap()
            .iter()
            .filter(|event| event.action == "preferencias de informe")
            .count(),
        1
    );
    assert!(store
        .view(Query::default())
        .await
        .unwrap()
        .backup_error
        .is_some());
}

#[tokio::test]
async fn history_paginates_by_id_without_losing_older_events() {
    let (_directory, mut store) = setup().await;
    sqlx::query("WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 1000) INSERT INTO audit_events(occurred_at, action) SELECT '2026-11-01T00:00:00Z', 'test' FROM n")
        .execute(&mut store.conn).await.unwrap();
    let mut before = None;
    let mut total = 0;
    loop {
        let events = store.history_page(None, before).await.unwrap();
        let Some(last) = events.last() else {
            break;
        };
        assert!(before.is_none_or(|before| events[0].id < before));
        before = Some(last.id);
        total += events.len();
    }
    assert_eq!(total, 1001);
}
fn settings(dir: &TempDir) -> Settings {
    Settings {
        business: "Negocio de prueba".into(),
        opening_date: "2026-11-01".into(),
        opening_cents: "45000".into(),
        backup_dir: dir.path().join("copias").to_string_lossy().into(),
        retention: 30,
        check_updates: false,
    }
}
async fn setup() -> (TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path().join("data")).await.unwrap();
    store
        .mutate(Action::Initialize {
            settings: settings(&dir),
            boxes: default_boxes(),
            confirm_zero: false,
        })
        .await
        .unwrap();
    (dir, store)
}
fn entry(date: &str, kind: Kind, cents: &str) -> Entry {
    Entry {
        id: "".into(),
        date: date.into(),
        position: 0,
        kind,
        concept: "Movimiento de prueba".into(),
        cents: cents.into(),
        category: "".into(),
        notes: "".into(),
        boxes: vec![],
        allocations: vec![],
        allocated: false,
        voided: false,
        version: 0,
        created_at: "".into(),
        updated_at: "".into(),
    }
}
fn collection(date: &str, cents: &str, split: bool) -> Entry {
    let mut e = entry(date, Kind::Collection, cents);
    e.boxes = vec!["1".into(), "2".into()];
    e.allocated = split;
    if split {
        e.allocations = vec![
            Allocation {
                box_id: "1".into(),
                cents: "17500".into(),
            },
            Allocation {
                box_id: "2".into(),
                cents: "12500".into(),
            },
        ];
    }
    e
}
async fn save(store: &mut Store, e: Entry) -> String {
    store
        .mutate(Action::SaveEntry {
            entry: e,
            before_id: None,
            after_id: None,
        })
        .await
        .unwrap()
}
#[tokio::test]
async fn grouped_and_individual_totals_are_exact() {
    let (_dir, mut store) = setup().await;
    let id = save(&mut store, collection("2026-11-06", "30000", true)).await;
    save(&mut store, entry("2026-11-06", Kind::Expense, "2400")).await;
    let book = store.view(Query::default()).await.unwrap();
    assert_eq!(book.totals.closing_cents, "72600");
    assert_eq!(book.totals.income_cents, "30000");
    let one = store
        .view(Query {
            boxes: vec!["1".into()],
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(one.totals.query_income_cents, "17500");
    assert_eq!(one.entries[0].query_cents.as_deref(), Some("17500"));
    assert_eq!(one.totals.closing_cents, "72600");
    // The PDF is built from this same report shape: the filtered row and its
    // totals show the box share, while cents keeps the real movement amount.
    let report = store
        .report(one.query.clone(), None, "custom")
        .await
        .unwrap();
    let row = report.entries.iter().find(|e| e.entry.id == id).unwrap();
    assert_eq!(row.entry.cents, "30000");
    assert_eq!(row.query_cents.as_deref(), Some("17500"));
    assert_eq!(report.totals.query_income_cents, "17500");
    assert_eq!(report.totals.closing_cents, "72600");
}
#[tokio::test]
async fn unknown_split_never_invents_revenue() {
    let (_dir, mut store) = setup().await;
    let id = save(&mut store, collection("2026-11-06", "30000", false)).await;
    let one = store
        .view(Query {
            boxes: vec!["1".into()],
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(one.totals.query_income_cents, "0");
    assert!(one.entries[0].query_cents.is_none());
    assert_eq!(one.totals.pending_count, 1);
    let both = store
        .view(Query {
            boxes: vec!["1".into(), "2".into()],
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(both.totals.query_income_cents, "30000");
    assert_eq!(both.totals.closing_cents, "75000");
    let mut e = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == id)
        .unwrap();
    e.allocated = true;
    e.allocations = collection("2026-11-06", "30000", true).allocations;
    save(&mut store, e).await;
    let one = store
        .view(Query {
            boxes: vec!["1".into()],
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(one.totals.query_income_cents, "17500");
    assert_eq!(one.totals.closing_cents, "75000");
}
#[tokio::test]
async fn retroactive_edits_dates_and_order_update_all_balances() {
    let (_dir, mut store) = setup().await;
    let a = save(&mut store, collection("2026-11-06", "30000", true)).await;
    let b = save(&mut store, entry("2026-11-07", Kind::Expense, "2400")).await;
    let mut e = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == b)
        .unwrap();
    e.date = "2026-11-06".into();
    store
        .mutate(Action::SaveEntry {
            entry: e,
            before_id: Some(a.clone()),
            after_id: None,
        })
        .await
        .unwrap();
    let book = store.view(Query::default()).await.unwrap();
    assert_eq!(book.entries[0].balance_cents, "42600");
    assert_eq!(book.entries[1].balance_cents, "72600");
    assert_eq!(book.days.len(), 1);
    let mut e = book.entries[0].entry.clone();
    e.cents = "2500".into();
    save(&mut store, e).await;
    let book = store
        .view(Query {
            from: "2026-11-07".into(),
            to: "2026-11-08".into(),
            show_empty: true,
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(book.totals.opening_cents, "72500");
    assert_eq!(book.totals.closing_cents, "72500");
    assert!(book.days.iter().all(|d| d.closing_cents == "72500"));
}
#[tokio::test]
async fn validation_and_audits_are_atomic() {
    let (_dir, mut store) = setup().await;
    let mut invalid = collection("2026-11-06", "30001", true);
    assert!(store
        .mutate(Action::SaveEntry {
            entry: invalid.clone(),
            before_id: None,
            after_id: None
        })
        .await
        .is_err());
    assert!(store.entries().await.unwrap().is_empty());
    assert_eq!(store.history(None).await.unwrap().len(), 1);
    invalid.cents = "30000".into();
    invalid.date = "2026-10-31".into();
    assert!(store
        .mutate(Action::SaveEntry {
            entry: invalid,
            before_id: None,
            after_id: None
        })
        .await
        .is_err());
    let id = save(&mut store, entry("2026-11-06", Kind::Expense, "1")).await;
    assert!(store
        .mutate(Action::VoidEntry {
            id: id.clone(),
            version: 99,
            voided: true
        })
        .await
        .is_err());
    store
        .mutate(Action::VoidEntry {
            id: id.clone(),
            version: 1,
            voided: true,
        })
        .await
        .unwrap();
    assert_eq!(
        store
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "45000"
    );
    store
        .mutate(Action::VoidEntry {
            id: id.clone(),
            version: 2,
            voided: false,
        })
        .await
        .unwrap();
    assert_eq!(
        store
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "44999"
    );
    assert_eq!(store.history(Some(id)).await.unwrap().len(), 3);
}
#[tokio::test]
async fn reports_preserve_real_balances_but_sum_only_selected_rows() {
    let (_dir, mut store) = setup().await;
    let first = save(&mut store, collection("2026-11-04", "30000", true)).await;
    save(&mut store, entry("2026-11-05", Kind::Expense, "2400")).await;
    let last = save(&mut store, entry("2026-11-06", Kind::OtherIncome, "1000")).await;
    let report = store
        .report(Query::default(), Some(vec![first, last]), "custom")
        .await
        .unwrap();
    assert_eq!(report.entries.len(), 2);
    assert_eq!(report.totals.query_income_cents, "31000");
    assert_eq!(report.totals.query_outgoing_cents, "0");
    assert_eq!(report.entries[1].balance_cents, "73600");
    assert_eq!(report.days[0].opening_cents, "72600");
    let outgoing = store
        .report(Query::default(), None, "outgoing")
        .await
        .unwrap();
    assert_eq!(outgoing.entries.len(), 1);
    assert_eq!(outgoing.totals.query_outgoing_cents, "2400");
}
#[tokio::test]
async fn backup_restore_and_reopen_recover_complete_state() {
    let (dir, mut store) = setup().await;
    let id = save(&mut store, collection("2026-11-06", "30000", false)).await;
    store
        .mutate(Action::SaveReportPreferences {
            preferences: ReportPreferences {
                kind: "daily".into(),
                paper: "A3".into(),
                landscape: true,
                corporate: true,
                notes: false,
                breakdown: true,
            },
        })
        .await
        .unwrap();
    let copy = store
        .backup(dir.path().join("manual"), false)
        .await
        .unwrap();
    save(&mut store, entry("2026-11-07", Kind::Expense, "99999")).await;
    assert_eq!(store.entries().await.unwrap().len(), 2);
    store.restore(copy.path.into()).await.unwrap();
    assert_eq!(store.entries().await.unwrap().len(), 1);
    assert_eq!(
        store
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "75000"
    );
    assert_eq!(store.history(Some(id)).await.unwrap().len(), 1);
    let path = store.data_dir.clone();
    drop(store);
    let mut reopened = Store::open(path).await.unwrap();
    assert_eq!(reopened.entries().await.unwrap().len(), 1);
    assert_eq!(
        reopened.settings().await.unwrap().unwrap().business,
        "Negocio de prueba"
    );
    assert_eq!(
        reopened.report_preferences().await.unwrap().unwrap().paper,
        "A3"
    );
}
#[tokio::test]
async fn corrupt_restore_and_unavailable_backup_leave_data_untouched() {
    let (dir, mut store) = setup().await;
    let corrupt = dir.path().join("bad.sqlite");
    std::fs::write(&corrupt, b"not a database").unwrap();
    assert!(store.restore(corrupt).await.is_err());
    assert_eq!(
        store.settings().await.unwrap().unwrap().opening_cents,
        "45000"
    );
    let bad = dir.path().join("not-a-folder");
    std::fs::write(&bad, b"x").unwrap();
    let mut config = settings(&dir);
    config.backup_dir = bad.to_string_lossy().into();
    assert!(store
        .mutate(Action::SaveSettings { settings: config })
        .await
        .is_err());
    assert_eq!(
        store.settings().await.unwrap().unwrap().backup_dir,
        settings(&dir).backup_dir
    );
}
#[tokio::test]
async fn filters_and_empty_days_preserve_actual_cash() {
    let (_dir, mut store) = setup().await;
    save(&mut store, collection("2026-11-02", "30000", true)).await;
    save(&mut store, entry("2026-11-04", Kind::Expense, "2400")).await;
    let q = Query {
        from: "2026-11-01".into(),
        to: "2026-11-06".into(),
        text: "nonexistent".into(),
        show_empty: true,
        ..Default::default()
    };
    let book = store.view(q).await.unwrap();
    assert_eq!(book.totals.closing_cents, "72600");
    assert!(book.entries.is_empty());
    let day = book.days.iter().find(|d| d.date == "2026-11-05").unwrap();
    assert_eq!(day.closing_cents, "72600");
}
#[tokio::test]
async fn opening_changes_are_backed_up_and_adjustments_are_separate() {
    let (dir, mut store) = setup().await;
    save(
        &mut store,
        entry("2026-11-06", Kind::AdjustmentNegative, "1500"),
    )
    .await;
    let book = store.view(Query::default()).await.unwrap();
    assert_eq!(book.totals.income_cents, "0");
    assert_eq!(book.totals.outgoing_cents, "0");
    assert_eq!(book.totals.adjustment_cents, "-1500");
    assert_eq!(book.totals.closing_cents, "43500");
    let mut config = settings(&dir);
    config.opening_cents = "46000".into();
    store
        .mutate(Action::SaveSettings { settings: config })
        .await
        .unwrap();
    assert_eq!(
        store
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "44500"
    );
    let internal = std::fs::read_dir(store.data_dir.join("recovery"))
        .unwrap()
        .filter_map(|p| p.ok())
        .find(|p| {
            p.file_name()
                .to_string_lossy()
                .starts_with("nexora-internal-")
        })
        .unwrap();
    let backup = Store::inspect(&internal.path()).await.unwrap();
    assert_eq!(backup.entries, 1);
    // The preserved image contains the opening that preceded this edit.
    let mut conn = sqlx::SqliteConnection::connect_with(
        &sqlx::sqlite::SqliteConnectOptions::new()
            .filename(internal.path())
            .read_only(true),
    )
    .await
    .unwrap();
    let value: String = sqlx::query_scalar("SELECT value FROM settings WHERE id=1")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    let old: Settings = serde_json::from_str(&value).unwrap();
    assert_eq!(old.opening_cents, "45000");
}
#[test]
fn invalid_amounts_and_dates_are_rejected() {
    for invalid in [
        "-1",
        "0",
        "1.2",
        "9000000000001",
        "9999999999999999999999999",
    ] {
        assert!(amount(invalid, false).is_err(), "{invalid}");
    }
    for invalid in ["2026-02-30", "2026-1-01", "1899-12-31"] {
        assert!(date(invalid).is_err());
    }
    assert_eq!(amount("1", false).unwrap(), 1);
}

#[tokio::test]
async fn save_response_includes_the_first_movement_immediately() {
    let (_dir, mut store) = setup().await;
    let q = Query {
        from: "2026-11-01".into(),
        to: "2026-11-30".into(),
        ..Default::default()
    };
    let first = store
        .mutate_and_view(
            Action::SaveEntry {
                entry: collection("2026-11-06", "30000", true),
                before_id: None,
                after_id: None,
            },
            q.clone(),
        )
        .await
        .unwrap();
    assert_eq!(first.entries.len(), 1);
    assert_eq!(first.totals.closing_cents, "75000");
    let second = store
        .mutate_and_view(
            Action::SaveEntry {
                entry: entry("2026-11-06", Kind::Expense, "2400"),
                before_id: None,
                after_id: None,
            },
            q,
        )
        .await
        .unwrap();
    assert_eq!(second.entries.len(), 2);
    assert_eq!(second.totals.closing_cents, "72600");
}

#[test]
fn ten_thousand_movements_keep_exact_balances_and_filter_totals() {
    let directory = tempfile::tempdir().unwrap();
    let config = settings(&directory);
    let mut entries = Vec::with_capacity(10_000);
    let mut expected = 45_000i64;
    let mut expected_income = 0i64;
    let mut expected_outgoing = 0i64;
    for i in 0..10_000 {
        let cents = i % 997 + 1;
        let incoming = i % 3 != 0;
        let mut e = entry(
            "2026-11-06",
            if incoming {
                Kind::OtherIncome
            } else {
                Kind::Expense
            },
            &cents.to_string(),
        );
        e.id = format!("entry-{i}");
        e.position = i + 1;
        e.concept = format!("Operación {i}");
        if incoming {
            expected += cents;
            expected_income += cents;
        } else {
            expected -= cents;
            expected_outgoing += cents;
        }
        entries.push(e);
    }
    let book = build_view(
        Some(config.clone()),
        default_boxes(),
        entries.clone(),
        Query::default(),
        None,
        None,
    )
    .unwrap();
    assert_eq!(book.entries.len(), 10_000);
    assert_eq!(book.totals.closing_cents, expected.to_string());
    assert_eq!(book.totals.income_cents, expected_income.to_string());
    assert_eq!(book.totals.outgoing_cents, expected_outgoing.to_string());
    assert_eq!(
        book.entries.last().unwrap().balance_cents,
        expected.to_string()
    );
    let expenses = build_view(
        Some(config),
        default_boxes(),
        entries,
        Query {
            kind: "expense".into(),
            ..Default::default()
        },
        None,
        None,
    )
    .unwrap();
    assert_eq!(
        expenses.totals.query_outgoing_cents,
        expected_outgoing.to_string()
    );
    assert_eq!(expenses.totals.closing_cents, expected.to_string());
    assert_eq!(expenses.entries.len(), 3_334);
}

#[tokio::test]
async fn backup_retention_keeps_manual_copies_and_latest_automatic_copies() {
    let (directory, mut store) = setup().await;
    let mut config = settings(&directory);
    config.retention = 2;
    store
        .mutate(Action::SaveSettings {
            settings: config.clone(),
        })
        .await
        .unwrap();
    let destination = std::path::PathBuf::from(config.backup_dir);
    let manual = store.backup(destination.clone(), false).await.unwrap();
    let first = store.backup(destination.clone(), true).await.unwrap();
    std::thread::sleep(std::time::Duration::from_millis(1100));
    let second = store.backup(destination.clone(), true).await.unwrap();
    std::thread::sleep(std::time::Duration::from_millis(1100));
    let third = store.backup(destination.clone(), true).await.unwrap();
    assert!(!std::path::Path::new(&first.path).exists());
    assert!(std::path::Path::new(&second.path).exists());
    assert!(std::path::Path::new(&third.path).exists());
    assert!(std::path::Path::new(&manual.path).exists());
    Store::inspect(std::path::Path::new(&third.path))
        .await
        .unwrap();
}

#[tokio::test]
async fn zero_opening_requires_explicit_confirmation() {
    let directory = tempfile::tempdir().unwrap();
    let mut store = Store::open(directory.path().join("data")).await.unwrap();
    let mut config = settings(&directory);
    config.opening_cents = "0".into();
    assert!(store
        .mutate(Action::Initialize {
            settings: config.clone(),
            boxes: default_boxes(),
            confirm_zero: false
        })
        .await
        .is_err());
    assert!(store.settings().await.unwrap().is_none());
    assert!(store.boxes().await.unwrap().is_empty());
    store
        .mutate(Action::Initialize {
            settings: config,
            boxes: default_boxes(),
            confirm_zero: true,
        })
        .await
        .unwrap();
    assert_eq!(
        store
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .opening_cents,
        "0"
    );
}

// Invoked only by the parent test below in a separate process and temporary book.
// exit() deliberately skips connection/transaction destructors.
#[test]
#[ignore = "Subprocess helper for the abrupt-exit test"]
fn interrupted_writer_child() {
    let Ok(directory) = std::env::var("NEXORA_INTERRUPTED_WRITE_TEST") else {
        return;
    };
    tokio::runtime::Runtime::new().unwrap().block_on(async {
        let mut store=Store::open(directory.into()).await.unwrap();
        sqlx::query("BEGIN IMMEDIATE").execute(&mut store.conn).await.unwrap();
        sqlx::query("INSERT INTO journal_entries(id,date,position,kind,concept,cents,allocated,created_at,updated_at) VALUES('unfinished','2026-11-06',1,'collection','Guardado interrumpido',30000,1,'2026-11-06T12:00:00Z','2026-11-06T12:00:00Z')").execute(&mut store.conn).await.unwrap();
        sqlx::query("INSERT INTO entry_box_members(entry_id,box_id) VALUES('unfinished','1')").execute(&mut store.conn).await.unwrap();
        // Crash before the allocation, audit event and COMMIT can be written.
        std::process::exit(86);
    });
}

#[tokio::test]
async fn abrupt_process_exit_does_not_leave_a_partial_collection() {
    let (_directory, mut store) = setup().await;
    let path = store.data_dir.clone();
    let before = store.history(None).await.unwrap().len();
    drop(store);
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "interrupted_writer_child",
            "--nocapture",
            "--ignored",
        ])
        .env("NEXORA_INTERRUPTED_WRITE_TEST", &path)
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(86));
    let mut reopened = Store::open(path).await.unwrap();
    assert!(reopened.entries().await.unwrap().is_empty());
    assert_eq!(reopened.history(None).await.unwrap().len(), before);
    let members: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM entry_box_members")
        .fetch_one(&mut reopened.conn)
        .await
        .unwrap();
    assert_eq!(members, 0);
    assert_eq!(
        reopened
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "45000"
    );
    save(&mut reopened, collection("2026-11-06", "30000", true)).await;
    assert_eq!(
        reopened
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "75000"
    );
}

#[tokio::test]
async fn failed_daily_backup_blocks_the_financial_write() {
    let (directory, mut store) = setup().await;
    let path = directory.path().join("copias");
    std::fs::remove_dir(&path).unwrap();
    std::fs::write(&path, b"Simulated unavailable backup location").unwrap();
    let result = store
        .mutate(Action::SaveEntry {
            entry: collection("2026-11-06", "30000", true),
            before_id: None,
            after_id: None,
        })
        .await;
    assert!(result.unwrap_err().contains("copia automática"));
    assert!(store.entries().await.unwrap().is_empty());
    assert_eq!(store.history(None).await.unwrap().len(), 1);
    let view = store.view(Query::default()).await.unwrap();
    assert!(view.backup_error.is_some());
    assert_eq!(view.totals.closing_cents, "45000");
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    save(&mut store, collection("2026-11-06", "30000", true)).await;
    assert_eq!(
        store
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "75000"
    );
}

#[tokio::test]
async fn corrupted_book_can_be_recovered_before_startup() {
    let (dir, mut store) = setup().await;
    save(&mut store, collection("2026-11-06", "30000", true)).await;
    let backup = store
        .backup(dir.path().join("manual"), false)
        .await
        .unwrap();
    let damaged = dir.path().join("damaged");
    std::fs::create_dir_all(&damaged).unwrap();
    std::fs::write(damaged.join("nexora.sqlite"), b"damaged database").unwrap();
    assert!(Store::open(damaged.clone()).await.is_err());
    Store::recover_unopened(&damaged, std::path::Path::new(&backup.path))
        .await
        .unwrap();
    let mut recovered = Store::open(damaged.clone()).await.unwrap();
    recovered.record_startup_recovery().await.unwrap();
    assert_eq!(
        recovered
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "75000"
    );
    assert_eq!(
        std::fs::read_dir(damaged.join("recovery")).unwrap().count(),
        1
    );
    assert!(recovered
        .history(None)
        .await
        .unwrap()
        .iter()
        .any(|a| a.action == "recuperación al iniciar"));
}

#[tokio::test]
async fn setup_preserves_inactive_boxes_and_requires_one_active() {
    let directory = tempfile::tempdir().unwrap();
    let mut store = Store::open(directory.path().join("data")).await.unwrap();
    let mut boxes = default_boxes();
    for b in &mut boxes {
        if b.id == "2" || b.id == "10" {
            b.active = false;
        }
    }
    store
        .mutate(Action::Initialize {
            settings: settings(&directory),
            boxes,
            confirm_zero: false,
        })
        .await
        .unwrap();
    let stored = store.boxes().await.unwrap();
    assert!(!stored.iter().find(|b| b.id == "2").unwrap().active);
    assert!(!stored.iter().find(|b| b.id == "10").unwrap().active);
    assert!(stored.iter().find(|b| b.id == "1").unwrap().active);

    let other = tempfile::tempdir().unwrap();
    let mut empty = Store::open(other.path().join("data")).await.unwrap();
    let mut all_off = default_boxes();
    for b in &mut all_off {
        b.active = false;
    }
    assert!(empty
        .mutate(Action::Initialize {
            settings: settings(&other),
            boxes: all_off,
            confirm_zero: false,
        })
        .await
        .is_err());
}

#[tokio::test]
async fn settings_cannot_deactivate_the_last_active_box() {
    let (_dir, mut store) = setup().await;
    let boxes = store.boxes().await.unwrap();
    for (index, mut cash_box) in boxes.into_iter().enumerate() {
        cash_box.active = false;
        let result = store
            .mutate(Action::SaveBox {
                cash_box: cash_box.clone(),
            })
            .await;
        if index == 4 {
            assert!(
                result.is_err(),
                "la última caja activa no puede desactivarse"
            );
        } else {
            result.unwrap();
        }
    }
    let stored = store.boxes().await.unwrap();
    assert_eq!(stored.iter().filter(|b| b.active).count(), 1);
}

#[tokio::test]
async fn reordering_a_sibling_keeps_the_voided_version_usable() {
    let (_dir, mut store) = setup().await;
    let collection_id = save(&mut store, collection("2026-11-05", "30000", true)).await;
    let expense_id = save(&mut store, entry("2026-11-05", Kind::Expense, "2400")).await;
    let expense = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == expense_id)
        .unwrap();
    store
        .mutate(Action::VoidEntry {
            id: expense_id.clone(),
            version: expense.version,
            voided: true,
        })
        .await
        .unwrap();
    let voided = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == expense_id)
        .unwrap();
    let collection = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == collection_id)
        .unwrap();
    store
        .mutate(Action::MoveEntry {
            id: collection_id,
            version: collection.version,
            before_id: None,
            after_id: Some(expense_id.clone()),
        })
        .await
        .unwrap();
    store
        .mutate(Action::VoidEntry {
            id: expense_id,
            version: voided.version,
            voided: false,
        })
        .await
        .unwrap();
}

#[test]
fn text_limits_count_characters_not_bytes() {
    let directory = tempfile::tempdir().unwrap();
    let config = settings(&directory);
    let mut concept = entry("2026-11-06", Kind::OtherIncome, "100");
    concept.concept = "ó".repeat(500);
    assert!(validate_entry(&concept, &config, &default_boxes(), None).is_ok());
    concept.concept.push('ó');
    assert!(validate_entry(&concept, &config, &default_boxes(), None).is_err());

    let mut notes = entry("2026-11-06", Kind::OtherIncome, "100");
    notes.notes = "ñ".repeat(5000);
    assert!(validate_entry(&notes, &config, &default_boxes(), None).is_ok());
    notes.notes.push('ñ');
    assert!(validate_entry(&notes, &config, &default_boxes(), None).is_err());

    let mut emoji = entry("2026-11-06", Kind::OtherIncome, "100");
    emoji.concept = "😀".repeat(500);
    assert!(validate_entry(&emoji, &config, &default_boxes(), None).is_ok());
    emoji.concept.push('😀');
    assert!(validate_entry(&emoji, &config, &default_boxes(), None).is_err());

    let mut long_business = settings(&directory);
    long_business.business = "á".repeat(200);
    assert!(validate_settings(&long_business).is_ok());
    long_business.business.push('á');
    assert!(validate_settings(&long_business).is_err());
}

#[tokio::test]
async fn retention_failure_does_not_discard_a_fresh_backup() {
    let (directory, mut store) = setup().await;
    let mut config = settings(&directory);
    config.retention = 1;
    store
        .mutate(Action::SaveSettings {
            settings: config.clone(),
        })
        .await
        .unwrap();
    let destination = std::path::PathBuf::from(&config.backup_dir);
    // Matches the automatic-backup naming, so retention selects it, but a
    // directory cannot be removed with remove_file.
    let blocked =
        destination.join("nexora-auto-00000000-000000-00000000-0000-0000-0000-000000000000.sqlite");
    std::fs::create_dir(&blocked).unwrap();
    let fresh = store.backup(destination.clone(), true).await.unwrap();
    assert!(std::path::Path::new(&fresh.path).exists());
    assert!(blocked.is_dir());
    assert!(
        std::fs::read_dir(&destination)
            .unwrap()
            .filter_map(|p| p.ok())
            .any(|p| p.path().is_file()
                && p.file_name().to_string_lossy().starts_with("nexora-auto-"))
    );
}

#[tokio::test]
async fn settings_backup_only_when_accounting_changes() {
    let (directory, mut store) = setup().await;
    let config = settings(&directory);
    let destination = store.data_dir.join("recovery");
    let count = || {
        std::fs::read_dir(&destination)
            .map(|d| d.filter_map(|p| p.ok()).count())
            .unwrap_or(0)
    };
    assert_eq!(count(), 0);
    let mut preference = config.clone();
    preference.check_updates = true;
    store
        .mutate(Action::SaveSettings {
            settings: preference,
        })
        .await
        .unwrap();
    assert_eq!(count(), 0);
    let mut renamed = config.clone();
    renamed.business = "Otro negocio".into();
    store
        .mutate(Action::SaveSettings { settings: renamed })
        .await
        .unwrap();
    assert_eq!(count(), 1);
}

#[tokio::test]
async fn box_members_and_allocations_follow_the_box_order() {
    let directory = tempfile::tempdir().unwrap();
    let mut store = Store::open(directory.path().join("data")).await.unwrap();
    let boxes = default_boxes();
    store
        .mutate(Action::Initialize {
            settings: settings(&directory),
            boxes,
            confirm_zero: false,
        })
        .await
        .unwrap();
    let mut e = entry("2026-11-06", Kind::Collection, "30000");
    e.boxes = vec!["10".into(), "2".into(), "1".into()];
    e.allocated = true;
    e.allocations = vec![
        Allocation {
            box_id: "10".into(),
            cents: "10000".into(),
        },
        Allocation {
            box_id: "2".into(),
            cents: "10000".into(),
        },
        Allocation {
            box_id: "1".into(),
            cents: "10000".into(),
        },
    ];
    save(&mut store, e).await;
    let entries = store.entries().await.unwrap();
    assert_eq!(entries[0].boxes, vec!["1", "2", "10"]);
    let allocation_boxes: Vec<_> = entries[0]
        .allocations
        .iter()
        .map(|a| a.box_id.as_str())
        .collect();
    assert_eq!(allocation_boxes, vec!["1", "2", "10"]);
    let ids: Vec<_> = store
        .boxes()
        .await
        .unwrap()
        .into_iter()
        .map(|b| b.id)
        .collect();
    assert_eq!(ids, vec!["1", "2", "3", "10", "11"]);
    let new_id = store
        .mutate(Action::SaveBox {
            cash_box: CashBox {
                id: String::new(),
                name: "Caja nueva".into(),
                active: true,
            },
        })
        .await
        .unwrap();
    let ids: Vec<_> = store
        .boxes()
        .await
        .unwrap()
        .into_iter()
        .map(|b| b.id)
        .collect();
    assert_eq!(ids.last(), Some(&new_id));
}

#[tokio::test]
async fn reordering_retries_with_the_current_version() {
    let (_dir, mut store) = setup().await;
    let first = save(&mut store, entry("2026-11-06", Kind::OtherIncome, "100")).await;
    let second = save(&mut store, entry("2026-11-06", Kind::OtherIncome, "200")).await;
    let stale = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == first)
        .unwrap();
    let mut edited = stale.clone();
    edited.concept = "Movimiento editado".into();
    save(&mut store, edited).await;
    let error = store
        .mutate(Action::MoveEntry {
            id: first.clone(),
            version: stale.version,
            before_id: None,
            after_id: Some(second.clone()),
        })
        .await
        .unwrap_err();
    assert!(error.contains("ha cambiado"));
    let fresh = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == first)
        .unwrap();
    assert!(fresh.version > stale.version);
    store
        .mutate(Action::MoveEntry {
            id: first.clone(),
            version: fresh.version,
            before_id: None,
            after_id: Some(second.clone()),
        })
        .await
        .unwrap();
    let order: Vec<_> = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .map(|e| e.id)
        .collect();
    assert_eq!(order, vec![second, first]);
}

#[tokio::test]
async fn initialization_and_backup_inspection_share_box_validation() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path().join("data")).await.unwrap();
    for case in 0..4 {
        let mut boxes = default_boxes();
        match case {
            0 => boxes[1].name = "  CAJA 1 ".into(),
            1 => boxes[1].name = "x".repeat(101),
            2 => boxes[1].id.clear(),
            _ => boxes[1].id = boxes[0].id.clone(),
        }
        assert!(store
            .mutate(Action::Initialize {
                settings: settings(&dir),
                boxes,
                confirm_zero: false
            })
            .await
            .is_err());
        assert!(store.settings().await.unwrap().is_none());
    }
    store
        .mutate(Action::Initialize {
            settings: settings(&dir),
            boxes: default_boxes(),
            confirm_zero: false,
        })
        .await
        .unwrap();
    let backup = store
        .backup(dir.path().join("manual"), false)
        .await
        .unwrap();
    let mut conn = sqlx::SqliteConnection::connect_with(
        &sqlx::sqlite::SqliteConnectOptions::new().filename(&backup.path),
    )
    .await
    .unwrap();
    sqlx::query("UPDATE cash_boxes SET name='Caja 1' WHERE id='2'")
        .execute(&mut conn)
        .await
        .unwrap();
    conn.close().await.unwrap();
    assert!(Store::inspect(std::path::Path::new(&backup.path))
        .await
        .is_err());
}

#[tokio::test]
async fn monthly_report_includes_empty_months_and_exact_totals() {
    let (_dir, mut store) = setup().await;
    save(&mut store, entry("2026-11-03", Kind::OtherIncome, "100")).await;
    save(&mut store, entry("2027-01-03", Kind::Expense, "50")).await;
    let report = store
        .report(
            Query {
                from: "2026-11-01".into(),
                to: "2027-01-31".into(),
                show_empty: true,
                ..Default::default()
            },
            None,
            "monthly",
        )
        .await
        .unwrap();
    assert_eq!(
        report
            .months
            .iter()
            .map(|m| m.month.as_str())
            .collect::<Vec<_>>(),
        ["2026-11", "2026-12", "2027-01"]
    );
    assert_eq!(report.months[1].income_cents, "0");
    assert_eq!(report.months[1].outgoing_cents, "0");
    assert_eq!(report.totals.closing_cents, "45050");
}

#[tokio::test]
async fn invalid_live_settings_can_be_repaired_or_replaced_without_losing_rescue_image() {
    let (dir, mut store) = setup().await;
    let original = store
        .backup(dir.path().join("manual"), false)
        .await
        .unwrap();
    let mut broken = settings(&dir);
    broken.business.clear();
    sqlx::query("UPDATE settings SET value=?")
        .bind(serde_json::to_string(&broken).unwrap())
        .execute(&mut store.conn)
        .await
        .unwrap();
    store
        .mutate(Action::SaveSettings {
            settings: settings(&dir),
        })
        .await
        .unwrap();
    sqlx::query("UPDATE settings SET value='invalid-json'")
        .execute(&mut store.conn)
        .await
        .unwrap();
    store
        .restore(std::path::PathBuf::from(&original.path))
        .await
        .unwrap();
    let config = store.settings().await.unwrap().unwrap();
    assert_eq!(config.business, settings(&dir).business);
    assert_eq!(
        config.backup_dir,
        store.data_dir.join("backups").to_string_lossy()
    );
    let rescue_count = std::fs::read_dir(store.data_dir.join("recovery"))
        .unwrap()
        .filter_map(|p| p.ok())
        .filter(|p| {
            p.file_name()
                .to_string_lossy()
                .starts_with("nexora-internal-")
        })
        .count();
    assert_eq!(rescue_count, 2);
}

#[tokio::test]
async fn logically_broken_sqlite_is_rejected_before_startup_and_can_be_recovered() {
    let (dir, mut store) = setup().await;
    let backup = store
        .backup(dir.path().join("manual"), false)
        .await
        .unwrap();
    let data = store.data_dir.clone();
    sqlx::query("UPDATE settings SET value='invalid-json'")
        .execute(&mut store.conn)
        .await
        .unwrap();
    store.conn.close().await.unwrap();
    assert!(Store::open(data.clone()).await.is_err());
    Store::recover_unopened(&data, std::path::Path::new(&backup.path))
        .await
        .unwrap();
    let mut reopened = Store::open(data.clone()).await.unwrap();
    assert_eq!(
        reopened.settings().await.unwrap().unwrap().backup_dir,
        data.join("backups").to_string_lossy()
    );
    assert!(reopened
        .history(None)
        .await
        .unwrap()
        .iter()
        .any(|event| event.action == "carpeta de copias restaurada"));
}

#[tokio::test]
async fn restoring_between_computers_preserves_the_receivers_backup_folder() {
    let (source_dir, mut source) = setup().await;
    let id = save(&mut source, collection("2026-11-03", "30000", true)).await;
    let copy = source
        .backup(source_dir.path().join("manual"), false)
        .await
        .unwrap();
    let (_target_dir, mut target) = setup().await;
    let local = target.settings().await.unwrap().unwrap().backup_dir;
    target.restore(copy.path.into()).await.unwrap();
    let restored = target.settings().await.unwrap().unwrap();
    assert_eq!(restored.backup_dir, local);
    assert_eq!(target.entries().await.unwrap()[0].id, id);
    assert_eq!(
        target.entries().await.unwrap()[0].allocations[0].cents,
        "17500"
    );
    assert_eq!(
        target
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "75000"
    );
    assert!(target
        .history(None)
        .await
        .unwrap()
        .iter()
        .any(|e| e.action == "carpeta de copias restaurada"));
}

#[tokio::test]
async fn scoped_database_reads_equal_full_domain_calculation() {
    let (dir, mut store) = setup().await;
    save(&mut store, entry("2026-11-01", Kind::Expense, "50000")).await;
    save(&mut store, collection("2026-11-03", "30000", true)).await;
    save(&mut store, entry("2026-12-01", Kind::OtherIncome, "2500")).await;
    for q in [
        Query {
            from: "2026-11-02".into(),
            to: "2026-11-05".into(),
            show_empty: true,
            ..Default::default()
        },
        Query {
            from: "2026-11-02".into(),
            to: "2026-12-05".into(),
            boxes: vec!["1".into()],
            ..Default::default()
        },
        Query {
            from: "2027-01-01".into(),
            to: "2027-01-03".into(),
            show_empty: true,
            ..Default::default()
        },
    ] {
        let expected = build_view(
            Some(settings(&dir)),
            default_boxes(),
            store.entries().await.unwrap(),
            q.clone(),
            None,
            None,
        )
        .unwrap();
        let actual = store.view(q).await.unwrap();
        assert_eq!(
            serde_json::to_value(&actual.totals).unwrap(),
            serde_json::to_value(&expected.totals).unwrap()
        );
        assert_eq!(
            serde_json::to_value(&actual.entries).unwrap(),
            serde_json::to_value(&expected.entries).unwrap()
        );
        assert_eq!(
            serde_json::to_value(&actual.days).unwrap(),
            serde_json::to_value(&expected.days).unwrap()
        );
    }
}

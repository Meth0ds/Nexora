use super::*;

const DAY: &str = "2026-11-06";

fn expense(boxes: &[&str]) -> Entry {
    let mut value = entry(DAY, Kind::Expense, "1200");
    value.boxes = boxes.iter().map(|id| id.to_string()).collect();
    value
}
fn sale(id: &str, cents: &str) -> Entry {
    let mut value = entry(DAY, Kind::Collection, cents);
    value.boxes = vec![id.into()];
    value.allocations = vec![Allocation {
        box_id: id.into(),
        cents: cents.into(),
    }];
    value.allocated = true;
    value
}
fn put(entry: Entry) -> Action {
    Action::SaveEntry {
        entry,
        before_id: None,
        after_id: None,
    }
}
async fn disable(store: &mut Store, id: &str) {
    store
        .mutate(Action::SaveBox {
            cash_box: CashBox {
                id: id.into(),
                name: format!("Caja {id}"),
                active: false,
            },
        })
        .await
        .unwrap();
}
fn from_box(id: &str) -> Query {
    Query {
        boxes: vec![id.into()],
        ..Default::default()
    }
}

#[tokio::test]
async fn an_outgoing_names_at_most_one_known_box_and_never_an_amount() {
    let (_dir, mut store) = setup().await;
    for kind in [Kind::Expense, Kind::OtherOutgoing] {
        for boxes in [&[][..], &["2"]] {
            let mut value = expense(boxes);
            value.kind = kind.clone();
            save(&mut store, value).await;
        }
    }
    let mut with_amount = expense(&["2"]);
    with_amount.allocations = vec![Allocation {
        box_id: "2".into(),
        cents: "1200".into(),
    }];
    let mut allocated = expense(&["2"]);
    allocated.allocated = true;
    let mut other_income = expense(&["2"]);
    other_income.kind = Kind::OtherIncome;
    let mut adjustment = expense(&["2"]);
    adjustment.kind = Kind::AdjustmentNegative;
    for invalid in [
        expense(&["1", "2"]),
        expense(&["2", "2"]),
        expense(&["no-existe"]),
        with_amount,
        allocated,
        other_income,
        adjustment,
    ] {
        assert!(store
            .mutate(put(invalid))
            .await
            .unwrap_err()
            .starts_with("cajas: "));
    }
    assert_eq!(store.entries().await.unwrap().len(), 4);

    // A box that is no longer used stays where it was, but takes no more.
    disable(&mut store, "2").await;
    assert!(store.mutate(put(expense(&["2"]))).await.is_err());
    let mut kept = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|entry| !entry.boxes.is_empty())
        .unwrap();
    kept.concept = "Concepto corregido".into();
    save(&mut store, kept).await;
}

#[tokio::test]
async fn the_box_of_an_outgoing_changes_no_balance_and_no_takings() {
    let (_plain_dir, mut plain) = setup().await;
    let (_dir, mut store) = setup().await;
    for book in [&mut plain, &mut store] {
        save(book, sale("1", "5000")).await;
        save(book, sale("2", "7000")).await;
    }
    save(&mut plain, expense(&[])).await;
    save(&mut store, expense(&["2"])).await;
    let json = |view: &BookView| {
        let value = serde_json::to_value(view).unwrap();
        ["totals", "box_totals", "days", "months"].map(|key| value[key].clone())
    };
    let expected = plain.view(Query::default()).await.unwrap();
    let view = store.view(Query::default()).await.unwrap();
    assert_eq!(json(&view), json(&expected));
    assert_eq!(view.totals.pending_count, 0);

    let view = store.view(from_box("2")).await.unwrap();
    assert_eq!(view.entries.len(), 2);
    assert_eq!(view.totals.query_income_cents, "7000");
    assert_eq!(view.totals.query_outgoing_cents, "1200");
    assert_eq!(view.totals.pending_count, 0);
    assert_eq!(view.box_totals[0].attributed_cents, "7000");
    // The fund stays one: the closing balance is still the real one.
    assert_eq!(view.totals.closing_cents, expected.totals.closing_cents);
    let view = store.view(from_box("1")).await.unwrap();
    assert_eq!(view.totals.query_outgoing_cents, "0");

    // Its detail in a comparison only explains takings.
    let detail = Query {
        attributed_box: "2".into(),
        ..from_box("2")
    };
    assert_eq!(store.view(detail).await.unwrap().entries.len(), 1);
    let named = Query {
        text: "caja 2".into(),
        kind: "outgoing".into(),
        ..Default::default()
    };
    assert_eq!(store.view(named).await.unwrap().entries.len(), 1);
}

#[tokio::test]
async fn a_change_of_box_is_audited_and_reaches_the_period_reports() {
    let (_dir, mut store) = setup().await;
    let id = save(&mut store, expense(&["1"])).await;
    let mut changed = store.entries().await.unwrap().remove(0);
    changed.boxes = vec!["2".into()];
    save(&mut store, changed).await;
    let found = store
        .query_history(HistoryQuery {
            box_id: Some("1".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(found.items.len(), 2);
    let recovered = store
        .preview_history_recovery(HistoryRecoverySelection {
            event_id: found.items[0].event.id,
            entry_id: id.clone(),
            side: HistorySide::Before,
            fields: vec![HistoryField::Cash],
        })
        .await
        .unwrap();
    assert_eq!(recovered.proposed.boxes, ["1"]);
    assert_eq!(recovered.delta_cents, "0");

    let scope = |mode: &str, revision| Scope {
        from: DAY.into(),
        to: DAY.into(),
        revision,
        cursor: None,
        mode: mode.into(),
    };
    let summary = store.operations(scope("summary", None)).await.unwrap();
    assert_eq!(summary["boxes"], serde_json::json!([]));
    let revision = summary["revision"].as_str().map(str::to_owned);
    let page = store.operations(scope("page", revision)).await.unwrap();
    assert_eq!(page["rows"][0]["id"], id);
    assert_eq!(
        page["rows"][0]["boxes"],
        serde_json::json!([["Caja 2", "1200"]])
    );
}

#[tokio::test]
async fn a_recurring_payment_survives_the_box_being_retired() {
    let (_dir, mut store) = setup().await;
    let draft = |name: &str, boxes: &[&str]| MovementTemplateDraft {
        name: name.into(),
        kind: Kind::Expense,
        concept: "Alquiler".into(),
        category: "".into(),
        notes: "".into(),
        boxes: boxes.iter().map(|id| id.to_string()).collect(),
        allocations: vec![],
        split: false,
        fixed_cents: Some("1200".into()),
    };
    let create = |draft| Action::SaveMovementTemplate {
        id: None,
        version: None,
        draft,
    };
    for invalid in [
        draft("Dos", &["1", "2"]),
        draft("Ninguna", &["no-existe"]),
        MovementTemplateDraft {
            split: true,
            ..draft("Reparto", &["2"])
        },
    ] {
        assert!(store.mutate(create(invalid)).await.is_err());
    }
    let template = store
        .mutate(create(draft("Alquiler", &["2"])))
        .await
        .unwrap();
    let id = Uuid::new_v4();
    store
        .mutate(Action::SaveRecurrence {
            operation: Uuid::new_v4(),
            id,
            template: Uuid::parse_str(&template).unwrap(),
            revision: 0,
            schedule: serde_json::from_value(serde_json::json!({
                "start":"2026-10-06","end":null,"frequency":"monthly","paused":false
            }))
            .unwrap(),
        })
        .await
        .unwrap();
    let record = |revision| Action::HandleOccurrence {
        operation: Uuid::new_v4(),
        id,
        revision,
        action: OccurrenceAction::Record {
            date: DAY.into(),
            cents: "1200".into(),
            allocations: None,
        },
    };
    store.mutate(record(1)).await.unwrap();
    disable(&mut store, "2").await;
    store.mutate(record(2)).await.unwrap();
    let boxes: Vec<_> = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .map(|entry| (entry.boxes, entry.allocated, entry.allocations.len()))
        .collect();
    assert_eq!(
        boxes,
        [(vec!["2".to_owned()], false, 0), (vec![], false, 0)]
    );
}

#[tokio::test]
async fn importing_reads_the_box_of_an_outgoing_without_rejecting_other_origins() {
    let (dir, mut store) = setup().await;
    let path = dir.path().join("salidas.csv");
    std::fs::write(
        &path,
        "Fecha;Concepto;Importe;Procedencia\n\
         06/11/2026;Pan;-12,00;Caja 2\n\
         06/11/2026;Luz;-13,00;Fondo general\n\
         06/11/2026;Agua;-14,00;\n\
         06/11/2026;Gas;-15,00;Banco\n\
         06/11/2026;Hielo;-16,00;Caja 1 + Caja 2\n",
    )
    .unwrap();
    let source = ImportSource {
        path: path.to_string_lossy().into(),
        sheet: None,
        separator: None,
    };
    let mapping = ImportMapping {
        date: 0,
        concept: 1,
        amount: Some(2),
        debit: None,
        credit: None,
        kind: None,
        category: None,
        notes: None,
        cash_box: Some(3),
        reference: None,
        cents: false,
        decimal_comma: true,
        date_format: ImportDateFormat::DayFirst,
    };
    let (preview, _, _) = store
        .prepare_import(ImportTable::read(&source).unwrap(), mapping.clone(), false)
        .await
        .unwrap();
    let review = serde_json::to_value(preview).unwrap();
    assert_eq!(
        (&review["valid"], &review["invalid"]),
        (&5.into(), &0.into())
    );
    let origins: Vec<_> = review["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["origin"].as_str())
        .collect();
    assert_eq!(origins, [Some("Caja 2"), None, None, None, None]);
    store
        .commit_import(
            Uuid::new_v4(),
            ImportTable::read(&source).unwrap(),
            mapping,
            review["fingerprint"].as_str().unwrap().into(),
            false,
            false,
        )
        .await
        .unwrap();
    let entries = store.entries().await.unwrap();
    assert_eq!(entries[0].boxes, ["2"]);
    assert!(!entries[0].allocated && entries[0].allocations.is_empty());
    assert!(entries[1..].iter().all(|entry| entry.boxes.is_empty()));
}

#[tokio::test]
async fn copies_keep_the_box_and_older_versions_refuse_the_book_plainly() {
    let (dir, mut store) = setup().await;
    save(&mut store, expense(&["2"])).await;
    let copy = store
        .backup(dir.path().join("backups"), false)
        .await
        .unwrap();
    let mut conn = sqlx::SqliteConnection::connect(&copy.path).await.unwrap();
    let kept: String = sqlx::query_scalar("SELECT box_id FROM entry_box_members")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    assert_eq!(kept, "2");
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    assert!(version >= 15);
}

use super::*;

fn preferences() -> CategorySettings {
    CategorySettings {
        items: vec![Category {
            name: "Electricidad".into(),
            aliases: vec!["Luz".into()],
            parent: String::new(),
            color: "#006f68".into(),
            icon: "⚡".into(),
            archived: false,
        }],
        rules: vec![CategoryRule {
            contains: "Endesa".into(),
            category: "Electricidad".into(),
        }],
        limit_cents: "50000".into(),
        revision: 0,
    }
}

fn save_settings(settings: CategorySettings) -> Action {
    Action::SaveCategorySettings {
        operation: Uuid::new_v4(),
        settings,
    }
}

#[tokio::test]
async fn category_group_preserves_exact_filters_history_and_backups() {
    let (dir, mut store) = setup().await;
    for (name, cents) in [("Luz", "3000"), ("Electricidad", "4000")] {
        let mut row = entry("2026-11-06", Kind::Expense, cents);
        row.category = name.into();
        row.concept = "Endesa".into();
        save(&mut store, row).await;
    }
    let close = close_fixture_day(&mut store, "2026-11-06").await;
    store.mutate(close).await.unwrap();
    let exact = Query {
        category: "Luz".into(),
        ..Query::default()
    };
    let grouped = Query {
        category: "Electricidad".into(),
        category_group: true,
        ..Query::default()
    };
    let id = Uuid::new_v4();
    store
        .mutate(Action::SaveQuery {
            operation: Uuid::new_v4(),
            item: SavedQuery {
                id,
                query: exact.clone(),
                name: "Original".into(),
                pinned: false,
                period: QueryPeriod::Fixed,
                revision: 0,
            },
        })
        .await
        .unwrap();
    let action = save_settings(preferences());
    store.mutate(action.clone()).await.unwrap();
    store.mutate(action).await.unwrap();
    let stale = store
        .mutate(save_settings(preferences()))
        .await
        .unwrap_err();
    assert!(stale.starts_with("NEXORA_CONFLICT:"));
    let copy = store.backup(dir.path().join("copia"), false).await.unwrap();
    store.restore(copy.path.into()).await.unwrap();
    let saved = store.saved_queries().await.unwrap().remove(0).resolved;
    assert!(!saved.category_group);
    let book = store.view(saved).await.unwrap();
    assert_eq!(book.totals.query_outgoing_cents, "3000");
    assert_eq!(book.entries[0].entry.category, "Luz");
    assert_eq!(book.category_settings.revision, 1);
    assert_eq!(book.category_counts.get("Luz"), Some(&1));
    let book = store.open_ledger(grouped.clone()).await.unwrap();
    assert_eq!(book.summary.totals.query_outgoing_cents, "7000");
    assert_eq!(book.movement_count, 2);
    let date = "2026-11-06".to_string();
    let periods = store
        .compare_periods(
            grouped,
            (date.clone(), date.clone()),
            (date.clone(), date.clone()),
        )
        .await
        .unwrap();
    let comparison = serde_json::to_value(periods).unwrap();
    assert_eq!(comparison[0]["categories"]["Electricidad"], "-7000");
    assert!(store
        .possible_duplicate(DuplicateCandidate {
            id: String::new(),
            date,
            concept: "Endesa".into(),
            kind: Kind::Expense,
            cents: "4000".into()
        })
        .await
        .unwrap());
}

#[tokio::test]
async fn category_validation_rejects_cycles_duplicate_aliases_and_disabled_rule_targets() {
    let (_dir, mut store) = setup().await;
    let mut invalid = preferences();
    invalid.items[0].parent = "Electricidad".into();
    assert!(store.mutate(save_settings(invalid)).await.is_err());
    let mut invalid = preferences();
    invalid.items[0].aliases.push("Luz".into());
    assert!(store.mutate(save_settings(invalid)).await.is_err());
    let mut invalid = preferences();
    invalid.items[0].archived = true;
    assert!(store.mutate(save_settings(invalid)).await.is_err());
    assert!(store.category_settings().await.unwrap().items.is_empty());
}

#[tokio::test]
async fn category_import_requires_review_when_aliases_change() {
    let (dir, mut store) = setup().await;
    let path = dir.path().join("categories.csv");
    std::fs::write(
        &path,
        "Fecha;Concepto;Importe;Categoría\n06/11/2026;Endesa;-500,01;Luz\n",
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
        category: Some(3),
        notes: None,
        cash_box: None,
        reference: None,
        cents: false,
        decimal_comma: true,
        date_format: ImportDateFormat::DayFirst,
    };
    let (review, _, _) = store
        .prepare_import(ImportTable::read(&source).unwrap(), mapping.clone(), false)
        .await
        .unwrap();
    let hash = serde_json::to_value(review).unwrap()["fingerprint"]
        .as_str()
        .unwrap()
        .to_owned();
    store.mutate(save_settings(preferences())).await.unwrap();
    let err = store
        .commit_import(
            Uuid::new_v4(),
            ImportTable::read(&source).unwrap(),
            mapping.clone(),
            hash,
            false,
            false,
        )
        .await
        .unwrap_err();
    assert!(err.starts_with("NEXORA_CONFLICT:"));
    let (review, _, _) = store
        .prepare_import(ImportTable::read(&source).unwrap(), mapping.clone(), false)
        .await
        .unwrap();
    let review = serde_json::to_value(review).unwrap();
    assert_eq!(review["rows"][0]["category_change"][0], "Luz");
    assert_eq!(review["rows"][0]["category_change"][1], "Electricidad");
    assert_eq!(review["rows"][0]["above_limit"], true);
    assert_eq!(review["rows"][0]["included"], true);
    let hash = review["fingerprint"].as_str().unwrap().to_owned();
    store
        .commit_import(
            Uuid::new_v4(),
            ImportTable::read(&source).unwrap(),
            mapping.clone(),
            hash,
            false,
            false,
        )
        .await
        .unwrap();
    assert_eq!(store.entries().await.unwrap()[0].category, "Electricidad");
    let (review, _, _) = store
        .prepare_import(ImportTable::read(&source).unwrap(), mapping, true)
        .await
        .unwrap();
    let review = serde_json::to_value(review).unwrap();
    assert_eq!(review["rows"][0]["included"], false);
    assert_eq!(review["previously_imported"], 1);
    assert_eq!(review["valid"], 0);
}

#[tokio::test]
async fn recurring_category_requires_current_equivalence_and_preserves_template() {
    let (_dir, mut store) = setup().await;
    let template = store
        .mutate(Action::SaveMovementTemplate {
            id: None,
            version: None,
            draft: MovementTemplateDraft {
                name: "Luz mensual".into(),
                kind: Kind::Expense,
                concept: "Endesa".into(),
                category: "Luz".into(),
                notes: "".into(),
                boxes: vec![],
                allocations: vec![],
                split: false,
                fixed_cents: Some("1250".into()),
            },
        })
        .await
        .unwrap();
    let id = Uuid::new_v4();
    let schedule = serde_json::from_value(serde_json::json!({
        "start":"2026-11-06","end":null,"frequency":"monthly","paused":false
    }))
    .unwrap();
    store
        .mutate(Action::SaveRecurrence {
            operation: Uuid::new_v4(),
            id,
            template: Uuid::parse_str(&template).unwrap(),
            revision: 0,
            schedule,
        })
        .await
        .unwrap();
    let record = |name: &str, version| Action::HandleOccurrence {
        operation: Uuid::new_v4(),
        id,
        revision: 1,
        action: OccurrenceAction::ReviewedRecord {
            date: "2026-11-06".into(),
            cents: "1250".into(),
            allocations: None,
            category: name.into(),
            template_version: version,
        },
    };
    let stale = record("Luz", 1);
    store.mutate(save_settings(preferences())).await.unwrap();
    for action in [stale, record("Electricidad", 2)] {
        assert!(store
            .mutate(action)
            .await
            .unwrap_err()
            .starts_with("NEXORA_CONFLICT:"));
    }
    assert!(store.entries().await.unwrap().is_empty());
    let current = record("Electricidad", 1);
    store.mutate(current.clone()).await.unwrap();
    store.mutate(current).await.unwrap();
    let entries = store.entries().await.unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].category, "Electricidad");
    assert_eq!(
        store.movement_templates().await.unwrap()[0].draft.category,
        "Luz"
    );
}

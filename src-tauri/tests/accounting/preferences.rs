use super::*;

#[tokio::test]
async fn alert_reset_is_scoped_revision_checked_and_survives_restore() {
    let (dir, mut store) = setup().await;
    let original = store.settings().await.unwrap().unwrap();
    let alerts = BookAlerts {
        revision: 0,
        minimum: "46000".into(),
        closing_time: "18:05".into(),
    };
    let update = Action::SaveAlerts {
        alerts: alerts.clone(),
        reset: false,
    };
    store.mutate(update.clone()).await.unwrap();
    assert!(store
        .mutate(update)
        .await
        .unwrap_err()
        .starts_with("NEXORA_CONFLICT"));
    let view = store.view(Query::default()).await.unwrap();
    assert_eq!(view.alerts.revision, 1);
    let backup = store.backup(dir.path().join("prefs"), false).await.unwrap();
    store
        .mutate(Action::SaveAlerts {
            alerts: view.alerts,
            reset: true,
        })
        .await
        .unwrap();
    let view = store.view(Query::default()).await.unwrap();
    assert!(view.alerts.minimum.is_empty());
    assert_eq!(view.settings.unwrap().opening_cents, original.opening_cents);
    store.restore(backup.path.into()).await.unwrap();
    let view = store.view(Query::default()).await.unwrap();
    assert_eq!(view.alerts.minimum, alerts.minimum);
    assert_eq!(view.alerts.closing_time, alerts.closing_time);
}

#[tokio::test]
async fn review_counts_each_entry_once_and_limits_results_to_query() {
    let (_dir, mut store) = setup().await;
    for day in ["2026-11-06", "2026-11-06", "2026-11-07"] {
        save(&mut store, entry(day, Kind::Expense, "100")).await;
    }
    let items = store.review_items(Query::default()).await.unwrap();
    assert_eq!(items.len(), 3);
    assert_eq!(
        items
            .iter()
            .filter(|x| x.reasons.contains(&"Posible duplicado"))
            .count(),
        2
    );
    let items = store
        .review_items(Query {
            from: "2026-11-07".into(),
            ..Query::default()
        })
        .await
        .unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].reasons, vec!["Sin categoría"]);
}

#[tokio::test]
async fn trash_restore_is_idempotent_and_does_not_restore_accounting_entries() {
    let (_dir, mut store) = setup().await;
    let id = Uuid::new_v4();
    store
        .mutate(Action::SaveQuery {
            operation: Uuid::new_v4(),
            item: SavedQuery {
                id,
                query: Query::default(),
                name: "Abril".into(),
                pinned: true,
                period: QueryPeriod::CurrentMonth,
                revision: 0,
            },
        })
        .await
        .unwrap();
    store
        .mutate(Action::DeleteQuery {
            operation: Uuid::new_v4(),
            id,
            revision: 1,
        })
        .await
        .unwrap();
    let list = serde_json::to_value(store.recycle_list().await.unwrap()).unwrap();
    let token = Uuid::parse_str(list["items"][0]["token"].as_str().unwrap()).unwrap();
    let action = Action::RecoverItem {
        operation: Uuid::new_v4(),
        token,
    };
    let first = store.mutate(action.clone()).await.unwrap();
    assert_eq!(store.mutate(action).await.unwrap(), first);
    assert!(store
        .mutate(Action::RecoverItem {
            operation: Uuid::new_v4(),
            token
        })
        .await
        .is_err());
    assert_eq!(store.saved_queries().await.unwrap().len(), 1);
    assert!(store.entries().await.unwrap().is_empty());
}

#[tokio::test]
async fn reset_and_undo_preserve_preferences_and_reject_stale_receipts() {
    let (_dir, mut store) = setup().await;
    let mut settings = store
        .view(Query::default())
        .await
        .unwrap()
        .settings
        .unwrap();
    settings.check_updates = false;
    store
        .mutate(Action::SaveSettings { settings })
        .await
        .unwrap();
    store
        .mutate(Action::SaveReportPreferences {
            preferences: ReportPreferencesPatch {
                paper: Some("A3".into()),
                ..Default::default()
            },
        })
        .await
        .unwrap();
    let alerts = BookAlerts {
        revision: 0,
        minimum: "3400".into(),
        closing_time: "18:35".into(),
    };
    store
        .mutate(Action::SaveAlerts {
            alerts: alerts.clone(),
            reset: false,
        })
        .await
        .unwrap();
    let reset = Uuid::new_v4();
    let action = Action::ResetPreferences {
        operation: reset,
        revision: 1,
    };
    let receipt = store.mutate(action.clone()).await.unwrap();
    assert_eq!(store.mutate(action).await.unwrap(), receipt);
    assert!(store.report_preferences().await.unwrap().is_none());
    let undo = Action::UndoPreferences {
        operation: Uuid::new_v4(),
        reset,
        revision: 1,
    };
    let result = store.mutate(undo.clone()).await.unwrap();
    assert_eq!(store.mutate(undo).await.unwrap(), result);
    let restored = store.view(Query::default()).await.unwrap();
    assert_eq!(restored.alerts.minimum, alerts.minimum);
    assert_eq!(restored.alerts.closing_time, alerts.closing_time);
    assert!(!restored.settings.unwrap().check_updates);
    assert_eq!(
        store.report_preferences().await.unwrap().unwrap().paper,
        "A3"
    );
    let later = Uuid::new_v4();
    store
        .mutate(Action::ResetPreferences {
            operation: later,
            revision: 3,
        })
        .await
        .unwrap();
    store
        .mutate(Action::SaveAlerts {
            alerts: BookAlerts {
                revision: 4,
                minimum: "900".into(),
                ..alerts
            },
            reset: false,
        })
        .await
        .unwrap();
    assert!(store
        .mutate(Action::UndoPreferences {
            operation: Uuid::new_v4(),
            reset: later,
            revision: 3
        })
        .await
        .unwrap_err()
        .starts_with("NEXORA_CONFLICT"));
    assert_eq!(
        store.view(Query::default()).await.unwrap().alerts.minimum,
        "900"
    );
}

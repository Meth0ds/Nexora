use super::*;

async fn close(store: &mut Store, day: &str) {
    let action = close_fixture_day(store, day).await;
    store.mutate(action).await.unwrap();
}
fn correction(id: &str) -> Correction {
    Correction {
        id: id.into(),
        version: 1,
        corrected_cents: "8000".into(),
        reason: "Ticket verificado".into(),
        box_id: None,
        compensation_date: Some("2026-12-01".into()),
    }
}
async fn reviewed(store: &mut Store, draft: Correction) -> Action {
    Action::CorrectMovement {
        credentials: Default::default(),
        operation: Uuid::new_v4(),
        preview: store.preview_correction(&draft).await.unwrap(),
        draft,
    }
}

#[tokio::test]
async fn correction_attributes_to_original_month_preserves_cash_and_restores_links() {
    let (dir, mut store) = setup().await;
    let mut e = entry("2026-11-06", Kind::Expense, "10000");
    e.category = "Compras".into();
    let id = save(&mut store, e).await;
    close(&mut store, "2026-11-06").await;
    close(&mut store, "2026-12-02").await;
    let draft = correction(&id);
    let impact = store.preview_correction(&draft).await.unwrap();
    assert_eq!(impact.affected_days, vec!["2026-12-02"]);
    assert_eq!(impact.closing_after, "37000");
    let action = reviewed(&mut store, draft.clone()).await;
    let link = store.mutate(action.clone()).await.unwrap();
    assert_eq!(store.mutate(action).await.unwrap(), link);
    assert!(store.preview_correction(&draft).await.is_err());
    let saved = store.backup(dir.path().join("copia"), false).await.unwrap();
    store.restore(saved.path.into()).await.unwrap();
    assert_eq!(store.correction_links(&link).await.unwrap().len(), 1);
    let real = store.view(Query::default()).await.unwrap();
    assert_eq!(real.totals.closing_cents, "37000");
    assert_eq!(real.closed_days["2026-11-06"], "closed");
    assert_eq!(real.closed_days["2026-12-02"], "review");
    assert_eq!(real.totals.outgoing_cents, "10000");
    assert_eq!(real.totals.adjustment_cents, "2000");
    let q = Query {
        corrected: true,
        ..Default::default()
    };
    let corrected = store.report(q.clone(), None, "detailed").await.unwrap();
    assert_eq!(corrected.entries.len(), 1);
    assert_eq!(
        corrected.entries[0].correction_date.as_deref(),
        Some("2026-12-01")
    );
    assert_eq!(corrected.entries[0].balance_cents, "35000");
    assert_eq!(corrected.totals.closing_cents, "37000");
    assert_eq!(corrected.totals.outgoing_cents, "8000");
    assert_eq!(corrected.totals.adjustment_cents, "0");
    let selected = store
        .report(q.clone(), Some(vec![id.clone(), link.clone()]), "detailed")
        .await
        .unwrap();
    assert_eq!(selected.entries.len(), 1);
    assert_eq!(selected.entries[0].entry.cents, "8000");
    let nov = store
        .report(
            Query {
                to: "2026-11-30".into(),
                max_cents: "8500".into(),
                ..q.clone()
            },
            None,
            "outgoing",
        )
        .await
        .unwrap();
    let budget = store.monthly_budget("2026-11").await.unwrap();
    assert_eq!(budget.original_spent["Compras"], real.totals.outgoing_cents);
    assert_eq!(budget.spent["Compras"], nov.totals.outgoing_cents);
    let next = store.monthly_budget("2026-12").await.unwrap();
    assert!(next.original_spent.is_empty() && next.spent.is_empty());
    assert_eq!(nov.totals.outgoing_cents, "8000");
    assert_eq!(nov.totals.closing_cents, "35000");
    let dec = store
        .report(
            Query {
                from: "2026-12-01".into(),
                ..q.clone()
            },
            None,
            "detailed",
        )
        .await
        .unwrap();
    assert!(dec.entries.is_empty());
    assert_eq!(dec.totals.closing_cents, "37000");
    let comparison = serde_json::to_value(
        store
            .compare_periods(
                q,
                ("2026-11-01".into(), "2026-11-30".into()),
                ("2026-12-01".into(), "2026-12-31".into()),
            )
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(comparison[0]["categories"]["Compras"], "-8000");
    assert_eq!(comparison[0]["totals"]["closing_cents"], "35000");
    assert_eq!(comparison[1]["totals"]["closing_cents"], "37000");
    assert_eq!(comparison[1]["totals"]["query_adjustment_cents"], "0");
    store
        .mutate(Action::ReopenDay {
            credentials: Default::default(),
            operation: Uuid::new_v4(),
            date: "2026-11-06".into(),
            revision: 1,
            reason: "Corregir".into(),
        })
        .await
        .unwrap();
    assert!(store
        .mutate(Action::VoidEntry {
            id: id.clone(),
            version: 1,
            voided: true
        })
        .await
        .unwrap_err()
        .contains("compensación activa"));
    let mut old = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == id)
        .unwrap();
    old.cents = "7000".into();
    let edit = Action::SaveEntry {
        entry: old,
        before_id: None,
        after_id: None,
    };
    assert!(store
        .mutate(edit.clone())
        .await
        .unwrap_err()
        .contains("compensación activa"));
    store
        .mutate(Action::VoidEntry {
            id: link.clone(),
            version: 1,
            voided: true,
        })
        .await
        .unwrap();
    store.mutate(edit).await.unwrap();
    assert!(store
        .mutate(Action::VoidEntry {
            id: link,
            version: 2,
            voided: false
        })
        .await
        .is_err());
    let view = store
        .report(
            Query {
                corrected: true,
                ..Default::default()
            },
            None,
            "detailed",
        )
        .await
        .unwrap();
    assert_eq!(view.totals.outgoing_cents, "7000");
}

#[tokio::test]
async fn correction_reopening_is_atomic_and_refuses_stale_preview() {
    let (_dir, mut store) = setup().await;
    let id = save(&mut store, entry("2026-11-06", Kind::Expense, "10000")).await;
    close(&mut store, "2026-11-06").await;
    let draft = Correction {
        compensation_date: None,
        ..correction(&id)
    };
    let stale = reviewed(&mut store, draft.clone()).await;
    close(&mut store, "2026-11-07").await;
    assert!(store
        .mutate(stale)
        .await
        .unwrap_err()
        .starts_with("NEXORA_CONFLICT"));
    let a = reviewed(&mut store, draft).await;
    store.mutate(a).await.unwrap();
    let book = store.view(Query::default()).await.unwrap();
    assert_eq!(book.entries.len(), 1);
    assert_eq!(book.totals.outgoing_cents, "8000");
    assert!(!book.closed_days.contains_key("2026-11-06"));
    assert_eq!(book.closed_days["2026-11-07"], "review");
}

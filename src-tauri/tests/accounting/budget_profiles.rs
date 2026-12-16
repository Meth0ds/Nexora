use super::*;

fn budget(month: &str, revision: i64, categories: &[(&str, &str)]) -> Action {
    Action::SaveMonthlyBudget {
        month: month.into(),
        revision,
        operation: Uuid::new_v4(),
        items: categories
            .iter()
            .map(|(category, cents)| BudgetLimit {
                category: category.to_string(),
                cents: cents.to_string(),
            })
            .collect(),
    }
}

fn profiles(revision: i64, names: &[&str]) -> Action {
    Action::SaveNamedReports {
        operation: Uuid::new_v4(),
        revision,
        items: names
            .iter()
            .map(|name| ReportPreset {
                name: name.to_string(),
                options: ReportPreferences::default(),
                corrected: true,
                hide_balance: true,
                hide_provenance: false,
            })
            .collect(),
    }
}

#[tokio::test]
async fn collections_survive_restore_and_retries() {
    let (dir, mut store) = setup().await;
    for (date, kind, value) in [
        ("2026-11-05", Kind::Expense, "10000"),
        ("2026-11-06", Kind::OtherIncome, "400"),
        ("2026-12-01", Kind::Expense, "2300"),
    ] {
        let mut item = entry(date, kind, value);
        item.category = "Luz".into();
        save(&mut store, item).await;
    }
    for action in [
        budget("2026-11", 0, &[("Luz", "12000")]),
        profiles(0, &["Asesoría", "Semanal"]),
    ] {
        assert_eq!(store.mutate(action.clone()).await.unwrap(), "1");
        assert_eq!(store.mutate(action).await.unwrap(), "1");
    }
    let copy = store.backup(dir.path().join("copia"), false).await.unwrap();
    store.mutate(budget("2026-11", 1, &[])).await.unwrap();
    store.mutate(profiles(1, &[])).await.unwrap();
    store.restore(copy.path.into()).await.unwrap();
    let saved = store.named_reports().await.unwrap();
    assert_eq!(saved.items.len(), 2);
    assert_eq!(saved.items[0].name, "Asesoría");
    assert!(saved.items[0].corrected && saved.items[0].hide_balance);
    let november = store.monthly_budget("2026-11").await.unwrap();
    assert_eq!(november.revision, 1);
    assert_eq!(november.items[0].cents, "12000");
    assert_eq!(november.spent["Luz"], "10000");
    let december = store.monthly_budget("2026-12").await.unwrap();
    assert_eq!(december.spent["Luz"], "2300");
    assert!(december.items.is_empty());
    assert!(store
        .mutate(profiles(0, &[]))
        .await
        .unwrap_err()
        .starts_with("NEXORA_CONFLICT:"));
    assert!(store
        .mutate(budget("2026-11", 0, &[]))
        .await
        .unwrap_err()
        .starts_with("NEXORA_CONFLICT:"));
}

#[tokio::test]
async fn invalid_settings_do_not_change_limits_or_profiles() {
    let (_dir, mut store) = setup().await;
    for action in [
        budget("2026-13", 0, &[]),
        budget("2026-11", 0, &[("Luz", "100"), ("Luz", "150")]),
        budget("2026-11", 0, &[("Luz", "-10")]),
        profiles(0, &["Mes", "MES"]),
        profiles(0, &["    "]),
    ] {
        assert!(store.mutate(action).await.is_err());
    }
    assert!(store.named_reports().await.unwrap().items.is_empty());
    assert_eq!(store.monthly_budget("2026-11").await.unwrap().revision, 0);
}

#[tokio::test]
async fn saving_profiles_and_budgets_preserves_the_active_report_selection() {
    let (_directory, mut store) = setup().await;
    let id = save(&mut store, entry("2026-11-06", Kind::OtherIncome, "1000")).await;
    let view = store.open_ledger(Query::default()).await.unwrap().view;
    let selection = store
        .update_ledger_selection(view, SelectionChange::Toggle { id: id.clone() }, vec![id])
        .await
        .unwrap();
    for action in [
        profiles(0, &["Asesoría"]),
        budget("2026-11", 0, &[("Luz", "2000")]),
    ] {
        store.mutate(action).await.unwrap();
        let report = store
            .prepare_selection_report_pages(
                Query::default(),
                ReportKind::Custom,
                false,
                selection.version,
                || Ok(()),
            )
            .await
            .unwrap();
        assert_eq!(report.count, 1);
        store.release_report_pages(report.id);
    }
    save(&mut store, entry("2026-11-07", Kind::Expense, "100")).await;
    assert!(store.ledger_page(view, LedgerTarget::First).await.is_err());
}

use super::*;

#[tokio::test]
async fn voided_movements_preserve_versions_closures_and_literal_search_across_periods() {
    let (_directory, mut store) = setup().await;
    let date = "2026-11-06";
    let mut draft = entry(date, Kind::OtherIncome, "1011");
    draft.concept = "Impresión 50%".into();
    let first = save(&mut store, draft).await;
    let second = save(&mut store, entry("2026-12-17", Kind::Expense, "200")).await;
    let active = save(&mut store, entry(date, Kind::OtherIncome, "1500")).await;
    for id in [&first, &second] {
        store
            .mutate(Action::VoidEntry {
                id: id.clone(),
                version: 1,
                voided: true,
            })
            .await
            .unwrap();
    }
    store
        .mutate(Action::MoveEntry {
            id: active,
            version: 1,
            before_id: Some(first.clone()),
            after_id: None,
        })
        .await
        .unwrap();
    let close = close_fixture_day(&mut store, date).await;
    store.mutate(close).await.unwrap();
    let page = store.voided_movements("", 0, 1).await.unwrap();
    assert_eq!((page.total, page.entries.len()), (2, 1));
    assert_eq!(page.entries[0].id, second);
    let next = store.voided_movements("", 1, 1).await.unwrap();
    assert_ne!(page.entries[0].id, next.entries[0].id);
    for text in ["IMPRESION", "%", "06/11/2026", "2026-11"] {
        let result = store.voided_movements(text, 0, 20).await.unwrap();
        assert_eq!(result.total, 1);
        let item = &result.entries[0];
        assert_eq!(item.id, first);
        assert!(item.closed && item.voided);
        assert_eq!(item.cents, "1011");
        assert_eq!(item.version, 2);
    }
    assert!(store
        .mutate(Action::VoidEntry {
            id: first,
            version: 2,
            voided: false
        })
        .await
        .is_err());
    assert!(store
        .mutate(Action::VoidEntry {
            id: second.clone(),
            version: 1,
            voided: false
        })
        .await
        .is_err());
    store
        .mutate(Action::VoidEntry {
            id: second,
            version: 2,
            voided: false,
        })
        .await
        .unwrap();
    let page = store.voided_movements("", 1, 1).await.unwrap();
    assert_eq!((page.total, page.offset), (1, 0));
    assert!(store.voided_movements("", 0, 51).await.is_err());
}

use super::*;

#[tokio::test]
async fn paginated_ledger_keeps_filtered_rows_and_real_balances_in_order() {
    let (_directory, mut store) = setup().await;
    sqlx::query(
        "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1401)
         INSERT INTO journal_entries(id,date,position,kind,concept,cents,category,notes,voided,created_at,updated_at)
         SELECT printf('p-%05d',i),date('2026-11-06','+'||(i%4)||' days'),i/5,
                CASE WHEN i%3=0 THEN 'expense' ELSE 'other_income' END, 'Movimiento', i,
                CASE WHEN i%9=0 THEN '' ELSE 'Operaciones' END,
                CASE WHEN i%7=0 THEN 'Peña en las notas' ELSE 'Peña' END, i%13=0,'',''
         FROM n",
    )
    .execute(&mut store.conn)
    .await
    .unwrap();
    let query = Query {
        from: "2026-11-07".into(),
        to: "2026-11-11".into(),
        text: "peña".into(),
        kind: "income".into(),
        show_empty: true,
        ..Default::default()
    };
    let mut full = store.view(query.clone()).await.unwrap();
    assert!(full.entries.len() > 400);
    let mut paged = store.open_ledger(query.clone()).await.unwrap();
    assert_eq!(paged.movement_count, full.entries.len());
    assert_eq!(paged.page.entries.len(), 200);
    assert!(paged.summary.entries.is_empty());
    assert_eq!(
        serde_json::to_value(&paged.summary.totals).unwrap(),
        serde_json::to_value(&full.totals).unwrap()
    );
    assert_eq!(
        serde_json::to_value(&paged.summary.days).unwrap(),
        serde_json::to_value(&full.days).unwrap()
    );
    assert_eq!(
        serde_json::to_value(&paged.summary.months).unwrap(),
        serde_json::to_value(&full.months).unwrap()
    );
    let first = paged.page.cursor.clone();
    let mut rows = Vec::new();
    loop {
        rows.append(&mut paged.page.entries);
        if !paged.page.has_next {
            break;
        }
        paged.page = store
            .ledger_page(
                paged.view,
                LedgerTarget::Next {
                    cursor: paged.page.cursor,
                },
            )
            .await
            .unwrap();
    }
    assert!(rows.iter().all(|row| row.entry.notes.is_empty()));
    assert_eq!(
        store.ledger_entry(&rows[201].entry.id).await.unwrap().notes,
        full.entries[201].entry.notes
    );
    full.discard_notes();
    assert_eq!(
        serde_json::to_value(&rows).unwrap(),
        serde_json::to_value(&full.entries).unwrap()
    );
    let selected = rows[305].entry.id.clone();
    let page = store
        .ledger_page(
            paged.view,
            LedgerTarget::Movement {
                id: selected.clone(),
            },
        )
        .await
        .unwrap();
    assert_eq!(page.focus_id, Some(selected));
    assert_eq!(page.start, 200);
    let page = store
        .ledger_page(
            paged.view,
            LedgerTarget::Date {
                date: "2026-11-09".into(),
            },
        )
        .await
        .unwrap();
    assert_eq!(
        page.focus_id,
        rows.iter()
            .find(|row| row.entry.date == "2026-11-09")
            .map(|row| row.entry.id.clone())
    );
    let last = store
        .ledger_page(paged.view, LedgerTarget::Last)
        .await
        .unwrap();
    assert_eq!(
        last.entries.last().unwrap().entry.id,
        rows.last().unwrap().entry.id
    );
    let selection = store
        .update_ledger_selection(
            paged.view,
            SelectionChange::Day {
                date: "2026-11-09".into(),
            },
            Vec::new(),
        )
        .await
        .unwrap();
    let expected_day = rows
        .iter()
        .filter(|row| row.entry.date == "2026-11-09")
        .count();
    assert_eq!(selection.total, expected_day);
    assert_eq!(selection.by_day["2026-11-09"], expected_day);
    let current = store
        .update_ledger_selection(
            paged.view,
            SelectionChange::Inspect,
            vec![rows[305].entry.id.clone()],
        )
        .await
        .unwrap();
    assert_eq!(current.version, selection.version);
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
    assert_eq!(report.count, expected_day);
    assert!(report.summary.entries.is_empty());

    let excluded: String = sqlx::query_scalar(
        "SELECT id FROM journal_entries WHERE kind='expense' AND date='2026-11-07' LIMIT 1",
    )
    .fetch_one(&mut store.conn)
    .await
    .unwrap();
    let outside = store
        .ledger_page(paged.view, LedgerTarget::Movement { id: excluded })
        .await;
    assert!(outside.err().unwrap().contains("LEDGER_OUTSIDE_QUERY"));
    assert!(store
        .ledger_page(paged.view, LedgerTarget::Last)
        .await
        .is_ok());

    let next = store.open_ledger(query).await.unwrap();
    assert!(store
        .ledger_page(next.view, LedgerTarget::Next { cursor: first })
        .await
        .err()
        .unwrap()
        .contains("LEDGER_STALE"));
    sqlx::query("UPDATE journal_entries SET cents=cents+1 WHERE id='p-00001'")
        .execute(&mut store.conn)
        .await
        .unwrap();
    assert!(store
        .ledger_page(next.view, LedgerTarget::Last)
        .await
        .err()
        .unwrap()
        .contains("LEDGER_STALE"));
    let stale = store
        .prepare_selection_report_pages(
            Query::default(),
            ReportKind::Custom,
            false,
            selection.version,
            || Ok(()),
        )
        .await;
    assert!(stale.err().unwrap().contains("La selección ha cambiado"));
    let view = store.open_ledger(Query::default()).await.unwrap().view;
    let current = store
        .update_ledger_selection(view, SelectionChange::Inspect, Vec::new())
        .await
        .unwrap();
    assert_eq!(current.total, expected_day);
    assert_ne!(current.version, selection.version);
}

#[tokio::test]
async fn paged_calendar_keeps_empty_days_before_between_and_after_movements() {
    let (_directory, mut store) = setup().await;
    for day in ["2026-11-06", "2027-06-07"] {
        store
            .mutate(Action::SaveEntry {
                entry: entry(day, Kind::Expense, "100"),
                before_id: None,
                after_id: None,
            })
            .await
            .unwrap();
    }
    let query = Query {
        from: "2026-11-01".into(),
        to: "2027-07-07".into(),
        show_empty: true,
        ..Default::default()
    };
    let mut book = store.open_ledger(query).await.unwrap();
    let first = store
        .ledger_page(book.view, LedgerTarget::First)
        .await
        .unwrap();
    let last = store
        .ledger_page(book.view, LedgerTarget::Last)
        .await
        .unwrap();
    assert_eq!(first.entries[0].entry.date, "2026-11-06");
    assert_eq!(last.entries[0].entry.date, "2027-06-07");
    assert!(last.has_next);
    let middle = store
        .ledger_page(
            book.view,
            LedgerTarget::Date {
                date: "2027-04-04".into(),
            },
        )
        .await
        .unwrap();
    assert!(middle.entries.is_empty());
    assert!(middle.from.as_deref().unwrap() <= "2027-04-04");
    assert!(middle.to.as_deref().unwrap() >= "2027-04-04");
    let mut seen = Vec::new();
    loop {
        let from = book.page.from.as_deref().unwrap();
        let to = book.page.to.as_deref().unwrap();
        let mut dates = book
            .summary
            .days
            .iter()
            .rev()
            .filter(|day| (from..=to).contains(&day.date.as_str()))
            .map(|day| day.date.clone())
            .collect::<Vec<_>>();
        assert!(dates.len() <= 93);
        seen.append(&mut dates);
        if !book.page.has_next {
            break;
        }
        book.page = store
            .ledger_page(
                book.view,
                LedgerTarget::Next {
                    cursor: book.page.cursor,
                },
            )
            .await
            .unwrap();
    }
    assert_eq!(
        seen,
        book.summary
            .days
            .iter()
            .rev()
            .map(|day| day.date.clone())
            .collect::<Vec<_>>()
    );
}

#[tokio::test]
async fn report_chunks_match_the_regular_report_and_do_not_change_after_a_write() {
    let (_directory, mut store) = setup().await;
    sqlx::query(
        "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1017)
         INSERT INTO journal_entries(id,date,position,kind,concept,cents,notes,created_at,updated_at)
         SELECT printf('r-%05d',i),date('2026-11-06','+'||(i%4)||' days'),i/5,
                CASE WHEN i%3=0 THEN 'expense' ELSE 'other_income' END, 'Movimiento', i,
                'Detalle de prueba','','' FROM n",
    ).execute(&mut store.conn).await.unwrap();
    let query = Query {
        from: "2026-11-06".into(),
        to: "2026-11-11".into(),
        show_empty: true,
        ..Default::default()
    };
    let full = store.report(query.clone(), None, "detailed").await.unwrap();
    let snapshot = store
        .prepare_report_pages(query, ReportKind::Detailed, true, || Ok(()))
        .await
        .unwrap();
    assert_eq!(snapshot.count, 1017);
    assert_eq!(snapshot.chunks, 3);
    assert!(snapshot.summary.entries.is_empty());
    assert_eq!(
        serde_json::to_value(&snapshot.summary.totals).unwrap(),
        serde_json::to_value(&full.totals).unwrap()
    );
    assert_eq!(
        serde_json::to_value(&snapshot.summary.days).unwrap(),
        serde_json::to_value(&full.days).unwrap()
    );
    sqlx::query("UPDATE journal_entries SET cents=cents+1 WHERE id='r-00001'")
        .execute(&mut store.conn)
        .await
        .unwrap();
    let rows = (0..snapshot.chunks)
        .flat_map(|chunk| store.report_page(snapshot.id, chunk).unwrap())
        .collect::<Vec<_>>();
    assert_eq!(
        serde_json::to_value(rows).unwrap(),
        serde_json::to_value(full.entries).unwrap()
    );
    store.release_report_pages(snapshot.id);
    assert!(store.report_page(snapshot.id, 0).is_err());

    let active = Query {
        include_voided: true,
        ..Default::default()
    };
    let view = store.open_ledger(active.clone()).await.unwrap().view;
    let mut selection = None;
    for day in ["2026-11-06", "2026-11-07", "2026-11-08", "2026-11-09"] {
        selection = Some(
            store
                .update_ledger_selection(
                    view,
                    SelectionChange::Day { date: day.into() },
                    Vec::new(),
                )
                .await
                .unwrap(),
        );
    }
    let selection = selection.unwrap();
    assert_eq!(selection.total, 1017);
    let selected = store
        .prepare_selection_report_pages(
            active.clone(),
            ReportKind::Outgoing,
            false,
            selection.version,
            || Ok(()),
        )
        .await
        .unwrap();
    let ids = (1..=1017).map(|id| format!("r-{id:05}")).collect();
    let mut reference = store.report(active, Some(ids), "outgoing").await.unwrap();
    reference.discard_notes();
    let rows = (0..selected.chunks)
        .flat_map(|chunk| store.report_page(selected.id, chunk).unwrap())
        .collect::<Vec<_>>();
    assert_eq!(
        serde_json::to_value(rows).unwrap(),
        serde_json::to_value(reference.entries).unwrap()
    );
    assert_eq!(
        serde_json::to_value(selected.summary.totals).unwrap(),
        serde_json::to_value(reference.totals).unwrap()
    );
    assert_eq!(
        serde_json::to_value(selected.summary.days).unwrap(),
        serde_json::to_value(reference.days).unwrap()
    );
}

#[tokio::test]
async fn pending_pages_share_filters_and_reject_a_cursor_after_a_write() {
    let (_directory, mut store) = setup().await;
    sqlx::query(
        "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<180)
         INSERT INTO journal_entries(id,date,position,kind,concept,cents,category,notes,voided,created_at,updated_at)
         SELECT printf('pending-%03d',i),date('2026-11-06','+'||(i%4)||' days'),i/5,
                CASE WHEN i%11=0 THEN 'expense' ELSE 'collection' END,
                'Recaudación',i,'Ventas',CASE WHEN i%5=0 THEN 'Otra nota' ELSE 'Peña' END,
                i%7=0,'',''
         FROM n",
    )
    .execute(&mut store.conn)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO entry_box_members(entry_id,box_id)
         SELECT id, '1' FROM journal_entries WHERE kind='collection'
         UNION ALL SELECT id, '2' FROM journal_entries WHERE kind='collection'",
    )
    .execute(&mut store.conn)
    .await
    .unwrap();
    let query = Query {
        from: "2026-11-06".into(),
        to: "2026-11-09".into(),
        text: "peña".into(),
        boxes: vec!["1".into()],
        include_voided: true,
        ..Default::default()
    };
    let expected = store
        .view(query.clone())
        .await
        .unwrap()
        .entries
        .into_iter()
        .filter(|row| row.pending && !row.entry.voided)
        .map(|row| row.entry.id)
        .collect::<Vec<_>>();
    assert!(expected.len() > 100);
    let view = store.open_ledger(query).await.unwrap().view;
    let mut after = None;
    let mut actual = Vec::new();
    loop {
        let page = store.pending_allocations(view, after).await.unwrap();
        assert!(page.entries.len() <= 50);
        assert!(page.entries.iter().all(|entry| entry.notes.is_empty()));
        actual.extend(page.entries.into_iter().map(|entry| entry.id));
        after = page.next;
        if after.is_none() {
            break;
        }
    }
    assert_eq!(actual, expected);
    sqlx::query("UPDATE journal_entries SET notes='Actualizado' WHERE id=?")
        .bind(&expected[0])
        .execute(&mut store.conn)
        .await
        .unwrap();
    let error = store
        .pending_allocations(view, Some(expected[0].clone()))
        .await
        .err()
        .unwrap();
    assert!(error.contains("LEDGER_STALE"));
}

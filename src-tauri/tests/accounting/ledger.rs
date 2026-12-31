use super::*;

#[tokio::test]
async fn allocation_and_history_recovery_keep_both_snapshots_and_box_names() {
    let (_directory, mut store) = setup().await;
    let day = "2026-11-06";
    let id = save(&mut store, collection(day, "30000", false)).await;
    let original = store.ledger_entry(&id).await.unwrap();
    let mut allocations = collection(day, "30000", true).allocations;
    allocations.reverse();
    store
        .mutate(Action::CompleteAllocation {
            id: id.clone(),
            version: original.version,
            allocations,
        })
        .await
        .unwrap();
    let allocated = store.ledger_entry(&id).await.unwrap();
    let edits = store.history(Some(id.clone())).await.unwrap();
    assert_eq!(edits.len(), 2);
    let edit = &edits[0];
    assert_eq!(edit.action, "edición");
    let before = serde_json::to_string(&original).unwrap();
    let after = serde_json::to_string(&allocated).unwrap();
    assert_eq!(edit.before_json.as_ref(), Some(&before));
    assert_eq!(edit.after_json.as_ref(), Some(&after));
    assert_eq!(allocated.allocations[0].box_id, "1");
    let selection = HistoryRecoverySelection {
        entry_id: id.clone(),
        event_id: edit.id,
        side: HistorySide::Before,
        fields: vec![HistoryField::Cash],
    };
    let review = store
        .preview_history_recovery(selection.clone())
        .await
        .unwrap();
    store
        .mutate(Action::RecoverHistory {
            request: HistoryRecoveryRequest {
                selection,
                preview: review.preview,
            },
        })
        .await
        .unwrap();
    let restored = store.ledger_entry(&id).await.unwrap();
    assert!(!restored.allocated);
    assert!(restored.allocations.is_empty());
    assert_eq!(restored.version, allocated.version + 1);
    assert_eq!(restored.cents, original.cents);
    let history = store.history(Some(id)).await.unwrap();
    assert_eq!(history.len(), 3);
    assert_eq!(history[0].before_json.as_ref(), Some(&after));
    assert_eq!(
        history[0].after_json,
        Some(serde_json::to_string(&restored).unwrap())
    );
    assert_eq!(
        history[0].context.as_ref().unwrap().restored_from,
        Some(edit.id)
    );
    for event in history {
        let boxes = event.context.unwrap().boxes.unwrap();
        assert_eq!(boxes["1"], "Caja 1");
        assert_eq!(boxes["2"], "Caja 2");
    }
}

#[tokio::test]
async fn invalid_destination_rolls_back_the_entry_and_its_audit() {
    let (_directory, mut store) = setup().await;
    let id = save(&mut store, collection("2026-11-03", "30000", true)).await;
    let next_day = save(&mut store, entry("2026-11-04", Kind::Expense, "200")).await;
    let original = store.ledger_entry(&id).await.unwrap();
    let audit_count = store.history(None).await.unwrap().len();
    let mut edited = original.clone();
    edited.concept = "Edición descartada".into();

    for candidate in [edited, entry("2026-11-03", Kind::Expense, "300")] {
        let error = store
            .mutate(Action::SaveEntry {
                entry: candidate,
                before_id: None,
                after_id: Some(next_day.clone()),
            })
            .await
            .unwrap_err();
        assert!(error.contains("no pertenece al día"));
        assert_eq!(store.entries().await.unwrap().len(), 2);
        assert_eq!(
            serde_json::to_value(store.ledger_entry(&id).await.unwrap()).unwrap(),
            serde_json::to_value(&original).unwrap()
        );
        assert_eq!(store.history(None).await.unwrap().len(), audit_count);
    }
}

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
    let mut descending = store
        .open_ordered_ledger(query.clone(), true)
        .await
        .unwrap();
    let mut expected = full.entries.iter().collect::<Vec<_>>();
    expected.sort_by(|a, b| b.entry.date.cmp(&a.entry.date));
    let mut displayed = Vec::new();
    loop {
        assert_eq!(descending.page.start, displayed.len());
        assert!(descending.page.entries.len() <= 200);
        displayed.append(&mut descending.page.entries);
        if !descending.page.has_next {
            break;
        }
        descending.page = store
            .ledger_page(
                descending.view,
                LedgerTarget::Next {
                    cursor: descending.page.cursor,
                },
            )
            .await
            .unwrap();
    }
    assert_eq!(
        serde_json::to_value(&displayed).unwrap(),
        serde_json::to_value(expected).unwrap()
    );
    for (target, row) in [
        (LedgerTarget::First, &rows[0]),
        (LedgerTarget::Last, rows.last().unwrap()),
    ] {
        let page = store.ledger_page(descending.view, target).await.unwrap();
        assert_eq!(page.focus_id.as_deref(), Some(row.entry.id.as_str()));
    }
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
    let descending = store
        .open_ordered_ledger(query.clone(), true)
        .await
        .unwrap();
    assert_eq!(descending.page.to.as_deref(), Some("2027-07-07"));
    assert!(descending.page.entries.is_empty());
    let latest = store
        .ledger_page(descending.view, LedgerTarget::Last)
        .await
        .unwrap();
    assert!(latest.contains_latest && latest.has_previous);
    assert_eq!(latest.entries[0].entry.date, "2027-06-07");
    let middle = store
        .ledger_page(
            descending.view,
            LedgerTarget::Date {
                date: "2027-04-04".into(),
            },
        )
        .await
        .unwrap();
    assert!(middle.entries.is_empty());
    assert!(middle.from.as_deref().unwrap() <= "2027-04-04");
    assert!(middle.to.as_deref().unwrap() >= "2027-04-04");
    let older = store
        .ledger_page(
            descending.view,
            LedgerTarget::Date {
                date: "2026-11-06".into(),
            },
        )
        .await
        .unwrap();
    assert!(older.contains_earliest);
    assert_eq!(older.entries[0].entry.date, "2026-11-06");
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

#[tokio::test]
async fn report_preferences_keep_ledger_and_selection_valid_until_an_accounting_change() {
    let (_directory, mut store) = setup().await;
    let id = save(&mut store, entry("2026-11-06", Kind::OtherIncome, "1000")).await;
    let view = store.open_ledger(Query::default()).await.unwrap().view;
    let selected = store
        .update_ledger_selection(view, SelectionChange::Toggle { id: id.clone() }, vec![id])
        .await
        .unwrap();
    for action in [
        Action::SaveNamedReports {
            operation: uuid::Uuid::new_v4(),
            revision: 0,
            items: vec![ReportPreset {
                name: "Mensual".into(),
                options: ReportPreferences::default(),
                corrected: false,
                hide_balance: false,
                hide_provenance: false,
            }],
        },
        Action::SaveMonthlyBudget {
            operation: uuid::Uuid::new_v4(),
            month: "2026-11".into(),
            revision: 0,
            items: vec![BudgetLimit {
                category: "Luz".into(),
                cents: "10000".into(),
            }],
        },
    ] {
        store.mutate(action).await.unwrap();
        let selection = store
            .review_ledger_selection(view, selected.version, 0)
            .await
            .unwrap();
        assert_eq!(selection.entries.len(), 1);
    }
    for paper in ["A3", "A3", "A4"] {
        store
            .mutate(Action::SaveReportPreferences {
                preferences: ReportPreferencesPatch {
                    paper: Some(paper.into()),
                    ..Default::default()
                },
            })
            .await
            .unwrap();
        assert_eq!(
            store.report_preferences().await.unwrap().unwrap().paper,
            paper
        );
        let page = store.ledger_page(view, LedgerTarget::First).await.unwrap();
        assert_eq!(page.entries.len(), 1);
        let review = store
            .review_ledger_selection(view, selected.version, 0)
            .await
            .unwrap();
        assert_eq!(review.entries.len(), 1);
        let report = store
            .prepare_selection_report_pages(
                Query::default(),
                ReportKind::Custom,
                false,
                selected.version,
                || Ok(()),
            )
            .await
            .unwrap();
        assert_eq!(report.count, 1);
        store.release_report_pages(report.id);
    }
    save(&mut store, entry("2026-11-07", Kind::Expense, "100")).await;
    assert!(store.ledger_page(view, LedgerTarget::First).await.is_err());
    assert!(store
        .review_ledger_selection(view, selected.version, 0)
        .await
        .is_err());
    assert!(store
        .prepare_selection_report_pages(
            Query::default(),
            ReportKind::Custom,
            false,
            selected.version,
            || Ok(()),
        )
        .await
        .is_err());
}

#[tokio::test]
async fn review_selection_matches_notes_and_dates_without_losing_outside_entries() {
    let (_directory, mut store) = setup().await;
    let mut matched = entry("2026-11-06", Kind::OtherIncome, "150");
    matched.notes = "Recibo azul".into();
    let mut earlier = matched.clone();
    earlier.date = "2026-11-05".into();
    let visible = save(&mut store, matched).await;
    let old = save(&mut store, earlier).await;
    let other = save(&mut store, entry("2026-11-06", Kind::Expense, "50")).await;
    let all = store.open_ledger(Query::default()).await.unwrap().view;
    for id in [&visible, &old, &other] {
        let selection = store
            .update_ledger_selection(all, SelectionChange::Toggle { id: id.clone() }, vec![])
            .await
            .unwrap();
        assert!(selection.totals.is_some());
    }
    let query = Query {
        from: "2026-11-06".into(),
        text: "AZUL".into(),
        ..Default::default()
    };
    let view = store.open_ledger(query).await.unwrap().view;
    let selection = store
        .update_ledger_selection(view, SelectionChange::Inspect, vec![visible.clone()])
        .await
        .unwrap();
    assert_eq!(selection.marked.as_slice(), std::slice::from_ref(&visible));
    assert_eq!(selection.outside, 2);
    // Two dates, and two of the three movements hidden by the query.
    assert_eq!(
        serde_json::to_value(&selection.totals).unwrap(),
        serde_json::json!({ "income": "300", "outgoing": "50", "net": "250" })
    );
    let missing = store
        .update_ledger_selection(
            view,
            SelectionChange::Toggle {
                id: "missing".into(),
            },
            vec![],
        )
        .await;
    assert_eq!(
        missing.err().as_deref(),
        Some("El movimiento ya no está en el libro.")
    );
    // The failed toggle must not replace the version used by this review.
    let review = store
        .review_ledger_selection(view, selection.version, 0)
        .await
        .unwrap();
    assert_eq!(review.entries.len(), 3);
    assert_eq!(review.outside.len(), 2);
    assert!(review.outside.contains(&old) && review.outside.contains(&other));
    assert_eq!(
        review
            .entries
            .iter()
            .find(|row| row.entry.id == visible)
            .unwrap()
            .entry
            .notes,
        "Recibo azul"
    );
}

#[tokio::test]
async fn a_run_of_rows_is_selected_whole_or_not_at_all() {
    let (_directory, mut store) = setup().await;
    let mut ids = Vec::new();
    for cents in ["100", "200", "300", "400"] {
        ids.push(save(&mut store, entry("2026-11-06", Kind::OtherIncome, cents)).await);
    }
    let view = store.open_ledger(Query::default()).await.unwrap().view;
    let run = |ids: &[String], selected| SelectionChange::Run {
        ids: ids.to_vec(),
        selected,
    };

    // A row that was already marked stays marked.
    store
        .update_ledger_selection(view, SelectionChange::Toggle { id: ids[1].clone() }, vec![])
        .await
        .unwrap();
    let marked = store
        .update_ledger_selection(view, run(&ids[..3], true), ids.clone())
        .await
        .unwrap();
    assert_eq!(marked.marked, ids[..3]);

    let mut broken = ids.clone();
    broken.push("missing".into());
    assert_eq!(
        store
            .update_ledger_selection(view, run(&broken, true), ids.clone())
            .await
            .err()
            .as_deref(),
        Some("El movimiento ya no está en el libro.")
    );
    let kept = store
        .update_ledger_selection(view, SelectionChange::Inspect, ids.clone())
        .await
        .unwrap();
    assert_eq!(kept.marked, ids[..3]);
    assert_eq!(kept.version, marked.version);

    let cleared = store
        .update_ledger_selection(view, run(&ids[1..], false), ids.clone())
        .await
        .unwrap();
    assert_eq!(cleared.marked, ids[..1]);

    assert!(store
        .update_ledger_selection(view, run(&vec![ids[0].clone(); 201], true), vec![])
        .await
        .is_err());
}

use super::*;
fn scope(mode: &str, rev: Option<String>) -> Scope {
    Scope {
        from: "2026-11-02".into(),
        to: "2026-11-30".into(),
        revision: rev,
        cursor: None,
        mode: mode.into(),
    }
}
#[tokio::test]
async fn coherent_document_and_book_snapshot() {
    let (dir, mut store) = setup().await;
    save(&mut store, entry("2026-11-01", Kind::Expense, "250")).await;
    let entry_id = save(&mut store, entry("2026-11-03", Kind::Expense, "1075")).await;
    let s = store.operations(scope("summary", None)).await.unwrap();
    assert_eq!(s["opening"], "44750");
    assert_eq!(s["total"]["outgoing"], "1075");
    assert_eq!(s["missing"], 1);
    let rev = s["revision"].as_str().unwrap().to_string();
    let page = store
        .operations(scope("page", Some(rev.clone())))
        .await
        .unwrap();
    assert_eq!(page["rows"][0]["id"], entry_id);
    let path = dir.path().join("ticket.png");
    image::RgbImage::from_pixel(8, 8, image::Rgb([24, 126, 128]))
        .save(&path)
        .unwrap();
    let id = store
        .mutate(Action::AddAttachment {
            operation: Uuid::new_v4(),
            entry: entry_id,
            path: path.to_string_lossy().into(),
        })
        .await
        .unwrap();
    assert!(store.operations(scope("verify", Some(rev))).await.is_err());
    let s = store.operations(scope("summary", None)).await.unwrap();
    assert_eq!(s["missing"], 0);
    assert_eq!(s["files"], 1);
    let mut note = Action::RecordDocument {
        operation: Uuid::new_v4(),
        revision: s["revision"].as_str().unwrap().into(),
        id: id.parse().unwrap(),
        note: DocumentNote {
            issued: "2026-10-28".into(),
            class: "Factura".into(),
            reference: "ABC".into(),
            supplier: "Taller".into(),
            amount: "1075".into(),
            verified: true,
        },
    };
    store.mutate(note.clone()).await.unwrap();
    if let Action::RecordDocument { operation, .. } = &mut note {
        *operation = Uuid::new_v4()
    }
    assert!(store.mutate(note).await.is_err());
    let p = store.operations(scope("documents", None)).await.unwrap();
    assert_eq!(p["rows"][0]["files"][0]["note"]["supplier"], "Taller");
    let activity = store.operations(scope("activity", None)).await.unwrap();
    let events = activity["events"].as_array().unwrap();
    assert!(events.iter().any(|e| e[2] == "ficha documental"));
    assert!(events.iter().all(|e| e[0] == "2026-11-03"));
    assert_eq!(
        store.operations(scope("summary", None)).await.unwrap()["total"],
        s["total"]
    );
}
#[tokio::test]
async fn empty_period_and_invalid_dates() {
    let (_dir, mut store) = setup().await;
    assert_eq!(
        store.operations(scope("summary", None)).await.unwrap()["total"]["count"],
        0
    );
    let mut request = scope("page", None);
    request.to = "2026-11-01".into();
    assert!(store.operations(request).await.is_err())
}

#[tokio::test]
async fn stable_pagination_including_tied_positions() {
    let (_dir, mut store) = setup().await;
    sqlx::query(
        "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1011)
 INSERT INTO journal_entries(id,date,position,kind,concept,cents,created_at,updated_at)
 SELECT printf('p-%06d',i),'2026-11-06',i/7,'expense','Gasto', i,'','' FROM n",
    )
    .execute(&mut store.conn)
    .await
    .unwrap();
    let mut req = scope("page", None);
    let mut ids = std::collections::HashSet::new();
    loop {
        let page = store.operations(req).await.unwrap();
        for r in page["rows"].as_array().unwrap() {
            assert!(ids.insert(r["id"].clone()));
        }
        if page["cursor"].is_null() {
            break;
        }
        req = scope("page", Some(page["revision"].as_str().unwrap().into()));
        req.cursor = serde_json::from_value(page["cursor"].clone()).unwrap();
    }
    assert_eq!(ids.len(), 1011);
}
#[tokio::test]
#[ignore = "medición con libros grandes en un directorio temporal"]
async fn operational_volumes() {
    let (_dir, mut store) = setup().await;
    let mut previous = 0;
    for n in [10_000, 100_000, 500_000] {
        sqlx::query("WITH RECURSIVE n(i) AS (VALUES(?) UNION ALL SELECT i+1 FROM n WHERE i<?)
 INSERT INTO journal_entries(id,date,position,kind,concept,cents,created_at,updated_at)
 SELECT printf('p-%06d',i),date('2026-11-02','+'||(i%28)||' days'),i,'expense','Gasto',100,'','' FROM n").bind(previous+1).bind(n).execute(&mut store.conn).await.unwrap();
        previous = n;
        let start = std::time::Instant::now();
        let s = store.operations(scope("summary", None)).await.unwrap();
        assert_eq!(s["total"]["count"], n);
        assert_eq!(s["total"]["outgoing"], (100 * n).to_string());
        let elapsed = start.elapsed();
        let page = store
            .operations(scope("page", Some(s["revision"].as_str().unwrap().into())))
            .await
            .unwrap();
        assert_eq!(page["rows"].as_array().unwrap().len(), 500);
        println!(
            "n={n} summary={elapsed:?} page={:?} bytes={}",
            start.elapsed() - elapsed,
            page.to_string().len()
        );
    }
}

#[tokio::test]
async fn page_cursor_survives_webview_round_trip_and_last_supported_day() {
    let (_dir, mut store) = setup().await;
    sqlx::query(
        "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<502)
 INSERT INTO journal_entries(id,date,position,kind,concept,cents,created_at,updated_at)
 SELECT printf('p-%06d',i),'9999-12-31',
 CASE WHEN i=502 THEN 9223372036854775807 ELSE 9007199254740993 END,
 'expense','Gasto',i,'','' FROM n",
    )
    .execute(&mut store.conn)
    .await
    .unwrap();
    let mut req = scope("page", None);
    req.to = "9999-12-31".into();
    let page = store.operations(req).await.unwrap();
    assert_eq!(page["rows"][0]["id"], "p-000502");
    assert_eq!(page["cursor"][1], "9007199254740993");
    let mut req = scope("page", Some(page["revision"].as_str().unwrap().into()));
    req.to = "9999-12-31".into();
    req.cursor = serde_json::from_value(page["cursor"].clone()).unwrap();
    let rest = store.operations(req).await.unwrap();
    assert_eq!(rest["rows"].as_array().unwrap().len(), 2);
    assert_eq!(rest["rows"][0]["id"], "p-000002");
    assert_eq!(rest["rows"][1]["id"], "p-000001");
    assert!(rest["cursor"].is_null());
}

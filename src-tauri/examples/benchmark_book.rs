//! Isolated, repeatable comparison of a full-history reference against scoped reads.
//! Never accesses installed application data. Output is machine-readable JSON.
use nexora_lib::{domain::*, store::*};
use serde_json::json;
use std::time::Instant;

#[tokio::main]
async fn main() {
    let standard_sizes = [1_000, 10_000, 50_000, 100_000];
    let stress_sizes = [500_000, 1_000_000];
    let selected = std::env::var("NEXORA_BENCH_BOOK_SIZE").ok().map(|value| {
        let size: i32 = value
            .parse()
            .expect("NEXORA_BENCH_BOOK_SIZE debe ser numérico");
        assert!(
            standard_sizes.contains(&size) || stress_sizes.contains(&size),
            "Tamaño admitido: 1000, 10000, 50000, 100000, 500000 o 1000000"
        );
        size
    });
    let sizes = selected.as_slice();
    for &size in if sizes.is_empty() {
        &standard_sizes
    } else {
        sizes
    } {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::open(temp.path().join("data")).await.unwrap();
        let settings = Settings {
            business: "Benchmark ficticio".into(),
            opening_date: "2022-01-01".into(),
            opening_cents: "45000".into(),
            backup_dir: temp.path().join("backups").to_string_lossy().into(),
            retention: 2,
            check_updates: false,
        };
        let boxes = default_boxes();
        store
            .mutate(Action::Initialize {
                settings: settings.clone(),
                boxes: boxes.clone(),
                confirm_zero: false,
            })
            .await
            .unwrap();
        sqlx::query("WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<?) INSERT INTO journal_entries(id,date,position,kind,concept,cents,category,notes,allocated,voided,version,created_at,updated_at) SELECT 'bench-'||n,date('2022-01-01','+'||((n-1)%1826)||' days'),n,CASE WHEN n%3=0 THEN 'expense' ELSE 'other_income' END,'Movimiento '||(n%200),100,'Prueba',printf('%0500d',n),0,0,1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z' FROM numbers")
            .bind(size).execute(&mut store.conn).await.unwrap();
        let query = Query {
            from: "2026-10-01".into(),
            to: "2026-10-31".into(),
            ..Default::default()
        };
        let all_time = Query {
            from: "2022-01-01".into(),
            to: "2026-12-31".into(),
            ..Default::default()
        };
        let started = Instant::now();
        let ledger = store.open_ledger(all_time.clone()).await.unwrap();
        let ledger_ms = started.elapsed().as_secs_f64() * 1000.0;
        let response_bytes = serde_json::to_vec(&ledger).unwrap().len();
        assert_eq!(ledger.movement_count, size as usize);
        assert!(ledger.page.entries.len() <= 200);
        let started = Instant::now();
        let end = store
            .ledger_page(ledger.view, LedgerTarget::Last)
            .await
            .unwrap();
        let last_page_ms = started.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(end.start + end.entries.len(), size as usize);
        println!(
            "{}",
            json!({"ledger_movements": size, "initial_ms": ledger_ms, "response_bytes": response_bytes, "last_page_ms": last_page_ms})
        );
        if std::env::var("NEXORA_BENCH_PREPARED_REPORT").as_deref() == Ok("1") {
            let started = Instant::now();
            let report = store
                .prepare_report_pages(all_time.clone(), ReportKind::Detailed, false, || Ok(()))
                .await
                .unwrap();
            let prepare_ms = started.elapsed().as_secs_f64() * 1000.0;
            let started = Instant::now();
            let mut rows = 0;
            let mut max_block = 0;
            for index in 0..report.chunks {
                let chunk = store.report_page(report.id, index).unwrap();
                rows += chunk.len();
                max_block = max_block.max(serde_json::to_vec(&chunk).unwrap().len());
            }
            assert_eq!(rows, size as usize);
            assert_eq!(report.count, rows);
            assert!(report.summary.entries.is_empty());
            println!(
                "{}",
                json!({
                    "report_movements": rows,
                    "prepare_ms": prepare_ms,
                    "read_all_blocks_ms": started.elapsed().as_secs_f64() * 1000.0,
                    "blocks": report.chunks,
                    "largest_block_bytes": max_block,
                })
            );
            store.release_report_pages(report.id);
        }
        if std::env::var("NEXORA_BENCH_LEDGER_ONLY").as_deref() == Ok("1") {
            continue;
        }
        let mut startup = Vec::new();
        let mut backups = Vec::new();
        for _ in 0..5 {
            let (mut restarted, phases) =
                Store::open_measured(store.data_dir.clone()).await.unwrap();
            let start = Instant::now();
            let _ = restarted.view(query.clone()).await.unwrap();
            startup.push(json!({ "open": phases, "first_query_us": start.elapsed().as_micros() }));
            let (info, phases) = restarted
                .backup_measured(temp.path().join("measured"), false)
                .await
                .unwrap();
            std::fs::remove_file(info.path).unwrap();
            backups.push(phases);
        }
        let mut baseline = Vec::new();
        let mut scoped = Vec::new();
        let mut returned = 0;
        for _ in 0..5 {
            let start = Instant::now();
            let all = store.entries().await.unwrap();
            let reference = build_view(
                Some(settings.clone()),
                boxes.clone(),
                all,
                query.clone(),
                None,
                None,
            )
            .unwrap();
            baseline.push(start.elapsed().as_secs_f64() * 1000.0);
            let start = Instant::now();
            let view = store.view(query.clone()).await.unwrap();
            scoped.push(start.elapsed().as_secs_f64() * 1000.0);
            assert_eq!(view.totals.closing_cents, reference.totals.closing_cents);
            assert_eq!(view.entries.len(), reference.entries.len());
            returned = view.entries.len();
        }
        let mut periods = Vec::new();
        for (period, range) in [
            (
                "earliest_day",
                Query {
                    to: all_time.from.clone(),
                    ..all_time.clone()
                },
            ),
            (
                "first_year",
                Query {
                    to: "2022-12-31".into(),
                    ..all_time.clone()
                },
            ),
            (
                "latest_year",
                Query {
                    from: "2026-01-01".into(),
                    ..all_time.clone()
                },
            ),
            ("five_years", all_time.clone()),
        ] {
            let reference = build_view(
                Some(settings.clone()),
                boxes.clone(),
                store.entries().await.unwrap(),
                range.clone(),
                None,
                None,
            )
            .unwrap();
            let mut timings = Vec::new();
            for round in 0..5 {
                let start = Instant::now();
                let result = store.view(range.clone()).await.unwrap();
                timings.push(start.elapsed().as_secs_f64() * 1000.0);
                assert_eq!(result.entries.len(), reference.entries.len());
                if round == 0 {
                    for (actual, expected) in result.entries.iter().zip(&reference.entries) {
                        assert_eq!(
                            serde_json::to_vec(actual).unwrap(),
                            serde_json::to_vec(expected).unwrap()
                        );
                    }
                    assert_eq!(
                        serde_json::to_value(result.days).unwrap(),
                        serde_json::to_value(&reference.days).unwrap()
                    );
                    assert_eq!(
                        serde_json::to_value(result.totals).unwrap(),
                        serde_json::to_value(&reference.totals).unwrap()
                    );
                }
            }
            timings.sort_by(f64::total_cmp);
            periods.push(json!({"period":period, "from":range.from,"to":range.to,"entries":reference.entries.len(),"median_ms":timings[2]}));
        }
        let start = Instant::now();
        let full_report = store
            .report(all_time.clone(), None, "custom")
            .await
            .unwrap();
        let report_ms = start.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(full_report.entries.len(), size as usize);
        assert_eq!(
            full_report.entries.first().unwrap().entry.date,
            all_time.from
        );
        if size >= 1826 {
            assert_eq!(full_report.entries.last().unwrap().entry.date, all_time.to);
        }
        let ids: Vec<_> = (0..10)
            .map(|index| {
                let day = (size.min(1826) - 1) * index / 9;
                format!("bench-{}", day + 1)
            })
            .collect();
        let mut selected_reports = Vec::new();
        for _ in 0..5 {
            let start = Instant::now();
            let report = store
                .report(all_time.clone(), Some(ids.clone()), "custom")
                .await
                .unwrap();
            selected_reports.push(start.elapsed().as_secs_f64() * 1000.0);
            assert_eq!(report.entries.len(), ids.len());
        }
        selected_reports.sort_by(f64::total_cmp);
        baseline.sort_by(f64::total_cmp);
        scoped.sort_by(f64::total_cmp);
        let draft = || Entry {
            id: String::new(),
            date: query.to.clone(),
            position: 0,
            kind: Kind::OtherIncome,
            concept: "Escritura benchmark".into(),
            cents: "1".into(),
            category: "Prueba".into(),
            notes: String::new(),
            boxes: vec![],
            allocations: vec![],
            allocated: false,
            voided: false,
            version: 0,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let start = Instant::now();
        store
            .mutate_and_view(
                Action::SaveEntry {
                    entry: draft(),
                    before_id: None,
                    after_id: None,
                },
                query.clone(),
            )
            .await
            .unwrap();
        let first_write = start.elapsed().as_secs_f64() * 1000.0;
        let mut writes = Vec::new();
        for _ in 0..5 {
            let start = Instant::now();
            store
                .mutate_and_view(
                    Action::SaveEntry {
                        entry: draft(),
                        before_id: None,
                        after_id: None,
                    },
                    query.clone(),
                )
                .await
                .unwrap();
            writes.push(start.elapsed().as_secs_f64() * 1000.0);
        }
        writes.sort_by(f64::total_cmp);
        println!(
            "{}",
            json!({"platform":std::env::consts::OS,"arch":std::env::consts::ARCH,"movements":size,"returned":returned,"rounds":5,"full_read_reference_median_ms":baseline[2],"scoped_read_median_ms":scoped[2],"first_write_with_backup_ms":first_write,"write_and_refresh_median_ms":writes[2],"selected_report_median_ms":selected_reports[2],"full_report_ms":report_ms,"periods":periods,"startup_samples":startup,"backup_samples":backups,"note":"Reference uses current domain with full-history loading, not a historical release binary"})
        );
    }
}

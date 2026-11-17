//! Isolated, repeatable comparison of a full-history reference against scoped reads.
//! Never accesses installed application data. Output is machine-readable JSON.
use nexora_lib::{domain::*, store::*};
use serde_json::json;
use std::time::Instant;

#[tokio::main]
async fn main() {
    let sizes = [1_000, 10_000, 50_000];
    let selected = std::env::var("NEXORA_BENCH_BOOK_SIZE").ok().map(|value| {
        let size: i32 = value
            .parse()
            .expect("NEXORA_BENCH_BOOK_SIZE debe ser numérico");
        assert!(
            sizes.contains(&size),
            "Tamaño admitido: 1000, 10000 o 50000"
        );
        size
    });
    for size in sizes
        .into_iter()
        .filter(|size| selected.is_none_or(|value| value == *size))
    {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::open(temp.path().join("data")).await.unwrap();
        let settings = Settings {
            business: "Benchmark ficticio".into(),
            opening_date: "2020-01-01".into(),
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
        sqlx::query("WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<?) INSERT INTO journal_entries(id,date,position,kind,concept,cents,category,notes,allocated,voided,version,created_at,updated_at) SELECT 'bench-'||n,date('2020-01-01','+'||(n%2500)||' days'),n,CASE WHEN n%3=0 THEN 'expense' ELSE 'other_income' END,'Movimiento '||(n%200),100,'Prueba',printf('%0500d',n),0,0,1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z' FROM numbers")
            .bind(size).execute(&mut store.conn).await.unwrap();
        let query = Query {
            from: "2026-10-01".into(),
            to: "2026-10-31".into(),
            ..Default::default()
        };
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
        let ids: Vec<_> = (0..10)
            .map(|index| format!("bench-{}", size - index * 73))
            .collect();
        let mut selected_reports = Vec::new();
        for _ in 0..5 {
            let start = Instant::now();
            let report = store
                .report(query.clone(), Some(ids.clone()), "custom")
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
            json!({"platform":std::env::consts::OS,"arch":std::env::consts::ARCH,"movements":size,"returned":returned,"rounds":5,"full_read_reference_median_ms":baseline[2],"scoped_read_median_ms":scoped[2],"first_write_with_backup_ms":first_write,"write_and_refresh_median_ms":writes[2],"selected_report_median_ms":selected_reports[2],"startup_samples":startup,"backup_samples":backups,"note":"Reference uses current domain with full-history loading, not a historical release binary"})
        );
    }
}

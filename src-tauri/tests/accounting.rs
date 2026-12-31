use nexora_lib::{domain::*, store::*};
use sqlx::Connection;
use tempfile::TempDir;
use uuid::Uuid;

#[path = "accounting/corrections.rs"]
mod corrections;
#[path = "accounting/voided.rs"]
mod voided;

#[path = "accounting/budget_profiles.rs"]
mod budget_profiles;
#[path = "accounting/categories.rs"]
mod categories;
#[path = "accounting/ledger.rs"]
mod ledger;
#[path = "accounting/outgoing_boxes.rs"]
mod outgoing_boxes;
#[path = "accounting/preferences.rs"]
mod preferences;

async fn close_fixture_day(store: &mut Store, day: &str) -> Action {
    let review = serde_json::to_value(store.day_review(day).await.unwrap()).unwrap();
    Action::CloseDay {
        credentials: Default::default(),
        operation: Uuid::new_v4(),
        draft: CloseDay {
            box_count: vec![],
            protection: Default::default(),
            expected_revision: review["revision"].as_i64().unwrap(),
            book_revision: review["book_revision"].as_str().map(str::to_owned),
            count: CashCountDraft {
                id: Uuid::new_v4(),
                date: day.into(),
                expected_cents: review["expected_cents"].as_str().unwrap().into(),
                counted_cents: review["expected_cents"].as_str().unwrap().into(),
                denominations: None,
                adjustment_reason: None,
            },
            reason: String::new(),
        },
    }
}

#[tokio::test]
async fn closing_protects_writes_and_a_prior_correction_requires_review() {
    let (_directory, mut store) = setup().await;
    let first = "2026-11-06";
    let second = "2026-11-07";
    let id = save(&mut store, entry(first, Kind::OtherIncome, "1000")).await;
    let action = close_fixture_day(&mut store, first).await;
    store.mutate(action.clone()).await.unwrap();
    assert_eq!(store.mutate(action).await.unwrap(), first);
    let action = close_fixture_day(&mut store, second).await;
    store.mutate(action).await.unwrap();
    let remove = Action::VoidEntry {
        id,
        version: 1,
        voided: true,
    };
    assert!(store
        .mutate(remove.clone())
        .await
        .unwrap_err()
        .starts_with("NEXORA_DAY_CLOSED:"));
    store
        .mutate(Action::ReopenDay {
            credentials: Default::default(),
            operation: Uuid::new_v4(),
            date: first.into(),
            revision: 1,
            reason: "Corrección documentada".into(),
        })
        .await
        .unwrap();
    store.mutate(remove).await.unwrap();
    let view = store.view(Query::default()).await.unwrap();
    assert!(!view.closed_days.contains_key(first));
    assert_eq!(
        view.closed_days.get(second).map(String::as_str),
        Some("review")
    );
    let review = serde_json::to_value(store.day_review(second).await.unwrap()).unwrap();
    assert_eq!(review["saved_cents"], "46000");
    assert_eq!(review["expected_cents"], "45000");
    let action = close_fixture_day(&mut store, second).await;
    store.mutate(action).await.unwrap();
    assert_eq!(store.cash_count_history(None).await.unwrap().items.len(), 3);
}

#[tokio::test]
async fn csv_detection_respects_quoted_fields_and_requires_ambiguous_dates_to_be_resolved() {
    let (dir, mut store) = setup().await;
    let path = dir.path().join("movements.csv");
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
        category: None,
        notes: None,
        cash_box: None,
        reference: None,
        cents: false,
        decimal_comma: true,
        date_format: ImportDateFormat::Auto,
    };
    std::fs::write(&path, "\u{feff}Fecha\t\"Concepto; detalle\n(nombre)\"\tImporte\n11/12/2026\t\"Cuota; noviembre\"\t12,34\n").unwrap();
    let table = ImportTable::read(&source).unwrap();
    let columns = serde_json::to_value(table.columns()).unwrap();
    assert_eq!(columns["separator"], "\t");
    assert_eq!(columns["separator_ambiguous"], false);
    assert_eq!(columns["headers"][1], "Concepto; detalle\n(nombre)");
    let (preview, _, _) = store
        .prepare_import(table, mapping.clone(), false)
        .await
        .unwrap();
    assert_eq!((preview.valid, preview.invalid), (0, 1));
    let review = serde_json::to_value(preview).unwrap();
    assert_eq!(review["detected_dates"], "ambiguous");
    assert!(review["rows"][0]["problem"]
        .as_str()
        .unwrap()
        .contains("11/12/2026"));

    let explicit = ImportMapping {
        date_format: ImportDateFormat::MonthFirst,
        ..mapping.clone()
    };
    let (preview, _, _) = store
        .prepare_import(ImportTable::read(&source).unwrap(), explicit.clone(), false)
        .await
        .unwrap();
    let review = serde_json::to_value(preview).unwrap();
    assert_eq!(review["rows"][0]["date"], "2026-11-12");
    let fingerprint = review["fingerprint"].as_str().unwrap().to_owned();
    std::fs::write(
        &path,
        "Fecha\tConcepto\tImporte\n11/13/2026\tCuota\t12,34\n",
    )
    .unwrap();
    let error = store
        .commit_import(
            Uuid::new_v4(),
            ImportTable::read(&source).unwrap(),
            explicit,
            fingerprint,
            false,
            false,
        )
        .await
        .unwrap_err();
    assert!(error.starts_with("NEXORA_CONFLICT:"));

    std::fs::write(
        &path,
        "Fecha;Concepto;Importe\n11/12/2026;Cuota;12,34\n13/12/2026;Abono;6,17\n",
    )
    .unwrap();
    let (preview, _, _) = store
        .prepare_import(ImportTable::read(&source).unwrap(), mapping.clone(), false)
        .await
        .unwrap();
    let review = serde_json::to_value(preview).unwrap();
    assert_eq!(review["detected_dates"], "day_first");
    assert_eq!(review["rows"][0]["date"], "2026-12-11");

    std::fs::write(&path, "Día;Nombre,Valor\n2026-11-12;Cuota,12\n").unwrap();
    let table = ImportTable::read(&source).unwrap();
    assert_eq!(
        serde_json::to_value(table.columns()).unwrap()["separator_ambiguous"],
        true
    );
    assert!(store
        .prepare_import(table, mapping, false)
        .await
        .err()
        .unwrap()
        .contains("separador"));
    assert!(store.entries().await.unwrap().is_empty());
}

#[tokio::test]
async fn xlsx_import_keeps_the_calendar_day_and_excludes_cached_formulas() {
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    let (dir, mut store) = setup().await;
    let path = dir.path().join("movimientos.xlsx");
    let mut workbook = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
    for (name, content) in [
        (
            "_rels/.rels",
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#,
        ),
        (
            "[Content_Types].xml",
            r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#,
        ),
        (
            "xl/workbook.xml",
            r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Movimientos" sheetId="1" r:id="rId1"/></sheets></workbook>"#,
        ),
        (
            "xl/_rels/workbook.xml.rels",
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#,
        ),
        (
            "xl/worksheets/sheet1.xml",
            r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
            <row r="1"><c r="A1" t="inlineStr"><is><t>Fecha</t></is></c><c r="B1" t="inlineStr"><is><t>Concepto</t></is></c><c r="C1" t="inlineStr"><is><t>Importe</t></is></c>
                <c r="D1" t="inlineStr"><is><t>Importe céntimos</t></is></c><c r="E1" t="inlineStr"><is><t>Estado</t></is></c></row>
            <row r="2"><c r="A2" t="d"><v>2026-11-06T00:15:00+02:00</v></c><c r="B2" t="inlineStr"><is><t>Cuota</t></is></c><c r="C2"><v>12.34</v></c></row>
            <row r="3"><c r="A3" t="d"><v>2026-11-07T10:00:00</v></c><c r="B3" t="inlineStr"><is><t>Abono</t></is></c><c r="C3"><f>1+2</f><v>3</v></c></row>
            <row r="4"><c r="A4" t="d"><v>2026-11-08T10:00:00</v></c><c r="B4" t="inlineStr"><is><t>Venta</t></is></c>
                <c r="C4"><v>20</v></c><c r="D4"><v>2000</v></c><c r="E4" t="str"><f>"Anulado"</f><v>Activo</v></c></row>
        </sheetData></worksheet>"#,
        ),
    ] {
        workbook
            .start_file(name, SimpleFileOptions::default())
            .unwrap();
        workbook.write_all(content.as_bytes()).unwrap();
    }
    workbook.finish().unwrap();
    let source = ImportSource {
        path: path.to_string_lossy().into(),
        sheet: None,
        separator: None,
    };
    let table = ImportTable::read(&source).unwrap();
    assert_eq!(
        serde_json::to_value(table.columns()).unwrap()["sheet"],
        "Movimientos"
    );
    let mapping = ImportMapping {
        date: 0,
        concept: 1,
        amount: Some(2),
        debit: None,
        credit: None,
        kind: None,
        category: None,
        notes: None,
        cash_box: None,
        reference: None,
        cents: false,
        decimal_comma: true,
        date_format: ImportDateFormat::Auto,
    };
    let (preview, _, _) = store
        .prepare_import(table, mapping.clone(), false)
        .await
        .unwrap();
    assert_eq!((preview.valid, preview.invalid), (1, 2));
    let review = serde_json::to_value(preview).unwrap();
    assert_eq!(review["rows"][0]["date"], "2026-11-06");
    assert_eq!(review["rows"][0]["cents"], "1234");
    assert!(review["rows"][1]["problem"]
        .as_str()
        .unwrap()
        .contains("fórmula"));
    assert!(review["rows"][2]["problem"]
        .as_str()
        .unwrap()
        .contains("fórmula del estado"));
    let fingerprint = review["fingerprint"].as_str().unwrap().to_owned();
    store
        .commit_import(
            Uuid::new_v4(),
            ImportTable::read(&source).unwrap(),
            mapping,
            fingerprint,
            false,
            true,
        )
        .await
        .unwrap();
    let entries = store.entries().await.unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(
        (&*entries[0].date, &*entries[0].cents),
        ("2026-11-06", "1234")
    );
}

#[tokio::test]
async fn import_filtered_movements_uses_only_attributed_cash_and_flags_pending_rows() {
    let (dir, mut store) = setup().await;
    let path = dir.path().join("movimientos.csv");
    std::fs::write(&path, concat!(
        "ID;Fecha;Clase;Concepto;IMPORTE CÉNTIMOS;Procedencia;Importe atribuible céntimos; estado ;Efecto fondo céntimos\n",
        "1;2026-11-06;Recaudación de cajas;Venta;10000;Caja 1;3000;Activo;10000\n",
        "2;2026-11-07;Recaudación de cajas;Pendiente;5000;Caja 1 · Sin desglose;Pendiente;Activo;5000\n",
        "3;2026-11-08;Recaudación de cajas;Venta;9000;Caja 1: 40,00 €;4000;Activo;9000\n",
        "4;2026-11-09;Recaudación de cajas;Cancelada;6000;Caja 1;6000; ANULADO ;0\n",
    )).unwrap();
    let source = ImportSource {
        path: path.to_string_lossy().into(),
        sheet: None,
        separator: None,
    };
    let mapping = ImportMapping {
        date: 1,
        concept: 3,
        amount: Some(6),
        debit: None,
        credit: None,
        kind: Some(2),
        category: None,
        notes: None,
        cash_box: Some(5),
        reference: Some(0),
        cents: true,
        decimal_comma: true,
        date_format: ImportDateFormat::Auto,
    };
    let (preview, _, _) = store
        .prepare_import(ImportTable::read(&source).unwrap(), mapping.clone(), false)
        .await
        .unwrap();
    assert_eq!((preview.valid, preview.invalid), (2, 2));
    let review = serde_json::to_value(preview).unwrap();
    assert!(review["rows"][1]["problem"]
        .as_str()
        .unwrap()
        .contains("reparto pendiente"));
    assert!(review["rows"][3]["problem"]
        .as_str()
        .unwrap()
        .contains("anulado"));
    let hash = review["fingerprint"].as_str().unwrap().to_owned();
    store
        .commit_import(
            Uuid::new_v4(),
            ImportTable::read(&source).unwrap(),
            mapping,
            hash,
            false,
            true,
        )
        .await
        .unwrap();
    let book = store.view(Query::default()).await.unwrap();
    assert_eq!(book.entries.len(), 2);
    assert_eq!(book.totals.query_income_cents, "7000");
    assert_eq!(
        book.box_totals
            .iter()
            .find(|b| b.id == "1")
            .unwrap()
            .attributed_cents,
        "7000"
    );
}

#[tokio::test]
async fn import_rechecks_which_duplicates_were_approved() {
    let (dir, mut store) = setup().await;
    let path = dir.path().join("review.csv");
    std::fs::write(&path, "Fecha;Concepto;Importe\n06/11/2026;Movimiento de prueba;12,52\n07/11/2026;Movimiento de prueba;30,00\n").unwrap();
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
        category: None,
        notes: None,
        cash_box: None,
        reference: None,
        cents: false,
        decimal_comma: true,
        date_format: ImportDateFormat::DayFirst,
    };
    let add = |day, cents| Action::SaveEntry {
        entry: entry(day, Kind::OtherIncome, cents),
        before_id: None,
        after_id: None,
    };
    store.mutate(add("2026-11-06", "1252")).await.unwrap();
    let (review, _, _) = store
        .prepare_import(ImportTable::read(&source).unwrap(), mapping.clone(), true)
        .await
        .unwrap();
    assert_eq!((review.valid, review.duplicates), (2, 1));
    let hash = serde_json::to_value(review).unwrap()["fingerprint"]
        .as_str()
        .unwrap()
        .to_owned();
    store.mutate(add("2026-11-07", "3000")).await.unwrap();
    let error = store
        .commit_import(
            Uuid::new_v4(),
            ImportTable::read(&source).unwrap(),
            mapping,
            hash,
            true,
            false,
        )
        .await
        .unwrap_err();
    assert!(error.starts_with("NEXORA_CONFLICT:"));
    assert_eq!(store.view(Query::default()).await.unwrap().entries.len(), 2);
}

#[tokio::test]
async fn saved_query_and_import_batch_survive_restore_and_reversal_is_atomic() {
    let (dir, mut store) = setup().await;
    let path = dir.path().join("dataset.csv");
    std::fs::write(
        &path,
        "Fecha;Concepto;Importe\n06/11/2026;Café;12,52\n07/11/2026;Servicio;30,00\n",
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
        category: None,
        notes: None,
        cash_box: None,
        reference: None,
        cents: false,
        decimal_comma: true,
        date_format: ImportDateFormat::DayFirst,
    };
    let (preview, _, _) = store
        .prepare_import(ImportTable::read(&source).unwrap(), mapping.clone(), false)
        .await
        .unwrap();
    assert_eq!(preview.valid, 2);
    let hash = serde_json::to_value(preview).unwrap()["fingerprint"]
        .as_str()
        .unwrap()
        .to_owned();
    let batch = Uuid::new_v4();
    for _ in 0..2 {
        store
            .commit_import(
                batch,
                ImportTable::read(&source).unwrap(),
                mapping.clone(),
                hash.clone(),
                false,
                false,
            )
            .await
            .unwrap();
    }
    let conflict = store
        .commit_import(
            batch,
            ImportTable::read(&source).unwrap(),
            mapping.clone(),
            hash,
            true,
            false,
        )
        .await
        .unwrap_err();
    assert!(conflict.starts_with("NEXORA_CONFLICT:"));
    let (preview, _, _) = store
        .prepare_import(ImportTable::read(&source).unwrap(), mapping, false)
        .await
        .unwrap();
    assert_eq!(preview.previously_imported, 2);
    assert_eq!(store.entries().await.unwrap().len(), 2);
    let id = Uuid::new_v4();
    store
        .mutate(Action::SaveQuery {
            operation: Uuid::new_v4(),
            item: SavedQuery {
                id,
                query: Query {
                    text: "Café".into(),
                    ..Query::default()
                },
                name: "Café de caja".into(),
                pinned: true,
                period: QueryPeriod::CurrentMonth,
                revision: 0,
            },
        })
        .await
        .unwrap();
    let copy = store.backup(dir.path().join("copia"), false).await.unwrap();
    store
        .mutate(Action::DeleteQuery {
            operation: Uuid::new_v4(),
            id,
            revision: 1,
        })
        .await
        .unwrap();
    store.restore(copy.path.into()).await.unwrap();
    assert_eq!(store.saved_queries().await.unwrap()[0].item.id, id);
    let reverse = Action::ReverseImport {
        operation: Uuid::new_v4(),
        id: batch,
    };
    let close = close_fixture_day(&mut store, "2026-11-07").await;
    store.mutate(close).await.unwrap();
    assert!(store.mutate(reverse.clone()).await.is_err());
    assert!(store
        .entries()
        .await
        .unwrap()
        .iter()
        .all(|entry| !entry.voided));
    store
        .mutate(Action::ReopenDay {
            credentials: Default::default(),
            operation: Uuid::new_v4(),
            date: "2026-11-07".into(),
            revision: 1,
            reason: "Verificar anulación".into(),
        })
        .await
        .unwrap();
    store.mutate(reverse.clone()).await.unwrap();
    store.mutate(reverse).await.unwrap();
    assert!(store
        .entries()
        .await
        .unwrap()
        .iter()
        .all(|entry| entry.voided));
    let batches = serde_json::to_value(store.import_batches().await.unwrap()).unwrap();
    let recover = Action::RecoverBatch {
        operation: Uuid::new_v4(),
        id: batch,
        reversed_at: batches[0]["reversed_at"].as_str().unwrap().into(),
    };
    store.mutate(recover.clone()).await.unwrap();
    store.mutate(recover).await.unwrap();
    assert!(store
        .entries()
        .await
        .unwrap()
        .iter()
        .all(|entry| !entry.voided));
    store
        .mutate(Action::ReverseImport {
            operation: Uuid::new_v4(),
            id: batch,
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn balanced_import_and_reversal_preserve_a_later_closure() {
    let (dir, mut store) = setup().await;
    let day = "2026-11-07";
    let close = close_fixture_day(&mut store, day).await;
    store.mutate(close).await.unwrap();
    let path = dir.path().join("compensados.csv");
    std::fs::write(
        &path,
        "Fecha;Concepto;Importe\n06/11/2026;Ingreso;10,00\n06/11/2026;Gasto;-10,00\n",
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
        category: None,
        notes: None,
        cash_box: None,
        reference: None,
        cents: false,
        decimal_comma: true,
        date_format: ImportDateFormat::DayFirst,
    };
    let (preview, _, _) = store
        .prepare_import(ImportTable::read(&source).unwrap(), mapping.clone(), false)
        .await
        .unwrap();
    assert_eq!(preview.valid, 2);
    assert_eq!(preview.income_cents, "1000");
    assert_eq!(preview.outgoing_cents, "1000");
    let hash = serde_json::to_value(preview).unwrap()["fingerprint"]
        .as_str()
        .unwrap()
        .to_owned();
    let id = Uuid::new_v4();
    store
        .commit_import(
            id,
            ImportTable::read(&source).unwrap(),
            mapping,
            hash,
            false,
            false,
        )
        .await
        .unwrap();
    assert_eq!(
        store.view(Query::default()).await.unwrap().closed_days[day],
        "closed"
    );
    store
        .mutate(Action::ReverseImport {
            operation: Uuid::new_v4(),
            id,
        })
        .await
        .unwrap();
    assert_eq!(
        store.view(Query::default()).await.unwrap().closed_days[day],
        "closed"
    );
    let batches = serde_json::to_value(store.import_batches().await.unwrap()).unwrap();
    let reversed_at = batches[0]["reversed_at"].as_str().unwrap().to_string();
    store
        .mutate(Action::RecoverBatch {
            operation: Uuid::new_v4(),
            id,
            reversed_at,
        })
        .await
        .unwrap();
    assert_eq!(
        store.view(Query::default()).await.unwrap().closed_days[day],
        "closed"
    );
}

#[tokio::test]
#[ignore = "Medición de una importación cercana al límite"]
async fn measures_a_batch_of_9500_movements() {
    let (dir, mut store) = setup().await;
    let path = dir.path().join("importacion-grande.csv");
    let mut csv = String::from("Fecha;Concepto;Importe\n");
    use std::fmt::Write as _;
    for row in 0..9_500 {
        writeln!(csv, "06/11/2026;Movimiento {row};1,00").unwrap();
    }
    std::fs::write(&path, csv).unwrap();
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
        category: None,
        notes: None,
        cash_box: None,
        reference: None,
        cents: false,
        decimal_comma: true,
        date_format: ImportDateFormat::DayFirst,
    };
    let start = std::time::Instant::now();
    let (preview, _, _) = store
        .prepare_import(ImportTable::read(&source).unwrap(), mapping.clone(), false)
        .await
        .unwrap();
    assert_eq!(preview.valid, 9_500);
    let preview_ms = start.elapsed().as_millis();
    let fingerprint = serde_json::to_value(preview).unwrap()["fingerprint"]
        .as_str()
        .unwrap()
        .to_owned();
    let batch = Uuid::new_v4();
    let start = std::time::Instant::now();
    store
        .commit_import(
            batch,
            ImportTable::read(&source).unwrap(),
            mapping,
            fingerprint,
            false,
            false,
        )
        .await
        .unwrap();
    let import_ms = start.elapsed().as_millis();
    let book = store.view(Query::default()).await.unwrap();
    assert_eq!(book.entries.len(), 9_500);
    assert_eq!(book.totals.closing_cents, "995000");
    println!("9500 movimientos · vista previa {preview_ms} ms · confirmación {import_ms} ms");
}

#[tokio::test]
async fn comparison_box_detail_preserves_amount_filters_and_excludes_pending_allocations() {
    let (_dir, mut store) = setup().await;
    let boxes = default_boxes()
        .into_iter()
        .take(2)
        .map(|box_| box_.id)
        .collect::<Vec<_>>();
    let mut group = entry("2026-11-06", Kind::Collection, "1000");
    group.boxes.clone_from(&boxes);
    group.allocated = true;
    group.allocations = vec![
        Allocation {
            box_id: boxes[0].clone(),
            cents: "400".into(),
        },
        Allocation {
            box_id: boxes[1].clone(),
            cents: "600".into(),
        },
    ];
    let included = save(&mut store, group.clone()).await;
    group.cents = "900".into();
    group.allocated = false;
    group.allocations.clear();
    save(&mut store, group).await;

    let filtered = Query {
        boxes: boxes.clone(),
        min_cents: "800".into(),
        max_cents: "1000".into(),
        ..Query::default()
    };
    let comparison = store
        .compare_periods(
            filtered.clone(),
            ("2026-11-06".into(), "2026-11-06".into()),
            ("2026-11-07".into(), "2026-11-07".into()),
        )
        .await
        .unwrap();
    let comparison = serde_json::to_value(comparison).unwrap();
    assert_eq!(comparison[0]["boxes"][0]["attributed_cents"], "400");
    let projected = Query {
        attributed_box: boxes[0].clone(),
        ..filtered
    };
    let detail = store.view(projected.clone()).await.unwrap();
    assert_eq!(detail.entries.len(), 1);
    assert_eq!(detail.entries[0].entry.id, included);
    assert_eq!(detail.entries[0].query_cents.as_deref(), Some("400"));
    assert_eq!(detail.totals.query_income_cents, "400");
    assert_eq!(detail.box_totals.len(), 1);
    let report = store
        .report_with_kind(projected, None, ReportKind::Detailed)
        .await
        .unwrap();
    assert_eq!(report.entries[0].query_cents.as_deref(), Some("400"));
}

#[tokio::test]
async fn comparison_summarizes_long_periods_without_generating_empty_days() {
    let (_dir, mut store) = setup().await;
    let mut matched = entry("2026-11-06", Kind::Expense, "1025");
    matched.concept = "material".into();
    matched.category = "Compras".into();
    save(&mut store, matched).await;
    save(&mut store, entry("2026-11-06", Kind::Expense, "2000")).await;
    let result = store
        .compare_periods(
            Query {
                show_empty: true,
                text: "material".into(),
                ..Query::default()
            },
            ("2000-01-01".into(), "2025-12-31".into()),
            ("2026-01-01".into(), "2026-12-31".into()),
        )
        .await
        .unwrap();
    let result = serde_json::to_value(result).unwrap();
    assert_eq!(result[0]["totals"]["outgoing_cents"], "0");
    assert_eq!(result[1]["totals"]["outgoing_cents"], "1025");
    assert_eq!(result[1]["totals"]["query_outgoing_cents"], "1025");
    assert_eq!(result[1]["totals"]["closing_cents"], "41975");
    assert_eq!(result[1]["categories"]["Compras"], "-1025");
}

#[tokio::test]
async fn receipt_round_trip_and_comparison_respect_accounting_state() {
    let (dir, mut store) = setup().await;
    let mut coffee = entry("2026-11-06", Kind::Expense, "1025");
    coffee.category = "Compras".into();
    let id = save(&mut store, coffee.clone()).await;
    coffee.date = "2026-11-07".into();
    coffee.cents = "2075".into();
    save(&mut store, coffee).await;
    let compare = store
        .compare_periods(
            Query::default(),
            ("2026-11-06".into(), "2026-11-06".into()),
            ("2026-11-07".into(), "2026-11-07".into()),
        )
        .await
        .unwrap();
    let compare = serde_json::to_value(compare).unwrap();
    assert_eq!(compare[0]["categories"]["Compras"], "-1025");
    assert_eq!(compare[1]["categories"]["Compras"], "-2075");
    assert_eq!(compare[1]["totals"]["opening_cents"], "43975");
    let path = dir.path().join("ticket.png");
    image::RgbImage::from_pixel(8, 8, image::Rgb([24, 126, 128]))
        .save(&path)
        .unwrap();
    let add = Action::AddAttachment {
        operation: Uuid::new_v4(),
        entry: id.clone(),
        path: path.to_string_lossy().into(),
    };
    let receipt_id = store.mutate(add.clone()).await.unwrap();
    assert_eq!(store.mutate(add).await.unwrap(), receipt_id);
    let receipt_id = Uuid::parse_str(&receipt_id).unwrap();
    let copy = store
        .backup(dir.path().join("manual"), false)
        .await
        .unwrap();
    let candidate = PreparedRestore::new(&store.data_dir, std::path::Path::new(&copy.path))
        .await
        .unwrap();
    let report = serde_json::to_value(candidate.preview()).unwrap();
    assert_eq!(report["rehearsal"]["attachments"], 1);
    assert_eq!(report["rehearsal"]["balance"], "41900");
    drop(candidate);
    store
        .mutate(Action::RemoveAttachment {
            operation: Uuid::new_v4(),
            id: receipt_id,
        })
        .await
        .unwrap();
    assert!(store.movement_attachments(&id).await.unwrap().is_empty());
    store.restore(copy.path.into()).await.unwrap();
    let (mime, bytes) = store.attachment_content(receipt_id).await.unwrap();
    assert_eq!(mime, "image/png");
    assert_eq!(bytes.as_slice(), std::fs::read(path).unwrap());
    let close = close_fixture_day(&mut store, "2026-11-06").await;
    store.mutate(close).await.unwrap();
    let blocked = store
        .mutate(Action::RemoveAttachment {
            operation: Uuid::new_v4(),
            id: receipt_id,
        })
        .await
        .unwrap_err();
    assert!(blocked.starts_with("NEXORA_DAY_CLOSED:"));
}

#[tokio::test]
async fn exported_detailed_csv_is_mapped_without_losing_movement_kind_or_notes() {
    let (dir, mut store) = setup().await;
    let path = dir.path().join("Informe Nexora.csv");
    let contents = concat!(
        "\u{feff}\"Negocio\";\"Negocio de prueba\"\r\n",
        "\"Informe\";\"Detalle de movimientos\"\r\n\r\n",
        "\"Fecha\";\"Concepto\";\"Procedencia\";\"Debe\";\"Haber\"\r\n",
        "\"06/11/2026\";\"Compra\nGasto · Proveedores\nNota del ticket\";\"Caja 2\";\"-10,23 €\";\"—\"\r\n",
        "\"07/11/2026\";\"Arqueo\nAjuste · aumenta el fondo · Caja\";\"Fondo general\";\"—\";\"3,00 €\"\r\n",
        "\"07/11/2026\";\"Anulado\nAnulado (3,00 €) · Otra entrada\";\"Fondo general\";\"—\";\"—\"",
    );
    std::fs::write(&path, contents).unwrap();
    let source = ImportSource {
        path: path.to_string_lossy().into(),
        sheet: None,
        separator: None,
    };
    let mapping = ImportMapping {
        date: 0,
        concept: 1,
        amount: None,
        debit: Some(3),
        credit: Some(4),
        kind: None,
        category: None,
        notes: None,
        cash_box: Some(2),
        reference: None,
        cents: false,
        decimal_comma: true,
        date_format: ImportDateFormat::Auto,
    };
    let (preview, _, _) = store
        .prepare_import(ImportTable::read(&source).unwrap(), mapping.clone(), false)
        .await
        .unwrap();
    assert_eq!((preview.valid, preview.invalid), (2, 1));
    let fingerprint = serde_json::to_value(preview).unwrap()["fingerprint"]
        .as_str()
        .unwrap()
        .to_owned();
    store
        .commit_import(
            Uuid::new_v4(),
            ImportTable::read(&source).unwrap(),
            mapping,
            fingerprint,
            false,
            true,
        )
        .await
        .unwrap();
    let entries = store.entries().await.unwrap();
    // The box of an outgoing comes back as a label, without an amount.
    assert_eq!(entries[0].boxes, ["2"]);
    assert!(entries[0].allocations.is_empty());
    let expense = entries.iter().find(|row| row.concept == "Compra").unwrap();
    assert_eq!(
        (
            &expense.kind,
            expense.category.as_str(),
            expense.notes.as_str(),
            expense.cents.as_str()
        ),
        (&Kind::Expense, "Proveedores", "Nota del ticket", "1023")
    );
    let adjustment = entries.iter().find(|row| row.concept == "Arqueo").unwrap();
    assert_eq!(
        (&adjustment.kind, adjustment.category.as_str()),
        (&Kind::AdjustmentPositive, "Caja")
    );
}

#[tokio::test]
async fn draft_receipts_commit_with_the_movement_or_roll_back_together() {
    let (dir, mut store) = setup().await;
    let path = dir.path().join("válido.png");
    image::RgbImage::new(4, 4).save(&path).unwrap();
    let bad = dir.path().join("inválido.pdf");
    std::fs::write(&bad, "%PDF-").unwrap();
    let operation = Uuid::new_v4();
    let post = |attachments| Action::SaveEntryWithAttachments {
        operation,
        entry: entry("2026-11-06", Kind::Expense, "2080"),
        before_id: None,
        after_id: None,
        attachments,
    };
    let good = path.to_string_lossy().into_owned();
    assert!(store
        .mutate(post(vec![good.clone(), bad.to_string_lossy().into_owned()]))
        .await
        .is_err());
    assert!(store.entries().await.unwrap().is_empty());
    let action = post(vec![good]);
    let movement = store.mutate(action.clone()).await.unwrap();
    assert_eq!(store.mutate(action).await.unwrap(), movement);
    assert_eq!(
        store.movement_attachments(&movement).await.unwrap().len(),
        1
    );
}

#[tokio::test]
async fn recurring_dates_keep_the_monthly_anchor_and_create_one_movement() {
    let (_directory, mut store) = setup().await;
    let template = store
        .mutate(Action::SaveMovementTemplate {
            id: None,
            version: None,
            draft: MovementTemplateDraft {
                name: "Pago periódico".into(),
                kind: Kind::Expense,
                concept: "Servicio".into(),
                category: "".into(),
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
    let schedule = serde_json::from_value(
        serde_json::json!({"start":"2026-01-31","end":null,"frequency":"monthly","paused":false}),
    )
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
    let skip = Action::HandleOccurrence {
        operation: Uuid::new_v4(),
        id,
        revision: 1,
        action: OccurrenceAction::Skip,
    };
    store.mutate(skip.clone()).await.unwrap();
    store.mutate(skip).await.unwrap();
    assert_eq!(
        store.recurrences().await.unwrap()[0].due.as_deref(),
        Some("2026-02-28")
    );
    let record = Action::HandleOccurrence {
        operation: Uuid::new_v4(),
        id,
        revision: 2,
        action: OccurrenceAction::Record {
            date: "2026-11-07".into(),
            cents: "1250".into(),
            allocations: None,
        },
    };
    let movement = store.mutate(record.clone()).await.unwrap();
    assert_eq!(store.mutate(record).await.unwrap(), movement);
    assert_eq!(
        store.recurrences().await.unwrap()[0].due.as_deref(),
        Some("2026-03-31")
    );
    assert_eq!(store.entries().await.unwrap().len(), 1);
}

#[tokio::test]
async fn completing_a_split_changes_only_the_attribution() {
    let (_directory, mut store) = setup().await;
    let id = save(&mut store, collection("2026-11-06", "30000", false)).await;
    let previous = store.entries().await.unwrap().remove(0);
    let allocations = collection("2026-11-06", "30000", true).allocations;
    let mut invalid = allocations.clone();
    invalid[1].cents = "1".into();
    assert!(store
        .mutate(Action::CompleteAllocation {
            id: id.clone(),
            version: previous.version,
            allocations: invalid
        })
        .await
        .is_err());
    let action = Action::CompleteAllocation {
        id: id.clone(),
        version: previous.version,
        allocations,
    };
    assert_eq!(store.mutate(action.clone()).await.unwrap(), id);
    let row = store.entries().await.unwrap().remove(0);
    assert!(row.allocated);
    assert_eq!(row.version, previous.version + 1);
    assert_eq!(row.boxes, previous.boxes);
    assert_eq!(row.date, previous.date);
    assert_eq!(row.position, previous.position);
    assert_eq!(row.cents, previous.cents);
    assert_eq!(row.concept, previous.concept);
    assert_eq!(
        store
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "75000"
    );
    assert!(store
        .mutate(action)
        .await
        .unwrap_err()
        .starts_with("NEXORA_CONFLICT:"));
}

#[tokio::test]
async fn movement_templates_validate_versions_and_survive_plain_restore() {
    let (dir, mut store) = setup().await;
    let source = collection("2026-11-06", "30000", true);
    let initial = MovementTemplateDraft {
        name: "  Recaudacio\u{301}n diaria  ".into(),
        kind: Kind::Collection,
        concept: "".into(),
        category: "Cierre".into(),
        notes: "Guardar justificante".into(),
        boxes: source.boxes,
        split: true,
        fixed_cents: Some(source.cents),
        allocations: source.allocations,
    };
    let create = |draft| Action::SaveMovementTemplate {
        id: None,
        version: None,
        draft,
    };
    let mut invalid = initial.clone();
    invalid.allocations[0].cents = "1".into();
    assert!(store.mutate(create(invalid)).await.is_err());
    let saved = store.mutate(create(initial.clone())).await.unwrap();
    let template = store.movement_templates().await.unwrap().remove(0);
    assert_eq!(template.id.to_string(), saved);
    assert_eq!(template.version, 1);
    assert_eq!(template.draft.name, "Recaudación diaria");
    let mut duplicate = initial.clone();
    duplicate.name = "RECAUDACIÓN DIARIA".into();
    assert!(store
        .mutate(create(duplicate))
        .await
        .unwrap_err()
        .contains("ese nombre"));
    let mut second = Store::open(store.data_dir.clone()).await.unwrap();
    let variable = MovementTemplateDraft {
        fixed_cents: None,
        allocations: vec![],
        ..initial.clone()
    };
    let edit = Action::SaveMovementTemplate {
        id: Some(template.id),
        version: Some(1),
        draft: variable.clone(),
    };
    store.mutate(edit.clone()).await.unwrap();
    assert!(second
        .mutate(edit)
        .await
        .unwrap_err()
        .starts_with("NEXORA_CONFLICT:"));
    second.conn.close().await.unwrap();

    store
        .mutate(Action::SaveBox {
            cash_box: CashBox {
                id: "2".into(),
                name: "Caja 2".into(),
                active: false,
            },
        })
        .await
        .unwrap();
    let unavailable = MovementTemplateDraft {
        name: "Otra recaudación".into(),
        ..variable.clone()
    };
    assert!(store
        .mutate(create(unavailable))
        .await
        .unwrap_err()
        .contains("cajas activas"));
    let adjustment = MovementTemplateDraft {
        name: "Ajuste".into(),
        kind: Kind::AdjustmentPositive,
        ..variable
    };
    assert!(store.mutate(create(adjustment)).await.is_err());
    let copy = store
        .backup(dir.path().join("manual"), false)
        .await
        .unwrap();
    let stale_delete = Action::DeleteMovementTemplate {
        id: template.id,
        version: 1,
    };
    assert!(store
        .mutate(stale_delete)
        .await
        .unwrap_err()
        .starts_with("NEXORA_CONFLICT:"));
    store
        .mutate(Action::DeleteMovementTemplate {
            id: template.id,
            version: 2,
        })
        .await
        .unwrap();
    assert!(store.movement_templates().await.unwrap().is_empty());
    store.restore(copy.path.into()).await.unwrap();
    let restored = store.movement_templates().await.unwrap().remove(0);
    assert_eq!(restored.id, template.id);
    assert_eq!(restored.version, 2);
    assert_eq!(restored.draft.boxes, ["1", "2"]);
    assert_eq!(restored.draft.fixed_cents, None);
    assert!(store.entries().await.unwrap().is_empty());
}

#[tokio::test]
async fn cash_counts_keep_their_snapshot_and_retry_an_adjustment_only_once() {
    let directory = tempfile::tempdir().unwrap();
    let mut store = Store::open(directory.path().join("data")).await.unwrap();
    let local_date = chrono::Local::now().date_naive();
    let date = local_date.to_string();
    let mut setup_settings = settings(&directory);
    setup_settings.opening_date = local_date.pred_opt().unwrap().to_string();
    store
        .mutate(Action::Initialize {
            settings: setup_settings,
            boxes: default_boxes(),
            confirm_zero: false,
        })
        .await
        .unwrap();
    let future = local_date.succ_opt().unwrap().to_string();
    save(&mut store, entry(&future, Kind::Expense, "5000")).await;
    let source = save(&mut store, entry(&date, Kind::OtherIncome, "1000")).await;
    store
        .mutate(Action::VoidEntry {
            id: source,
            version: 1,
            voided: true,
        })
        .await
        .unwrap();
    let snapshot = store.cash_count_snapshot().await.unwrap();
    assert_eq!(snapshot.expected_cents, "45000");
    let exact = CashCountDraft {
        id: snapshot.id,
        date: date.clone(),
        expected_cents: snapshot.expected_cents,
        counted_cents: "45000".into(),
        denominations: Some(vec![
            CashDenomination {
                cents: 20000,
                quantity: 2,
            },
            CashDenomination {
                cents: 5000,
                quantity: 1,
            },
        ]),
        adjustment_reason: None,
    };
    let mut invalid = exact.clone();
    invalid.counted_cents = "44999".into();
    assert!(store
        .mutate(Action::RecordCashCount { draft: invalid })
        .await
        .is_err());
    store
        .mutate(Action::RecordCashCount {
            draft: exact.clone(),
        })
        .await
        .unwrap();
    let mut shortage = CashCountDraft {
        id: uuid::Uuid::new_v4(),
        denominations: None,
        counted_cents: "43000".into(),
        adjustment_reason: Some("Recuento final de prueba".into()),
        ..exact.clone()
    };
    save(&mut store, entry(&date, Kind::Expense, "1000")).await;
    assert!(store
        .mutate(Action::RecordCashCount {
            draft: shortage.clone()
        })
        .await
        .unwrap_err()
        .starts_with("NEXORA_CONFLICT:"));
    shortage.expected_cents = "44000".into();
    let daily = store
        .view(Query {
            from: date.clone(),
            to: date.clone(),
            ..Query::default()
        })
        .await
        .unwrap();
    let current = store.cash_count_snapshot().await.unwrap();
    assert_eq!(current.expected_cents, shortage.expected_cents);
    assert_eq!(current.expected_cents, daily.totals.closing_cents);
    sqlx::query("CREATE TRIGGER failure BEFORE INSERT ON cash_counts BEGIN SELECT RAISE(ABORT, 'ficticio'); END")
        .execute(&mut store.conn).await.unwrap();
    assert!(store
        .mutate(Action::RecordCashCount {
            draft: shortage.clone()
        })
        .await
        .is_err());
    assert_eq!(
        store.cash_count_snapshot().await.unwrap().expected_cents,
        "44000"
    );
    assert_eq!(store.cash_count_history(None).await.unwrap().items.len(), 1);
    sqlx::query("DROP TRIGGER failure")
        .execute(&mut store.conn)
        .await
        .unwrap();
    let action = Action::RecordCashCount { draft: shortage };
    let id = store.mutate(action.clone()).await.unwrap();
    assert_eq!(store.mutate(action).await.unwrap(), id);
    assert_eq!(
        store.cash_count_snapshot().await.unwrap().expected_cents,
        "43000"
    );
    let surplus = CashCountDraft {
        id: uuid::Uuid::new_v4(),
        date,
        expected_cents: "43000".into(),
        counted_cents: "43100".into(),
        denominations: None,
        adjustment_reason: Some("Sobrante conciliado".into()),
    };
    store
        .mutate(Action::RecordCashCount { draft: surplus })
        .await
        .unwrap();
    let history = store.cash_count_history(None).await.unwrap().items;
    assert_eq!(history.len(), 3);
    assert_eq!(history[2].details, exact);
    let adjustment = history[1].adjustment_entry_id.clone().unwrap();
    assert_eq!(
        store
            .entries()
            .await
            .unwrap()
            .iter()
            .filter(|row| row.kind.is_adjustment())
            .count(),
        2
    );
    store
        .mutate(Action::VoidEntry {
            id: adjustment,
            version: 1,
            voided: true,
        })
        .await
        .unwrap();
    assert!(store.cash_count_history(None).await.unwrap().items[1].adjustment_voided);
    let copy = store
        .backup(directory.path().join("copy"), false)
        .await
        .unwrap();
    let mut restored = Store::open(directory.path().join("other")).await.unwrap();
    restored.restore(copy.path.into()).await.unwrap();
    let restored_history = restored.cash_count_history(None).await.unwrap().items;
    assert_eq!(restored_history.len(), 3);
    assert_eq!(restored_history[2].details, exact);
    assert!(restored_history[1].adjustment_voided);
}

#[tokio::test]
async fn hidden_save_returns_its_exact_id_and_intermediate_balance() {
    let (_directory, mut store) = setup().await;
    save(&mut store, entry("2026-11-05", Kind::OtherIncome, "60000")).await;
    let view = store
        .mutate_and_view(
            Action::SaveEntry {
                entry: entry("2026-11-03", Kind::Expense, "50000"),
                before_id: None,
                after_id: None,
            },
            Query {
                from: "2026-11-05".into(),
                to: "2026-11-05".into(),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(view.entries.len(), 1);
    let saved = store.entries().await.unwrap().remove(0);
    assert_eq!(view.saved_id.as_deref(), Some(saved.id.as_str()));
    assert_eq!(view.saved_balance_cents.as_deref(), Some("-5000"));
    assert_eq!(view.totals.closing_cents, "55000");
}

#[tokio::test]
async fn daily_report_preserves_real_closings_on_days_without_activity() {
    let (_directory, mut store) = setup().await;
    save(&mut store, entry("2026-11-03", Kind::OtherIncome, "30000")).await;
    save(&mut store, entry("2026-12-03", Kind::Expense, "2400")).await;
    let query = Query {
        from: "2026-12-01".into(),
        to: "2026-12-05".into(),
        show_empty: true,
        ..Default::default()
    };
    let report = store.report(query, None, "daily").await.unwrap();
    let closings: Vec<_> = report
        .days
        .iter()
        .rev()
        .map(|day| day.closing_cents.as_str())
        .collect();
    assert_eq!(closings, ["75000", "75000", "72600", "72600", "72600"]);
    assert_eq!(report.totals.closing_cents, "72600");
    assert_eq!(report.days[0].outgoing_cents, "0");
    let full = store
        .view(Query {
            show_empty: true,
            ..Default::default()
        })
        .await
        .unwrap();
    assert!(full.days.iter().any(|day| day.date == "2026-11-02"));
}

#[tokio::test]
async fn reported_voided_rows_are_visible_without_affecting_money() {
    let (_directory, mut store) = setup().await;
    let id = save(&mut store, entry("2026-11-03", Kind::Expense, "2400")).await;
    store
        .mutate(Action::VoidEntry {
            id: id.clone(),
            version: 1,
            voided: true,
        })
        .await
        .unwrap();
    let query = Query {
        include_voided: true,
        ..Default::default()
    };
    let visible = store.view(query.clone()).await.unwrap();
    assert_eq!(visible.days[0].count, 1);
    for report in [
        store.report(query, None, "detailed").await.unwrap(),
        store
            .report(Query::default(), Some(vec![id]), "custom")
            .await
            .unwrap(),
    ] {
        assert!(report.entries[0].entry.voided);
        assert_eq!(report.entries[0].balance_cents, "45000");
        assert_eq!(report.totals.query_outgoing_cents, "0");
    }
}

#[tokio::test]
async fn book_suggestions_keep_unique_recent_concepts_across_filters_and_edits() {
    let (_directory, mut store) = setup().await;
    sqlx::query(
        "WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n < 800)
         INSERT INTO journal_entries(id,date,position,kind,concept,cents,category,notes,
            allocated,voided,version,created_at,updated_at)
         SELECT printf('test-%04d',n),'2026-11-02',n,'other_income',
            CASE WHEN n > 250 THEN 'Repetido' ELSE printf('Concepto %03d',n) END,
            1,'Original','',0,0,1,'','' FROM numbers",
    )
    .execute(&mut store.conn)
    .await
    .unwrap();
    let query = Query {
        from: "2026-11-03".into(),
        ..Default::default()
    };
    let view = store.view(query.clone()).await.unwrap();
    assert!(view.entries.is_empty());
    assert_eq!(view.categories, ["Original"]);
    let expected: Vec<_> = std::iter::once("Repetido".to_owned())
        .chain((52..=250).rev().map(|n| format!("Concepto {n:03}")))
        .collect();
    assert_eq!(view.concepts, expected);

    sqlx::query("UPDATE journal_entries SET concept=id, category='Nueva' WHERE position > 550")
        .execute(&mut store.conn)
        .await
        .unwrap();
    let updated = store.view(query.clone()).await.unwrap();
    assert_eq!(updated.categories, ["Nueva", "Original"]);
    let expected: Vec<_> = (601..=800).rev().map(|n| format!("test-{n:04}")).collect();
    assert_eq!(updated.concepts, expected);
    assert_eq!(store.view(query.clone()).await.unwrap().concepts, expected);

    // Keep the most recent index pages full of repetitions so the grouped
    // fallback must resolve position and ID ties on the older dates.
    sqlx::query(
        "WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n < 4096)
         INSERT INTO journal_entries(id,date,position,kind,concept,cents,created_at,updated_at)
         SELECT printf('repeat-%04d',n),'2026-11-03',n,'other_income','Repetido',1,'','' FROM numbers",
    )
    .execute(&mut store.conn)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE journal_entries SET position=CASE
            WHEN id='test-0800' THEN 9223372036854775807
            WHEN id='test-0799' THEN -9223372036854775808
            ELSE 0 END WHERE date='2026-11-02'",
    )
    .execute(&mut store.conn)
    .await
    .unwrap();
    let expected: Vec<String> = sqlx::query_scalar(
        "SELECT concept FROM (
            SELECT concept,date,position,id,ROW_NUMBER() OVER(
                PARTITION BY concept ORDER BY date DESC,position DESC,id DESC
            ) AS rank FROM journal_entries
         ) WHERE rank=1 ORDER BY date DESC,position DESC,id DESC LIMIT 200",
    )
    .fetch_all(&mut store.conn)
    .await
    .unwrap();
    assert_eq!(store.view(query).await.unwrap().concepts, expected);
}

#[tokio::test]
async fn prepared_restore_keeps_wal_contents_and_freezes_the_preview() {
    let (directory, mut target) = setup().await;
    let original = target
        .backup(directory.path().join("baseline"), false)
        .await
        .unwrap();
    let source_dir = directory.path().join("source");
    std::fs::create_dir(&source_dir).unwrap();
    let source_path = source_dir.join("nexora.sqlite");
    std::fs::copy(original.path, &source_path).unwrap();
    let mut source = Store::open(source_dir).await.unwrap();
    let mut incoming = entry("2026-11-03", Kind::OtherIncome, "30000");
    incoming.concept = "Desde la copia".into();
    incoming.category = "Restaurada".into();
    let first = save(&mut source, incoming).await;
    assert!(source_path.with_extension("sqlite-wal").is_file());
    let candidate = PreparedRestore::new(&target.data_dir, &source_path)
        .await
        .unwrap();
    save(&mut source, entry("2026-11-04", Kind::Expense, "2400")).await;
    assert_eq!(source.entries().await.unwrap().len(), 2);
    let previous = target.view(Query::default()).await.unwrap();
    assert!(previous.concepts.is_empty() && previous.categories.is_empty());
    target.restore_prepared(&candidate).await.unwrap();
    let rows = target.entries().await.unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, first);
    let restored = target.view(Query::default()).await.unwrap();
    assert_eq!(restored.concepts, ["Desde la copia"]);
    assert_eq!(restored.categories, ["Restaurada"]);
}

#[tokio::test]
async fn incompatible_copy_and_interrupted_recovery_preserve_the_original_book() {
    let (directory, mut store) = setup().await;
    let id = save(&mut store, entry("2026-11-03", Kind::OtherIncome, "30000")).await;
    let copy = store
        .backup(directory.path().join("backup"), false)
        .await
        .unwrap();
    let mut probe = <sqlx::SqliteConnection as sqlx::Connection>::connect_with(
        &sqlx::sqlite::SqliteConnectOptions::new().filename(&copy.path),
    )
    .await
    .unwrap();
    sqlx::query("DROP TABLE _sqlx_migrations")
        .execute(&mut probe)
        .await
        .unwrap();
    <sqlx::SqliteConnection as sqlx::Connection>::close(probe)
        .await
        .unwrap();
    assert!(
        PreparedRestore::new(&store.data_dir, std::path::Path::new(&copy.path))
            .await
            .is_err()
    );

    let data = store.data_dir.clone();
    <sqlx::SqliteConnection as sqlx::Connection>::close(store.conn)
        .await
        .unwrap();
    let attempt = uuid::Uuid::new_v4();
    let rescue = data
        .join("recovery")
        .join(format!("previo-arranque-{attempt}"));
    std::fs::create_dir_all(&rescue).unwrap();
    std::fs::write(
        data.join("startup-recovery.json"),
        serde_json::to_vec(&attempt).unwrap(),
    )
    .unwrap();
    std::fs::copy(copy.path, rescue.join("candidate.sqlite")).unwrap();
    std::fs::rename(data.join("nexora.sqlite"), rescue.join("nexora.sqlite")).unwrap();
    let mut reopened = Store::open(data.clone()).await.unwrap();
    assert_eq!(reopened.entries().await.unwrap()[0].id, id);
    assert!(!data.join("startup-recovery.json").exists());
}

#[tokio::test]
async fn backup_failure_survives_restart_and_presentation_preferences_remain_editable() {
    let (directory, mut store) = setup().await;
    let mut config = settings(&directory);
    std::fs::remove_dir(&config.backup_dir).unwrap();
    std::fs::write(&config.backup_dir, "Destino inaccesible simulado").unwrap();
    let action = Action::SaveEntry {
        entry: entry("2026-11-03", Kind::OtherIncome, "30000"),
        before_id: None,
        after_id: None,
    };
    assert!(store.mutate(action).await.is_err());
    let data_dir = store.data_dir.clone();
    <sqlx::SqliteConnection as sqlx::Connection>::close(store.conn)
        .await
        .unwrap();
    let mut store = Store::open(data_dir).await.unwrap();
    assert!(store
        .view(Query::default())
        .await
        .unwrap()
        .backup_error
        .is_some());
    config.check_updates = true;
    store
        .mutate(Action::SaveSettings { settings: config })
        .await
        .unwrap();
    let preferences = Action::SaveReportPreferences {
        preferences: ReportPreferencesPatch {
            kind: Some("daily".into()),
            paper: Some("A3".into()),
            landscape: Some(false),
            corporate: Some(false),
            notes: Some(true),
            breakdown: Some(false),
        },
    };
    store.mutate(preferences.clone()).await.unwrap();
    store.mutate(preferences).await.unwrap();
    assert_eq!(
        store
            .history(None)
            .await
            .unwrap()
            .iter()
            .filter(|event| event.action == "preferencias de informe")
            .count(),
        1
    );
    assert!(store
        .view(Query::default())
        .await
        .unwrap()
        .backup_error
        .is_some());
}

#[tokio::test]
async fn report_preferences_merge_partial_changes_and_keep_the_existing_profile() {
    let (_directory, mut store) = setup().await;
    let save = |preferences: serde_json::Value| -> Action {
        serde_json::from_value(serde_json::json!({
            "type": "save_report_preferences", "preferences": preferences,
        }))
        .unwrap()
    };
    store.mutate(save(serde_json::json!({}))).await.unwrap();
    assert_eq!(store.report_preferences().await.unwrap(), None);

    store
        .mutate(save(serde_json::json!({ "notes": true })))
        .await
        .unwrap();
    assert_eq!(
        store.report_preferences().await.unwrap().unwrap(),
        ReportPreferences {
            notes: true,
            ..ReportPreferences::default()
        }
    );

    store
        .mutate(save(serde_json::json!({
            "kind": "monthly", "paper": "A3", "landscape": true,
            "corporate": false, "notes": true, "breakdown": true,
        })))
        .await
        .unwrap();
    store
        .mutate(save(serde_json::json!({ "notes": false })))
        .await
        .unwrap();
    assert!(store
        .mutate(save(serde_json::json!({ "paper": "A7", "notes": true })))
        .await
        .is_err());
    assert_eq!(
        store.report_preferences().await.unwrap().unwrap(),
        ReportPreferences {
            kind: "monthly".into(),
            paper: "A3".into(),
            landscape: true,
            corporate: false,
            notes: false,
            breakdown: true,
        }
    );
}

#[tokio::test]
async fn history_paginates_by_id_without_losing_older_events() {
    let (_directory, mut store) = setup().await;
    sqlx::query("WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 1000) INSERT INTO audit_events(occurred_at, action) SELECT '2026-11-01T00:00:00Z', 'test' FROM n")
        .execute(&mut store.conn).await.unwrap();
    let mut before = None;
    let mut total = 0;
    loop {
        let events = store.history_page(None, before).await.unwrap();
        let Some(last) = events.last() else {
            break;
        };
        assert!(before.is_none_or(|before| events[0].id < before));
        before = Some(last.id);
        total += events.len();
    }
    assert_eq!(total, 1001);
}
fn settings(dir: &TempDir) -> Settings {
    Settings {
        business: "Negocio de prueba".into(),
        opening_date: "2026-11-01".into(),
        opening_cents: "45000".into(),
        backup_dir: dir.path().join("copias").to_string_lossy().into(),
        retention: 30,
        check_updates: false,
    }
}
async fn setup() -> (TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path().join("data")).await.unwrap();
    store
        .mutate(Action::Initialize {
            settings: settings(&dir),
            boxes: default_boxes(),
            confirm_zero: false,
        })
        .await
        .unwrap();
    (dir, store)
}
fn entry(date: &str, kind: Kind, cents: &str) -> Entry {
    Entry {
        id: "".into(),
        date: date.into(),
        position: 0,
        kind,
        concept: "Movimiento de prueba".into(),
        cents: cents.into(),
        category: "".into(),
        notes: "".into(),
        boxes: vec![],
        allocations: vec![],
        allocated: false,
        voided: false,
        version: 0,
        created_at: "".into(),
        updated_at: "".into(),
    }
}

#[tokio::test]
async fn saving_checks_intermediate_balances_if_the_sum_of_amounts_overflows() {
    let (directory, mut store) = setup().await;
    store
        .backup(directory.path().join("backups"), true)
        .await
        .unwrap();
    // Scale up two fixture rows to reach the i64 limit without a million entries.
    sqlx::query(
        "INSERT INTO journal_entries(id,date,position,kind,concept,cents,created_at,updated_at)
         VALUES ('large-in','2026-11-03',1,'other_income','Entrada',?1,'',''),
                ('large-out','2026-11-04',1,'expense','Salida',?1,'','')",
    )
    .bind(i64::MAX - 45_001)
    .execute(&mut store.conn)
    .await
    .unwrap();

    let contribution = Action::SaveEntry {
        entry: entry("2026-11-02", Kind::OtherIncome, "1"),
        before_id: None,
        after_id: None,
    };
    let saved = store.mutate(contribution.clone()).await.unwrap();
    let rejected = store.mutate(contribution).await.unwrap_err();
    assert!(rejected.starts_with("saldo:"));

    let entries = store.entries().await.unwrap();
    assert_eq!(entries.len(), 3);
    assert_eq!(entries[0].id, saved);
    let changes = store.history(None).await.unwrap();
    assert_eq!(
        changes
            .iter()
            .filter(|change| change.action == "creación")
            .count(),
        1
    );
}

fn collection(date: &str, cents: &str, split: bool) -> Entry {
    let mut e = entry(date, Kind::Collection, cents);
    e.boxes = vec!["1".into(), "2".into()];
    e.allocated = split;
    if split {
        e.allocations = vec![
            Allocation {
                box_id: "1".into(),
                cents: "17500".into(),
            },
            Allocation {
                box_id: "2".into(),
                cents: "12500".into(),
            },
        ];
    }
    e
}
async fn save(store: &mut Store, e: Entry) -> String {
    store
        .mutate(Action::SaveEntry {
            entry: e,
            before_id: None,
            after_id: None,
        })
        .await
        .unwrap()
}

#[tokio::test]
async fn history_recovers_only_selected_values_and_refuses_a_stale_preview() {
    let (_dir, mut store) = setup().await;
    let mut original = entry("2026-11-03", Kind::Expense, "1000");
    original.concept = "Comisión inicial".into();
    let id = save(&mut store, original).await;
    let mut changed = store.entries().await.unwrap().remove(0);
    changed.cents = "2500".into();
    changed.concept = "Comisión revisada".into();
    changed.notes = "Conservar estas observaciones".into();
    changed.date = "2026-11-05".into();
    save(&mut store, changed).await;
    let found = store
        .query_history(HistoryQuery {
            text: "COMISION INICIAL".into(),
            actions: vec!["edición".into()],
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(found.items.len(), 1);
    let edit = &found.items[0].event;
    let change_time = chrono::DateTime::parse_from_rfc3339(&edit.occurred_at).unwrap();
    for day in ["2026-11-03", "2026-11-05"] {
        let dated = store
            .query_history(HistoryQuery {
                accounting_date: Some(day.into()),
                actions: vec!["edición".into()],
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(dated.items.len(), 1);
        assert_eq!(dated.items[0].event.id, edit.id);
    }
    let at_change = store
        .query_history(HistoryQuery {
            from: Some((change_time - chrono::Duration::seconds(1)).to_rfc3339()),
            until: Some((change_time + chrono::Duration::seconds(1)).to_rfc3339()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert!(at_change.items.iter().any(|item| item.event.id == edit.id));
    let before_change = store
        .query_history(HistoryQuery {
            until: Some((change_time - chrono::Duration::seconds(1)).to_rfc3339()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert!(!before_change
        .items
        .iter()
        .any(|item| item.event.id == edit.id));
    let selection = HistoryRecoverySelection {
        entry_id: id.clone(),
        event_id: edit.id,
        side: HistorySide::Before,
        fields: vec![HistoryField::Amount],
    };
    let stale = store
        .preview_history_recovery(selection.clone())
        .await
        .unwrap();
    assert_eq!(stale.delta_cents, "1500");
    let mut current = store.entries().await.unwrap().remove(0);
    current.category = "Servicios".into();
    save(&mut store, current).await;
    let request = Action::RecoverHistory {
        request: HistoryRecoveryRequest {
            selection: selection.clone(),
            preview: stale.preview,
        },
    };
    assert!(store
        .mutate(request)
        .await
        .unwrap_err()
        .starts_with("NEXORA_CONFLICT:"));
    let review = store
        .preview_history_recovery(selection.clone())
        .await
        .unwrap();
    assert_eq!(review.proposed.notes, "Conservar estas observaciones");
    assert_eq!(review.proposed.category, "Servicios");
    let book = store
        .mutate_and_view(
            Action::RecoverHistory {
                request: HistoryRecoveryRequest {
                    selection,
                    preview: review.preview,
                },
            },
            Query::default(),
        )
        .await
        .unwrap();
    assert_eq!(book.totals.closing_cents, "44000");
    assert_eq!(book.entries[0].entry.concept, "Comisión revisada");
    assert_eq!(book.entries[0].entry.date, "2026-11-05");
    let history = store.history(Some(id)).await.unwrap();
    assert_eq!(history[0].action, "recuperación de valores");
    assert_eq!(
        history[0].context.as_ref().unwrap().restored_from,
        Some(edit.id)
    );
    let date = HistoryRecoverySelection {
        entry_id: book.entries[0].entry.id.clone(),
        event_id: edit.id,
        side: HistorySide::Before,
        fields: vec![HistoryField::Date],
    };
    let review = store.preview_history_recovery(date.clone()).await.unwrap();
    assert_eq!(review.delta_cents, "0");
    store
        .mutate(Action::RecoverHistory {
            request: HistoryRecoveryRequest {
                selection: date,
                preview: review.preview,
            },
        })
        .await
        .unwrap();
    let book = store
        .view(Query {
            from: "2026-11-04".into(),
            to: "2026-11-04".into(),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(book.totals.opening_cents, "44000");
}

#[tokio::test]
async fn recovering_a_date_reviews_the_actual_order_and_rejects_a_changed_destination() {
    let (_dir, mut store) = setup().await;
    let original_date = "2026-11-03";
    let moved_date = "2026-11-05";
    let id = save(&mut store, entry(original_date, Kind::Expense, "1000")).await;
    for _ in 0..2 {
        save(&mut store, entry(original_date, Kind::Expense, "100")).await;
    }
    let mut changed = store.entries().await.unwrap().remove(0);
    changed.date = moved_date.into();
    save(&mut store, changed).await;
    let edit = store.history(Some(id.clone())).await.unwrap().remove(0);
    let selection = HistoryRecoverySelection {
        entry_id: id.clone(),
        event_id: edit.id,
        side: HistorySide::Before,
        fields: vec![HistoryField::Date],
    };
    let review = store
        .preview_history_recovery(selection.clone())
        .await
        .unwrap();
    assert_eq!(review.proposed.position, 4);
    save(&mut store, entry(original_date, Kind::Expense, "100")).await;
    let result = store
        .mutate(Action::RecoverHistory {
            request: HistoryRecoveryRequest {
                selection: selection.clone(),
                preview: review.preview,
            },
        })
        .await;
    assert!(result.unwrap_err().starts_with("NEXORA_CONFLICT:"));
    let fresh = store
        .preview_history_recovery(selection.clone())
        .await
        .unwrap();
    assert_eq!(fresh.proposed.position, 5);
    store
        .mutate(Action::RecoverHistory {
            request: HistoryRecoveryRequest {
                selection,
                preview: fresh.preview,
            },
        })
        .await
        .unwrap();
    let saved = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|row| row.id == id)
        .unwrap();
    assert_eq!(saved.date, original_date);
    assert_eq!(saved.position, fresh.proposed.position);
}

#[tokio::test]
async fn history_search_matches_composed_and_decomposed_spanish_text() {
    let (_dir, mut store) = setup().await;
    let mut payment = entry("2026-11-03", Kind::Expense, "1000");
    payment.concept = "Comisio\u{301}n del nin\u{303}o y del pingu\u{308}ino".into();
    let id = save(&mut store, payment).await;
    let mut updated = store.entries().await.unwrap().remove(0);
    updated.concept = "Cobro revisado".into();
    save(&mut store, updated).await;
    for text in [
        "COMISIÓN DEL NIÑO Y DEL PINGÜINO",
        "comision del niño y del pinguino",
        "comisio\u{301}n del nin\u{303}o",
        "del nin\u{303}o y del pingu\u{308}ino",
    ] {
        let page = store
            .query_history(HistoryQuery {
                text: text.into(),
                actions: vec!["edición".into()],
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(page.items.len(), 1, "{text}");
        assert_eq!(page.items[0].event.entry_id.as_deref(), Some(id.as_str()));
    }
    let different = store
        .query_history(HistoryQuery {
            text: "comision del nino".into(),
            ..Default::default()
        })
        .await
        .unwrap();
    assert!(different.items.is_empty());
}

#[tokio::test]
async fn void_and_unvoid_history_matches_the_persisted_version() {
    let (_dir, mut store) = setup().await;
    let id = save(&mut store, entry("2026-11-03", Kind::Expense, "1000")).await;
    for (version, voided) in [(1, true), (2, false)] {
        store
            .mutate(Action::VoidEntry {
                id: id.clone(),
                version,
                voided,
            })
            .await
            .unwrap();
        let movement = store.entries().await.unwrap().remove(0);
        let audit = store.history(Some(id.clone())).await.unwrap().remove(0);
        let historical: Entry = serde_json::from_str(audit.after_json.as_deref().unwrap()).unwrap();
        assert_eq!(historical.updated_at, movement.updated_at);
        assert_eq!(historical.version, movement.version);
        assert_eq!(historical.voided, movement.voided);
    }
}

#[tokio::test]
async fn history_collapses_reordering_paginates_and_keeps_historical_box_names() {
    let (_dir, mut store) = setup().await;
    let first = save(&mut store, collection("2026-11-03", "30000", true)).await;
    let last = save(&mut store, entry("2026-11-03", Kind::Expense, "500")).await;
    store
        .mutate(Action::MoveEntry {
            id: last.clone(),
            version: 1,
            before_id: Some(first.clone()),
            after_id: None,
        })
        .await
        .unwrap();
    let order = store
        .query_history(HistoryQuery {
            actions: vec!["orden".into()],
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(order.items.len(), 1);
    assert_eq!(
        order.items[0].event.entry_id.as_deref(),
        Some(last.as_str())
    );
    assert_eq!(order.items[0].affected_count, 2);
    assert_eq!(
        store
            .history_order(order.items[0].event.operation_id.as_deref().unwrap())
            .await
            .unwrap()
            .len(),
        2
    );
    let initial = store.history(Some(first.clone())).await.unwrap();
    assert_eq!(initial[0].action, "orden");
    let creation = &initial[1];
    store
        .mutate(Action::SaveBox {
            cash_box: CashBox {
                id: "1".into(),
                name: "Caja renombrada".into(),
                active: true,
            },
        })
        .await
        .unwrap();
    assert_eq!(
        creation.context.as_ref().unwrap().boxes.as_ref().unwrap()["1"],
        "Caja 1"
    );
    let mut updated = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|row| row.id == first)
        .unwrap();
    updated.cents = "35000".into();
    updated.allocations[0].cents = "22500".into();
    save(&mut store, updated).await;
    let selection = HistoryRecoverySelection {
        entry_id: first,
        event_id: creation.id,
        side: HistorySide::After,
        fields: vec![HistoryField::Amount],
    };
    assert!(store
        .preview_history_recovery(selection.clone())
        .await
        .unwrap_err()
        .contains("desglose"));
    let preview = store
        .preview_history_recovery(HistoryRecoverySelection {
            fields: vec![HistoryField::Cash],
            ..selection
        })
        .await
        .unwrap();
    assert_eq!(preview.proposed.cents, "30000");
    assert_eq!(preview.proposed.allocations[0].cents, "17500");
    for _ in 0..50 {
        save(&mut store, entry("2026-11-04", Kind::OtherIncome, "100")).await;
    }
    let page = store.query_history(HistoryQuery::default()).await.unwrap();
    assert_eq!(page.items.len(), 50);
    let by_box = store
        .query_history(HistoryQuery {
            box_id: Some("1".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(by_box.items.len(), 4);
    assert!(by_box.next_before.is_none());
    assert!(by_box.items.iter().any(|item| item.event.action == "caja"));
    assert!(by_box
        .items
        .iter()
        .any(|item| item.event.id == order.items[0].event.id));
    let older = store
        .query_history(HistoryQuery {
            before: page.next_before,
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(older.items.len(), 6);
    assert!(older.next_before.is_none());
    assert!(older.items[0].event.id < page.items[49].event.id);
}
#[tokio::test]
async fn grouped_and_individual_totals_are_exact() {
    let (_dir, mut store) = setup().await;
    let id = save(&mut store, collection("2026-11-06", "30000", true)).await;
    save(&mut store, entry("2026-11-06", Kind::Expense, "2400")).await;
    let book = store.view(Query::default()).await.unwrap();
    assert_eq!(book.totals.closing_cents, "72600");
    assert_eq!(book.totals.income_cents, "30000");
    let one = store
        .view(Query {
            boxes: vec!["1".into()],
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(one.totals.query_income_cents, "17500");
    assert_eq!(one.entries[0].query_cents.as_deref(), Some("17500"));
    assert_eq!(one.totals.closing_cents, "72600");
    // The PDF is built from this same report shape: the filtered row and its
    // totals show the box share, while cents keeps the real movement amount.
    let report = store
        .report(one.query.clone(), None, "custom")
        .await
        .unwrap();
    let row = report.entries.iter().find(|e| e.entry.id == id).unwrap();
    assert_eq!(row.entry.cents, "30000");
    assert_eq!(row.query_cents.as_deref(), Some("17500"));
    assert_eq!(report.totals.query_income_cents, "17500");
    assert_eq!(report.totals.closing_cents, "72600");
}
#[tokio::test]
async fn box_and_amount_filters_use_the_attributed_amount_in_ledger_and_reports() {
    let (_directory, mut store) = setup().await;
    let attributed = save(&mut store, collection("2026-11-06", "30000", true)).await;
    let pending = save(&mut store, collection("2026-11-06", "30000", false)).await;
    for (boxes, min, max, expected, total) in [
        (
            vec!["1"],
            "",
            "",
            vec![attributed.clone(), pending.clone()],
            "17500",
        ),
        (
            vec!["1"],
            "17500",
            "17500",
            vec![attributed.clone()],
            "17500",
        ),
        (vec!["1"], "20000", "", vec![], "0"),
        (
            vec!["1", "2"],
            "30000",
            "30000",
            vec![attributed, pending],
            "60000",
        ),
    ] {
        let q = Query {
            boxes: boxes.into_iter().map(str::to_owned).collect(),
            min_cents: min.into(),
            max_cents: max.into(),
            ..Default::default()
        };
        for result in [
            store.view(q.clone()).await.unwrap(),
            store.report(q, None, "daily").await.unwrap(),
        ] {
            let ids: Vec<_> = result
                .entries
                .iter()
                .map(|row| row.entry.id.clone())
                .collect();
            assert_eq!(ids, expected);
            assert_eq!(result.totals.query_income_cents, total);
            assert_eq!(result.totals.closing_cents, "105000");
        }
    }
}

#[tokio::test]
async fn unknown_split_never_invents_revenue() {
    let (_dir, mut store) = setup().await;
    let id = save(&mut store, collection("2026-11-06", "30000", false)).await;
    let one = store
        .view(Query {
            boxes: vec!["1".into()],
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(one.totals.query_income_cents, "0");
    assert!(one.entries[0].query_cents.is_none());
    assert_eq!(one.totals.pending_count, 1);
    let both = store
        .view(Query {
            boxes: vec!["1".into(), "2".into()],
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(both.totals.query_income_cents, "30000");
    assert_eq!(both.totals.closing_cents, "75000");
    let mut e = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == id)
        .unwrap();
    e.allocated = true;
    e.allocations = collection("2026-11-06", "30000", true).allocations;
    save(&mut store, e).await;
    let one = store
        .view(Query {
            boxes: vec!["1".into()],
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(one.totals.query_income_cents, "17500");
    assert_eq!(one.totals.closing_cents, "75000");
}
#[tokio::test]
async fn retroactive_edits_dates_and_order_update_all_balances() {
    let (_dir, mut store) = setup().await;
    let a = save(&mut store, collection("2026-11-06", "30000", true)).await;
    let b = save(&mut store, entry("2026-11-07", Kind::Expense, "2400")).await;
    let mut e = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == b)
        .unwrap();
    e.date = "2026-11-06".into();
    store
        .mutate(Action::SaveEntry {
            entry: e,
            before_id: Some(a.clone()),
            after_id: None,
        })
        .await
        .unwrap();
    let book = store.view(Query::default()).await.unwrap();
    assert_eq!(book.entries[0].balance_cents, "42600");
    assert_eq!(book.entries[1].balance_cents, "72600");
    assert_eq!(book.days.len(), 1);
    let mut e = book.entries[0].entry.clone();
    e.cents = "2500".into();
    save(&mut store, e).await;
    let book = store
        .view(Query {
            from: "2026-11-07".into(),
            to: "2026-11-08".into(),
            show_empty: true,
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(book.totals.opening_cents, "72500");
    assert_eq!(book.totals.closing_cents, "72500");
    assert!(book.days.iter().all(|d| d.closing_cents == "72500"));
}
#[tokio::test]
async fn validation_and_audits_are_atomic() {
    let (_dir, mut store) = setup().await;
    let mut invalid = collection("2026-11-06", "30001", true);
    assert!(store
        .mutate(Action::SaveEntry {
            entry: invalid.clone(),
            before_id: None,
            after_id: None
        })
        .await
        .is_err());
    assert!(store.entries().await.unwrap().is_empty());
    assert_eq!(store.history(None).await.unwrap().len(), 1);
    invalid.cents = "30000".into();
    invalid.date = "2026-10-31".into();
    assert!(store
        .mutate(Action::SaveEntry {
            entry: invalid,
            before_id: None,
            after_id: None
        })
        .await
        .is_err());
    let id = save(&mut store, entry("2026-11-06", Kind::Expense, "1")).await;
    assert!(store
        .mutate(Action::VoidEntry {
            id: id.clone(),
            version: 99,
            voided: true
        })
        .await
        .is_err());
    store
        .mutate(Action::VoidEntry {
            id: id.clone(),
            version: 1,
            voided: true,
        })
        .await
        .unwrap();
    assert_eq!(
        store
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "45000"
    );
    store
        .mutate(Action::VoidEntry {
            id: id.clone(),
            version: 2,
            voided: false,
        })
        .await
        .unwrap();
    assert_eq!(
        store
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "44999"
    );
    assert_eq!(store.history(Some(id)).await.unwrap().len(), 3);
}
#[tokio::test]
async fn reports_preserve_real_balances_but_sum_only_selected_rows() {
    let (_dir, mut store) = setup().await;
    let first = save(&mut store, collection("2026-11-04", "30000", true)).await;
    save(&mut store, entry("2026-11-05", Kind::Expense, "2400")).await;
    let last = save(&mut store, entry("2026-11-06", Kind::OtherIncome, "1000")).await;
    let report = store
        .report(Query::default(), Some(vec![first, last]), "custom")
        .await
        .unwrap();
    assert_eq!(report.entries.len(), 2);
    assert_eq!(report.totals.query_income_cents, "31000");
    assert_eq!(report.totals.query_outgoing_cents, "0");
    assert_eq!(report.entries[1].balance_cents, "73600");
    assert_eq!(report.days[0].opening_cents, "72600");
    let outgoing = store
        .report(Query::default(), None, "outgoing")
        .await
        .unwrap();
    assert_eq!(outgoing.entries.len(), 1);
    assert_eq!(outgoing.totals.query_outgoing_cents, "2400");
}
#[tokio::test]
async fn backup_restore_and_reopen_recover_complete_state() {
    let (dir, mut store) = setup().await;
    let id = save(&mut store, collection("2026-11-06", "30000", false)).await;
    store
        .mutate(Action::SaveReportPreferences {
            preferences: ReportPreferencesPatch {
                kind: Some("daily".into()),
                paper: Some("A3".into()),
                landscape: Some(true),
                corporate: Some(true),
                notes: Some(false),
                breakdown: Some(true),
            },
        })
        .await
        .unwrap();
    let copy = store
        .backup(dir.path().join("manual"), false)
        .await
        .unwrap();
    save(&mut store, entry("2026-11-07", Kind::Expense, "99999")).await;
    assert_eq!(store.entries().await.unwrap().len(), 2);
    store.restore(copy.path.into()).await.unwrap();
    assert_eq!(store.entries().await.unwrap().len(), 1);
    assert_eq!(
        store
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "75000"
    );
    assert_eq!(store.history(Some(id)).await.unwrap().len(), 1);
    let path = store.data_dir.clone();
    drop(store);
    let mut reopened = Store::open(path).await.unwrap();
    assert_eq!(reopened.entries().await.unwrap().len(), 1);
    assert_eq!(
        reopened.settings().await.unwrap().unwrap().business,
        "Negocio de prueba"
    );
    assert_eq!(
        reopened.report_preferences().await.unwrap().unwrap().paper,
        "A3"
    );
}
#[tokio::test]
async fn corrupt_restore_and_unavailable_backup_leave_data_untouched() {
    let (dir, mut store) = setup().await;
    let corrupt = dir.path().join("bad.sqlite");
    std::fs::write(&corrupt, b"not a database").unwrap();
    assert!(store.restore(corrupt).await.is_err());
    assert_eq!(
        store.settings().await.unwrap().unwrap().opening_cents,
        "45000"
    );
    let bad = dir.path().join("not-a-folder");
    std::fs::write(&bad, b"x").unwrap();
    let mut config = settings(&dir);
    config.backup_dir = bad.to_string_lossy().into();
    assert!(store
        .mutate(Action::SaveSettings { settings: config })
        .await
        .is_err());
    assert_eq!(
        store.settings().await.unwrap().unwrap().backup_dir,
        settings(&dir).backup_dir
    );
}
#[tokio::test]
async fn filters_and_empty_days_preserve_actual_cash() {
    let (_dir, mut store) = setup().await;
    save(&mut store, collection("2026-11-02", "30000", true)).await;
    save(&mut store, entry("2026-11-04", Kind::Expense, "2400")).await;
    let q = Query {
        from: "2026-11-01".into(),
        to: "2026-11-06".into(),
        text: "nonexistent".into(),
        show_empty: true,
        ..Default::default()
    };
    let book = store.view(q).await.unwrap();
    assert_eq!(book.totals.closing_cents, "72600");
    assert!(book.entries.is_empty());
    let day = book.days.iter().find(|d| d.date == "2026-11-05").unwrap();
    assert_eq!(day.closing_cents, "72600");
}
#[tokio::test]
async fn opening_changes_are_backed_up_and_adjustments_are_separate() {
    let (dir, mut store) = setup().await;
    save(
        &mut store,
        entry("2026-11-06", Kind::AdjustmentNegative, "1500"),
    )
    .await;
    let book = store.view(Query::default()).await.unwrap();
    assert_eq!(book.totals.income_cents, "0");
    assert_eq!(book.totals.outgoing_cents, "0");
    assert_eq!(book.totals.adjustment_cents, "-1500");
    assert_eq!(book.totals.closing_cents, "43500");
    let mut config = settings(&dir);
    config.opening_cents = "46000".into();
    store
        .mutate(Action::SaveSettings { settings: config })
        .await
        .unwrap();
    assert_eq!(
        store
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "44500"
    );
    let internal = std::fs::read_dir(store.data_dir.join("recovery"))
        .unwrap()
        .filter_map(|p| p.ok())
        .find(|p| {
            p.file_name()
                .to_string_lossy()
                .starts_with("nexora-internal-")
        })
        .unwrap();
    let backup = Store::inspect(&internal.path()).await.unwrap();
    assert_eq!(backup.entries, 1);
    // The preserved image contains the opening that preceded this edit.
    let mut conn = sqlx::SqliteConnection::connect_with(
        &sqlx::sqlite::SqliteConnectOptions::new()
            .filename(internal.path())
            .read_only(true),
    )
    .await
    .unwrap();
    let value: String = sqlx::query_scalar("SELECT value FROM settings WHERE id=1")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    let old: Settings = serde_json::from_str(&value).unwrap();
    assert_eq!(old.opening_cents, "45000");
}
#[test]
fn invalid_amounts_and_dates_are_rejected() {
    for invalid in [
        "-1",
        "0",
        "1.2",
        "9000000000001",
        "9999999999999999999999999",
    ] {
        assert!(amount(invalid, false).is_err(), "{invalid}");
    }
    for invalid in ["2026-02-30", "2026-1-01", "1899-12-31"] {
        assert!(date(invalid).is_err());
    }
    assert_eq!(amount("1", false).unwrap(), 1);
}

#[tokio::test]
async fn save_response_includes_the_first_movement_immediately() {
    let (_dir, mut store) = setup().await;
    let q = Query {
        from: "2026-11-01".into(),
        to: "2026-11-30".into(),
        ..Default::default()
    };
    let first = store
        .mutate_and_view(
            Action::SaveEntry {
                entry: collection("2026-11-06", "30000", true),
                before_id: None,
                after_id: None,
            },
            q.clone(),
        )
        .await
        .unwrap();
    assert_eq!(first.entries.len(), 1);
    assert_eq!(first.totals.closing_cents, "75000");
    let second = store
        .mutate_and_view(
            Action::SaveEntry {
                entry: entry("2026-11-06", Kind::Expense, "2400"),
                before_id: None,
                after_id: None,
            },
            q,
        )
        .await
        .unwrap();
    assert_eq!(second.entries.len(), 2);
    assert_eq!(second.totals.closing_cents, "72600");
}

#[test]
fn ten_thousand_movements_keep_exact_balances_and_filter_totals() {
    let directory = tempfile::tempdir().unwrap();
    let config = settings(&directory);
    let mut entries = Vec::with_capacity(10_000);
    let mut expected = 45_000i64;
    let mut expected_income = 0i64;
    let mut expected_outgoing = 0i64;
    for i in 0..10_000 {
        let cents = i % 997 + 1;
        let incoming = i % 3 != 0;
        let mut e = entry(
            "2026-11-06",
            if incoming {
                Kind::OtherIncome
            } else {
                Kind::Expense
            },
            &cents.to_string(),
        );
        e.id = format!("entry-{i}");
        e.position = i + 1;
        e.concept = format!("Operación {i}");
        if incoming {
            expected += cents;
            expected_income += cents;
        } else {
            expected -= cents;
            expected_outgoing += cents;
        }
        entries.push(e);
    }
    let book = build_view(
        Some(config.clone()),
        default_boxes(),
        entries.clone(),
        Query::default(),
        None,
        None,
    )
    .unwrap();
    assert_eq!(book.entries.len(), 10_000);
    assert_eq!(book.totals.closing_cents, expected.to_string());
    assert_eq!(book.totals.income_cents, expected_income.to_string());
    assert_eq!(book.totals.outgoing_cents, expected_outgoing.to_string());
    assert_eq!(
        book.entries.last().unwrap().balance_cents,
        expected.to_string()
    );
    let expenses = build_view(
        Some(config),
        default_boxes(),
        entries,
        Query {
            kind: "expense".into(),
            ..Default::default()
        },
        None,
        None,
    )
    .unwrap();
    assert_eq!(
        expenses.totals.query_outgoing_cents,
        expected_outgoing.to_string()
    );
    assert_eq!(expenses.totals.closing_cents, expected.to_string());
    assert_eq!(expenses.entries.len(), 3_334);
}

#[tokio::test]
async fn backup_retention_keeps_manual_copies_and_latest_automatic_copies() {
    let (directory, mut store) = setup().await;
    let mut config = settings(&directory);
    config.retention = 2;
    store
        .mutate(Action::SaveSettings {
            settings: config.clone(),
        })
        .await
        .unwrap();
    let destination = std::path::PathBuf::from(config.backup_dir);
    let manual = store.backup(destination.clone(), false).await.unwrap();
    let first = store.backup(destination.clone(), true).await.unwrap();
    std::thread::sleep(std::time::Duration::from_millis(1100));
    let second = store.backup(destination.clone(), true).await.unwrap();
    std::thread::sleep(std::time::Duration::from_millis(1100));
    let third = store.backup(destination.clone(), true).await.unwrap();
    assert!(!std::path::Path::new(&first.path).exists());
    assert!(std::path::Path::new(&second.path).exists());
    assert!(std::path::Path::new(&third.path).exists());
    assert!(std::path::Path::new(&manual.path).exists());
    Store::inspect(std::path::Path::new(&third.path))
        .await
        .unwrap();
}

#[tokio::test]
async fn zero_opening_requires_explicit_confirmation() {
    let directory = tempfile::tempdir().unwrap();
    let mut store = Store::open(directory.path().join("data")).await.unwrap();
    let mut config = settings(&directory);
    config.opening_cents = "0".into();
    assert!(store
        .mutate(Action::Initialize {
            settings: config.clone(),
            boxes: default_boxes(),
            confirm_zero: false
        })
        .await
        .is_err());
    assert!(store.settings().await.unwrap().is_none());
    assert!(store.boxes().await.unwrap().is_empty());
    store
        .mutate(Action::Initialize {
            settings: config,
            boxes: default_boxes(),
            confirm_zero: true,
        })
        .await
        .unwrap();
    assert_eq!(
        store
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .opening_cents,
        "0"
    );
}

// Invoked only by the parent test below in a separate process and temporary book.
// exit() deliberately skips connection/transaction destructors.
#[test]
#[ignore = "Subprocess helper for the abrupt-exit test"]
fn interrupted_writer_child() {
    let Ok(directory) = std::env::var("NEXORA_INTERRUPTED_WRITE_TEST") else {
        return;
    };
    tokio::runtime::Runtime::new().unwrap().block_on(async {
        let mut store=Store::open(directory.into()).await.unwrap();
        sqlx::query("BEGIN IMMEDIATE").execute(&mut store.conn).await.unwrap();
        sqlx::query("INSERT INTO journal_entries(id,date,position,kind,concept,cents,allocated,created_at,updated_at) VALUES('unfinished','2026-11-06',1,'collection','Guardado interrumpido',30000,1,'2026-11-06T12:00:00Z','2026-11-06T12:00:00Z')").execute(&mut store.conn).await.unwrap();
        sqlx::query("INSERT INTO entry_box_members(entry_id,box_id) VALUES('unfinished','1')").execute(&mut store.conn).await.unwrap();
        // Crash before the allocation, audit event and COMMIT can be written.
        std::process::exit(86);
    });
}

#[tokio::test]
async fn abrupt_process_exit_does_not_leave_a_partial_collection() {
    let (_directory, mut store) = setup().await;
    let path = store.data_dir.clone();
    let before = store.history(None).await.unwrap().len();
    drop(store);
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "interrupted_writer_child",
            "--nocapture",
            "--ignored",
        ])
        .env("NEXORA_INTERRUPTED_WRITE_TEST", &path)
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(86));
    let mut reopened = Store::open(path).await.unwrap();
    assert!(reopened.entries().await.unwrap().is_empty());
    assert_eq!(reopened.history(None).await.unwrap().len(), before);
    let members: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM entry_box_members")
        .fetch_one(&mut reopened.conn)
        .await
        .unwrap();
    assert_eq!(members, 0);
    assert_eq!(
        reopened
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "45000"
    );
    save(&mut reopened, collection("2026-11-06", "30000", true)).await;
    assert_eq!(
        reopened
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "75000"
    );
}

#[tokio::test]
async fn failed_daily_backup_blocks_the_financial_write() {
    let (directory, mut store) = setup().await;
    let path = directory.path().join("copias");
    std::fs::remove_dir(&path).unwrap();
    std::fs::write(&path, b"Simulated unavailable backup location").unwrap();
    let result = store
        .mutate(Action::SaveEntry {
            entry: collection("2026-11-06", "30000", true),
            before_id: None,
            after_id: None,
        })
        .await;
    assert!(result.unwrap_err().contains("copia automática"));
    assert!(store.entries().await.unwrap().is_empty());
    assert_eq!(store.history(None).await.unwrap().len(), 1);
    let view = store.view(Query::default()).await.unwrap();
    assert!(view.backup_error.is_some());
    assert_eq!(view.totals.closing_cents, "45000");
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    save(&mut store, collection("2026-11-06", "30000", true)).await;
    assert_eq!(
        store
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "75000"
    );
}

#[tokio::test]
async fn corrupted_book_can_be_recovered_before_startup() {
    let (dir, mut store) = setup().await;
    save(&mut store, collection("2026-11-06", "30000", true)).await;
    let backup = store
        .backup(dir.path().join("manual"), false)
        .await
        .unwrap();
    let damaged = dir.path().join("damaged");
    std::fs::create_dir_all(&damaged).unwrap();
    std::fs::write(damaged.join("nexora.sqlite"), b"damaged database").unwrap();
    assert!(Store::open(damaged.clone()).await.is_err());
    Store::recover_unopened(&damaged, std::path::Path::new(&backup.path))
        .await
        .unwrap();
    let mut recovered = Store::open(damaged.clone()).await.unwrap();
    assert_eq!(
        recovered
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "75000"
    );
    assert_eq!(
        std::fs::read_dir(damaged.join("recovery")).unwrap().count(),
        1
    );
    assert!(recovered
        .history(None)
        .await
        .unwrap()
        .iter()
        .any(|a| a.action == "recuperación al iniciar"
            && a.after_json
                .as_deref()
                .is_some_and(|json| json.contains("copy_created_at"))));
}

#[tokio::test]
async fn setup_preserves_inactive_boxes_and_requires_one_active() {
    let directory = tempfile::tempdir().unwrap();
    let mut store = Store::open(directory.path().join("data")).await.unwrap();
    let mut boxes = default_boxes();
    for b in &mut boxes {
        if b.id == "2" || b.id == "10" {
            b.active = false;
        }
    }
    store
        .mutate(Action::Initialize {
            settings: settings(&directory),
            boxes,
            confirm_zero: false,
        })
        .await
        .unwrap();
    let stored = store.boxes().await.unwrap();
    assert!(!stored.iter().find(|b| b.id == "2").unwrap().active);
    assert!(!stored.iter().find(|b| b.id == "10").unwrap().active);
    assert!(stored.iter().find(|b| b.id == "1").unwrap().active);

    let other = tempfile::tempdir().unwrap();
    let mut empty = Store::open(other.path().join("data")).await.unwrap();
    let mut all_off = default_boxes();
    for b in &mut all_off {
        b.active = false;
    }
    assert!(empty
        .mutate(Action::Initialize {
            settings: settings(&other),
            boxes: all_off,
            confirm_zero: false,
        })
        .await
        .is_err());
}

#[tokio::test]
async fn setup_accepts_any_number_of_boxes_and_rejects_invalid_lists() {
    let list = |names: &[&str]| -> Vec<CashBox> {
        names
            .iter()
            .enumerate()
            .map(|(n, name)| CashBox {
                id: format!("caja-{n}"),
                name: name.to_string(),
                active: true,
            })
            .collect()
    };
    for (names, valid) in [
        (vec!["Barra"], true),
        (vec!["A", "B", "C", "D", "E", "F", "G"], true),
        (vec![], false),
        (vec!["Barra", " barra "], false),
        (vec!["Barra", " "], false),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(dir.path().join("data")).await.unwrap();
        let result = store
            .mutate(Action::Initialize {
                settings: settings(&dir),
                boxes: list(&names),
                confirm_zero: false,
            })
            .await;
        assert_eq!(result.is_ok(), valid, "{names:?}: {result:?}");
        let stored = store.boxes().await.unwrap();
        assert_eq!(stored.len(), if valid { names.len() } else { 0 });
    }
}

#[tokio::test]
async fn settings_cannot_deactivate_the_last_active_box() {
    let (_dir, mut store) = setup().await;
    let boxes = store.boxes().await.unwrap();
    for (index, mut cash_box) in boxes.into_iter().enumerate() {
        cash_box.active = false;
        let result = store
            .mutate(Action::SaveBox {
                cash_box: cash_box.clone(),
            })
            .await;
        if index == 4 {
            assert!(
                result.is_err(),
                "la última caja activa no puede desactivarse"
            );
        } else {
            result.unwrap();
        }
    }
    let stored = store.boxes().await.unwrap();
    assert_eq!(stored.iter().filter(|b| b.active).count(), 1);
}

#[tokio::test]
async fn reordering_a_sibling_keeps_the_voided_version_usable() {
    let (_dir, mut store) = setup().await;
    let collection_id = save(&mut store, collection("2026-11-05", "30000", true)).await;
    let expense_id = save(&mut store, entry("2026-11-05", Kind::Expense, "2400")).await;
    let expense = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == expense_id)
        .unwrap();
    store
        .mutate(Action::VoidEntry {
            id: expense_id.clone(),
            version: expense.version,
            voided: true,
        })
        .await
        .unwrap();
    let voided = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == expense_id)
        .unwrap();
    let collection = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == collection_id)
        .unwrap();
    store
        .mutate(Action::MoveEntry {
            id: collection_id,
            version: collection.version,
            before_id: None,
            after_id: Some(expense_id.clone()),
        })
        .await
        .unwrap();
    store
        .mutate(Action::VoidEntry {
            id: expense_id,
            version: voided.version,
            voided: false,
        })
        .await
        .unwrap();
}

#[test]
fn text_limits_count_characters_not_bytes() {
    let directory = tempfile::tempdir().unwrap();
    let config = settings(&directory);
    let mut concept = entry("2026-11-06", Kind::OtherIncome, "100");
    concept.concept = "ó".repeat(500);
    assert!(validate_entry(&concept, &config, &default_boxes(), None).is_ok());
    concept.concept.push('ó');
    assert!(validate_entry(&concept, &config, &default_boxes(), None).is_err());

    let mut notes = entry("2026-11-06", Kind::OtherIncome, "100");
    notes.notes = "ñ".repeat(5000);
    assert!(validate_entry(&notes, &config, &default_boxes(), None).is_ok());
    notes.notes.push('ñ');
    assert!(validate_entry(&notes, &config, &default_boxes(), None).is_err());

    let mut emoji = entry("2026-11-06", Kind::OtherIncome, "100");
    emoji.concept = "😀".repeat(500);
    assert!(validate_entry(&emoji, &config, &default_boxes(), None).is_ok());
    emoji.concept.push('😀');
    assert!(validate_entry(&emoji, &config, &default_boxes(), None).is_err());

    let mut long_business = settings(&directory);
    long_business.business = "á".repeat(200);
    assert!(validate_settings(&long_business).is_ok());
    long_business.business.push('á');
    assert!(validate_settings(&long_business).is_err());
}

#[tokio::test]
async fn retention_failure_does_not_discard_a_fresh_backup() {
    let (directory, mut store) = setup().await;
    let mut config = settings(&directory);
    config.retention = 1;
    store
        .mutate(Action::SaveSettings {
            settings: config.clone(),
        })
        .await
        .unwrap();
    let destination = std::path::PathBuf::from(&config.backup_dir);
    // Matches the automatic-backup naming, so retention selects it, but a
    // directory cannot be removed with remove_file.
    let previous = store.backup(destination.clone(), true).await.unwrap();
    let blocked = std::path::PathBuf::from(previous.path);
    std::fs::remove_file(&blocked).unwrap();
    std::fs::create_dir(&blocked).unwrap();
    let fresh = store.backup(destination.clone(), true).await.unwrap();
    assert!(std::path::Path::new(&fresh.path).exists());
    assert!(blocked.is_dir());
}

#[tokio::test]
async fn settings_backup_only_when_accounting_changes() {
    let (directory, mut store) = setup().await;
    let config = settings(&directory);
    let destination = store.data_dir.join("recovery");
    let count = || {
        std::fs::read_dir(&destination)
            .map(|d| d.filter_map(|p| p.ok()).count())
            .unwrap_or(0)
    };
    assert_eq!(count(), 0);
    let mut preference = config.clone();
    preference.check_updates = true;
    store
        .mutate(Action::SaveSettings {
            settings: preference,
        })
        .await
        .unwrap();
    assert_eq!(count(), 0);
    let mut renamed = config.clone();
    renamed.business = "Otro negocio".into();
    store
        .mutate(Action::SaveSettings { settings: renamed })
        .await
        .unwrap();
    assert_eq!(count(), 1);
}

#[tokio::test]
async fn box_members_and_allocations_follow_the_box_order() {
    let directory = tempfile::tempdir().unwrap();
    let mut store = Store::open(directory.path().join("data")).await.unwrap();
    let boxes = default_boxes();
    store
        .mutate(Action::Initialize {
            settings: settings(&directory),
            boxes,
            confirm_zero: false,
        })
        .await
        .unwrap();
    let mut e = entry("2026-11-06", Kind::Collection, "30000");
    e.boxes = vec!["10".into(), "2".into(), "1".into()];
    e.allocated = true;
    e.allocations = vec![
        Allocation {
            box_id: "10".into(),
            cents: "10000".into(),
        },
        Allocation {
            box_id: "2".into(),
            cents: "10000".into(),
        },
        Allocation {
            box_id: "1".into(),
            cents: "10000".into(),
        },
    ];
    save(&mut store, e).await;
    let entries = store.entries().await.unwrap();
    assert_eq!(entries[0].boxes, vec!["1", "2", "10"]);
    let allocation_boxes: Vec<_> = entries[0]
        .allocations
        .iter()
        .map(|a| a.box_id.as_str())
        .collect();
    assert_eq!(allocation_boxes, vec!["1", "2", "10"]);
    let ids: Vec<_> = store
        .boxes()
        .await
        .unwrap()
        .into_iter()
        .map(|b| b.id)
        .collect();
    assert_eq!(ids, vec!["1", "2", "3", "10", "11"]);
    let new_id = store
        .mutate(Action::SaveBox {
            cash_box: CashBox {
                id: String::new(),
                name: "Caja nueva".into(),
                active: true,
            },
        })
        .await
        .unwrap();
    let ids: Vec<_> = store
        .boxes()
        .await
        .unwrap()
        .into_iter()
        .map(|b| b.id)
        .collect();
    assert_eq!(ids.last(), Some(&new_id));
}

#[tokio::test]
async fn reordering_retries_with_the_current_version() {
    let (_dir, mut store) = setup().await;
    let first = save(&mut store, entry("2026-11-06", Kind::OtherIncome, "100")).await;
    let second = save(&mut store, entry("2026-11-06", Kind::OtherIncome, "200")).await;
    let stale = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == first)
        .unwrap();
    let mut edited = stale.clone();
    edited.concept = "Movimiento editado".into();
    save(&mut store, edited).await;
    let error = store
        .mutate(Action::MoveEntry {
            id: first.clone(),
            version: stale.version,
            before_id: None,
            after_id: Some(second.clone()),
        })
        .await
        .unwrap_err();
    assert!(error.contains("ha cambiado"));
    let fresh = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.id == first)
        .unwrap();
    assert!(fresh.version > stale.version);
    store
        .mutate(Action::MoveEntry {
            id: first.clone(),
            version: fresh.version,
            before_id: None,
            after_id: Some(second.clone()),
        })
        .await
        .unwrap();
    let order: Vec<_> = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .map(|e| e.id)
        .collect();
    assert_eq!(order, vec![second, first]);
}

#[tokio::test]
async fn initialization_and_backup_inspection_share_box_validation() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path().join("data")).await.unwrap();
    for case in 0..4 {
        let mut boxes = default_boxes();
        match case {
            0 => boxes[1].name = "  CAJA 1 ".into(),
            1 => boxes[1].name = "x".repeat(101),
            2 => boxes[1].id.clear(),
            _ => boxes[1].id = boxes[0].id.clone(),
        }
        assert!(store
            .mutate(Action::Initialize {
                settings: settings(&dir),
                boxes,
                confirm_zero: false
            })
            .await
            .is_err());
        assert!(store.settings().await.unwrap().is_none());
    }
    store
        .mutate(Action::Initialize {
            settings: settings(&dir),
            boxes: default_boxes(),
            confirm_zero: false,
        })
        .await
        .unwrap();
    let backup = store
        .backup(dir.path().join("manual"), false)
        .await
        .unwrap();
    let mut conn = sqlx::SqliteConnection::connect_with(
        &sqlx::sqlite::SqliteConnectOptions::new().filename(&backup.path),
    )
    .await
    .unwrap();
    sqlx::query("UPDATE cash_boxes SET name='Caja 1' WHERE id='2'")
        .execute(&mut conn)
        .await
        .unwrap();
    conn.close().await.unwrap();
    assert!(Store::inspect(std::path::Path::new(&backup.path))
        .await
        .is_err());
}

#[tokio::test]
async fn monthly_report_includes_empty_months_and_exact_totals() {
    let (_dir, mut store) = setup().await;
    save(&mut store, entry("2026-11-03", Kind::OtherIncome, "100")).await;
    save(&mut store, entry("2027-01-03", Kind::Expense, "50")).await;
    let report = store
        .report(
            Query {
                from: "2026-11-01".into(),
                to: "2027-01-31".into(),
                show_empty: true,
                ..Default::default()
            },
            None,
            "monthly",
        )
        .await
        .unwrap();
    assert_eq!(
        report
            .months
            .iter()
            .map(|m| m.month.as_str())
            .collect::<Vec<_>>(),
        ["2026-11", "2026-12", "2027-01"]
    );
    assert_eq!(report.months[1].income_cents, "0");
    assert_eq!(report.months[1].outgoing_cents, "0");
    assert_eq!(report.totals.closing_cents, "45050");
}

#[tokio::test]
async fn invalid_live_settings_can_be_repaired_or_replaced_without_losing_rescue_image() {
    let (dir, mut store) = setup().await;
    let original = store
        .backup(dir.path().join("manual"), false)
        .await
        .unwrap();
    let mut broken = settings(&dir);
    broken.business.clear();
    sqlx::query("UPDATE settings SET value=?")
        .bind(serde_json::to_string(&broken).unwrap())
        .execute(&mut store.conn)
        .await
        .unwrap();
    store
        .mutate(Action::SaveSettings {
            settings: settings(&dir),
        })
        .await
        .unwrap();
    sqlx::query("UPDATE settings SET value='invalid-json'")
        .execute(&mut store.conn)
        .await
        .unwrap();
    store
        .restore(std::path::PathBuf::from(&original.path))
        .await
        .unwrap();
    let config = store.settings().await.unwrap().unwrap();
    assert_eq!(config.business, settings(&dir).business);
    assert_eq!(
        config.backup_dir,
        store.data_dir.join("backups").to_string_lossy()
    );
    let rescue_count = std::fs::read_dir(store.data_dir.join("recovery"))
        .unwrap()
        .filter_map(|p| p.ok())
        .filter(|p| {
            p.file_name()
                .to_string_lossy()
                .starts_with("nexora-internal-")
        })
        .count();
    assert_eq!(rescue_count, 2);
}

#[tokio::test]
async fn logically_broken_sqlite_is_rejected_before_startup_and_can_be_recovered() {
    let (dir, mut store) = setup().await;
    let backup = store
        .backup(dir.path().join("manual"), false)
        .await
        .unwrap();
    let data = store.data_dir.clone();
    sqlx::query("UPDATE settings SET value='invalid-json'")
        .execute(&mut store.conn)
        .await
        .unwrap();
    store.conn.close().await.unwrap();
    assert!(Store::open(data.clone()).await.is_err());
    Store::recover_unopened(&data, std::path::Path::new(&backup.path))
        .await
        .unwrap();
    let mut reopened = Store::open(data.clone()).await.unwrap();
    assert_eq!(
        reopened.settings().await.unwrap().unwrap().backup_dir,
        data.join("backups").to_string_lossy()
    );
    assert!(reopened
        .history(None)
        .await
        .unwrap()
        .iter()
        .any(|event| event.action == "carpeta de copias restaurada"));
}

#[tokio::test]
async fn restoring_between_computers_preserves_the_receivers_backup_folder() {
    let (source_dir, mut source) = setup().await;
    let id = save(&mut source, collection("2026-11-03", "30000", true)).await;
    let copy = source
        .backup(source_dir.path().join("manual"), false)
        .await
        .unwrap();
    let (_target_dir, mut target) = setup().await;
    let local = target.settings().await.unwrap().unwrap().backup_dir;
    target.restore(copy.path.into()).await.unwrap();
    let restored = target.settings().await.unwrap().unwrap();
    assert_eq!(restored.backup_dir, local);
    assert_eq!(target.entries().await.unwrap()[0].id, id);
    assert_eq!(
        target.entries().await.unwrap()[0].allocations[0].cents,
        "17500"
    );
    assert_eq!(
        target
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "75000"
    );
    assert!(target
        .history(None)
        .await
        .unwrap()
        .iter()
        .any(|e| e.action == "carpeta de copias restaurada"));
}

#[tokio::test]
async fn scoped_database_reads_equal_full_domain_calculation() {
    let (dir, mut store) = setup().await;
    save(&mut store, entry("2026-11-01", Kind::Expense, "50000")).await;
    save(&mut store, collection("2026-11-03", "30000", true)).await;
    save(&mut store, entry("2026-12-01", Kind::OtherIncome, "2500")).await;
    for q in [
        Query {
            from: "2026-11-02".into(),
            to: "2026-11-05".into(),
            show_empty: true,
            ..Default::default()
        },
        Query {
            from: "2026-11-02".into(),
            to: "2026-12-05".into(),
            boxes: vec!["1".into()],
            ..Default::default()
        },
        Query {
            from: "2027-01-01".into(),
            to: "2027-01-03".into(),
            show_empty: true,
            ..Default::default()
        },
    ] {
        let expected = build_view(
            Some(settings(&dir)),
            default_boxes(),
            store.entries().await.unwrap(),
            q.clone(),
            None,
            None,
        )
        .unwrap();
        let actual = store.view(q).await.unwrap();
        assert_eq!(
            serde_json::to_value(&actual.totals).unwrap(),
            serde_json::to_value(&expected.totals).unwrap()
        );
        assert_eq!(
            serde_json::to_value(&actual.entries).unwrap(),
            serde_json::to_value(&expected.entries).unwrap()
        );
        assert_eq!(
            serde_json::to_value(&actual.days).unwrap(),
            serde_json::to_value(&expected.days).unwrap()
        );
    }
}

#[tokio::test]
async fn invalid_backup_is_never_published_in_the_destination() {
    let (directory, mut store) = setup().await;
    let destination = directory.path().join("manual");
    sqlx::query("INSERT INTO report_profiles(id,value) VALUES(1,'malformed')")
        .execute(&mut store.conn)
        .await
        .unwrap();
    assert!(store.backup(destination.clone(), false).await.is_err());
    assert_eq!(std::fs::read_dir(destination).unwrap().count(), 0);
}

#[tokio::test]
async fn backup_status_failure_does_not_hide_a_verified_copy() {
    let (directory, mut store) = setup().await;
    let status = store.data_dir.join("backup-status.json");
    std::fs::create_dir(&status).unwrap();
    let destination = directory.path().join("manual");
    let copy = store.backup(destination.clone(), false).await.unwrap();
    assert!(std::path::Path::new(&copy.path).is_file());
    let view = store.view(Query::default()).await.unwrap();
    assert!(view.backup_error.is_none());
    assert!(view
        .backup_status_warning
        .unwrap()
        .contains("archivos ya creados"));

    std::fs::remove_dir(status).unwrap();
    store.backup(destination, false).await.unwrap();
    assert!(store
        .view(Query::default())
        .await
        .unwrap()
        .backup_status_warning
        .is_none());
}

#[tokio::test]
async fn failed_restore_keeps_the_live_connection_free_of_restore_attachments() {
    let (directory, mut store) = setup().await;
    let copy = store
        .backup(directory.path().join("manual"), false)
        .await
        .unwrap();
    let existing = save(&mut store, entry("2026-11-03", Kind::OtherIncome, "30000")).await;
    sqlx::query("CREATE TRIGGER reject_restore BEFORE DELETE ON journal_entries BEGIN SELECT RAISE(ABORT, 'restore blocked'); END")
        .execute(&mut store.conn).await.unwrap();
    assert!(store
        .restore(copy.path.clone().into())
        .await
        .unwrap_err()
        .contains("restore blocked"));
    assert_eq!(store.entries().await.unwrap()[0].id, existing);

    sqlx::query("DROP TRIGGER reject_restore")
        .execute(&mut store.conn)
        .await
        .unwrap();
    store.restore(copy.path.into()).await.unwrap();
    assert!(store.entries().await.unwrap().is_empty());
    let attached = sqlx::query_as::<_, (i64, String, String)>("PRAGMA database_list")
        .fetch_all(&mut store.conn)
        .await
        .unwrap();
    assert!(attached.iter().all(|(_, name, _)| name != "recovery"));
    let staging = std::fs::read_dir(&store.data_dir).unwrap();
    assert!(staging.flatten().all(|item| !item
        .file_name()
        .to_string_lossy()
        .starts_with(".nexora-restore-")));
}

#[tokio::test]
async fn inserting_at_a_position_never_records_the_new_movement_before_its_creation() {
    let (_directory, mut store) = setup().await;
    let neighbour = save(&mut store, entry("2026-11-03", Kind::Expense, "200")).await;
    let inserted = store
        .mutate(Action::SaveEntry {
            entry: entry("2026-11-03", Kind::Expense, "300"),
            before_id: Some(neighbour.clone()),
            after_id: None,
        })
        .await
        .unwrap();

    let history = store.history(Some(inserted)).await.unwrap();
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].action, "creación");
    let created: Entry = serde_json::from_str(history[0].after_json.as_deref().unwrap()).unwrap();
    assert_eq!(created.position, 1);
    let adjacent = store.history(Some(neighbour)).await.unwrap();
    assert_eq!(adjacent[0].action, "orden");
    let moved: Entry = serde_json::from_str(adjacent[0].after_json.as_deref().unwrap()).unwrap();
    assert_eq!(moved.position, 2);
}

#[tokio::test]
async fn selected_report_replays_real_balances_across_filtered_months() {
    let (_directory, mut store) = setup().await;
    save(&mut store, entry("2026-11-02", Kind::OtherIncome, "700")).await;
    let outgoing = save(&mut store, entry("2026-11-03", Kind::Expense, "400")).await;
    save(&mut store, entry("2026-11-03", Kind::OtherIncome, "200")).await;
    save(&mut store, entry("2026-11-15", Kind::OtherOutgoing, "1000")).await;
    let voided = save(&mut store, entry("2026-12-04", Kind::Expense, "150")).await;
    let version = store
        .entries()
        .await
        .unwrap()
        .into_iter()
        .find(|entry| entry.id == voided)
        .unwrap()
        .version;
    store
        .mutate(Action::VoidEntry {
            id: voided.clone(),
            version,
            voided: true,
        })
        .await
        .unwrap();
    save(&mut store, entry("2026-12-04", Kind::OtherIncome, "300")).await;
    save(&mut store, entry("2026-12-05", Kind::OtherIncome, "900")).await;
    let reference = store
        .view(Query {
            include_voided: true,
            ..Default::default()
        })
        .await
        .unwrap();
    let query = Query {
        from: "2026-12-01".into(),
        to: "2026-12-31".into(),
        ..Default::default()
    };
    let report = store
        .report(
            query.clone(),
            Some(vec![outgoing.clone(), voided, outgoing, "unknown".into()]),
            "outgoing",
        )
        .await
        .unwrap();
    assert_eq!(report.query.from, query.from);
    assert_eq!(report.entries.len(), 2);
    assert_eq!(report.totals.query_outgoing_cents, "400");
    for row in report.entries {
        let expected = reference
            .entries
            .iter()
            .find(|other| other.entry.id == row.entry.id)
            .unwrap();
        assert_eq!(row.balance_cents, expected.balance_cents);
    }
    assert_eq!(report.days.len(), 2);
    for day in report.days {
        let expected = reference
            .days
            .iter()
            .find(|other| other.date == day.date)
            .unwrap();
        assert_eq!(
            (day.opening_cents, day.closing_cents),
            (
                expected.opening_cents.clone(),
                expected.closing_cents.clone()
            )
        );
    }
}

#[tokio::test]
async fn generated_operations_keep_scoped_views_equal_to_full_accounting() {
    let (_directory, mut store) = setup().await;
    let dates = ["2026-11-02", "2026-11-17", "2026-12-03", "2026-12-21"];
    let mut random = 741_u32;
    for step in 0..60 {
        random = random.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let date = dates[(random >> 16) as usize % dates.len()];
        let rows = store.entries().await.unwrap();
        let active: Vec<_> = rows.iter().filter(|row| !row.voided).collect();
        match step % 5 {
            1 if !active.is_empty() => {
                let mut existing = active[random as usize % active.len()].clone();
                existing.date = date.into();
                existing.notes = format!("Corrección {step}");
                save(&mut store, existing).await;
            }
            2 if !active.is_empty() => {
                let existing = active[random as usize % active.len()];
                store
                    .mutate(Action::VoidEntry {
                        id: existing.id.clone(),
                        version: existing.version,
                        voided: true,
                    })
                    .await
                    .unwrap();
            }
            3 => {
                save(&mut store, collection(date, "30000", true)).await;
            }
            4 => {
                save(&mut store, entry(date, Kind::AdjustmentNegative, "37")).await;
            }
            _ => {
                save(&mut store, entry(date, Kind::OtherIncome, "556")).await;
            }
        }
        let settings = store.settings().await.unwrap();
        let boxes = store.boxes().await.unwrap();
        let entries = store.entries().await.unwrap();
        let query = Query {
            from: "2026-12-01".into(),
            to: "2026-12-31".into(),
            boxes: if step % 2 == 0 {
                vec!["1".into()]
            } else {
                vec![]
            },
            include_voided: step % 3 == 0,
            show_empty: step % 4 == 0,
            ..Default::default()
        };
        let reference = build_view(settings, boxes, entries, query.clone(), None, None).unwrap();
        let scoped = store.view(query).await.unwrap();
        for (actual, expected) in [
            (
                serde_json::to_value(scoped.totals).unwrap(),
                serde_json::to_value(reference.totals).unwrap(),
            ),
            (
                serde_json::to_value(scoped.entries).unwrap(),
                serde_json::to_value(reference.entries).unwrap(),
            ),
            (
                serde_json::to_value(scoped.days).unwrap(),
                serde_json::to_value(reference.days).unwrap(),
            ),
            (
                serde_json::to_value(scoped.box_totals).unwrap(),
                serde_json::to_value(reference.box_totals).unwrap(),
            ),
        ] {
            assert_eq!(actual, expected, "paso {step}");
        }
    }
}

#[tokio::test]
async fn unknown_report_kinds_are_rejected() {
    let (_directory, mut store) = setup().await;
    let reason = store
        .report(Query::default(), None, "invalid")
        .await
        .unwrap_err();
    assert!(reason.contains("Tipo de informe desconocido"));
}

#[tokio::test]
async fn long_unicode_backup_restores_into_a_distinct_local_directory() {
    let (source, mut source_store) = setup().await;
    let expected = save(&mut source_store, collection("2026-11-04", "30000", true)).await;
    let destination = source
        .path()
        .join("Copias Ñ y espacios")
        .join("historial largo ".repeat(7).trim_end());
    let copy = source_store
        .backup(destination.clone(), false)
        .await
        .unwrap();
    assert!(std::path::Path::new(&copy.path).starts_with(&destination));
    let (receiver, mut receiver_store) = setup().await;
    receiver_store.restore(copy.path.into()).await.unwrap();
    assert_eq!(
        receiver_store.settings().await.unwrap().unwrap().backup_dir,
        settings(&receiver).backup_dir
    );
    let restored = receiver_store.entries().await.unwrap();
    assert_eq!(restored[0].id, expected);
    assert_eq!(restored[0].allocations.len(), 2);
    assert_eq!(
        receiver_store
            .view(Query::default())
            .await
            .unwrap()
            .totals
            .closing_cents,
        "75000"
    );
}

#[tokio::test]
#[ignore = "Genera o comprueba una copia ficticia transferida entre sistemas"]
async fn exchange_backup_between_platforms() {
    use std::path::PathBuf;

    let (receiver, mut store) = setup().await;
    if let Some(path) = std::env::var_os("NEXORA_QA_BACKUP_INPUT").map(PathBuf::from) {
        let source = std::fs::read(&path).unwrap();
        assert_eq!(Store::inspect(&path).await.unwrap().entries, 1);
        store.restore(path.clone()).await.unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), source);
        let data_dir = store.data_dir.clone();
        drop(store);
        store = Store::open(data_dir).await.unwrap();
    } else {
        save(&mut store, collection("2026-11-04", "30000", true)).await;
    }

    let book = store.view(Query::default()).await.unwrap();
    assert_eq!(
        book.settings.unwrap().backup_dir,
        settings(&receiver).backup_dir
    );
    assert_eq!(book.entries.len(), 1);
    assert_eq!(book.totals.closing_cents, "75000");
    let entry = &book.entries[0].entry;
    assert_eq!(entry.cents, "30000");
    assert_eq!(entry.boxes, ["1", "2"]);
    assert_eq!(entry.allocations.len(), 2);
    assert_eq!(entry.allocations[0].cents, "17500");
    assert_eq!(entry.allocations[1].cents, "12500");
    assert!(!store
        .history(Some(entry.id.clone()))
        .await
        .unwrap()
        .is_empty());

    if let Some(folder) = std::env::var_os("NEXORA_QA_BACKUP_OUTPUT").map(PathBuf::from) {
        let copy = store.backup(folder, false).await.unwrap();
        println!("Copia de prueba ({}) · {}", std::env::consts::OS, copy.path);
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_directory_without_write_permission_is_rejected_without_changing_the_book() {
    use std::os::unix::fs::PermissionsExt;
    let (directory, mut store) = setup().await;
    let refused = directory.path().join("Copias sin permiso");
    std::fs::create_dir(&refused).unwrap();
    std::fs::set_permissions(&refused, std::fs::Permissions::from_mode(0o500)).unwrap();
    // A privileged account can bypass these permissions, so detect that case
    // with an independent probe before checking the backup code path.
    if std::fs::File::create(refused.join("probe")).is_ok() {
        std::fs::set_permissions(&refused, std::fs::Permissions::from_mode(0o700)).unwrap();
        eprintln!("La cuenta puede escribir en un directorio sin permiso de escritura.");
        return;
    }
    let result = store.backup(refused.clone(), false).await;
    std::fs::set_permissions(&refused, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert!(result.is_err());
    assert!(store.entries().await.unwrap().is_empty());
    assert_eq!(std::fs::read_dir(refused).unwrap().count(), 0);
}

#[cfg(windows)]
#[tokio::test]
async fn windows_backup_acl_denies_new_files_without_changing_the_book() {
    use std::path::{Path, PathBuf};
    use std::process::Command;

    fn set_acl(path: &Path, args: &[&str]) -> std::process::Output {
        Command::new("icacls")
            .arg(path)
            .args(args)
            .output()
            .expect("icacls is available on Windows")
    }

    struct RestoreAcl(PathBuf);
    impl Drop for RestoreAcl {
        fn drop(&mut self) {
            let _ = set_acl(&self.0, &["/remove:d", "*S-1-1-0"]);
        }
    }

    let (directory, mut store) = setup().await;
    let saved = save(&mut store, entry("2026-11-04", Kind::OtherIncome, "100")).await;
    let destination = directory.path().join("Copias sin permiso Ñ");
    std::fs::create_dir(&destination).unwrap();
    let cleanup = RestoreAcl(destination.clone());
    // The deny applies only to file and directory creation in this test folder.
    let changed = set_acl(&destination, &["/deny", "*S-1-1-0:(WD,AD)"]);
    assert!(changed.status.success(), "{:?}", changed);
    assert_eq!(
        std::fs::File::create(destination.join("permission-probe"))
            .unwrap_err()
            .kind(),
        std::io::ErrorKind::PermissionDenied,
    );

    assert!(store.backup(destination.clone(), false).await.is_err());
    assert_eq!(std::fs::read_dir(&destination).unwrap().count(), 0);
    let entries = store.entries().await.unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].id, saved);

    drop(cleanup);
    let copy = store.backup(destination, false).await.unwrap();
    assert!(Path::new(&copy.path).is_file());
    assert_eq!(copy.entries, 1);
}

#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "monta y desmonta una imagen local temporal de macOS"]
async fn detached_macos_backup_volume_does_not_redirect_the_copy() {
    use std::path::PathBuf;
    use std::process::Command;

    struct MountedVolume(PathBuf);
    impl Drop for MountedVolume {
        fn drop(&mut self) {
            if self.0.is_dir() {
                let _ = Command::new("hdiutil").arg("detach").arg(&self.0).output();
            }
        }
    }

    let (directory, mut store) = setup().await;
    let name = format!("Nexora-QA-{}", uuid::Uuid::new_v4());
    let image = directory.path().join("volume.dmg");
    let created = Command::new("hdiutil")
        .args(["create", "-size", "32m", "-fs", "HFS+", "-volname", &name])
        .arg(&image)
        .output()
        .unwrap();
    assert!(
        created.status.success(),
        "{}",
        String::from_utf8_lossy(&created.stderr)
    );
    let volume = MountedVolume(PathBuf::from("/Volumes").join(name));
    assert!(!volume.0.exists());
    let attached = Command::new("hdiutil")
        .args(["attach", "-nobrowse", "-mountpoint"])
        .arg(&volume.0)
        .arg(&image)
        .output()
        .unwrap();
    assert!(
        attached.status.success(),
        "{}",
        String::from_utf8_lossy(&attached.stderr)
    );

    let destination = volume.0.join("Copias de prueba Ñ");
    let mut config = settings(&directory);
    config.backup_dir = destination.to_str().unwrap().into();
    store
        .mutate(Action::SaveSettings { settings: config })
        .await
        .unwrap();
    assert!(PathBuf::from(store.backup(destination.clone(), false).await.unwrap().path).is_file());
    let detached = Command::new("hdiutil")
        .arg("detach")
        .arg(&volume.0)
        .output()
        .unwrap();
    assert!(
        detached.status.success(),
        "{}",
        String::from_utf8_lossy(&detached.stderr)
    );
    assert!(!volume.0.exists());

    let failed = store
        .mutate(Action::SaveEntry {
            entry: entry("2026-11-04", Kind::OtherIncome, "100"),
            before_id: None,
            after_id: None,
        })
        .await;
    assert!(failed.is_err());
    assert!(store.entries().await.unwrap().is_empty());
    assert!(!destination.exists());
    store
        .mutate(Action::SaveSettings {
            settings: settings(&directory),
        })
        .await
        .unwrap();
    save(&mut store, entry("2026-11-04", Kind::OtherIncome, "100")).await;
    assert_eq!(store.entries().await.unwrap().len(), 1);
}

#[tokio::test]
async fn cash_is_available_from_the_opening_day_in_views_and_reports() {
    let (_dir, mut store) = setup().await;
    save(&mut store, entry("2026-11-02", Kind::Expense, "100")).await;
    for (from, to, expected_open, expected_close, days) in [
        ("2026-10-30", "2026-10-31", "0", "0", vec!["0", "0"]),
        ("", "2026-10-31", "0", "0", vec![]),
        (
            "2026-10-31",
            "2026-11-02",
            "0",
            "44900",
            vec!["0", "45000", "44900"],
        ),
        (
            "2026-11-01",
            "2026-11-02",
            "45000",
            "44900",
            vec!["45000", "44900"],
        ),
    ] {
        let query = Query {
            from: from.into(),
            to: to.into(),
            show_empty: true,
            ..Default::default()
        };
        for view in [
            store.view(query.clone()).await.unwrap(),
            store.report(query, None, "daily").await.unwrap(),
        ] {
            assert_eq!(view.totals.opening_cents, expected_open);
            assert_eq!(view.totals.closing_cents, expected_close);
            assert_eq!(
                view.days
                    .iter()
                    .rev()
                    .map(|d| d.closing_cents.as_str())
                    .collect::<Vec<_>>(),
                days
            );
        }
    }
}

#[tokio::test]
async fn automatic_retention_only_prunes_snapshots_of_the_same_book() {
    let (dir, mut first) = setup().await;
    let (_other_dir, mut second) = setup().await;
    let mut config = settings(&dir);
    config.retention = 1;
    let shared = std::path::PathBuf::from(&config.backup_dir);
    for store in [&mut first, &mut second] {
        store
            .mutate(Action::SaveSettings {
                settings: config.clone(),
            })
            .await
            .unwrap();
    }
    let first_copy = first.backup(shared.clone(), true).await.unwrap();
    // Older clients prune every file whose basename begins with nexora-auto-.
    assert!(!std::path::Path::new(&first_copy.path)
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("nexora-auto-"));
    let other_copy = second.backup(shared.clone(), true).await.unwrap();
    let legacy = shared.join("nexora-auto-20261101-000000-legacy.sqlite");
    std::fs::write(&legacy, b"legacy").unwrap();
    let manual = first.backup(shared.clone(), false).await.unwrap();
    let data = first.data_dir.clone();
    first.conn.close().await.unwrap();
    let mut reopened = Store::open(data).await.unwrap();
    let latest = reopened.backup(shared.clone(), true).await.unwrap();
    assert!(!std::path::Path::new(&first_copy.path).exists());
    for path in [&latest.path, &other_copy.path, &manual.path] {
        assert!(std::path::Path::new(path).is_file());
    }
    assert!(legacy.is_file());
    second.restore(manual.path.into()).await.unwrap();
    let restored = second.backup(shared, true).await.unwrap();
    assert!(std::path::Path::new(&restored.path).is_file());
    assert!(std::path::Path::new(&latest.path).is_file());
    assert!(std::path::Path::new(&other_copy.path).is_file());
}

#[tokio::test]
async fn a_version_one_book_and_its_backups_upgrade_without_altering_the_source_copy() {
    let (dir, mut store) = setup().await;
    let id = save(&mut store, entry("2026-11-03", Kind::Expense, "100")).await;
    let copy = store
        .backup(dir.path().join("manual"), false)
        .await
        .unwrap();
    let path = std::path::PathBuf::from(copy.path);
    let mut legacy = sqlx::SqliteConnection::connect_with(
        &sqlx::sqlite::SqliteConnectOptions::new().filename(&path),
    )
    .await
    .unwrap();
    sqlx::raw_sql(
        "DROP INDEX journal_import_candidates;
        DROP TABLE movement_compensations;
        DROP TABLE report_collections;
        DROP TABLE recycle_items;
        DROP TABLE recycle_policy;
        DROP TABLE book_alerts;
        DROP TABLE import_members;
        DROP TABLE import_batches;
        DROP TABLE recurrence_history;
        DROP TABLE recurring_movements;
        DROP TABLE movement_attachments;
        DROP TABLE day_access_log;
        DROP TABLE day_access_attempts;
        DROP INDEX audit_day_events;
        DROP TABLE day_closures;
        DROP TABLE saved_queries;
        DROP TABLE workflow_operations;
        DROP TABLE book_identity;
        DROP TABLE backup_revision;
        DROP TABLE cash_counts;
        DROP TABLE category_settings;
        DROP TABLE movement_templates;
        DROP INDEX audit_operation; DROP INDEX audit_primary_entry; DROP INDEX audit_action;
        ALTER TABLE audit_events DROP COLUMN operation_id;
        ALTER TABLE audit_events DROP COLUMN primary_entry_id;
        ALTER TABLE audit_events DROP COLUMN context_json;
        DELETE FROM _sqlx_migrations WHERE version>1;
        PRAGMA user_version=1;",
    )
    .execute(&mut legacy)
    .await
    .unwrap();
    legacy.close().await.unwrap();
    let original = std::fs::read(&path).unwrap();
    let migrated_dir = dir.path().join("v1");
    std::fs::create_dir_all(&migrated_dir).unwrap();
    std::fs::copy(&path, migrated_dir.join("nexora.sqlite")).unwrap();
    let mut migrated = Store::open(migrated_dir).await.unwrap();
    assert_eq!(migrated.entries().await.unwrap()[0].id, id);
    assert!(migrated.backup(dir.path().join("auto"), true).await.is_ok());
    store.restore(path.clone()).await.unwrap();
    assert_eq!(store.entries().await.unwrap()[0].id, id);
    assert_eq!(std::fs::read(path).unwrap(), original);
}

#[tokio::test]
async fn protected_day_preserves_optional_counts_and_requires_authorization_on_every_path() {
    let (directory, mut store) = setup().await;
    let day = "2026-11-06";
    let movement = save(&mut store, entry(day, Kind::Expense, "1000")).await;
    let current = "frase de prueba para cierre";
    let next = "otra frase de prueba para cierre";
    let recovery = "88F2-E72C-D323-4034-8ABD-287F-18C2-5301-ED1E-525C";
    let decode = |payload: serde_json::Value| serde_json::from_value::<Action>(payload).unwrap();
    let mut close = serde_json::to_value(close_fixture_day(&mut store, day).await).unwrap();
    close["draft"]["protection"] = "set".into();
    close["draft"]["box_count"] =
        serde_json::json!([{"box_id":"1","cents":"0"}, {"box_id":"2","cents":"2500"}]);
    close["credentials"] = serde_json::json!({"next":current});
    let action = decode(close);
    let public = serde_json::to_string(&action).unwrap();
    assert!(!public.contains(current) && !public.contains(recovery));
    store.mutate(action.clone()).await.unwrap();
    store.mutate(action).await.unwrap();

    // A new closure stores only the password. Simulate a pre-existing row with
    // legacy recovery data and check that only its normal password is consulted.
    let recovery_is_null = "SELECT recovery_verifier IS NULL FROM day_closures WHERE date=?";
    assert!(sqlx::query_scalar::<_, bool>(recovery_is_null)
        .bind(day)
        .fetch_one(&mut store.conn)
        .await
        .unwrap());
    sqlx::query("UPDATE day_closures SET recovery_verifier='legacy-unused' WHERE date=?")
        .bind(day)
        .execute(&mut store.conn)
        .await
        .unwrap();

    let reopen = |revision, key: Option<&str>, reason: &str| {
        decode(serde_json::json!({
            "type":"reopen_day","operation":Uuid::new_v4(),"date":day,"revision":revision,
            "reason":reason,"credentials":{"current":key}
        }))
    };
    assert!(store
        .mutate(reopen(1, None, "Revisión"))
        .await
        .unwrap_err()
        .starts_with("NEXORA_DAY_CREDENTIAL"));
    assert!(store
        .mutate(reopen(1, Some("una clave incorrecta válida"), "Revisión"))
        .await
        .unwrap_err()
        .starts_with("NEXORA_DAY_CREDENTIAL"));

    let draft: Correction = serde_json::from_value(serde_json::json!({
        "id":movement,"version":1,"corrected_cents":"1200","reason":"Rectificar un cargo",
        "box_id":null,"compensation_date":null
    }))
    .unwrap();
    let preview = store.preview_correction(&draft).await.unwrap();
    assert!(preview.protected);
    let correction = decode(
        serde_json::json!({"type":"correct_movement","operation":Uuid::new_v4(),"draft":draft,"preview":preview}),
    );
    assert!(store
        .mutate(correction)
        .await
        .unwrap_err()
        .starts_with("NEXORA_DAY_CREDENTIAL"));

    assert!(serde_json::from_value::<Action>(serde_json::json!({
        "type":"reset_day_protection","operation":Uuid::new_v4(),"date":day,"revision":1,
        "reason":"Intento con código antiguo","credentials":{"current":recovery,"next":next}
    }))
    .is_err());
    assert!(store.mutate(reopen(1, Some(current), "")).await.is_err());
    store
        .mutate(reopen(1, Some(current), "Volver a contar antes de cerrar"))
        .await
        .unwrap();
    let mut change = serde_json::to_value(close_fixture_day(&mut store, day).await).unwrap();
    change["draft"]["protection"] = "set".into();
    change["credentials"] = serde_json::json!({"next":next});
    assert!(store
        .mutate(decode(change.clone()))
        .await
        .unwrap_err()
        .starts_with("NEXORA_DAY_CREDENTIAL"));
    change["credentials"]["current"] = current.into();
    store.mutate(decode(change)).await.unwrap();
    assert!(sqlx::query_scalar::<_, bool>(recovery_is_null)
        .bind(day)
        .fetch_one(&mut store.conn)
        .await
        .unwrap());
    let review = serde_json::to_value(store.day_review(day).await.unwrap()).unwrap();
    assert_eq!(review["protected"], true);
    assert_eq!(review["box_count"], serde_json::Value::Null);
    let page = store
        .query_history(HistoryQuery {
            accounting_date: Some(day.into()),
            day_events_only: true,
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(page.items.len(), 3);
    let serialized = serde_json::to_string(&page).unwrap();
    for secret in [current, next, recovery] {
        assert!(!serialized.contains(secret));
    }
    let initial: serde_json::Value = serde_json::from_str(
        page.items
            .last()
            .unwrap()
            .event
            .after_json
            .as_deref()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(initial["box_count"][0]["cents"], "0");
    assert_eq!(initial["box_count"][1]["name"], "Caja 2");
    assert_eq!(initial["unassigned_cents"], "41500");
    assert_eq!(store.cash_count_history(None).await.unwrap().items.len(), 2);

    let backup = store
        .backup(directory.path().join("protected-copy"), false)
        .await
        .unwrap();
    let (_restored_directory, mut restored) = setup().await;
    restored.restore(backup.path.into()).await.unwrap();
    let review = serde_json::to_value(restored.day_review(day).await.unwrap()).unwrap();
    let revision = review["revision"].as_i64().unwrap();
    assert_eq!(review["protected"], true);
    assert_eq!(review["access_log"].as_array().unwrap().len(), 1);
    for _ in 0..3 {
        assert!(restored
            .mutate(reopen(revision, Some(current), "Revisión protegida"))
            .await
            .unwrap_err()
            .starts_with("NEXORA_DAY_CREDENTIAL"));
    }
    assert!(restored
        .mutate(reopen(revision, Some(next), "Revisión protegida"))
        .await
        .unwrap_err()
        .starts_with("NEXORA_DAY_THROTTLED"));
    let review = serde_json::to_value(restored.day_review(day).await.unwrap()).unwrap();
    assert_eq!(review["state"], "closed");
    assert_eq!(review["access_log"][0]["outcome"], "delayed");
    assert_eq!(review["access_log"][1]["outcome"], "rejected");
}

#[tokio::test]
async fn a_corrected_clock_never_leaves_a_protected_day_locked_for_years() {
    let (_directory, mut store) = setup().await;
    let day = "2026-11-06";
    let key = "clave de cierre de prueba";
    save(&mut store, collection(day, "30000", false)).await;
    let mut close = serde_json::to_value(close_fixture_day(&mut store, day).await).unwrap();
    close["draft"]["protection"] = "set".into();
    close["credentials"] = serde_json::json!({"next":key});
    store
        .mutate(serde_json::from_value(close).unwrap())
        .await
        .unwrap();
    let reopen = |key: &str| {
        serde_json::from_value::<Action>(serde_json::json!({
            "type":"reopen_day","operation":Uuid::new_v4(),"date":day,"revision":1,
            "reason":"Revisión","credentials":{"current":key}
        }))
        .unwrap()
    };
    for _ in 0..3 {
        assert!(store
            .mutate(reopen("una clave incorrecta válida"))
            .await
            .is_err());
    }
    // The failures were recorded while the computer clock was ten years ahead.
    sqlx::query("UPDATE day_access_attempts SET retry_after=retry_after+315360000 WHERE day=?")
        .bind(day)
        .execute(&mut store.conn)
        .await
        .unwrap();
    let error = store.mutate(reopen(key)).await.unwrap_err();
    assert!(error.starts_with("NEXORA_DAY_THROTTLED"), "{error}");
    let now = chrono::Utc::now().timestamp();
    let retry_after: i64 =
        sqlx::query_scalar("SELECT retry_after FROM day_access_attempts WHERE day=?")
            .bind(day)
            .fetch_one(&mut store.conn)
            .await
            .unwrap();
    assert!(
        (now + 1..=now + 120).contains(&retry_after),
        "faltan {} s",
        retry_after - now
    );
    // A later attempt must not start the wait again.
    sqlx::query("UPDATE day_access_attempts SET retry_after=? WHERE day=?")
        .bind(now + 30)
        .bind(day)
        .execute(&mut store.conn)
        .await
        .unwrap();
    assert!(store.mutate(reopen(key)).await.is_err());
    let kept: i64 = sqlx::query_scalar("SELECT retry_after FROM day_access_attempts WHERE day=?")
        .bind(day)
        .fetch_one(&mut store.conn)
        .await
        .unwrap();
    assert_eq!(kept, now + 30);
}

#[tokio::test]
async fn closing_day_needs_no_note_even_with_a_pending_collection_and_an_adjustment() {
    let (_directory, mut store) = setup().await;
    let day = "2026-11-06";
    save(&mut store, collection(day, "30000", false)).await;
    let draft = close_fixture_day(&mut store, day).await;
    let Action::CloseDay {
        operation,
        mut draft,
        credentials,
    } = draft
    else {
        unreachable!()
    };
    draft.count.counted_cents = "74900".into();
    draft.count.adjustment_reason = Some(String::new());
    store
        .mutate(Action::CloseDay {
            operation,
            draft,
            credentials,
        })
        .await
        .unwrap();

    let review = serde_json::to_value(store.day_review(day).await.unwrap()).unwrap();
    assert_eq!(review["reason"], "");
    assert_eq!(review["pending_count"], 1);
    assert_eq!(review["saved_cents"], "74900");
    let health = store.book_control(None, true).await.unwrap();
    assert_eq!(health["integrity"], true);
    assert_eq!(health["days"][0]["expected"], "75000");
    assert_eq!(health["days"][0]["adjusted"], true);
    assert_eq!(health["days"][0]["closing"], "74900");
    let counts = store.cash_count_history(None).await.unwrap();
    assert!(counts.items[0].adjustment_entry_id.is_some());
    assert_eq!(
        counts.items[0].details.adjustment_reason.as_deref(),
        Some("Diferencia del recuento de cierre")
    );
}

#[tokio::test]
async fn control_pair_decisions_are_versioned_and_do_not_change_cash() {
    let (_dir, mut store) = setup().await;
    let a = save(&mut store, entry("2026-11-06", Kind::OtherIncome, "500")).await;
    let b = save(&mut store, entry("2026-11-06", Kind::OtherIncome, "500")).await;
    let get = |rows: Vec<ReviewItem>| rows.into_iter().filter(|r| r.peer.is_some()).count();
    assert_eq!(get(store.review_items(Query::default()).await.unwrap()), 2);
    let pair = store
        .book_control(Some([a.clone(), b.clone()]), false)
        .await
        .unwrap();
    assert_eq!(pair[0]["version"], 1);
    let resolve = |versions, reason: &str| Action::ResolvePair {
        operation: Uuid::new_v4(),
        left: a.clone(),
        right: b.clone(),
        versions,
        reason: reason.into(),
    };
    assert!(store.mutate(resolve([2, 1], "Distintas")).await.is_err());
    assert!(store.mutate(resolve([1, 1], " ")).await.is_err());
    let action = resolve([1, 1], "Dos tickets independientes");
    store.mutate(action.clone()).await.unwrap();
    store.mutate(action).await.unwrap();
    assert_eq!(get(store.review_items(Query::default()).await.unwrap()), 0);
    assert_eq!(store.entries().await.unwrap().len(), 2);
    store
        .mutate(Action::VoidEntry {
            id: a.clone(),
            version: 1,
            voided: true,
        })
        .await
        .unwrap();
    store
        .mutate(Action::VoidEntry {
            id: a.clone(),
            version: 2,
            voided: false,
        })
        .await
        .unwrap();
    assert_eq!(get(store.review_items(Query::default()).await.unwrap()), 2);
    save(&mut store, entry("2026-11-06", Kind::OtherIncome, "500")).await;
    assert_eq!(get(store.review_items(Query::default()).await.unwrap()), 3);
}

#[tokio::test]
async fn control_import_only_accepts_the_chosen_duplicate() {
    let (dir, mut store) = setup().await;
    let path = dir.path().join("compensados.csv");
    std::fs::write(
        &path,
        "Fecha;Concepto;Importe\n06/11/2026;Ingreso;10,00\n06/11/2026;Gasto;-10,00\n",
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
        category: None,
        notes: None,
        cash_box: None,
        reference: None,
        cents: false,
        decimal_comma: true,
        date_format: ImportDateFormat::DayFirst,
    };
    std::fs::write(&path,"Fecha;Concepto;Importe\n06/11/2026;Venta;10,00\n06/11/2026;Venta;10,00\n06/11/2026;Venta;10,00\n").unwrap();
    let (preview, _, _) = store
        .prepare_import(
            ImportTable::read(&source).unwrap(),
            mapping.clone(),
            vec![3usize],
        )
        .await
        .unwrap();
    assert_eq!((preview.duplicates, preview.valid), (2, 2));
    assert_eq!(preview.income_cents, "2000");
    let hash = serde_json::to_value(preview).unwrap()["fingerprint"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(store
        .commit_import(
            Uuid::new_v4(),
            ImportTable::read(&source).unwrap(),
            mapping.clone(),
            hash.clone(),
            vec![4usize],
            false
        )
        .await
        .is_err());
    store
        .commit_import(
            Uuid::new_v4(),
            ImportTable::read(&source).unwrap(),
            mapping,
            hash,
            vec![3usize],
            false,
        )
        .await
        .unwrap();
    assert_eq!(store.entries().await.unwrap().len(), 2);
}

#[path = "accounting/operations.rs"]
mod operations;

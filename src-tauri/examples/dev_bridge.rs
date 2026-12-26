//! Loopback-only test harness. Never included in the installed application.
use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::post,
    Json, Router,
};
use nexora_lib::{
    domain::*,
    store::{Action, PreparedRestore, Store},
};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};
use tokio::sync::Mutex;
use tower_http::cors::{AllowOrigin, CorsLayer};
type BridgeState = Arc<Mutex<(Store, Option<PreparedRestore>)>>;
async fn handle(
    State(state): State<BridgeState>,
    Path(command): Path<String>,
    Json(args): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let result: Result<Value> = async {
        let mut state = state.lock().await;
        let (store, prepared) = &mut *state;
        let parse = |key: &str| args.get(key).cloned().ok_or_else(|| format!("Falta {key}"));
        match command.as_str() {
            "open_ledger" => Ok(json!(
                store
                    .open_ordered_ledger(
                        serde_json::from_value(parse("query")?).map_err(|e| e.to_string())?,
                        args.get("newest")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false),
                    )
                    .await?
            )),
            "ledger_page" => Ok(json!(
                store
                    .ledger_page(
                        serde_json::from_value(parse("view")?).map_err(|e| e.to_string())?,
                        serde_json::from_value(parse("target")?).map_err(|e| e.to_string())?,
                    )
                    .await?
            )),
            "pending_allocations" => Ok(json!(
                store
                    .pending_allocations(
                        serde_json::from_value(parse("view")?).map_err(|e| e.to_string())?,
                        args.get("after").and_then(Value::as_str).map(str::to_owned),
                    )
                    .await?
            )),
            "preview_correction" => Ok(json!(
                store
                    .preview_correction(
                        &serde_json::from_value(parse("draft")?).map_err(|e| e.to_string())?,
                    )
                    .await?
            )),
            "correction_links" => Ok(json!(
                store
                    .correction_links(args["id"].as_str().ok_or("Falta id")?,)
                    .await?
            )),
            "day_review" => Ok(json!(
                store
                    .day_review(args["date"].as_str().ok_or("Falta fecha")?,)
                    .await?
            )),
            "compare_periods" => Ok(json!(
                store
                    .compare_periods(
                        serde_json::from_value(parse("filters")?).map_err(|e| e.to_string())?,
                        serde_json::from_value(parse("first")?).map_err(|e| e.to_string())?,
                        serde_json::from_value(parse("second")?).map_err(|e| e.to_string())?,
                    )
                    .await?
            )),
            "ledger_entry" => Ok(json!(
                store
                    .ledger_entry(args.get("id").and_then(Value::as_str).ok_or("Falta id")?,)
                    .await?
            )),
            "update_ledger_selection" => Ok(json!(
                store
                    .update_ledger_selection(
                        serde_json::from_value(parse("view")?).map_err(|e| e.to_string())?,
                        serde_json::from_value(parse("change")?).map_err(|e| e.to_string())?,
                        serde_json::from_value(parse("pageIds")?).map_err(|e| e.to_string())?,
                    )
                    .await?
            )),
            "review_ledger_selection" => Ok(json!(
                store
                    .review_ledger_selection(
                        serde_json::from_value(parse("view")?).map_err(|e| e.to_string())?,
                        serde_json::from_value(parse("version")?).map_err(|e| e.to_string())?,
                        serde_json::from_value(parse("start")?).map_err(|e| e.to_string())?,
                    )
                    .await?
            )),
            "mutate_and_open_ledger" => Ok(json!(
                store
                    .mutate_and_open_ordered_ledger(
                        serde_json::from_value(parse("action")?).map_err(|e| e.to_string())?,
                        serde_json::from_value(parse("query")?).map_err(|e| e.to_string())?,
                        args.get("newest")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false),
                    )
                    .await?
            )),
            "mutate_and_get_book" => Ok(json!(
                store
                    .mutate_and_view(
                        serde_json::from_value(parse("action")?).map_err(|e| e.to_string())?,
                        serde_json::from_value(parse("query")?).map_err(|e| e.to_string())?
                    )
                    .await?
            )),
            "get_book" => serde_json::to_value(
                store
                    .view(serde_json::from_value(parse("query")?).map_err(|e| e.to_string())?)
                    .await?,
            )
            .map_err(|e| e.to_string()),
            "mutate" => Ok(json!(
                store
                    .mutate(
                        serde_json::from_value::<Action>(parse("action")?)
                            .map_err(|e| e.to_string())?
                    )
                    .await?
            )),
            "default_backup_dir" => Ok(json!(store.data_dir.join("backups").to_string_lossy())),
            "history" => Ok(json!(
                store
                    .query_history(
                        serde_json::from_value(parse("query")?).map_err(|e| e.to_string())?
                    )
                    .await?
            )),
            "history_order" => Ok(json!(
                store
                    .history_order(args["operation"].as_str().ok_or("Falta la operación")?)
                    .await?
            )),
            "preview_history_recovery" => Ok(json!(
                store
                    .preview_history_recovery(
                        serde_json::from_value(parse("selection")?).map_err(|e| e.to_string())?
                    )
                    .await?
            )),
            "create_backup" => Ok(json!(
                store
                    .backup(
                        PathBuf::from(args["directory"].as_str().ok_or("Falta carpeta")?),
                        false
                    )
                    .await?
            )),
            "inspect_backup" => {
                *prepared = None;
                let candidate = PreparedRestore::new(
                    &store.data_dir,
                    &PathBuf::from(args["path"].as_str().ok_or("Falta ruta")?),
                )
                .await?;
                let preview = candidate.preview();
                *prepared = Some(candidate);
                Ok(json!(preview))
            }
            "restore_backup" => {
                let candidate = PreparedRestore::take(
                    prepared,
                    args["token"].as_str().ok_or("Falta comprobar la copia")?,
                )?;
                store.restore_prepared(&candidate).await?;
                Ok(Value::Null)
            }
            "report_snapshot" => {
                let mut book = store
                    .report(
                        serde_json::from_value(parse("query")?).map_err(|e| e.to_string())?,
                        serde_json::from_value(args.get("ids").cloned().unwrap_or(Value::Null))
                            .map_err(|e| e.to_string())?,
                        args.get("reportKind")
                            .or_else(|| args.get("report_kind"))
                            .and_then(Value::as_str)
                            .unwrap_or("detailed"),
                    )
                    .await?;
                if args.get("includeNotes").and_then(Value::as_bool) == Some(false) {
                    book.discard_notes();
                }
                Ok(json!(book))
            }
            "update_configured" => Ok(json!(false)),
            "named_reports" => Ok(json!(store.named_reports().await?)),
            "monthly_budget" => Ok(json!(
                store
                    .monthly_budget(args["month"].as_str().ok_or("Mes no válido.")?)
                    .await?
            )),
            "review_items" => Ok(json!(
                store
                    .review_items(
                        serde_json::from_value(parse("query")?).map_err(|e| e.to_string())?
                    )
                    .await?
            )),
            "voided_movements" => Ok(json!(
                store
                    .voided_movements(
                        args["text"].as_str().ok_or("Búsqueda no válida.")?,
                        args["offset"].as_i64().ok_or("Página no válida.")?,
                        args["size"].as_i64().ok_or("Tamaño no válido.")?,
                    )
                    .await?
            )),
            "recycle_list" => Ok(json!(store.recycle_list().await?)),
            "saved_queries" => Ok(json!(store.saved_queries().await?)),
            "report_preferences" => Ok(json!(store.report_preferences().await?)),
            "cash_count_snapshot" => Ok(json!(store.cash_count_snapshot().await?)),
            "possible_duplicate" => Ok(json!(
                store
                    .possible_duplicate(
                        serde_json::from_value(parse("candidate")?).map_err(|e| e.to_string())?,
                    )
                    .await?
            )),
            "movement_templates" => Ok(json!(store.movement_templates().await?)),
            "cash_count_history" => Ok(json!(
                store.cash_count_history(args["before"].as_i64()).await?
            )),
            _ => Err("Comando no disponible en el puente de pruebas.".into()),
        }
    }
    .await;
    match result {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":nexora_lib::CommandError::from(e)})),
        ),
    }
}
#[tokio::main]
async fn main() {
    let path = std::env::var("NEXORA_TEST_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            std::env::temp_dir().join(format!("nexora-test-{}", uuid::Uuid::new_v4()))
        });
    let store = Store::open(path).await.expect("Libro de pruebas");
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::exact("http://127.0.0.1:1420".parse().unwrap()))
        .allow_methods([axum::http::Method::POST])
        .allow_headers([axum::http::header::CONTENT_TYPE]);
    let app = Router::new()
        .route("/", axum::routing::get(|| async { "Nexora test bridge" }))
        .route("/{command}", post(handle))
        .layer(cors)
        .with_state(Arc::new(Mutex::new((store, None))));
    let port: u16 = std::env::var("NEXORA_TEST_PORT")
        .unwrap_or_else(|_| "1431".into())
        .parse()
        .expect("Puerto de pruebas válido");
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .unwrap();
    println!(
        "Puente de pruebas en http://{}",
        listener.local_addr().unwrap()
    );
    axum::serve(listener, app).await.unwrap();
}

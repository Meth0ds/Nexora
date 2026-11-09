//! Loopback-only test harness. Never included in the installed application.
use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::post,
    Json, Router,
};
use nexora_lib::{
    domain::*,
    store::{Action, Store},
};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};
use tokio::sync::Mutex;
use tower_http::cors::{AllowOrigin, CorsLayer};
async fn handle(
    State(store): State<Arc<Mutex<Store>>>,
    Path(command): Path<String>,
    Json(args): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let result: Result<Value> = async {
        let mut store = store.lock().await;
        let parse = |key: &str| args.get(key).cloned().ok_or_else(|| format!("Falta {key}"));
        match command.as_str() {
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
                    .history(args.get("id").and_then(Value::as_str).map(str::to_string))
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
            "inspect_backup" => Ok(json!(
                Store::inspect(&PathBuf::from(args["path"].as_str().ok_or("Falta ruta")?)).await?
            )),
            "restore_backup" => {
                store
                    .restore(PathBuf::from(args["path"].as_str().ok_or("Falta ruta")?))
                    .await?;
                Ok(Value::Null)
            }
            "report_snapshot" => Ok(json!(
                store
                    .report(
                        serde_json::from_value(parse("query")?).map_err(|e| e.to_string())?,
                        serde_json::from_value(args.get("ids").cloned().unwrap_or(Value::Null))
                            .map_err(|e| e.to_string())?,
                        args.get("reportKind")
                            .or_else(|| args.get("report_kind"))
                            .and_then(Value::as_str)
                            .unwrap_or("detailed")
                    )
                    .await?
            )),
            "update_configured" => Ok(json!(false)),
            "report_preferences" => Ok(json!(store.report_preferences().await?)),
            _ => Err("Comando no disponible en el puente de pruebas.".into()),
        }
    }
    .await;
    match result {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({"error":e}))),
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
        .with_state(Arc::new(Mutex::new(store)));
    let port: u16 = std::env::var("NEXORA_TEST_PORT").unwrap_or_else(|_| "1431".into()).parse().expect("Puerto de pruebas válido");
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .unwrap();
    println!("Puente de pruebas en http://{}", listener.local_addr().unwrap());
    axum::serve(listener, app).await.unwrap();
}

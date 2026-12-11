use super::AppState;
use crate::{domain::Result, security, CommandError, CommandResult};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqliteSynchronous},
    Connection, FromRow, SqliteConnection,
};
use std::{
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::State;
use uuid::Uuid;

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Method {
    Password,
    RescueKey,
}

impl Method {
    fn value(self) -> &'static str {
        match self {
            Self::Password => "password",
            Self::RescueKey => "rescue_key",
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Rejected,
    Delayed,
    OpenFailed,
}

impl Outcome {
    fn value(self) -> &'static str {
        match self {
            Self::Rejected => "rejected",
            Self::Delayed => "delayed",
            Self::OpenFailed => "open_failed",
        }
    }
}

#[derive(Default)]
pub(super) struct SecurityAudit {
    gate: tokio::sync::Mutex<()>,
    missed: AtomicBool,
}

#[derive(Serialize, FromRow)]
struct SecurityEvent {
    id: i64,
    occurred_at: String,
    method: String,
    outcome: String,
    operation: String,
    code: String,
}

#[derive(Deserialize)]
pub struct SecurityQuery {
    from: Option<String>,
    until: Option<String>,
    method: Option<Method>,
    outcome: Option<Outcome>,
    before: Option<i64>,
}

#[derive(Serialize)]
pub struct SecurityPage {
    items: Vec<SecurityEvent>,
    next_before: Option<i64>,
    missed: bool,
}

pub(super) const DELAYED: &str =
    "NEXORA_BAD_CREDENTIAL:Espera unos segundos antes de volver a intentarlo.";

fn time(value: DateTime<Utc>) -> String {
    value.to_rfc3339_opts(SecondsFormat::Millis, true)
}

async fn connect(directory: &Path) -> Result<SqliteConnection> {
    tokio::fs::create_dir_all(directory)
        .await
        .map_err(|error| error.to_string())?;
    let options = SqliteConnectOptions::new()
        .filename(directory.join("security-audit.sqlite"))
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Full)
        .busy_timeout(std::time::Duration::from_secs(3));
    let mut conn = SqliteConnection::connect_with(&options)
        .await
        .map_err(|error| error.to_string())?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS security_attempts (
            id INTEGER PRIMARY KEY AUTOINCREMENT, occurred_at TEXT NOT NULL,
            method TEXT NOT NULL, outcome TEXT NOT NULL, operation TEXT NOT NULL, code TEXT NOT NULL
         )",
    )
    .execute(&mut conn)
    .await
    .map_err(|error| error.to_string())?;
    sqlx::query(
        "CREATE INDEX IF NOT EXISTS security_attempt_time ON security_attempts(occurred_at)",
    )
    .execute(&mut conn)
    .await
    .map_err(|error| error.to_string())?;
    Ok(conn)
}

async fn prune(conn: &mut SqliteConnection) -> Result<()> {
    sqlx::query(
        "DELETE FROM security_attempts WHERE occurred_at<? OR id<=
        (SELECT id FROM security_attempts ORDER BY id DESC LIMIT 1 OFFSET 10000)",
    )
    .bind(time(Utc::now() - chrono::Duration::days(180)))
    .execute(conn)
    .await
    .map_err(|error| error.to_string())?;
    Ok(())
}

impl SecurityAudit {
    pub(super) async fn record<T>(
        &self,
        directory: &Path,
        at: DateTime<Utc>,
        method: Method,
        operation: &'static str,
        result: &Result<T>,
    ) {
        let Err(error) = result else { return };
        let (outcome, code) = if error == DELAYED {
            (Outcome::Delayed, "LIMITED")
        } else if error == security::BAD_CREDENTIAL {
            (Outcome::Rejected, "BAD_CREDENTIAL")
        } else {
            let code = CommandError::from(error.clone()).code;
            if !matches!(
                code,
                "SECURITY_DAMAGED" | "SECURITY_FORMAT" | "SECURITY_IO" | "INVALID_DATA"
            ) {
                return;
            }
            (Outcome::OpenFailed, code)
        };
        let _gate = self.gate.lock().await;
        let stored: Result<()> = async {
            let mut conn = connect(directory).await?;
            sqlx::query("INSERT INTO security_attempts (occurred_at,method,outcome,operation,code) VALUES (?,?,?,?,?)")
                .bind(time(at)).bind(method.value()).bind(outcome.value()).bind(operation).bind(code)
                .execute(&mut conn).await.map_err(|error| error.to_string())?;
            prune(&mut conn).await?;
            conn.close().await.map_err(|error| error.to_string())
        }.await;
        if stored.is_err() {
            self.missed.store(true, Ordering::SeqCst);
        }
    }

    async fn page(&self, directory: &Path, query: SecurityQuery) -> Result<SecurityPage> {
        let boundary = |value: Option<String>| {
            value
                .map(|value| {
                    DateTime::parse_from_rfc3339(&value)
                        .map(|value| time(value.with_timezone(&Utc)))
                        .map_err(|_| "Introduce fechas válidas para consultar Seguridad.")
                })
                .transpose()
        };
        let from = boundary(query.from)?;
        let until = boundary(query.until)?;
        if matches!((&from, &until), (Some(from), Some(until)) if from >= until) {
            return Err("La fecha final debe ser igual o posterior a la inicial.".into());
        }
        let _gate = self.gate.lock().await;
        let mut conn = connect(directory).await?;
        prune(&mut conn).await?;
        let mut items = sqlx::query_as::<_, SecurityEvent>(
            "SELECT * FROM security_attempts
            WHERE (?1 IS NULL OR occurred_at>=?1) AND (?2 IS NULL OR occurred_at<?2)
              AND (?3 IS NULL OR method=?3) AND (?4 IS NULL OR outcome=?4)
              AND (?5 IS NULL OR id<?5) ORDER BY id DESC LIMIT 51",
        )
        .bind(from)
        .bind(until)
        .bind(query.method.map(Method::value))
        .bind(query.outcome.map(Outcome::value))
        .bind(query.before)
        .fetch_all(&mut conn)
        .await
        .map_err(|error| error.to_string())?;
        conn.close().await.map_err(|error| error.to_string())?;
        let next_before = if items.len() > 50 {
            items.pop();
            items.last().map(|event| event.id)
        } else {
            None
        };
        Ok(SecurityPage {
            items,
            next_before,
            missed: self.missed.load(Ordering::SeqCst),
        })
    }
}

#[tauri::command]
pub(super) async fn security_history(
    state: State<'_, AppState>,
    session: Option<Uuid>,
    query: SecurityQuery,
) -> CommandResult<SecurityPage> {
    let result: Result<_> = async {
        let admitted = state.security.admit_webview(session)?;
        let page = state.security.audit.page(&state.data_dir(), query).await?;
        if state.security.admit_webview(session)? != admitted {
            return Err(security::LOCKED.into());
        }
        Ok(page)
    }
    .await;
    result.map_err(CommandError::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn attempts_keep_exact_time_and_classification_without_credential_text() {
        let directory = tempfile::tempdir().unwrap();
        let audit = SecurityAudit::default();
        let at = Utc::now();
        audit
            .record(
                directory.path(),
                at,
                Method::Password,
                "unlock",
                &Err::<(), _>(security::BAD_CREDENTIAL.into()),
            )
            .await;
        audit
            .record(
                directory.path(),
                at,
                Method::RescueKey,
                "recover_password",
                &Err::<(), _>(DELAYED.into()),
            )
            .await;
        audit
            .record(
                directory.path(),
                at,
                Method::Password,
                "open_backup",
                &Err::<(), _>("NEXORA_SECURITY_IO:Texto que no debe guardarse".into()),
            )
            .await;
        audit
            .record(directory.path(), at, Method::Password, "unlock", &Ok(()))
            .await;
        let result = audit
            .page(
                directory.path(),
                SecurityQuery {
                    from: Some(time(at - chrono::Duration::seconds(1))),
                    until: None,
                    method: None,
                    outcome: None,
                    before: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(result.items.len(), 3);
        assert_eq!(result.items[0].occurred_at, time(at));
        assert_eq!(result.items[0].outcome, "open_failed");
        assert_eq!(result.items[1].outcome, "delayed");
        assert_eq!(result.items[2].outcome, "rejected");
        assert!(!serde_json::to_string(&result)
            .unwrap()
            .contains("Texto que no debe guardarse"));
        let rescue = audit
            .page(
                directory.path(),
                SecurityQuery {
                    from: None,
                    until: None,
                    method: Some(Method::RescueKey),
                    outcome: Some(Outcome::Delayed),
                    before: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(rescue.items.len(), 1);
        assert_eq!(rescue.items[0].operation, "recover_password");
    }
}

use super::{err, now, Action, Store};
use crate::domain::{date, Result};
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::fmt;
use unicode_normalization::UnicodeNormalization;
use zeroize::Zeroizing;

const STALE: &str = "NEXORA_CONFLICT:El cierre ha cambiado. Actualiza la jornada.";
const CREDENTIAL: &str = "NEXORA_DAY_CREDENTIAL:Introduce la clave de esta jornada.";
const REJECTED: &str = "NEXORA_DAY_CREDENTIAL:La clave de esta jornada no es correcta.";

#[derive(Clone, Deserialize)]
#[serde(transparent)]
pub struct DaySecret(Zeroizing<String>);

impl fmt::Debug for DaySecret {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("[credencial omitida]")
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct DayCredentials {
    pub current: Option<DaySecret>,
    pub next: Option<DaySecret>,
    pub new_recovery: Option<DaySecret>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DayProtectionMode {
    #[default]
    Keep,
    Set,
    Remove,
}

impl DayProtectionMode {
    pub fn is_keep(&self) -> bool {
        *self == Self::Keep
    }
}

#[derive(Debug)]
pub(super) enum DayProtectionChange {
    Keep,
    Replace { password: String, recovery: String },
    Remove,
}

#[derive(Serialize)]
pub struct DayAccessEvent {
    occurred_at: String,
    outcome: String,
    wait_seconds: i64,
}

struct DayAccessAttempt {
    failures: i64,
    retry_after: i64,
}

fn normalise(secret: &DaySecret, recovery: bool) -> Option<Zeroizing<String>> {
    let value = secret.0.as_str();
    if value.len() > 4096 {
        return None;
    }
    let value: Zeroizing<String> = Zeroizing::new(if recovery {
        value
            .chars()
            .filter(|c| !c.is_ascii_whitespace() && *c != '-')
            .map(|c| c.to_ascii_uppercase())
            .collect()
    } else {
        value.nfc().collect()
    });
    let valid = if recovery {
        value.len() == 40 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
    } else {
        value.chars().count() >= 15 && value.len() <= 1024 && !value.trim().is_empty()
    };
    valid.then_some(value)
}

fn hash(secret: &DaySecret, recovery: bool) -> Result<String> {
    let phrase = normalise(secret, recovery).ok_or(if recovery {
        "Genera y guarda la clave de recuperación de esta jornada."
    } else {
        "Usa una clave de al menos 15 caracteres y hasta 1024 bytes."
    })?;
    let mut random = [0; 16];
    getrandom::fill(&mut random).map_err(err)?;
    let salt = SaltString::encode_b64(&random).map_err(err)?;
    Argon2::default()
        .hash_password(phrase.as_bytes(), &salt)
        .map(|verifier| verifier.to_string())
        .map_err(err)
}

fn verify(secret: &DaySecret, recovery: bool, encoded: &str) -> Result<bool> {
    let parsed =
        PasswordHash::new(encoded).map_err(|_| "La protección de la jornada no se puede leer.")?;
    Ok(normalise(secret, recovery).is_some_and(|phrase| {
        Argon2::default()
            .verify_password(phrase.as_bytes(), &parsed)
            .is_ok()
    }))
}

impl Store {
    async fn day_access_attempt(&mut self, day: &str) -> Result<Option<DayAccessAttempt>> {
        let row = sqlx::query("SELECT failures,retry_after FROM day_access_attempts WHERE day=?")
            .bind(day)
            .fetch_optional(&mut self.conn)
            .await
            .map_err(err)?;
        Ok(row.map(|row| DayAccessAttempt {
            failures: row.get("failures"),
            retry_after: row.get("retry_after"),
        }))
    }

    pub(super) async fn day_access_log(&mut self, day: &str) -> Result<Vec<DayAccessEvent>> {
        let rows = sqlx::query(
            "SELECT occurred_at,outcome,wait_seconds FROM day_access_log
            WHERE day=? ORDER BY id DESC LIMIT 20",
        )
        .bind(day)
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?;
        Ok(rows
            .into_iter()
            .map(|row| DayAccessEvent {
                occurred_at: row.get("occurred_at"),
                outcome: row.get("outcome"),
                wait_seconds: row.get("wait_seconds"),
            })
            .collect())
    }

    async fn record_day_access(
        &mut self,
        day: &str,
        failures: i64,
        retry_after: i64,
        wait: i64,
        outcome: &str,
    ) -> Result<()> {
        let mut transaction = super::StoreTransaction::begin(self).await?;
        let timestamp = now();
        sqlx::query("INSERT INTO day_access_attempts(day,failures,retry_after,last_at,last_result)
            VALUES(?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET failures=excluded.failures,
            retry_after=excluded.retry_after,last_at=excluded.last_at,last_result=excluded.last_result")
            .bind(day).bind(failures).bind(retry_after).bind(&timestamp).bind(outcome)
            .execute(&mut transaction.conn).await.map_err(err)?;
        sqlx::query(
            "INSERT INTO day_access_log(day,occurred_at,outcome,wait_seconds) VALUES(?,?,?,?)",
        )
        .bind(day)
        .bind(timestamp)
        .bind(outcome)
        .bind(wait)
        .execute(&mut transaction.conn)
        .await
        .map_err(err)?;
        sqlx::query("DELETE FROM day_access_log WHERE id < (SELECT id FROM day_access_log ORDER BY id DESC LIMIT 1 OFFSET 1999)")
            .execute(&mut transaction.conn).await.map_err(err)?;
        transaction.commit().await
    }

    pub(super) async fn reset_day_attempts(&mut self, day: &str) -> Result<()> {
        sqlx::query("DELETE FROM day_access_attempts WHERE day=?")
            .bind(day)
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        Ok(())
    }

    async fn attempt_day_key(
        &mut self,
        day: &str,
        secret: Option<&DaySecret>,
        recovery: bool,
        verifier: &str,
    ) -> Result<()> {
        let secret = secret.ok_or(CREDENTIAL)?;
        let time = chrono::Utc::now().timestamp();
        let attempt = self.day_access_attempt(day).await?;
        if let Some(attempt) = &attempt {
            if attempt.retry_after > time {
                let seconds = attempt.retry_after - time;
                self.record_day_access(
                    day,
                    attempt.failures,
                    attempt.retry_after,
                    seconds,
                    "delayed",
                )
                .await?;
                return Err(format!(
                    "NEXORA_DAY_THROTTLED:Espera {seconds} s antes de volver a intentarlo."
                ));
            }
        }
        let secret = secret.clone();
        let verifier = verifier.to_owned();
        if tokio::task::spawn_blocking(move || verify(&secret, recovery, &verifier))
            .await
            .map_err(err)??
        {
            return Ok(());
        }
        let failures = attempt.map_or(1, |value| value.failures.saturating_add(1).clamp(1, 10));
        let delay = if failures < 3 {
            0
        } else {
            (1_i64 << (failures - 2)).min(120)
        };
        let retry_after = chrono::Utc::now().timestamp() + delay;
        self.record_day_access(day, failures, retry_after, delay, "rejected")
            .await?;
        Err(REJECTED.into())
    }

    pub(super) async fn authorize_day_action(
        &mut self,
        action: &Action,
    ) -> Result<DayProtectionChange> {
        let (day, revision, credentials, mode, recovery, require_if_protected) = match action {
            Action::CloseDay {
                draft, credentials, ..
            } => (
                draft.count.date.clone(),
                draft.expected_revision,
                credentials,
                draft.protection,
                false,
                false,
            ),
            Action::ReopenDay {
                date,
                revision,
                credentials,
                ..
            } => (
                date.clone(),
                *revision,
                credentials,
                DayProtectionMode::Keep,
                false,
                true,
            ),
            Action::ResetDayProtection {
                date,
                revision,
                credentials,
                reason,
                ..
            } => {
                super::workflows::validate_reopening_reason(reason)?;
                (
                    date.clone(),
                    *revision,
                    credentials,
                    DayProtectionMode::Set,
                    true,
                    true,
                )
            }
            Action::CorrectMovement {
                draft,
                preview,
                credentials,
                ..
            } if draft.compensation_date.is_none() => {
                let entry = self.entry_by_id(&draft.id).await?.ok_or(STALE)?;
                (
                    entry.date,
                    preview.closure_revision,
                    credentials,
                    DayProtectionMode::Keep,
                    false,
                    true,
                )
            }
            _ => return Ok(DayProtectionChange::Keep),
        };
        date(&day)?;
        let row = sqlx::query("SELECT revision,status,password_verifier,recovery_verifier FROM day_closures WHERE date=?")
            .bind(&day).fetch_optional(&mut self.conn).await.map_err(err)?;
        if row.as_ref().map_or(0, |row| row.get::<i64, _>("revision")) != revision {
            return Err(STALE.into());
        }
        if recovery
            && row
                .as_ref()
                .is_none_or(|row| row.get::<Option<String>, _>("password_verifier").is_none())
        {
            return Err("Esta jornada no está protegida con clave.".into());
        }
        if let Some(row) = &row {
            if require_if_protected || !mode.is_keep() || row.get::<String, _>("status") == "review"
            {
                let field = if recovery {
                    "recovery_verifier"
                } else {
                    "password_verifier"
                };
                if let Some(verifier) = row.get::<Option<String>, _>(field) {
                    self.attempt_day_key(&day, credentials.current.as_ref(), recovery, &verifier)
                        .await?;
                } else if recovery {
                    return Err("La jornada no tiene una clave de recuperación disponible.".into());
                }
            }
        }
        match mode {
            DayProtectionMode::Keep => Ok(DayProtectionChange::Keep),
            DayProtectionMode::Remove => Ok(DayProtectionChange::Remove),
            DayProtectionMode::Set => {
                let password = credentials
                    .next
                    .clone()
                    .ok_or("Introduce la nueva clave de la jornada.")?;
                let recovery = credentials
                    .new_recovery
                    .clone()
                    .ok_or("Genera y guarda la clave de recuperación.")?;
                if let Some(previous) =
                    row.and_then(|row| row.get::<Option<String>, _>("recovery_verifier"))
                {
                    let candidate = recovery.clone();
                    if tokio::task::spawn_blocking(move || verify(&candidate, true, &previous))
                        .await
                        .map_err(err)??
                    {
                        return Err(
                            "Genera una nueva clave de recuperación para esta jornada.".into()
                        );
                    }
                }
                tokio::task::spawn_blocking(move || {
                    Ok(DayProtectionChange::Replace {
                        password: hash(&password, false)?,
                        recovery: hash(&recovery, true)?,
                    })
                })
                .await
                .map_err(err)?
            }
        }
    }

    pub(super) async fn apply_day_protection(
        &mut self,
        day: &str,
        change: DayProtectionChange,
    ) -> Result<()> {
        let (password, recovery) = match change {
            DayProtectionChange::Keep => return Ok(()),
            DayProtectionChange::Replace { password, recovery } => (Some(password), Some(recovery)),
            DayProtectionChange::Remove => (None, None),
        };
        sqlx::query("UPDATE day_closures SET password_verifier=?,recovery_verifier=? WHERE date=?")
            .bind(password)
            .bind(recovery)
            .bind(day)
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        self.reset_day_attempts(day).await
    }
}

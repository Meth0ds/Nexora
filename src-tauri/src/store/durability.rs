use super::{
    attachment_vault::{self, Vault},
    backups, err, Store,
};
use crate::{domain::Result, security::Key};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::Instant;
use std::{
    collections::HashSet,
    fs,
    io::{BufReader, Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

const STATE: &str = "durable-backup-status.json";
const RECENT: &str = "recent-backups";
const LOCAL_PREFIX: &str = "nexora-local-";
const LOCAL_COUNT: usize = 30;
const DAILY_DAYS: i64 = 7;
/// Older copies are removed earlier when together they take more than this.
const LOCAL_BYTES: u64 = 1024 * 1024 * 1024;
const LOW_SPACE: u64 = 512 * 1024 * 1024;
const MIRROR_CHECK_INTERVAL: std::time::Duration = std::time::Duration::from_secs(120);
pub(super) const BACKUP_PAUSED: &str = "NEXORA_BACKUP_PENDING:El último cambio está guardado. Crea una copia reciente o corrige el destino antes de guardar más cambios.";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BackupHealth {
    pub revision: Option<Uuid>,
    pub local_at: Option<String>,
    pub external_at: Option<String>,
    pub local_current: bool,
    pub external_current: bool,
    pub blocked: bool,
    pub local_error: Option<String>,
    pub external_error: Option<String>,
    /// Space used by the recent local copies and their receipts.
    pub local_bytes: u64,
    pub low_space: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecentBackup {
    pub path: String,
    pub created_at: String,
    pub encrypted: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub before_migration: bool,
}

#[derive(Clone, Serialize, Deserialize)]
struct VerifiedCopy {
    revision: Uuid,
    path: PathBuf,
    at: DateTime<Utc>,
    hash: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Durability {
    revision: Option<Uuid>,
    local: Option<VerifiedCopy>,
    external: Option<VerifiedCopy>,
    manual: Option<VerifiedCopy>,
    changed_at: Option<DateTime<Utc>>,
    pending_since: Option<DateTime<Utc>>,
    failed_at: Option<DateTime<Utc>>,
    #[serde(skip)]
    local_bytes: u64,
    #[serde(skip)]
    low_space: bool,
    #[serde(skip)]
    external_checked_at: Option<Instant>,
    local_error: Option<String>,
    external_error: Option<String>,
}

impl Durability {
    fn matches(&self, copy: Option<&VerifiedCopy>) -> bool {
        copy.is_some_and(|copy| Some(copy.revision) == self.revision)
    }

    fn health(&self) -> BackupHealth {
        let local_current = self.matches(self.local.as_ref());
        let external_current = self.matches(self.external.as_ref());
        BackupHealth {
            revision: self.revision,
            local_at: self.local.as_ref().map(|copy| copy.at.to_rfc3339()),
            external_at: self.external.as_ref().map(|copy| copy.at.to_rfc3339()),
            local_current,
            external_current,
            blocked: self.revision.is_some()
                && !local_current
                && !external_current
                && !self.matches(self.manual.as_ref()),
            local_error: self.local_error.clone(),
            external_error: self.external_error.clone(),
            local_bytes: self.local_bytes,
            low_space: self.low_space,
        }
    }
}

// Bytes and paths captured while the book is open. Mirroring never needs the
// SQLite connection or the key and can run outside the store lock.
pub(crate) struct MirrorJob {
    source: VerifiedCopy,
    recheck: Option<VerifiedCopy>,
    destination: PathBuf,
    prefix: String,
    retention: usize,
    key: Option<Key>,
}

pub(crate) struct MirrorResult {
    revision: Uuid,
    previous: Option<PathBuf>,
    result: Result<(VerifiedCopy, Vec<PathBuf>)>,
}

fn file_hash(path: &Path) -> Result<String> {
    let mut input = BufReader::new(fs::File::open(path).map_err(err)?);
    let mut digest = Sha256::new();
    let mut buffer = vec![0; 128 * 1024];
    loop {
        let length = input.read(&mut buffer).map_err(err)?;
        if length == 0 {
            break;
        }
        digest.update(&buffer[..length]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn stored_copy(path: PathBuf, revision: Uuid) -> Result<VerifiedCopy> {
    Ok(VerifiedCopy {
        revision,
        hash: file_hash(&path)?,
        path,
        at: Utc::now(),
    })
}

async fn validate_receipt(copy: &mut Option<VerifiedCopy>, revision: Option<Uuid>) {
    let Some(record) = copy else { return };
    if Some(record.revision) != revision {
        return;
    }
    let path = record.path.clone();
    let hash = record.hash.clone();
    let verified = tokio::task::spawn_blocking(move || {
        file_hash(&path).is_ok_and(|actual| actual == hash)
            && attachment_vault::receipts_present(&path)
    });
    if !matches!(
        tokio::time::timeout(std::time::Duration::from_secs(3), verified).await,
        Ok(Ok(true)),
    ) {
        *copy = None;
    }
}

fn timestamp() -> String {
    Utc::now().format("%Y%m%d-%H%M%S%f").to_string()
}

fn backup_time(filename: &str) -> Option<DateTime<Utc>> {
    let time = filename.strip_prefix(LOCAL_PREFIX)?.get(..24)?;
    chrono::NaiveDateTime::parse_from_str(time, "%Y%m%d-%H%M%S%f")
        .ok()
        .map(|time| time.and_utc())
}

fn local_files(root: &Path) -> Vec<(DateTime<Utc>, PathBuf)> {
    let Ok(files) = fs::read_dir(root.join(RECENT)) else {
        return Vec::new();
    };
    let mut copies: Vec<_> = files
        .filter_map(|file| {
            let file = file.ok()?;
            if !file.file_type().ok()?.is_file() {
                return None;
            }
            let name = file.file_name();
            let name = name.to_str()?;
            let path = file.path();
            if !matches!(
                path.extension().and_then(|value| value.to_str()),
                Some("sqlite" | "nexora")
            ) {
                return None;
            }
            let at = backup_time(name)?;
            let suffix = path
                .file_stem()?
                .to_str()?
                .strip_prefix(LOCAL_PREFIX)?
                .get(25..)?;
            Uuid::parse_str(suffix.get(..36)?).ok()?;
            Uuid::parse_str(suffix.get(37..)?).ok()?;
            Some((at, path))
        })
        .collect();
    copies.sort_unstable_by(|a, b| b.cmp(a));
    copies
}

fn size(path: &Path) -> u64 {
    fs::metadata(path).map_or(0, |file| file.len())
}

/// Warn while there is still room for several more copies.
fn is_low(free: u64, copy: u64) -> bool {
    free < LOW_SPACE.max(copy.saturating_mul(10))
}

/// The newest copy and one per day are always kept, whatever they take.
fn trim_local(root: &Path, book: Uuid, newest: &Path, budget: u64) {
    let limit = Utc::now().date_naive() - Duration::days(DAILY_DAYS - 1);
    let mut retained_days = HashSet::new();
    let copies = local_files(root).into_iter().filter(|(_, file)| {
        file.file_name()
            .and_then(|value| value.to_str())
            .and_then(|name| name.strip_prefix(LOCAL_PREFIX)?.get(25..61))
            .is_some_and(|id| Uuid::parse_str(id).ok() == Some(book))
    });
    let mut used = 0_u64;
    for (index, (at, file)) in copies.enumerate() {
        let daily = at.date_naive() >= limit && retained_days.insert(at.date_naive());
        let bytes = size(&file);
        let fits = index < LOCAL_COUNT && used.saturating_add(bytes) <= budget;
        if file != newest && !daily && !fits {
            // Delete the copy first: a list without its copy is harmless.
            if fs::remove_file(&file).is_ok() {
                let _ = fs::remove_file(attachment_vault::list_path(&file));
            }
        } else {
            used = used.saturating_add(bytes);
        }
    }
    let remaining: Vec<_> = local_files(root)
        .into_iter()
        .map(|(_, file)| file)
        .collect();
    attachment_vault::collect(&root.join(RECENT), &remaining);
}

fn local_usage(root: &Path) -> u64 {
    let copies: u64 = local_files(root).iter().map(|(_, file)| size(file)).sum();
    copies.saturating_add(attachment_vault::used(&root.join(RECENT)))
}

impl MirrorJob {
    pub(crate) async fn execute(self) -> MirrorResult {
        let revision = self.source.revision;
        let previous = self.recheck.as_ref().map(|copy| copy.path.clone());
        MirrorResult {
            revision,
            previous,
            result: self.publish().await,
        }
    }

    async fn publish(mut self) -> Result<(VerifiedCopy, Vec<PathBuf>)> {
        if let Some(copy) = self.recheck.take() {
            let (copy, intact) = tokio::task::spawn_blocking(move || {
                let intact = file_hash(&copy.path).is_ok_and(|hash| hash == copy.hash);
                (copy, intact)
            })
            .await
            .map_err(err)?;
            if intact {
                return Ok((copy, Vec::new()));
            }
        }
        if attachment_vault::list_path(&self.source.path).is_file() {
            return self.publish_complete().await;
        }
        tokio::task::spawn_blocking(move || {
            fs::create_dir_all(&self.destination).map_err(err)?;
            let expired = self.expired();
            let path = self.target()?;
            let mut input = fs::File::open(&self.source.path).map_err(err)?;
            let mut temp = tempfile::NamedTempFile::new_in(&self.destination).map_err(err)?;
            std::io::copy(&mut input, &mut temp).map_err(err)?;
            temp.flush().map_err(err)?;
            crate::security::sync_file_durable(temp.as_file()).map_err(err)?;
            if file_hash(temp.path())? != self.source.hash {
                return Err(
                    "La copia del destino no coincide con la copia local verificada.".into(),
                );
            }
            temp.persist_noclobber(&path).map_err(err)?;
            crate::security::sync_directory(&self.destination).map_err(err)?;
            let published = stored_copy(path, self.source.revision)?;
            if published.hash != self.source.hash {
                return Err("La copia publicada no coincide con la copia local verificada.".into());
            }
            Ok((published, expired))
        })
        .await
        .map_err(err)?
    }

    /// The external copy must not depend on this computer, so the receipts
    /// shared by the local copies are put back into it.
    async fn publish_complete(self) -> Result<(VerifiedCopy, Vec<PathBuf>)> {
        tokio::fs::create_dir_all(&self.destination)
            .await
            .map_err(err)?;
        let expired = self.expired();
        let path = self.target()?;
        let source = self.source.clone();
        let unchanged = tokio::task::spawn_blocking(move || {
            file_hash(&source.path).is_ok_and(|hash| hash == source.hash)
        })
        .await
        .map_err(err)?;
        if !unchanged {
            return Err("La copia local ha cambiado desde que se verificó.".into());
        }
        let (stage, envelope) =
            attachment_vault::assemble(&self.source.path, &self.destination, self.key.as_ref())
                .await?;
        tokio::task::spawn_blocking(move || {
            let snapshot = stage.path().join("snapshot.sqlite");
            match envelope {
                Some(envelope) => crate::security::pack_backup(stage, &path, &envelope)?,
                None => {
                    fs::File::options()
                        .write(true)
                        .open(&snapshot)
                        .and_then(|file| crate::security::sync_file_durable(&file))
                        .map_err(err)?;
                    crate::security::move_file(&snapshot, &path)?;
                    crate::security::sync_directory(&self.destination).map_err(err)?;
                }
            }
            Ok((stored_copy(path, self.source.revision)?, expired))
        })
        .await
        .map_err(err)?
    }

    // Only consider files that existed before this publication. A later
    // backup must remain safe even if deletion starts after a new write.
    fn expired(&self) -> Vec<PathBuf> {
        let mut expired = backups::backup_paths(&self.destination, &self.prefix);
        expired.truncate(
            expired
                .len()
                .saturating_add(1)
                .saturating_sub(self.retention),
        );
        expired
    }

    fn target(&self) -> Result<PathBuf> {
        let extension = self
            .source
            .path
            .extension()
            .and_then(|s| s.to_str())
            .ok_or("La copia local no tiene un formato reconocido.")?;
        Ok(self.destination.join(format!(
            "{}{}-{}.{}",
            self.prefix,
            timestamp(),
            Uuid::new_v4(),
            extension
        )))
    }
}

impl Store {
    pub(super) fn has_backup_recovery_evidence(data_dir: &Path) -> bool {
        fs::read(data_dir.join(STATE))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Durability>(&bytes).ok())
            .is_some_and(|state| state.revision.is_some())
            || !local_files(data_dir).is_empty()
            || backups::has_legacy_recovery_evidence(data_dir)
    }

    pub(crate) async fn stamp_backup_revision(&mut self) -> Result<Uuid> {
        let revision = Uuid::new_v4();
        sqlx::query("INSERT INTO backup_revision(id, revision) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision")
            .bind(revision.to_string()).execute(&mut self.conn).await.map_err(err)?;
        Ok(revision)
    }

    async fn backup_revision(&mut self) -> Result<Option<Uuid>> {
        let value: Option<String> =
            sqlx::query_scalar("SELECT revision FROM backup_revision WHERE id=1")
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?;
        value
            .map(|value| Uuid::parse_str(&value).map_err(err))
            .transpose()
    }

    pub(crate) async fn enable_durable_backups(&mut self) {
        let mut state: Durability = fs::read(self.data_dir.join(STATE))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        validate_receipt(&mut state.local, state.revision).await;
        // A healthy local copy is sufficient to open the book, even when a
        // removable or network destination is unavailable.
        if !state.matches(state.local.as_ref()) {
            validate_receipt(&mut state.external, state.revision).await;
            if !state.matches(state.external.as_ref()) {
                validate_receipt(&mut state.manual, state.revision).await;
            }
        }
        self.durability = Some(state);
        self.protect_current_revision().await;
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) async fn repair_backup(&mut self) {
        if let Some(state) = &mut self.durability {
            validate_receipt(&mut state.local, state.revision).await;
        }
        let vault = Vault::new(
            &self.data_dir.join(RECENT),
            self.protection.as_ref().map(|protection| &protection.key),
        );
        // A copy is only as good as its receipts. Write a new one if any was damaged.
        if !matches!(vault.discard_damaged(&mut self.conn).await, Ok(false)) {
            if let Some(state) = &mut self.durability {
                state.local = None;
            }
        }
        self.protect_current_revision().await;
    }

    #[cfg(feature = "desktop")]
    pub(crate) fn backup_needs_repair(&self) -> bool {
        self.durability.as_ref().is_some_and(|state| {
            state.health().blocked
                || state.local_error.is_some()
                || state.local.as_ref().is_some_and(|copy| {
                    Some(copy.revision) == state.revision && !copy.path.is_file()
                })
        })
    }

    pub(crate) fn backup_health(&self) -> Option<BackupHealth> {
        self.durability.as_ref().map(Durability::health)
    }

    pub(super) async fn check_backup_barrier(&mut self, repair: bool) -> Result<()> {
        if let Some(state) = &mut self.durability {
            if state.matches(state.local.as_ref())
                && state
                    .local
                    .as_ref()
                    .is_some_and(|copy| !copy.path.is_file())
            {
                state.local = None;
                state.local_error =
                    Some("La copia local más reciente ya no está disponible.".into());
            }
            if !state.matches(state.local.as_ref()) {
                validate_receipt(&mut state.external, state.revision).await;
                if !state.matches(state.external.as_ref()) {
                    validate_receipt(&mut state.manual, state.revision).await;
                }
            }
        }
        if let Some(health) = self.backup_health() {
            if health.blocked && !repair {
                return Err(BACKUP_PAUSED.into());
            }
        }
        Ok(())
    }

    fn persist_durability(&mut self) {
        if let Some(state) = &self.durability {
            if let Err(error) = backups::write_status(&self.data_dir.join(STATE), state) {
                self.backup_status_warning = Some(format!("No se ha podido guardar el estado de la protección. Nexora comprobará las copias al volver a abrir. {error}"));
            }
        }
    }

    async fn write_revision_snapshot(
        &mut self,
        path: PathBuf,
        revision: Uuid,
        share_receipts: bool,
    ) -> Result<VerifiedCopy> {
        self.verified_snapshot(&path, share_receipts).await?;
        tokio::task::spawn_blocking(move || stored_copy(path, revision))
            .await
            .map_err(err)?
    }

    async fn external_prefix(&mut self) -> Result<String> {
        Ok(format!(
            "nexora-libro-{}-auto-{}-continuas-",
            Self::book_identity(&mut self.conn).await?,
            backups::backup_writer(&self.data_dir)?
        ))
    }

    pub(crate) async fn protect_current_revision(&mut self) {
        if self.durability.is_none() {
            return;
        }
        let result = self.protect_revision().await;
        if let Err(error) = result {
            let state = self.durability.as_mut().expect("backup enabled");
            state.local_error = Some(error);
            // A failure reading snapshot metadata must never release the barrier.
            state.revision = Some(Uuid::nil());
        }
        let root = self.data_dir.clone();
        let latest = self.last_local_size();
        let measured = tokio::task::spawn_blocking(move || {
            let low = crate::disk::available(&root).is_some_and(|free| is_low(free, latest));
            (local_usage(&root), low)
        })
        .await;
        if let (Ok((bytes, low)), Some(state)) = (measured, &mut self.durability) {
            state.local_bytes = bytes;
            state.low_space = low;
        }
        self.persist_durability();
    }

    fn last_local_size(&self) -> u64 {
        self.durability
            .as_ref()
            .and_then(|state| state.local.as_ref())
            .map_or_else(|| size(&self.book_path), |copy| size(&copy.path))
    }

    async fn protect_revision(&mut self) -> Result<()> {
        let Some(settings) = self.settings().await? else {
            return Ok(());
        };
        let revision = match self.backup_revision().await? {
            Some(revision) => revision,
            None => self.stamp_backup_revision().await?,
        };
        let state = self.durability.as_mut().expect("backup enabled");
        if state.revision != Some(revision) {
            state.revision = Some(revision);
            let time = Utc::now();
            state.changed_at = Some(time);
            state.pending_since.get_or_insert(time);
        }
        if !state.matches(state.external.as_ref()) {
            state.pending_since.get_or_insert_with(Utc::now);
            state.changed_at.get_or_insert_with(Utc::now);
        }
        if state.matches(state.local.as_ref())
            && state.local.as_ref().is_some_and(|copy| copy.path.is_file())
        {
            return Ok(());
        }
        if state.matches(state.local.as_ref()) {
            state.local = None;
        }
        let ext = if self.protection.is_some() {
            "nexora"
        } else {
            "sqlite"
        };
        let book = Self::book_identity(&mut self.conn).await?;
        let local = self.data_dir.join(RECENT).join(format!(
            "{LOCAL_PREFIX}{}-{book}-{revision}.{ext}",
            timestamp()
        ));
        let root = self.data_dir.clone();
        let expected = self.last_local_size().saturating_mul(2);
        let previous = self
            .durability
            .as_ref()
            .and_then(|state| state.local.as_ref())
            .map(|copy| copy.path.clone());
        // Make room before writing instead of failing with a full disk.
        let _ = tokio::task::spawn_blocking(move || {
            if crate::disk::available(&root).is_some_and(|free| free < expected) {
                trim_local(&root, book, &previous.unwrap_or_default(), 0);
            }
        })
        .await;
        match self.write_revision_snapshot(local, revision, true).await {
            Ok(copy) => {
                let root = self.data_dir.clone();
                let newest = copy.path.clone();
                let state = self.durability.as_mut().expect("backup enabled");
                state.local = Some(copy);
                state.local_error = None;
                let _ = tokio::task::spawn_blocking(move || {
                    trim_local(&root, book, &newest, LOCAL_BYTES);
                })
                .await;
            }
            Err(local_error) => {
                let state = self.durability.as_mut().expect("backup enabled");
                state.local_error = Some(local_error);
                validate_receipt(&mut state.external, state.revision).await;
                if !state.matches(state.external.as_ref()) {
                    validate_receipt(&mut state.manual, state.revision).await;
                }
                if !state.matches(state.external.as_ref()) && !state.matches(state.manual.as_ref())
                {
                    let prefix = self.external_prefix().await?;
                    let destination = PathBuf::from(settings.backup_dir);
                    let path = destination.join(format!(
                        "{prefix}{}-{}.{ext}",
                        timestamp(),
                        Uuid::new_v4()
                    ));
                    let external = self.write_revision_snapshot(path, revision, false).await;
                    let state = self.durability.as_mut().expect("backup enabled");
                    match external {
                        Ok(copy) => {
                            let latest = copy.path.clone();
                            state.external = Some(copy);
                            state.external_error = None;
                            state.external_checked_at = Some(Instant::now());
                            state.pending_since = None;
                            backups::prune_backups(destination, prefix, settings.retention, latest)
                                .await;
                        }
                        Err(error) => state.external_error = Some(error),
                    }
                }
            }
        }
        Ok(())
    }

    pub(super) async fn record_manual_backup(&mut self, info: &backups::BackupInfo) {
        if self.durability.is_none() {
            return;
        }
        if let Ok(Some(revision)) = self.backup_revision().await {
            let path = PathBuf::from(&info.path);
            if let Ok(Ok(copy)) =
                tokio::task::spawn_blocking(move || stored_copy(path, revision)).await
            {
                if let Some(state) = &mut self.durability {
                    state.manual = Some(copy);
                }
                self.persist_durability();
            }
        }
    }

    pub(crate) async fn mirror_job(&mut self, force: bool) -> Option<MirrorJob> {
        let state = self.durability.as_ref()?;
        if !state.matches(state.local.as_ref()) {
            return None;
        }
        let recheck = state
            .external
            .as_ref()
            .filter(|copy| Some(copy.revision) == state.revision);
        if !force {
            if state.failed_at.is_some_and(|failed| {
                Utc::now().signed_duration_since(failed) < Duration::seconds(30)
            }) {
                return None;
            }
            if recheck.is_some() {
                if state
                    .external_checked_at
                    .is_some_and(|checked| checked.elapsed() < MIRROR_CHECK_INTERVAL)
                {
                    return None;
                }
            } else {
                let elapsed = |at| Utc::now().signed_duration_since(at);
                if elapsed(state.changed_at?) < Duration::seconds(30)
                    && elapsed(state.pending_since?) < Duration::minutes(2)
                {
                    return None;
                }
            }
        }
        let recheck = recheck.cloned();
        let source = state.local.clone()?;
        let settings = self.settings().await.ok()??;
        let prefix = self.external_prefix().await.ok()?;
        Some(MirrorJob {
            source,
            recheck,
            destination: settings.backup_dir.into(),
            prefix,
            retention: settings.retention,
            key: self
                .protection
                .as_ref()
                .map(|protection| protection.key.clone()),
        })
    }

    pub(crate) fn complete_mirror(&mut self, completed: MirrorResult) {
        let Some(state) = &mut self.durability else {
            return;
        };
        // A write or restore can finish while the destination is being copied.
        let current_external = state
            .external
            .as_ref()
            .filter(|copy| copy.revision == completed.revision)
            .map(|copy| &copy.path);
        if Some(completed.revision) != state.revision
            || current_external != completed.previous.as_ref()
        {
            return;
        }
        match completed.result {
            Ok((copy, expired)) => {
                state.failed_at = None;
                state.external_error = None;
                state.external = Some(copy);
                state.external_checked_at = Some(Instant::now());
                state.pending_since = None;
                if !expired.is_empty() {
                    tokio::task::spawn_blocking(move || {
                        for path in expired {
                            let _ = fs::remove_file(path);
                        }
                    });
                }
            }
            Err(error) => {
                if state.matches(state.external.as_ref()) {
                    state.external = None;
                }
                let now = Utc::now();
                state.pending_since.get_or_insert(now);
                state.failed_at = Some(now);
                state.external_error = Some(error);
            }
        }
        self.persist_durability();
    }

    pub fn recent_backups(data_dir: &Path) -> Vec<RecentBackup> {
        let migration_copies = fs::read_dir(data_dir.join("recovery"))
            .into_iter()
            .flatten()
            .filter_map(|file| {
                let file = file.ok()?;
                let path = file.path();
                if !file.file_type().ok()?.is_file() || !backups::is_migration_backup(&path) {
                    return None;
                }
                let modified = file.metadata().ok()?.modified().ok()?;
                Some((DateTime::<Utc>::from(modified), path, true))
            });
        let mut copies: Vec<_> = local_files(data_dir)
            .into_iter()
            .map(|(at, path)| (at, path, false))
            .chain(migration_copies)
            .collect();
        copies.sort_unstable_by(|a, b| b.cmp(a));
        copies
            .into_iter()
            .map(|(at, path, before_migration)| RecentBackup {
                created_at: at.to_rfc3339_opts(SecondsFormat::Millis, true),
                encrypted: path
                    .extension()
                    .is_some_and(|extension| extension == "nexora"),
                path: path.to_string_lossy().into(),
                before_migration,
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        domain::{default_boxes, Entry, Kind, Settings},
        error_code::ErrorCode,
        security::{self, Envelope, Generation},
        store::Action,
    };

    #[test]
    fn keeps_recent_versions_daily_points_and_other_books() {
        let root = tempfile::tempdir().unwrap();
        let recent = root.path().join(RECENT);
        fs::create_dir(&recent).unwrap();
        let current = Uuid::new_v4();
        let other = Uuid::new_v4();
        let now = Utc::now()
            .date_naive()
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_utc();
        let copy = |book: Uuid, at: DateTime<Utc>| {
            let path = recent.join(format!(
                "{LOCAL_PREFIX}{}-{book}-{}.sqlite",
                at.format("%Y%m%d-%H%M%S%f"),
                Uuid::new_v4()
            ));
            fs::write(&path, "copia ficticia").unwrap();
            path
        };
        let daily = copy(current, now - Duration::days(1));
        let foreign = copy(other, now - Duration::days(10));
        let old = copy(current, now - Duration::days(10));
        for i in 1..=34 {
            copy(current, now - Duration::milliseconds(i));
        }
        let newest = copy(current, now);
        trim_local(root.path(), current, &newest, LOCAL_BYTES);
        assert!(newest.is_file() && daily.is_file() && foreign.is_file());
        assert!(!old.exists());
        assert_eq!(Store::recent_backups(root.path()).len(), 32);
    }

    #[test]
    fn a_size_limit_removes_the_oldest_copies_but_never_the_newest_or_the_daily_ones() {
        let root = tempfile::tempdir().unwrap();
        let recent = root.path().join(RECENT);
        fs::create_dir(&recent).unwrap();
        let book = Uuid::new_v4();
        let now = Utc::now()
            .date_naive()
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_utc();
        let copy = |at: DateTime<Utc>| {
            let path = recent.join(format!(
                "{LOCAL_PREFIX}{}-{book}-{}.sqlite",
                at.format("%Y%m%d-%H%M%S%f"),
                Uuid::new_v4()
            ));
            fs::write(&path, [0; 1000]).unwrap();
            path
        };
        let yesterday = copy(now - Duration::days(1));
        let today: Vec<_> = (0..5).map(|i| copy(now - Duration::minutes(i))).collect();
        trim_local(root.path(), book, &today[0], 3000);
        let kept: Vec<_> = today.iter().map(|path| path.exists()).collect();
        assert_eq!(kept, [true, true, true, false, false]);
        assert!(yesterday.exists());
        trim_local(root.path(), book, &today[0], 0);
        assert_eq!(Store::recent_backups(root.path()).len(), 2);
        assert_eq!(local_usage(root.path()), 2000);
    }

    #[test]
    fn low_space_leaves_room_for_several_copies() {
        const MIB: u64 = 1024 * 1024;
        assert!(is_low(511 * MIB, MIB));
        assert!(!is_low(513 * MIB, MIB));
        assert!(is_low(1999 * MIB, 200 * MIB));
        assert!(!is_low(2001 * MIB, 200 * MIB));
    }

    fn movement(cents: &str) -> Action {
        Action::SaveEntry {
            entry: Entry {
                id: String::new(),
                date: "2026-10-10".into(),
                position: 0,
                kind: Kind::OtherIncome,
                concept: "Movimiento de recuperación ficticio".into(),
                cents: cents.into(),
                category: String::new(),
                notes: String::new(),
                boxes: Vec::new(),
                allocations: Vec::new(),
                allocated: false,
                voided: false,
                version: 0,
                created_at: String::new(),
                updated_at: String::new(),
            },
            before_id: None,
            after_id: None,
        }
    }

    async fn initialize(store: &mut Store, destination: &Path) {
        store
            .mutate(Action::Initialize {
                settings: Settings {
                    business: "Libro ficticio de durabilidad".into(),
                    opening_date: "2026-10-10".into(),
                    opening_cents: "0".into(),
                    backup_dir: destination.to_string_lossy().into(),
                    retention: 2,
                    check_updates: false,
                },
                boxes: default_boxes(),
                confirm_zero: true,
            })
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_missing_plain_book_opens_recovery_instead_of_creating_an_empty_book() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("libro");
        let mut store = Store::open(data.clone()).await.unwrap();
        store.enable_durable_backups().await;
        initialize(&mut store, &root.path().join("copias")).await;
        store.mutate(movement("125")).await.unwrap();
        let source = PathBuf::from(&Store::recent_backups(&data)[0].path);
        let book = store.book_path.clone();
        store.close().await.unwrap();
        fs::remove_file(&book).unwrap();

        let Err(error) = Store::open(data.clone()).await else {
            panic!("Abrir un libro perdido debe ofrecer la recuperación");
        };
        assert!(ErrorCode::InvalidData.is(&error));
        assert!(!book.exists());

        let candidate = backups::PreparedRestore::new(&data, &source).await.unwrap();
        Store::recover_startup(&data, candidate).await.unwrap();
        let mut restored = Store::open(data.clone()).await.unwrap();
        restored.enable_durable_backups().await;
        let entries = restored.entries().await.unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].cents, "125");
        assert!(restored.backup_health().unwrap().local_current);
        assert_eq!(Store::recent_backups(&data).len(), 3);
    }

    #[tokio::test]
    async fn a_published_startup_restore_retries_cleanup_without_replacing_the_book_again() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("original");
        let copies = root.path().join("copies");
        let mut store = Store::open(original).await.unwrap();
        initialize(&mut store, &copies).await;
        store.mutate(movement("125")).await.unwrap();
        let source = store.backup(copies, false).await.unwrap();
        store.close().await.unwrap();

        let data = root.path().join("destination");
        let candidate = backups::PreparedRestore::new(&data, Path::new(&source.path))
            .await
            .unwrap();
        let blocked_marker = data.join("restore-local-backup.json");
        fs::create_dir(&blocked_marker).unwrap();
        let failure = Store::recover_startup(&data, candidate).await.unwrap_err();
        assert!(ErrorCode::WriteCommitted.is(&failure));
        let installed = data.join("nexora.sqlite");
        let restored_bytes = fs::read(&installed).unwrap();
        assert!(data.join("startup-recovery.json").is_file());

        fs::remove_dir(blocked_marker).unwrap();
        Store::resume_startup_recovery(&data).unwrap();
        Store::resume_startup_recovery(&data).unwrap();
        assert_eq!(fs::read(installed).unwrap(), restored_bytes);
        assert!(!data.join("startup-recovery.json").exists());
        let mut reopened = Store::open(data).await.unwrap();
        let entries = reopened.entries().await.unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].cents, "125");
    }

    #[tokio::test]
    async fn a_missing_legacy_book_is_detected_from_its_backup_status() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("libro");
        let external = root.path().join("copias");
        let mut store = Store::open(data.clone()).await.unwrap();
        initialize(&mut store, &external).await;
        store.mutate(movement("125")).await.unwrap();
        store.backup(external, false).await.unwrap();
        let book = store.book_path.clone();
        store.close().await.unwrap();
        fs::remove_file(&book).unwrap();

        let Err(error) = Store::open(data.clone()).await else {
            panic!("Debe ofrecer recuperación incluso antes de activar las copias continuas");
        };
        assert!(ErrorCode::InvalidData.is(&error));
        assert!(!book.exists());
    }

    #[tokio::test]
    async fn missing_settings_do_not_make_a_populated_book_look_new() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("libro");
        let mut store = Store::open(data.clone()).await.unwrap();
        initialize(&mut store, &root.path().join("copias")).await;
        store.mutate(movement("125")).await.unwrap();
        sqlx::query("DELETE FROM settings")
            .execute(&mut store.conn)
            .await
            .unwrap();
        store.close().await.unwrap();

        let Err(error) = Store::open(data).await else {
            panic!("Un libro con movimientos requiere recuperación si faltan sus ajustes");
        };
        assert!(ErrorCode::InvalidData.is(&error));
    }

    #[tokio::test]
    async fn the_mirror_replaces_a_missing_or_modified_external_copy() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("libro");
        let external = root.path().join("copias");
        let mut store = Store::open(data.clone()).await.unwrap();
        store.enable_durable_backups().await;
        initialize(&mut store, &external).await;
        let job = store.mirror_job(true).await.unwrap();
        store.complete_mirror(job.execute().await);
        assert!(store.mirror_job(false).await.is_none());
        let local = store.durability.as_ref().unwrap().local.clone().unwrap();
        let old = store.durability.as_ref().unwrap().external.clone().unwrap();
        fs::remove_file(&old.path).unwrap();
        store.close().await.unwrap();

        let mut store = Store::open(data).await.unwrap();
        store.enable_durable_backups().await;
        let job = store.mirror_job(false).await.unwrap();
        store.complete_mirror(job.execute().await);
        for corrupt in [true, false] {
            let copy = store.durability.as_ref().unwrap().external.clone().unwrap();
            assert_ne!(copy.path, old.path);
            assert_eq!(file_hash(&copy.path).unwrap(), local.hash);
            if corrupt {
                fs::write(&copy.path, "copia dañada").unwrap();
                let job = store.mirror_job(true).await.unwrap();
                store.complete_mirror(job.execute().await);
            }
        }
        assert!(store.backup_health().unwrap().external_current);
    }

    #[tokio::test]
    async fn a_delayed_mirror_cannot_prune_the_current_recovery_copy() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("libro");
        let external = root.path().join("copias");
        let mut store = Store::open(data.clone()).await.unwrap();
        store.enable_durable_backups().await;
        initialize(&mut store, &external).await;
        let mut settings = store.settings().await.unwrap().unwrap();
        settings.retention = 1;
        store
            .mutate(Action::SaveSettings { settings })
            .await
            .unwrap();
        let old_job = store.mirror_job(true).await.unwrap();
        store.mutate(movement("125")).await.unwrap();
        let latest_job = store.mirror_job(true).await.unwrap();
        store.complete_mirror(latest_job.execute().await);
        let latest = store.durability.as_ref().unwrap().external.clone().unwrap();
        assert!(store.backup_health().unwrap().external_current);

        let completed = old_job.execute().await;
        assert!(completed.result.is_ok());
        store.complete_mirror(completed);
        assert!(latest.path.is_file());
        assert!(store.backup_health().unwrap().external_current);
    }

    #[tokio::test]
    async fn only_an_intact_copy_can_replace_a_lost_local_snapshot() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("libro");
        let external = root.path().join("copias");
        let mut store = Store::open(data.clone()).await.unwrap();
        store.enable_durable_backups().await;
        initialize(&mut store, &external).await;
        let job = store.mirror_job(true).await.unwrap();
        store.complete_mirror(job.execute().await);
        let state = store.durability.as_ref().unwrap();
        fs::write(&state.external.as_ref().unwrap().path, b"incompleta").unwrap();
        fs::remove_file(&state.local.as_ref().unwrap().path).unwrap();

        let error = store.mutate(movement("125")).await.unwrap_err();
        assert_eq!(error, BACKUP_PAUSED);
        assert!(store.backup_health().unwrap().blocked);
        assert!(store.entries().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_existing_manual_copy_can_protect_the_current_revision() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("libro");
        let external = root.path().join("copias");
        let mut store = Store::open(data.clone()).await.unwrap();
        store.enable_durable_backups().await;
        initialize(&mut store, &external).await;
        let manual = store.backup(external, false).await.unwrap();
        assert!(Path::new(&manual.path).is_file());

        let local = store.durability.as_ref().unwrap().local.as_ref().unwrap();
        fs::remove_file(&local.path).unwrap();
        store.check_backup_barrier(false).await.unwrap();
        assert!(!store.backup_health().unwrap().blocked);
    }

    #[tokio::test]
    async fn explicitly_retrying_rebuilds_corrupt_local_snapshots() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("libro");
        let mut store = Store::open(data.clone()).await.unwrap();
        store.enable_durable_backups().await;
        initialize(&mut store, &root.path().join("copias")).await;
        let local = store.durability.as_ref().unwrap().local.clone().unwrap();
        fs::write(&local.path, b"incompleta").unwrap();
        store.repair_backup().await;
        let repaired = store.durability.as_ref().unwrap().local.clone().unwrap();
        assert_eq!(local.revision, repaired.revision);
        assert_ne!(local.path, repaired.path);
        Store::inspect(&repaired.path).await.unwrap();
    }

    #[tokio::test]
    async fn snapshots_follow_each_commit_and_the_mirror_contains_its_exact_bytes() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("libro");
        let external = root.path().join("copias");
        let mut store = Store::open(data.clone()).await.unwrap();
        store.enable_durable_backups().await;
        initialize(&mut store, &external).await;
        store.mutate(movement("125")).await.unwrap();
        assert!(store.mirror_job(false).await.is_none());
        store.mutate(movement("375")).await.unwrap();
        let files = Store::recent_backups(&data);
        assert_eq!(files.len(), 3);
        let newest = PathBuf::from(&files[0].path);
        let snapshot = backups::PreparedRestore::new(&data, &newest).await.unwrap();
        let mut reopened = Store::open(root.path().join("restaurado")).await.unwrap();
        reopened.restore_prepared(&snapshot).await.unwrap();
        assert_eq!(reopened.entries().await.unwrap().len(), 2);
        let job = store.mirror_job(true).await.unwrap();
        store.complete_mirror(job.execute().await);
        assert!(store.backup_health().unwrap().external_current);
        let copy = store
            .durability
            .as_ref()
            .unwrap()
            .external
            .as_ref()
            .unwrap();
        assert_eq!(file_hash(&newest).unwrap(), file_hash(&copy.path).unwrap());
        fs::rename(&external, root.path().join("unidad-desconectada")).unwrap();
        fs::write(&external, "Destinatario inaccesible").unwrap();
        store.mutate(movement("500")).await.unwrap();
        let job = store.mirror_job(true).await.unwrap();
        store.complete_mirror(job.execute().await);
        let health = store.backup_health().unwrap();
        assert!(health.local_current);
        assert!(!health.external_current);
        assert!(health.external_error.is_some());
        store.mutate(movement("800")).await.unwrap();
    }

    #[tokio::test]
    async fn restart_detects_a_commit_without_a_copy_and_new_writes_wait_for_repair() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("libro");
        let external = root.path().join("copias");
        let mut store = Store::open(data.clone()).await.unwrap();
        store.enable_durable_backups().await;
        initialize(&mut store, &external).await;
        store.close().await.unwrap();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "store::durability::tests::commit_without_snapshot_child",
            ])
            .env("NEXORA_TEST_DURABILITY_DATA", &data)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        fs::rename(data.join(RECENT), data.join("preserved")).unwrap();
        fs::write(data.join(RECENT), "destino no escribible").unwrap();
        fs::rename(&external, root.path().join("external-preserved")).unwrap();
        fs::write(&external, "destino no escribible").unwrap();
        let mut store = Store::open(data.clone()).await.unwrap();
        store.enable_durable_backups().await;
        assert!(store.backup_health().unwrap().blocked);
        assert_eq!(store.entries().await.unwrap().len(), 1);
        assert_eq!(
            store.mutate(movement("375")).await.unwrap_err(),
            BACKUP_PAUSED
        );
        fs::remove_file(data.join(RECENT)).unwrap();
        store.protect_current_revision().await;
        let health = store.backup_health().unwrap();
        assert!(health.local_current);
        assert!(!health.blocked);
        assert_eq!(store.entries().await.unwrap().len(), 1);
        store.mutate(movement("375")).await.unwrap();
    }

    #[tokio::test]
    #[ignore = "Se ejecuta únicamente como subproceso para interrumpir SQLite tras COMMIT"]
    async fn commit_without_snapshot_child() {
        let Some(data) = std::env::var_os("NEXORA_TEST_DURABILITY_DATA") else {
            return;
        };
        // The non-desktop Store writes the same SQLite transaction and revision.
        // Exit before the desktop snapshot stage and before SQLite closes the WAL.
        let mut store = Store::open(PathBuf::from(data)).await.unwrap();
        store.mutate(movement("125")).await.unwrap();
        std::process::exit(0);
    }

    #[tokio::test]
    async fn a_protected_book_creates_only_encrypted_recent_snapshots() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("libro");
        let blank = Store::open(data.clone()).await.unwrap();
        let password = "Frase ficticia para la prueba cifrada";
        let code = security::recovery_code().unwrap();
        let (envelope, key) = Envelope::new(password, &code).unwrap();
        let generation = Generation::new(Some(envelope));
        let mut store = blank
            .stage_generation(&generation, Some(key))
            .await
            .unwrap();
        blank.close().await.unwrap();
        generation.publish(&data).unwrap();
        store.enable_durable_backups().await;
        initialize(&mut store, &root.path().join("copias")).await;
        store.mutate(movement("321")).await.unwrap();
        let files = Store::recent_backups(&data);
        assert_eq!(files.len(), 2);
        for file in files {
            assert!(file.encrypted);
            let path = PathBuf::from(file.path);
            let bytes = fs::read(&path).unwrap();
            let marker = b"Movimiento de recuperaci";
            assert!(!bytes.windows(marker.len()).any(|window| window == marker));
            let copy = backups::PreparedRestore::with_credentials(
                &data,
                &path,
                Some((zeroize::Zeroizing::new(password.into()), false)),
                None,
            )
            .await
            .unwrap();
            assert_eq!(
                serde_json::to_value(copy.preview()).unwrap()["encrypted"],
                true
            );
        }
    }

    #[tokio::test]
    #[ignore = "Medición manual de guardado y copia consecutiva con libros sintéticos"]
    async fn measures_verified_backup_after_large_book_writes() {
        for count in [1_000_i64, 10_000, 50_000] {
            let root = tempfile::tempdir().unwrap();
            let mut store = Store::open(root.path().join("libro")).await.unwrap();
            initialize(&mut store, &root.path().join("copias")).await;
            sqlx::query("WITH RECURSIVE items(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM items WHERE n<?)
                INSERT INTO journal_entries(id,date,position,kind,concept,cents,category,notes,allocated,voided,version,created_at,updated_at)
                SELECT 'bench-'||n,'2026-10-10',n,'other_income','Movimiento de prueba',250,'','',0,0,1,'2026-10-10','2026-10-10' FROM items")
                .bind(count).execute(&mut store.conn).await.unwrap();
            store.enable_durable_backups().await;
            let started = std::time::Instant::now();
            store.mutate(movement("125")).await.unwrap();
            assert!(store.backup_health().unwrap().local_current);
            eprintln!(
                "{count} movimientos · guardado y copia verificada: {:.1} ms",
                started.elapsed().as_secs_f64() * 1000.0
            );
        }
    }
}

use super::{
    backups::BackupStatus, err, invalid_book_data, protection, BookOpenTimings, BookSuggestions,
    Protection, Store, BOOK_FILES, ENTRY_DATE_RANGE,
};
use crate::{
    domain::{validate_boxes, validate_settings, BookEntryValidation, CashBox, Result, Settings},
    security::{self, Generation, Key},
};
use std::path::PathBuf;

impl Store {
    pub async fn open(data_dir: PathBuf) -> Result<Self> {
        Self::open_measured(data_dir).await.map(|(store, _)| store)
    }

    pub async fn open_measured(data_dir: PathBuf) -> Result<(Self, BookOpenTimings)> {
        Self::open_plain_measured(data_dir, true).await
    }

    pub(crate) async fn open_plain_measured(
        data_dir: PathBuf,
        allow_create: bool,
    ) -> Result<(Self, BookOpenTimings)> {
        let generation = Generation::load(&data_dir)?;
        if generation.as_ref().is_some_and(|g| g.envelope.is_some()) {
            return Err(security::LOCKED.into());
        }
        Self::open_book_file(data_dir, generation.as_ref(), None, allow_create).await
    }

    pub(crate) async fn open_generation(
        data_dir: PathBuf,
        generation: Option<&Generation>,
        key: Option<Key>,
    ) -> Result<(Self, BookOpenTimings)> {
        Self::open_book_file(data_dir, generation, key, true).await
    }

    async fn open_book_file(
        data_dir: PathBuf,
        generation: Option<&Generation>,
        key: Option<Key>,
        allow_create: bool,
    ) -> Result<(Self, BookOpenTimings)> {
        let start = std::time::Instant::now();
        if allow_create {
            std::fs::create_dir_all(&data_dir).map_err(err)?;
        }
        let (book_path, protection) = if let Some(generation) = generation {
            let protection = match (&generation.envelope, key) {
                (Some(envelope), Some(key)) => Some(Protection::new(envelope.clone(), key)),
                (Some(_), None) => return Err(security::LOCKED.into()),
                (None, Some(_)) => return Err(security::DAMAGED.into()),
                (None, None) => None,
            };
            let path = generation.path(&data_dir);
            if !path.try_exists().map_err(security::io_error)? {
                return Err(security::DAMAGED.into());
            }
            (path, protection)
        } else {
            Self::resume_startup_recovery(&data_dir)?;
            let path = data_dir.join(BOOK_FILES[0]);
            let missing_or_empty = match std::fs::metadata(&path) {
                Ok(metadata) => metadata.len() == 0,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
                Err(error) => return Err(security::io_error(error)),
            };
            if missing_or_empty && (!allow_create || Self::has_backup_recovery_evidence(&data_dir))
            {
                return Err("NEXORA_INVALID_DATA:Falta el archivo del libro o está vacío. Elige una copia reciente para recuperarlo.".into());
            }
            (path, None)
        };
        let mut conn = protection::open_connection(
            &book_path,
            protection.as_ref().map(|p| &p.key),
            generation.is_none() && allow_create,
            false,
            true,
        )
        .await?;
        let sqlite_us = start.elapsed().as_micros();
        let migrations_started = std::time::Instant::now();
        let migrator = sqlx::migrate!("./migrations");
        Self::check_for_migration(&data_dir, &mut conn, protection.as_ref(), &migrator).await?;
        let status = data_dir.join("backup-status.json");
        let previous = std::fs::read(status)
            .ok()
            .and_then(|bytes| {
                serde_json::from_slice::<BackupStatus>(&bytes)
                    .ok()
                    .or_else(|| {
                        let (last_backup, auto_day) =
                            serde_json::from_slice::<(String, String)>(&bytes).ok()?;
                        Some(BackupStatus {
                            last_backup: Some(last_backup),
                            auto_day: Some(auto_day),
                            backup_error: None,
                        })
                    })
            })
            .unwrap_or_default();
        let mut store = Self {
            conn,
            book_path,
            protection,
            data_dir,
            last_backup: previous.last_backup,
            auto_day: previous.auto_day,
            backup_error: previous.backup_error,
            backup_status_warning: None,
            durability: None,
            suggestions: BookSuggestions::default(),
            opening_cache: Default::default(),
            ledger: Default::default(),
            report_preference_changes: 0,
            report_spool: None,
            selection: Default::default(),
        };
        let (migrations_us, validation_us) = store
            .apply_migrations(&migrator, migrations_started)
            .await?;
        Ok((
            store,
            BookOpenTimings {
                sqlite_us,
                migrations_us,
                validation_us,
            },
        ))
    }
    pub async fn validate_book(&mut self) -> Result<()> {
        self.category_settings().await?;
        self.book_alerts().await?;
        self.validate_report_collections()
            .await
            .map_err(invalid_book_data)?;
        self.report_preferences().await?;
        self.projections(true).await.map_err(invalid_book_data)?;
        if let Some(settings) = self.settings().await? {
            validate_settings(&settings).map_err(invalid_book_data)?;
            let boxes = self.boxes().await?;
            validate_boxes(&boxes).map_err(invalid_book_data)?;
            self.validate_entries(&settings, &boxes).await?;
        } else {
            let has_history: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM journal_entries)
                    OR EXISTS(SELECT 1 FROM cash_boxes)
                    OR EXISTS(SELECT 1 FROM audit_events)
                    OR EXISTS(SELECT 1 FROM backup_revision)",
            )
            .fetch_one(&mut self.conn)
            .await
            .map_err(err)?;
            if has_history {
                return Err("NEXORA_INVALID_DATA:El libro contiene datos, pero faltan sus ajustes. Recupera una copia válida.".into());
            }
        }
        Ok(())
    }
    pub(super) async fn validate_entries(
        &mut self,
        settings: &Settings,
        boxes: &[CashBox],
    ) -> Result<i64> {
        let mut validation =
            BookEntryValidation::new(settings, boxes).map_err(invalid_book_data)?;
        let mut count = 0;
        self.visit_entries_matching(ENTRY_DATE_RANGE, None, None, None, |entry| {
            validation.check(&entry).map_err(invalid_book_data)?;
            count += 1;
            Ok(())
        })
        .await?;
        Ok(count)
    }
}

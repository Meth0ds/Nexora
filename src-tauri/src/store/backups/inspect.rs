//! Checks applied to every copy before it is trusted.
use super::*;

impl Store {
    pub(super) async fn open_backup(path: &Path) -> Result<SqliteConnection> {
        if !path.is_file() {
            return Err("No se encuentra el archivo de copia.".into());
        }
        open_connection(path, None, false, true, false).await
    }
    pub(super) fn backup_date(path: &Path) -> Result<String> {
        std::fs::metadata(path)
            .and_then(|m| m.modified())
            .map(|modified| chrono::DateTime::<Utc>::from(modified).to_rfc3339())
            .map_err(err)
    }
    pub async fn inspect(path: &Path) -> Result<BackupInfo> {
        Self::inspect_with_migrator(path, &sqlx::migrate!("./migrations")).await
    }

    pub(super) async fn inspect_with_migrator(
        path: &Path,
        migrator: &Migrator,
    ) -> Result<BackupInfo> {
        let mut conn = Self::open_backup(path).await?;
        if !Self::copy_needs_migration(&mut conn, migrator).await? {
            return Self::inspect_copy_data(path, conn).await;
        }
        let directory = tempfile::tempdir().map_err(err)?;
        let snapshot = directory.path().join("snapshot.sqlite");
        copy_sqlite(&mut conn, &snapshot).await?;
        conn.close().await.map_err(err)?;
        let mut info = Self::upgrade_and_inspect_copy(&snapshot, migrator, None).await?;
        info.path = path.to_string_lossy().into();
        info.created_at = Self::backup_date(path)?;
        Ok(info)
    }

    pub(super) async fn upgrade_and_inspect_copy(
        path: &Path,
        migrator: &Migrator,
        key: Option<&Key>,
    ) -> Result<BackupInfo> {
        let mut source = open_connection(path, key, false, true, false).await?;
        if key.is_some() {
            verify_cipher(&mut source).await?;
        }
        if !Self::copy_needs_migration(&mut source, migrator).await? {
            return Self::inspect_copy_data(path, source).await;
        }
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut source)
            .await
            .map_err(err)?;
        source.close().await.map_err(err)?;
        let mut upgraded = open_connection(path, key, false, false, false).await?;
        migrator
            .run_direct(None, &mut upgraded, false)
            .await
            .map_err(err)?;
        if Self::copy_needs_migration(&mut upgraded, migrator).await? {
            return Err("La copia no se ha podido migrar por completo.".into());
        }
        let mut info = Self::inspect_copy_data(path, upgraded).await?;
        if version < 2 {
            info.book_id = None;
        }
        Ok(info)
    }

    pub(super) async fn copy_needs_migration(
        conn: &mut SqliteConnection,
        migrator: &Migrator,
    ) -> Result<bool> {
        let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&mut *conn)
            .await
            .map_err(err)?;
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut *conn)
            .await
            .map_err(err)?;
        if migrator
            .iter()
            .map(|m| m.version)
            .max()
            .is_some_and(|latest| version > latest)
        {
            return Err(security::FORMAT.into());
        }
        if integrity != "ok" || version < 1 {
            return Err(security::DAMAGED.into());
        }
        let applied = conn
            .list_applied_migrations("_sqlx_migrations")
            .await
            .map_err(err)?;
        let known: Vec<_> = migrator
            .iter()
            .filter(|migration| !migration.migration_type.is_down_migration())
            .collect();
        if conn
            .dirty_version("_sqlx_migrations")
            .await
            .map_err(err)?
            .is_some()
            || applied.last().map(|migration| migration.version) != Some(version)
            || applied.len() > known.len()
            || applied.iter().zip(&known).any(|(recorded, migration)| {
                recorded.version != migration.version || recorded.checksum != migration.checksum
            })
        {
            return Err("La copia tiene un esquema de Nexora incompatible.".into());
        }
        Ok(applied.len() < known.len())
    }

    pub(super) async fn inspect_copy_data(
        path: &Path,
        conn: SqliteConnection,
    ) -> Result<BackupInfo> {
        let mut probe = Self {
            conn,
            protection: None,
            book_path: path.to_path_buf(),
            data_dir: PathBuf::new(),
            last_backup: None,
            backup_error: None,
            backup_status_warning: None,
            auto_day: None,
            durability: None,
            suggestions: Default::default(),
            opening_cache: Default::default(),
            ledger: Default::default(),
            report_preference_changes: 0,
            report_spool: None,
            selection: Default::default(),
        };
        let result: Result<BackupInfo> = async {
            if !sqlx::query("PRAGMA foreign_key_check")
                .fetch_all(&mut probe.conn)
                .await
                .map_err(err)?
                .is_empty()
            {
                return Err("NEXORA_INVALID_DATA:La copia contiene referencias inválidas.".into());
            }
            let settings = probe
                .settings()
                .await?
                .ok_or("NEXORA_INVALID_DATA:La copia no contiene ajustes.")?;
            let book_id = Self::book_identity(&mut probe.conn).await?;
            validate_settings(&settings).map_err(invalid_book_data)?;
            let boxes = probe.boxes().await?;
            validate_boxes(&boxes).map_err(invalid_book_data)?;
            probe.category_settings().await?;
            probe.report_preferences().await?;
            probe
                .validate_report_collections()
                .await
                .map_err(invalid_book_data)?;
            probe.book_alerts().await?;
            probe.projections(true).await.map_err(invalid_book_data)?;
            for template in probe.movement_templates().await? {
                template
                    .draft
                    .validate(&boxes, false)
                    .map_err(invalid_book_data)?;
            }
            let entries = probe.validate_entries(&settings, &boxes).await?;
            Ok(BackupInfo {
                path: path.to_string_lossy().into(),
                created_at: Self::backup_date(path)?,
                business: settings.business,
                entries,
                opening_date: settings.opening_date,
                book_id: Some(book_id),
            })
        }
        .await;
        // Windows cannot rename the verified file while SQLite still holds it.
        let close = probe.close().await;
        let info = result?;
        close?;
        Ok(info)
    }
}

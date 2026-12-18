use super::{err, Protection, Store, StoreTransaction};
use crate::domain::Result;
use sqlx::{migrate::Migrator, SqliteConnection};
use std::path::{Path, PathBuf};
use std::time::Instant;

impl Store {
    pub(super) async fn check_for_migration(
        data_dir: &Path,
        conn: &mut SqliteConnection,
        protection: Option<&Protection>,
        migrator: &Migrator,
    ) -> Result<()> {
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut *conn)
            .await
            .map_err(err)?;
        let latest = migrator
            .iter()
            .rev()
            .find(|migration| !migration.migration_type.is_down_migration())
            .map_or(0, |migration| migration.version);
        if version > latest {
            return Err("Este libro pertenece a una versión más reciente de Nexora. Instala esa versión para abrirlo.".into());
        }
        if version > 0 {
            let pending: bool = sqlx::query_scalar(
                "SELECT NOT EXISTS(SELECT 1 FROM sqlite_master WHERE name='_sqlx_migrations')",
            )
            .fetch_one(&mut *conn)
            .await
            .map_err(err)?;
            if pending {
                return Err(
                    "La estructura del libro no es compatible. Restaura una copia válida.".into(),
                );
            }
        }
        if version > 0 {
            let applied: i64 = sqlx::query_scalar(
                "SELECT COALESCE(MAX(version),0) FROM _sqlx_migrations WHERE success=1",
            )
            .fetch_one(&mut *conn)
            .await
            .map_err(err)?;
            if migrator.iter().any(|m| m.version > applied) {
                Self::preserve_before_migration(data_dir, conn, protection, migrator,None)
                    .await
                    .map_err(|error| format!("Se detuvo la actualización del libro porque no se pudo verificar su copia previa. {error}"))?;
            }
        }
        Ok(())
    }

    pub(super) async fn apply_migrations(
        &mut self,
        migrator: &Migrator,
        migrations_started: Instant,
    ) -> Result<(u128, u128)> {
        let local_backup_marker = self.data_dir.join("restore-local-backup.json");
        let restore_pending = local_backup_marker.is_file();
        // SQLx uses savepoints for each SQLite migration inside this transaction.
        // Commit the resulting schema only after the book passes validation.
        let mut migration = StoreTransaction::begin(self).await?;
        let schema: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut migration.conn)
            .await
            .map_err(err)?;
        let baseline = if schema > 0 && migrator.iter().any(|m| m.version > schema) {
            Some(Baseline::capture(&mut migration.conn).await?)
        } else {
            None
        };
        migrator
            .run_direct(None, &mut migration.conn, false)
            .await
            .map_err(|e| {
                format!("No se ha podido migrar el libro. Se ha detenido la apertura: {e}")
            })?;
        let migrations_us = migrations_started.elapsed().as_micros();
        if restore_pending {
            let destination: PathBuf =
                serde_json::from_slice(&std::fs::read(&local_backup_marker).map_err(err)?)
                    .map_err(err)?;
            migration
                .set_restored_backup_dir(destination.to_string_lossy().into())
                .await?;
        }
        // Fail before the desktop caches this Store. A readable but logically broken
        // SQLite file must still be recoverable through the startup recovery flow.
        let validation_started = std::time::Instant::now();
        if let Some(before) = baseline {
            before.verify(&mut migration.conn).await?;
        }
        migration.validate_book().await?;
        let validation_us = validation_started.elapsed().as_micros();
        migration.commit().await?;
        if restore_pending {
            std::fs::remove_file(local_backup_marker).map_err(err)?;
        }
        Ok((migrations_us, validation_us))
    }
}

// Migrations through schema 14 are additive. Stream a length-delimited digest of
// the original columns, including attachment bytes, without copying a whole book to RAM.
use futures_util::TryStreamExt;
use sha2::{Digest, Sha256};
use sqlx::{AssertSqlSafe, Row, ValueRef};
pub(super) struct Baseline(Vec<(String, [u8; 32])>);

impl Baseline {
    pub(super) async fn capture(conn: &mut SqliteConnection) -> Result<Self> {
        let tables:Vec<String>=sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name <> '_sqlx_migrations' ORDER BY name").fetch_all(&mut *conn).await.map_err(err)?;
        let quote = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
        let mut entries = Vec::new();
        for table in tables {
            let columns: Vec<String> =
                sqlx::query_scalar("SELECT name FROM pragma_table_info(?) ORDER BY cid")
                    .bind(&table)
                    .fetch_all(&mut *conn)
                    .await
                    .map_err(err)?;
            let fields = columns
                .iter()
                .map(|name| {
                    let c = quote(name);
                    format!("typeof({c}),CAST({c} AS BLOB)")
                })
                .collect::<Vec<_>>()
                .join(",");
            let query = format!("SELECT {fields} FROM {} ORDER BY rowid", quote(&table));
            let digest = Self::digest(conn, &query).await?;
            entries.push((query, digest));
        }
        Ok(Self(entries))
    }
    async fn digest(conn: &mut SqliteConnection, query: &str) -> Result<[u8; 32]> {
        let mut rows = sqlx::query(AssertSqlSafe(query.to_owned())).fetch(conn);
        let mut hash = Sha256::new();
        while let Some(row) = rows.try_next().await.map_err(err)? {
            for i in (0..row.len()).step_by(2) {
                let kind: &str = row.try_get(i).map_err(err)?;
                hash.update(kind.as_bytes());
                if !row.try_get_raw(i + 1).map_err(err)?.is_null() {
                    let bytes: &[u8] = row.try_get(i + 1).map_err(err)?;
                    hash.update((bytes.len() as u64).to_le_bytes());
                    hash.update(bytes);
                }
            }
        }
        Ok(hash.finalize().into())
    }
    pub(super) async fn verify(&self, conn: &mut SqliteConnection) -> Result<()> {
        for (query, expected) in &self.0 {
            if Self::digest(conn, query).await? != *expected {
                return Err("Los registros originales cambiaron durante la migración. Se ha cancelado la operación.".into());
            }
        }
        integrity(conn).await
    }
}
async fn integrity(conn: &mut SqliteConnection) -> Result<()> {
    let result: String = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_one(&mut *conn)
        .await
        .map_err(err)?;
    if result != "ok"
        || sqlx::query("PRAGMA foreign_key_check")
            .fetch_optional(conn)
            .await
            .map_err(err)?
            .is_some()
    {
        return Err("El libro no supera la comprobación de integridad.".into());
    }
    Ok(())
}

impl Store {
    #[cfg(feature = "desktop")]
    pub(crate) async fn update_health(&mut self) -> Result<()> {
        integrity(&mut self.conn).await?;
        self.validate_book().await?;
        sqlx::query("SELECT id FROM journal_entries ORDER BY date DESC LIMIT 1")
            .fetch_optional(&mut self.conn)
            .await
            .map_err(err)?;
        Ok(())
    }
    #[cfg(feature = "desktop")]
    pub(crate) fn update_space(&self) -> u64 {
        let mut wal = self.book_path.as_os_str().to_owned();
        wal.push("-wal");
        std::fs::metadata(&self.book_path)
            .map_or(0, |v| v.len())
            .saturating_add(std::fs::metadata(wal).map_or(0, |v| v.len()))
            .saturating_mul(4)
            .saturating_add(32 * 1024 * 1024)
    }
}

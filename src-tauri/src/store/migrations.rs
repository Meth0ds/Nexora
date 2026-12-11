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
                Self::preserve_before_migration(data_dir, conn, protection, migrator)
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
        migration.validate_book().await?;
        let validation_us = validation_started.elapsed().as_micros();
        migration.commit().await?;
        if restore_pending {
            std::fs::remove_file(local_backup_marker).map_err(err)?;
        }
        Ok((migrations_us, validation_us))
    }
}

//! Receipts shared by the recent local copies of a book.
//!
//! A copy is written after every change. Receipts never change once added, so
//! each one is stored once in `recent-backups/adjuntos` and the copy keeps its
//! row with empty content. A list next to the copy names the files it needs.
//! Manual and external copies stay complete and never depend on this folder.
use super::{
    err,
    protection::{attach, open_connection, verify_cipher},
};
use crate::{
    domain::Result,
    security::{self, Key},
};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    XChaCha20Poly1305, XNonce,
};
use sha2::{Digest, Sha256};
use sqlx::{AssertSqlSafe, Connection, Row, SqliteConnection};
use std::{
    collections::HashSet,
    fs,
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;
use zeroize::Zeroizing;

const FOLDER: &str = "adjuntos";
const EXTENSION: &str = "adjunto";
const TEMPORARY: &str = ".nexora-adjunto-";
const MAGIC: &[u8; 8] = b"NXAD\r\n\x1a\n";
const NONCE: usize = 24;
const SEAL_OVERHEAD: usize = MAGIC.len() + NONCE + 16;
const INCOMPLETE: &str = "NEXORA_INVALID_DATA:Falta un comprobante de esta copia o está dañado. Conserva la carpeta «adjuntos» junto a la copia, o elige una copia completa de la carpeta configurada.";

/// Selects the receipts whose content lives outside the copy.
const DETACHED: &str =
    "SELECT id,size,digest FROM movement_attachments WHERE length(content)=0 AND size>0";

pub(super) struct Vault {
    folder: PathBuf,
    // The book key is never used directly: one derived key seals the files and
    // another names them, so copies made with an earlier password stay readable.
    seal: Option<(Key, String)>,
}

fn derive(key: &Key, purpose: &[u8]) -> Key {
    let mut hash = Sha256::new();
    hash.update(b"Nexora attachment vault v1");
    hash.update(purpose);
    hash.update(key.as_slice());
    Zeroizing::new(hash.finalize().into())
}

/// The list of shared receipts that belongs to a copy.
pub(super) fn list_path(copy: &Path) -> PathBuf {
    copy.with_extension(FOLDER)
}

impl Vault {
    /// `copies` is the folder that holds the copies, not the vault itself.
    pub(super) fn new(copies: &Path, key: Option<&Key>) -> Self {
        Self {
            folder: copies.join(FOLDER),
            seal: key.map(|key| {
                let name = derive(key, b"name");
                let tag = name[..8].iter().map(|byte| format!("{byte:02x}")).collect();
                (derive(key, b"seal"), tag)
            }),
        }
    }

    // The id may come from a copy somebody else prepared, so only a UUID is
    // ever turned into a path.
    fn name(&self, id: &str) -> Result<String> {
        let id = Uuid::parse_str(id).map_err(|_| INCOMPLETE)?;
        Ok(match &self.seal {
            Some((_, tag)) => format!("{id}-{tag}.{EXTENSION}"),
            None => format!("{id}.{EXTENSION}"),
        })
    }

    fn stored_len(&self, size: i64) -> u64 {
        size.max(0) as u64 + self.seal.as_ref().map_or(0, |_| SEAL_OVERHEAD as u64)
    }

    fn read(&self, id: &str, size: i64, digest: &str) -> Result<Zeroizing<Vec<u8>>> {
        let expected = self.stored_len(size);
        let mut stored = Zeroizing::new(Vec::new());
        fs::File::open(self.folder.join(self.name(id)?))
            .and_then(|file| file.take(expected + 1).read_to_end(&mut stored))
            .map_err(|error| match error.kind() {
                ErrorKind::NotFound => INCOMPLETE.to_owned(),
                _ => security::io_error(error),
            })?;
        if stored.len() as u64 != expected {
            return Err(INCOMPLETE.into());
        }
        let content = match &self.seal {
            None => stored,
            Some((key, _)) => {
                let sealed = stored.strip_prefix(MAGIC).ok_or(INCOMPLETE)?;
                let (nonce, sealed) = sealed.split_at(NONCE);
                XChaCha20Poly1305::new(key.as_slice().into())
                    .decrypt(
                        XNonce::from_slice(nonce),
                        Payload {
                            msg: sealed,
                            aad: digest.as_bytes(),
                        },
                    )
                    .map(Zeroizing::new)
                    .map_err(|_| INCOMPLETE)?
            }
        };
        if format!("{:x}", Sha256::digest(&*content)) != digest {
            return Err(INCOMPLETE.into());
        }
        Ok(content)
    }

    fn write(&self, id: &str, content: &[u8], digest: &str) -> Result<()> {
        if format!("{:x}", Sha256::digest(content)) != digest {
            return Err("NEXORA_INVALID_DATA:Un comprobante no coincide con su registro.".into());
        }
        let mut file = tempfile::Builder::new()
            .prefix(TEMPORARY)
            .tempfile_in(&self.folder)
            .map_err(err)?;
        match &self.seal {
            None => file.write_all(content).map_err(err)?,
            Some((key, _)) => {
                let nonce = security::random::<NONCE>()?;
                let sealed = XChaCha20Poly1305::new(key.as_slice().into())
                    .encrypt(
                        XNonce::from_slice(&*nonce),
                        Payload {
                            msg: content,
                            aad: digest.as_bytes(),
                        },
                    )
                    .map_err(|_| "No se ha podido cifrar un comprobante.")?;
                file.write_all(MAGIC)
                    .and_then(|()| file.write_all(&*nonce))
                    .and_then(|()| file.write_all(&sealed))
                    .map_err(err)?;
            }
        }
        file.flush().map_err(err)?;
        security::sync_file_durable(file.as_file()).map_err(err)?;
        file.persist(self.folder.join(self.name(id)?))
            .map_err(err)?;
        self.read(id, content.len() as i64, digest).map(|_| ())
    }

    /// Store every receipt of the open book that is not in the vault yet.
    pub(super) async fn store(&self, conn: &mut SqliteConnection) -> Result<Vec<String>> {
        let receipts: Vec<(String, i64, String)> =
            sqlx::query_as("SELECT id,size,digest FROM movement_attachments ORDER BY id")
                .fetch_all(&mut *conn)
                .await
                .map_err(err)?;
        fs::create_dir_all(&self.folder).map_err(err)?;
        let mut names = Vec::with_capacity(receipts.len());
        let mut added = false;
        for (id, size, digest) in receipts {
            let name = self.name(&id)?;
            let present = fs::metadata(self.folder.join(&name))
                .is_ok_and(|file| file.is_file() && file.len() == self.stored_len(size));
            if !present {
                let content = Zeroizing::new(
                    sqlx::query_scalar::<_, Vec<u8>>(
                        "SELECT content FROM movement_attachments WHERE id=?",
                    )
                    .bind(&id)
                    .fetch_one(&mut *conn)
                    .await
                    .map_err(err)?,
                );
                self.write(&id, &content, &digest)?;
                added = true;
            }
            names.push(name);
        }
        if added {
            security::sync_directory(&self.folder).map_err(err)?;
        }
        Ok(names)
    }

    /// Delete stored receipts of the open book that no longer match, so the
    /// next copy writes them again. Returns whether anything was wrong.
    #[cfg(any(feature = "desktop", test))]
    pub(super) async fn discard_damaged(&self, conn: &mut SqliteConnection) -> Result<bool> {
        let receipts: Vec<(String, i64, String)> =
            sqlx::query_as("SELECT id,size,digest FROM movement_attachments")
                .fetch_all(conn)
                .await
                .map_err(err)?;
        let mut damaged = false;
        for (id, size, digest) in receipts {
            if self.read(&id, size, &digest).is_err() {
                damaged = true;
                match fs::remove_file(self.folder.join(self.name(&id)?)) {
                    Err(error) if error.kind() != ErrorKind::NotFound => return Err(err(error)),
                    _ => {}
                }
            }
        }
        Ok(damaged)
    }

    /// Put the shared receipts back into a private copy of a book.
    pub(super) async fn complete(&self, copy: &Path, key: Option<&Key>) -> Result<()> {
        let mut conn = open_connection(copy, key, false, false, false).await?;
        let completed = self.fill(&mut conn).await;
        let closed = conn.close().await.map_err(err);
        completed.and(closed)
    }

    async fn fill(&self, conn: &mut SqliteConnection) -> Result<()> {
        let detached = sqlx::query(DETACHED)
            .fetch_all(&mut *conn)
            .await
            .map_err(err)?;
        if detached.is_empty() {
            return Ok(());
        }
        let mut transaction = conn.begin().await.map_err(err)?;
        for receipt in detached {
            let id: String = receipt.get("id");
            let content = self.read(&id, receipt.get("size"), receipt.get("digest"))?;
            sqlx::query("UPDATE movement_attachments SET content=? WHERE id=?")
                .bind(content.as_slice())
                .bind(id)
                .execute(&mut *transaction)
                .await
                .map_err(err)?;
        }
        transaction.commit().await.map_err(err)
    }
}

pub(super) async fn has_receipts(conn: &mut SqliteConnection) -> Result<bool> {
    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM movement_attachments)")
        .fetch_one(conn)
        .await
        .map_err(err)
}

/// Write the list before the copy is published, so a copy is never found without it.
pub(super) fn write_list(copy: &Path, names: &[String]) -> Result<()> {
    super::backups::write_status(&list_path(copy), &names)
}

/// Whether the shared receipts of a copy are still next to it.
pub(super) fn receipts_present(copy: &Path) -> bool {
    let names = match fs::read(list_path(copy)) {
        Ok(bytes) => serde_json::from_slice::<Vec<String>>(&bytes),
        // A complete copy has no list.
        Err(error) => return error.kind() == ErrorKind::NotFound,
    };
    let Some(folder) = copy.parent().map(|parent| parent.join(FOLDER)) else {
        return false;
    };
    names.is_ok_and(|names| names.iter().all(|name| folder.join(name).is_file()))
}

/// Copy the open book without the content of its receipts.
///
/// Uses its own connection: foreign keys must be off while tables are filled,
/// and the connection that serves the book must never lose them.
pub(super) async fn export_shared(book: &Path, target: &Path, key: Option<&Key>) -> Result<()> {
    fs::File::create_new(target).map_err(security::io_error)?;
    let mut conn = open_connection(book, key, false, false, false).await?;
    let exported = copy_tables(&mut conn, target, key).await;
    let closed = conn.close().await.map_err(err);
    exported.and(closed)
}

async fn copy_tables(conn: &mut SqliteConnection, target: &Path, key: Option<&Key>) -> Result<()> {
    sqlx::query("PRAGMA foreign_keys=OFF")
        .execute(&mut *conn)
        .await
        .map_err(err)?;
    attach(conn, target, "shared", key).await?;
    let mode: String = sqlx::query_scalar("PRAGMA shared.journal_mode=DELETE")
        .fetch_one(&mut *conn)
        .await
        .map_err(err)?;
    if !mode.eq_ignore_ascii_case("delete") {
        return Err(
            "NEXORA_SECURITY_IO:No se ha podido preparar una copia independiente del WAL.".into(),
        );
    }
    let mut transaction = conn.begin().await.map_err(err)?;
    let version: i64 = sqlx::query_scalar("PRAGMA main.user_version")
        .fetch_one(&mut *transaction)
        .await
        .map_err(err)?;
    let objects: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT type,name,sql FROM main.sqlite_schema
         WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*'
         ORDER BY type<>'table', rowid",
    )
    .fetch_all(&mut *transaction)
    .await
    .map_err(err)?;
    for (kind, name, sql) in objects {
        let (prefix, rest) = ["CREATE TABLE ", "CREATE UNIQUE INDEX ", "CREATE INDEX "]
            .iter()
            .find_map(|prefix| Some((prefix, sql.strip_prefix(prefix)?)))
            .ok_or_else(|| format!("El libro contiene un elemento no reconocido: {name}."))?;
        sqlx::query(AssertSqlSafe(format!("{prefix}shared.{rest}")))
            .execute(&mut *transaction)
            .await
            .map_err(err)?;
        if kind != "table" {
            continue;
        }
        let table = format!("\"{}\"", name.replace('"', "\"\""));
        let columns = if name == "movement_attachments" {
            "id,entry_id,name,mime,size,digest,x''"
        } else {
            "*"
        };
        sqlx::query(AssertSqlSafe(format!(
            "INSERT INTO shared.{table} SELECT {columns} FROM main.{table}"
        )))
        .execute(&mut *transaction)
        .await
        .map_err(err)?;
    }
    for sql in [
        "DELETE FROM shared.sqlite_sequence".to_owned(),
        "INSERT INTO shared.sqlite_sequence SELECT * FROM main.sqlite_sequence".to_owned(),
        format!("PRAGMA shared.user_version={version}"),
    ] {
        sqlx::query(AssertSqlSafe(sql))
            .execute(&mut *transaction)
            .await
            .map_err(err)?;
    }
    transaction.commit().await.map_err(err)?;
    sqlx::query("DETACH DATABASE shared")
        .execute(conn)
        .await
        .map_err(err)?;
    Ok(())
}

/// Build a complete copy from a recent one, without opening the book.
/// Returns the prepared database inside its private folder.
pub(super) async fn assemble(
    source: &Path,
    destination: &Path,
    key: Option<&Key>,
) -> Result<(tempfile::TempDir, Option<security::Envelope>)> {
    let stage = tempfile::Builder::new()
        .prefix(".nexora-backup-")
        .tempdir_in(destination)
        .map_err(err)?;
    let snapshot = stage.path().join("snapshot.sqlite");
    let (input, output) = (source.to_owned(), snapshot.clone());
    let envelope = tokio::task::spawn_blocking(move || -> Result<_> {
        let mut input = fs::File::open(input).map_err(err)?;
        let envelope = security::read_backup(&mut input)?;
        if envelope.is_none() {
            std::io::Seek::rewind(&mut input).map_err(err)?;
        }
        let mut output = fs::File::create_new(output).map_err(err)?;
        std::io::copy(&mut input, &mut output).map_err(err)?;
        Ok(envelope)
    })
    .await
    .map_err(err)??;
    let folder = source.parent().ok_or("La copia local no tiene carpeta.")?;
    Vault::new(folder, key).complete(&snapshot, key).await?;
    let mut check = open_connection(&snapshot, key, false, true, false).await?;
    let verified = async {
        if key.is_some() {
            verify_cipher(&mut check).await?;
        }
        let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&mut check)
            .await
            .map_err(err)?;
        if integrity != "ok" {
            return Err(security::DAMAGED.to_owned());
        }
        Ok(())
    }
    .await;
    check.close().await.map_err(err)?;
    verified?;
    Ok((stage, envelope))
}

/// Delete receipts that none of the remaining copies needs.
/// When a list cannot be read, everything is kept.
pub(super) fn collect(copies: &Path, remaining: &[PathBuf]) {
    let mut needed = HashSet::new();
    for copy in remaining {
        match fs::read(list_path(copy)) {
            Ok(bytes) => match serde_json::from_slice::<Vec<String>>(&bytes) {
                Ok(names) => needed.extend(names),
                Err(_) => return,
            },
            // Older versions and books without receipts write complete copies.
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(_) => return,
        }
    }
    for file in fs::read_dir(copies.join(FOLDER))
        .into_iter()
        .flatten()
        .flatten()
    {
        let name = file.file_name();
        let Some(name) = name.to_str() else { continue };
        if name.starts_with(TEMPORARY)
            || (Path::new(name)
                .extension()
                .is_some_and(|value| value == EXTENSION)
                && !needed.contains(name))
        {
            let _ = fs::remove_file(file.path());
        }
    }
}

/// Space used by the stored receipts.
pub(super) fn used(copies: &Path) -> u64 {
    fs::read_dir(copies.join(FOLDER))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|file| file.metadata().ok())
        .filter(|file| file.is_file())
        .map(|file| file.len())
        .sum()
}

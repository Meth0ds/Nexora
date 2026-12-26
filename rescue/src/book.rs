use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

pub type Outcome<T> = Result<T, String>;
const CHANGED: &str = "La copia ha cambiado. Vuelve a comprobarla antes de continuar.";
const INVALID: &str =
    "No se ha podido verificar el libro. Selecciona otra copia completa de Nexora.";
const BUSY: &str =
    "Hay archivos de trabajo junto al libro. Cierra Nexora y elige una copia terminada.";
const RECEIPTS: &str =
    "Faltan comprobantes de esta copia. Elige otra, o una copia guardada en tu carpeta de copias.";
fn io_error(e: io::Error) -> String {
    format!("No se pudo acceder al archivo. Comprueba los permisos y el espacio disponible. ({e})")
}

#[derive(Serialize, Clone, Debug)]
pub struct Entry {
    pub path: PathBuf,
    pub label: String,
    pub origin: String,
    pub modified: u64,
    pub bytes: u64,
}

fn regular(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
        && matches!(
            path.extension()
                .and_then(|v| v.to_str())
                .map(str::to_ascii_lowercase)
                .as_deref(),
            Some("sqlite" | "nexora")
        )
}
pub fn entry(path: PathBuf, label: String, origin: &str) -> Outcome<Entry> {
    if !regular(&path) {
        return Err("Elige un archivo .sqlite o .nexora sin enlaces simbólicos.".into());
    }
    let meta = path.metadata().map_err(io_error)?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |t| t.as_secs());
    Ok(Entry {
        path,
        label,
        origin: origin.into(),
        modified,
        bytes: meta.len(),
    })
}
#[derive(Serialize, Default)]
pub struct Inventory {
    pub entries: Vec<Entry>,
    pub skipped: usize,
}
fn children(dir: &Path, skipped: &mut usize) -> Vec<PathBuf> {
    match dir.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return vec![],
        Ok(m) if m.is_dir() => {}
        _ => {
            *skipped += 1;
            return vec![];
        }
    }
    match dir.read_dir() {
        Ok(iter) => iter
            .filter_map(|r| match r {
                Ok(v) => Some(v.path()),
                Err(_) => {
                    *skipped += 1;
                    None
                }
            })
            .collect(),
        Err(_) => {
            *skipped += 1;
            vec![]
        }
    }
}
pub fn scan(root: &Path) -> Inventory {
    let mut result = Inventory::default();
    let catalog = root.join("book-catalog.json");
    let aliases = if catalog
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() < 2_000_000)
    {
        fs::read(catalog)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
    } else {
        None
    };
    let mut books = vec![(
        root.to_owned(),
        "00000000-0000-0000-0000-000000000000".to_string(),
        "Libro principal".to_string(),
    )];
    for dir in children(&root.join("books"), &mut result.skipped) {
        if dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            let id = dir
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();
            books.push((
                dir,
                id.clone(),
                format!("Libro {}", id.chars().take(8).collect::<String>()),
            ));
        }
    }
    for (folder, id, fallback) in books {
        let name = aliases
            .as_ref()
            .and_then(|v| v["books"].as_array())
            .and_then(|list| list.iter().find(|b| b["id"] == id))
            .and_then(|b| b["alias"].as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&fallback);
        for (dir, category) in [
            ("recent-backups", "Reciente"),
            ("backups", "Guardada"),
            ("recovery", "Recuperación"),
        ] {
            for path in children(&folder.join(dir), &mut result.skipped) {
                if regular(&path) {
                    match entry(path, name.into(), category) {
                        Ok(e) => result.entries.push(e),
                        Err(_) => result.skipped += 1,
                    }
                }
            }
        }
    }
    result
        .entries
        .sort_by_key(|e| std::cmp::Reverse(e.modified));
    result
}
fn ready(path: &Path) -> Outcome<()> {
    if !regular(path) {
        return Err("La copia ya no está disponible. Actualiza la lista.".into());
    }
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut side = path.as_os_str().to_owned();
        side.push(suffix);
        if Path::new(&side).try_exists().map_err(io_error)? {
            return Err(BUSY.into());
        }
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Report {
    pub hash: String,
    pub encrypted: bool,
    pub schema: Option<u32>,
    pub movements: Option<i64>,
    pub last: Option<String>,
    pub active: Option<i64>,
    pub latest: Option<String>,
}
fn hash(path: &Path) -> Outcome<String> {
    let mut stream = File::open(path).map_err(io_error)?;
    let mut hasher = Sha256::new();
    io::copy(&mut stream, &mut hasher).map_err(io_error)?;
    Ok(format!("{:x}", hasher.finalize()))
}
fn check_sqlite(
    path: &Path,
) -> rusqlite::Result<(u32, i64, Option<String>, Option<i64>, Option<String>)> {
    let mut uri = url::Url::from_file_path(path)
        .map_err(|_| rusqlite::Error::InvalidPath(path.to_owned()))?;
    uri.set_query(Some("mode=ro&immutable=1"));
    let db = Connection::open_with_flags(
        uri.as_str(),
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
    )?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY;")?;
    let one = |sql: &str| db.query_row(sql, [], |r| r.get::<_, u32>(0));
    let integrity: String = db.query_row("PRAGMA integrity_check(1)", [], |r| r.get(0))?;
    let tables = "SELECT count(*) FROM sqlite_master WHERE type='table'
                  AND name IN ('settings','cash_boxes','journal_entries')";
    if integrity != "ok"
        || db.prepare("PRAGMA foreign_key_check")?.exists([])?
        || one(tables)? != 3
        || one("SELECT count(*) FROM settings")? != 1
        || one("SELECT json_valid(value) FROM settings WHERE id=1")? != 1
    {
        return Err(rusqlite::Error::InvalidQuery);
    }
    let version = one("PRAGMA user_version")?;
    let has_state =
        one("SELECT count(*) FROM pragma_table_info('journal_entries') WHERE name='voided'")? == 1;
    let summary = if has_state {
        "SELECT count(*),max(date),count(*) FILTER(WHERE voided=0),max(date) FILTER(WHERE voided=0) FROM journal_entries"
    } else {
        "SELECT count(*),max(date),NULL,NULL FROM journal_entries"
    };
    db.query_row(summary, [], |row| {
        Ok((version, row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
    })
}
fn bytes(v: &Value, length: usize) -> bool {
    v.as_array()
        .is_some_and(|a| a.len() == length && a.iter().all(|n| n.as_u64().is_some_and(|b| b < 256)))
}
fn check_header(mut f: File) -> Outcome<()> {
    let mut size = [0; 4];
    f.read_exact(&mut size).map_err(|_| INVALID)?;
    let n = u32::from_le_bytes(size);
    if n > 4096 || f.metadata().map_err(io_error)?.len() < 12 + n as u64 + 512 {
        return Err(INVALID.into());
    }
    let mut data = vec![0; n as usize];
    f.read_exact(&mut data).map_err(|_| INVALID)?;
    let v: Value = serde_json::from_slice(&data).map_err(|_| INVALID)?;
    if !matches!(v["version"].as_u64(), Some(1 | 2))
        || !bytes(&v["salt"], 16)
        || !v["id"].as_str().is_some_and(|s| s.len() == 36)
        || !["password", "recovery"]
            .iter()
            .all(|k| bytes(&v[k]["nonce"], 24) && bytes(&v[k]["wrapped"], 48))
    {
        return Err(INVALID.into());
    }
    Ok(())
}
pub fn inspect(path: &Path) -> Outcome<Report> {
    ready(path)?;
    let fingerprint = hash(path)?;
    let mut f = File::open(path).map_err(io_error)?;
    let mut prefix = [0; 8];
    f.read_exact(&mut prefix).map_err(|_| INVALID)?;
    let mut report = Report {
        hash: fingerprint,
        encrypted: false,
        schema: None,
        movements: None,
        last: None,
        active: None,
        latest: None,
    };
    if &prefix == b"NXBK\r\n\x1a\n" {
        check_header(f)?;
        report.encrypted = true;
    } else {
        let (schema, count, last, active, latest) = check_sqlite(path).map_err(|_| INVALID)?;
        report.schema = Some(schema);
        report.movements = Some(count);
        report.last = last;
        report.active = active;
        report.latest = latest;
    }
    ready(path)?;
    if hash(path)? != report.hash {
        return Err(CHANGED.into());
    }
    Ok(report)
}
/// Recent copies keep their receipts once, in a folder they share. The list
/// next to the copy names the ones it needs. Complete copies have no list.
fn receipts(path: &Path) -> Outcome<Vec<PathBuf>> {
    let list = path.with_extension("adjuntos");
    let data = match fs::read(&list) {
        Ok(data) => data,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(io_error(e)),
    };
    let names: Vec<String> = serde_json::from_slice(&data).map_err(|_| RECEIPTS)?;
    let folder = path.parent().ok_or(INVALID)?.join("adjuntos");
    names
        .into_iter()
        .map(|name| {
            let file = folder.join(&name);
            let plain = name.ends_with(".adjunto")
                && name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'.');
            if plain && fs::symlink_metadata(&file).is_ok_and(|m| m.is_file()) {
                Ok(file)
            } else {
                Err(RECEIPTS.to_owned())
            }
        })
        .collect()
}
fn duplicate(from: &Path, to: &Path) -> Outcome<()> {
    let mut input = File::open(from).map_err(io_error)?;
    let mut output = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(to)
        .map_err(io_error)?;
    io::copy(&mut input, &mut output).map_err(io_error)?;
    output.sync_all().map_err(io_error)
}
pub fn export(path: &Path, expected: &Report, dir: &Path, profile: &Path) -> Outcome<PathBuf> {
    let dest = dir.canonicalize().map_err(io_error)?;
    if profile.try_exists().map_err(io_error)?
        && dest.starts_with(profile.canonicalize().map_err(io_error)?)
    {
        return Err("Elige una carpeta fuera del perfil de Nexora, por ejemplo Documentos.".into());
    }
    ready(path)?;
    let receipts = receipts(path)?;
    let mut builder = tempfile::Builder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    let folder = builder
        .prefix("Rescate-Nexora-")
        .tempdir_in(&dest)
        .map_err(io_error)?;
    let filename = if expected.encrypted {
        "copia.nexora"
    } else {
        "copia.sqlite"
    };
    let target = folder.path().join(filename);
    duplicate(path, &target)?;
    if !receipts.is_empty() {
        let shared = folder.path().join("adjuntos");
        fs::create_dir(&shared).map_err(io_error)?;
        for file in &receipts {
            let copy = shared.join(file.file_name().ok_or(INVALID)?);
            duplicate(file, &copy)?;
            if hash(file)? != hash(&copy)? {
                return Err(CHANGED.into());
            }
        }
    }
    ready(path)?;
    if hash(path)? != expected.hash || inspect(&target)? != *expected {
        return Err(CHANGED.into());
    }
    Ok(dir
        .join(folder.keep().file_name().ok_or(INVALID)?)
        .join(filename))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn seed(p: &Path) {
        let db = Connection::open(p).unwrap();
        db.execute_batch(
            "PRAGMA user_version=14;
 CREATE TABLE settings(id INTEGER PRIMARY KEY,value TEXT);
 INSERT INTO settings VALUES (1,'{}');
 CREATE TABLE cash_boxes(id INTEGER PRIMARY KEY);
 CREATE TABLE journal_entries(date TEXT,box INTEGER REFERENCES cash_boxes(id));
 INSERT INTO cash_boxes VALUES (1);
 INSERT INTO journal_entries VALUES ('2026-01-02',1);",
        )
        .unwrap();
    }
    #[test]
    fn separate_and_repeatable() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("perfil");
        fs::create_dir(&root).unwrap();
        let src = root.join("Café #1 %.sqlite");
        seed(&src);
        let pre = fs::read(&src).unwrap();
        let report = inspect(&src).unwrap();
        assert_eq!(report.movements, Some(1));
        assert_eq!(report.schema, Some(14));
        assert!(export(&src, &report, &root, &root).is_err());
        let a = export(&src, &report, tmp.path(), &root).unwrap();
        let b = export(&src, &report, tmp.path(), &root).unwrap();
        assert_ne!(a, b);
        for p in [a, b, src] {
            assert_eq!(fs::read(p).unwrap(), pre)
        }
    }
    #[test]
    fn a_recent_copy_is_exported_with_its_receipts() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("perfil");
        let recent = root.join("recent-backups");
        fs::create_dir_all(recent.join("adjuntos")).unwrap();
        let src = recent.join("nexora-local-1.sqlite");
        seed(&src);
        fs::write(recent.join("adjuntos/a.adjunto"), "uno").unwrap();
        fs::write(recent.join("adjuntos/b.adjunto"), "de otra copia").unwrap();
        let list = recent.join("nexora-local-1.adjuntos");
        fs::write(&list, r#"["a.adjunto"]"#).unwrap();
        let report = inspect(&src).unwrap();
        let out = export(&src, &report, tmp.path(), &root).unwrap();
        let receipts = out.parent().unwrap().join("adjuntos");
        assert_eq!(
            fs::read_to_string(receipts.join("a.adjunto")).unwrap(),
            "uno"
        );
        assert_eq!(receipts.read_dir().unwrap().count(), 1);
        assert_eq!(scan(&root).entries.len(), 1);
        for broken in [
            r#"["falta.adjunto"]"#,
            r#"["../nexora-local-1.sqlite"]"#,
            "roto",
        ] {
            fs::write(&list, broken).unwrap();
            assert!(
                export(&src, &report, tmp.path(), &root).is_err(),
                "{broken}"
            );
        }
        // Failed exports leave nothing behind.
        assert_eq!(tmp.path().read_dir().unwrap().count(), 2);
    }
    #[test]
    fn distinguishes_voided_and_legacy_rows() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("sample.sqlite");
        seed(&p);
        assert_eq!(inspect(&p).unwrap().active, None);
        Connection::open(&p).unwrap().execute_batch("ALTER TABLE journal_entries ADD COLUMN voided INTEGER DEFAULT 0; INSERT INTO journal_entries VALUES ('2026-03-01',1,1)").unwrap();
        let report = inspect(&p).unwrap();
        assert_eq!((report.active, report.movements), (Some(1), Some(2)));
        assert_eq!(report.latest.as_deref(), Some("2026-01-02"));
        Connection::open(&p)
            .unwrap()
            .execute_batch("UPDATE journal_entries SET voided=1")
            .unwrap();
        let report = inspect(&p).unwrap();
        assert_eq!((report.active, report.latest), (Some(0), None));
    }
    #[test]
    fn damaged_or_unrelated() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("corrupt.sqlite");
        for data in [
            b"invalid".as_slice(),
            b"NXBK\r\n\x1a\n",
            b"SQLite format 3\0",
        ] {
            fs::write(&p, data).unwrap();
            assert!(inspect(&p).is_err())
        }
        fs::remove_file(&p).unwrap();
        Connection::open(&p)
            .unwrap()
            .execute_batch("CREATE TABLE other(id);")
            .unwrap();
        assert!(inspect(&p).is_err());
    }
    #[test]
    fn stale_or_active() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("x.sqlite");
        seed(&p);
        let report = inspect(&p).unwrap();
        for suffix in ["-wal", "-shm", "-journal"] {
            let side = tmp.path().join(format!("x.sqlite{suffix}"));
            fs::write(&side, "busy").unwrap();
            assert_eq!(inspect(&p).unwrap_err(), BUSY);
            fs::remove_file(side).unwrap()
        }
        let db = Connection::open(&p).unwrap();
        db.execute_batch("DELETE FROM journal_entries;").unwrap();
        assert!(export(&p, &report, tmp.path(), &tmp.path().join("profile")).is_err());
        assert_eq!(tmp.path().read_dir().unwrap().count(), 1);
        db.execute_batch(
            "PRAGMA foreign_keys=OFF; INSERT INTO journal_entries VALUES ('2026-01-03',2);",
        )
        .unwrap();
        assert!(inspect(&p).is_err());
    }
    #[test]
    fn encrypted_is_only_identified() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("x.nexora");
        let slot = json!({"nonce":vec![1;24],"wrapped":vec![2;48]});
        let header=serde_json::to_vec(&json!({"version":2,"id":"00000000-0000-0000-0000-000000000001","salt":vec![3;16],"password":slot,"recovery":slot})).unwrap();
        let mut data = b"NXBK\r\n\x1a\n".to_vec();
        data.extend((header.len() as u32).to_le_bytes());
        data.extend(header);
        fs::write(&path, &data).unwrap();
        assert!(inspect(&path).is_err());
        data.extend(vec![1; 4096]);
        fs::write(&path, &data).unwrap();
        let r = inspect(&path).unwrap();
        assert!(r.encrypted);
        assert!(r.movements.is_none());
        let copy = export(&path, &r, tmp.path(), &tmp.path().join("profile")).unwrap();
        assert_eq!(fs::read(copy).unwrap(), data);
    }
    #[test]
    fn inventory_survives_broken_catalog() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        for dir in ["recent-backups", "books/b/recovery", "books/c/backups"] {
            let folder = root.join(dir);
            fs::create_dir_all(&folder).unwrap();
            seed(&folder.join("x.sqlite"));
        }
        fs::write(
            root.join("book-catalog.json"),
            r#"{"books":[{"id":"b","alias":"Café"}]}"#,
        )
        .unwrap();
        let list = scan(root);
        assert_eq!(list.entries.len(), 3);
        assert!(list.entries.iter().any(|e| e.label == "Café"));
        fs::write(root.join("book-catalog.json"), "broken").unwrap();
        assert_eq!(scan(root).entries.len(), 3);
    }
    #[test]
    #[cfg(unix)]
    fn rejects_links() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        seed(&root.join("test.sqlite"));
        std::os::unix::fs::symlink(root.join("test.sqlite"), root.join("link.sqlite")).unwrap();
        assert!(inspect(&root.join("link.sqlite")).is_err());
        std::os::unix::fs::symlink(root, root.join("backups")).unwrap();
        assert_eq!(scan(root).skipped, 1);
    }
    #[test]
    fn check_fixture_if_supplied() {
        if let Some(path) = std::env::var_os("NEXORA_TEST_COPY") {
            let r = inspect(Path::new(&path)).unwrap();
            assert!(r.movements.unwrap() > 0);
        }
    }
}

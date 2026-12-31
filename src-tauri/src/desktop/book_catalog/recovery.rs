use super::{
    catalog_digest, read_catalog, BookAlias, Catalog, CatalogBook, CATALOG, RECOVERY_REQUIRED,
    SNAPSHOT,
};
use crate::error_code::ErrorCode;
use crate::{domain::Result, security, CommandError, CommandResult};
use serde::Serialize;
use std::fs::{self, File};
use std::io::{ErrorKind, Read};
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

#[derive(Default)]
pub(in crate::desktop) struct RecoveryLock(Mutex<bool>);

pub(in crate::desktop) fn guard(
    dispatch: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool,
) -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool {
    move |invoke| {
        if invoke
            .message
            .webview_ref()
            .try_state::<RecoveryLock>()
            .is_some()
            && !matches!(
                invoke.message.command(),
                "security_status" | "inspect_book_catalog" | "restore_book_catalog"
            )
        {
            invoke
                .resolver
                .reject(CommandError::from(RECOVERY_REQUIRED.to_owned()));
            return true;
        }
        dispatch(invoke)
    }
}

#[derive(Serialize)]
pub(in crate::desktop) struct Candidate {
    id: Uuid,
    issue: Option<String>,
}

#[derive(Serialize)]
pub(in crate::desktop) struct RecoveryPreview {
    token: String,
    reason: &'static str,
    using_snapshot: bool,
    active: Uuid,
    books: Vec<CatalogBook>,
    candidates: Vec<Candidate>,
    scan_issue: Option<String>,
}

struct Recovery {
    catalog: Catalog,
    original: Option<Vec<u8>>,
    preview: RecoveryPreview,
}

pub(super) fn discover(root: &Path) -> Result<Vec<Uuid>> {
    let books = root.join("books");
    match fs::symlink_metadata(&books) {
        Ok(metadata) if metadata.is_dir() => {}
        Ok(_) => return Err("No se puede comprobar la carpeta de libros de este perfil.".into()),
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(security::io_error(error)),
    }
    let mut ids = Vec::new();
    for entry in fs::read_dir(books).map_err(security::io_error)? {
        let entry = entry.map_err(security::io_error)?;
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|name| Uuid::parse_str(name).ok()) else {
            continue;
        };
        if !id.is_nil() && name == id.to_string().as_str() {
            ids.push(id);
        }
    }
    ids.sort_unstable();
    Ok(ids)
}

pub(super) fn check_candidate(root: &Path, id: Uuid) -> Result<()> {
    let location = Catalog::location(root, id);
    if !id.is_nil() {
        for directory in [root.join("books"), location.clone()] {
            if !fs::symlink_metadata(directory).is_ok_and(|metadata| metadata.is_dir()) {
                return Err("No se encuentra una carpeta de libro accesible.".into());
            }
        }
    }
    let check_file = |path: &Path| -> Result<File> {
        if !fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_file()) {
            return Err("No se encuentra el archivo del libro.".into());
        }
        File::open(path).map_err(security::io_error)
    };
    if let Some(generation) = security::Generation::load(&location)? {
        if check_file(&generation.path(&location))?
            .metadata()
            .map_err(security::io_error)?
            .len()
            < 512
        {
            return Err("El archivo protegido del libro está incompleto.".into());
        }
    } else {
        let mut file = check_file(&location.join("nexora.sqlite"))?;
        let mut header = [0; 100];
        if file.read_exact(&mut header).is_err() || !header.starts_with(b"SQLite format 3\0") {
            return Err("No se encontró un archivo SQLite válido en la carpeta.".into());
        }
    }
    Ok(())
}

pub(super) fn unlisted(root: &Path, catalog: &Catalog, ids: Vec<Uuid>) -> Vec<Candidate> {
    let listed: std::collections::HashSet<_> = catalog.books.iter().map(|book| book.id).collect();
    // A deleted book whose folder has not moved yet is not a lost one.
    let deleted = super::removal::recorded(root).unwrap_or_default();
    ids.into_iter()
        .filter(|id| !listed.contains(id) && !deleted.contains(id))
        .map(|id| Candidate {
            id,
            issue: check_candidate(root, id)
                .err()
                .map(|error| CommandError::from(error).message),
        })
        .collect()
}

fn add_alias(catalog: &mut Catalog, id: Uuid) {
    let base = format!("Libro recuperado {id}");
    let mut alias = base.clone();
    let mut suffix = 2;
    while catalog
        .books
        .iter()
        .any(|book| book.alias.to_lowercase() == alias.to_lowercase())
    {
        alias = format!("{base} ({suffix})");
        suffix += 1;
    }
    catalog.books.push(BookAlias { id, alias });
}

pub(super) fn register_candidate(root: &Path, catalog: &mut Catalog, id: Uuid) -> Result<()> {
    if catalog.books.iter().any(|book| book.id == id) || !discover(root)?.contains(&id) {
        return Err("El libro candidato ya no está disponible. Actualiza el listado.".into());
    }
    check_candidate(root, id)?;
    add_alias(catalog, id);
    Ok(())
}

impl Recovery {
    fn inspect(root: &Path) -> Result<Self> {
        let original = read_catalog(root, CATALOG)?;
        let valid = original
            .as_deref()
            .and_then(|bytes| Catalog::decode(bytes).ok());
        let snapshot = if valid.is_none() {
            read_catalog(root, SNAPSHOT)?
        } else {
            None
        };
        let saved = snapshot
            .as_deref()
            .and_then(|bytes| Catalog::decode_snapshot(bytes).ok());
        let using_snapshot = saved.is_some();
        let reason = match (&valid, &original) {
            (Some(_), _) => "active_unavailable",
            (None, Some(_)) => "damaged",
            (None, None) => "missing",
        };
        let catalog = valid.or(saved).unwrap_or_else(Catalog::legacy);
        let books = catalog
            .books
            .iter()
            .cloned()
            .map(|book| CatalogBook {
                issue: check_candidate(root, book.id)
                    .err()
                    .map(|error| CommandError::from(error).message),
                book,
            })
            .collect::<Vec<_>>();
        let (candidates, scan_issue) = match discover(root) {
            Ok(ids) => (unlisted(root, &catalog, ids), None),
            Err(error) => (vec![], Some(CommandError::from(error).message)),
        };
        // Bind confirmation to the bytes reviewed and to the inventory shown in the UI.
        let reviewed =
            serde_json::to_vec(&(&original, &snapshot, &books, &candidates, &scan_issue))
                .map_err(|error| error.to_string())?;
        let preview = RecoveryPreview {
            token: catalog_digest(&reviewed),
            reason,
            using_snapshot,
            active: catalog.active,
            books,
            candidates,
            scan_issue,
        };
        Ok(Self {
            catalog,
            original,
            preview,
        })
    }

    fn restore(mut self, root: &Path, id: Uuid, token: &str) -> Result<()> {
        if self.preview.token != token {
            return Err("El catálogo o las carpetas han cambiado. Actualiza el listado y vuelve a confirmar.".into());
        }
        let recoverable = self
            .preview
            .books
            .iter()
            .any(|book| book.book.id == id && book.issue.is_none())
            || self
                .preview
                .candidates
                .iter()
                .any(|book| book.id == id && book.issue.is_none());
        if !recoverable {
            return Err("Elige un libro con un archivo accesible.".into());
        }
        if self.preview.reason != "active_unavailable" && self.preview.scan_issue.is_some() {
            return Err("Vuelve a comprobar que la carpeta de libros es accesible antes de restaurar el catálogo.".into());
        }
        check_candidate(root, id)?;
        if self.preview.reason == "active_unavailable" && id == self.catalog.active {
            return Ok(());
        }
        if self.preview.reason != "active_unavailable" {
            if let Some(bytes) = self.original.as_deref() {
                let name = format!("book-catalog-original-{}.json", catalog_digest(bytes));
                match read_catalog(root, &name)? {
                    Some(saved) if saved == bytes => {}
                    Some(_) => return Err("No se pudo conservar el catálogo original.".into()),
                    None => security::replace(root, &root.join(name), bytes)?,
                }
            }
            for candidate in self
                .preview
                .candidates
                .iter()
                .filter(|book| book.issue.is_none())
            {
                check_candidate(root, candidate.id)?;
                add_alias(&mut self.catalog, candidate.id);
            }
        } else if !self.catalog.books.iter().any(|book| book.id == id) {
            add_alias(&mut self.catalog, id);
        }
        if read_catalog(root, CATALOG)? != self.original {
            return Err(
                "El catálogo ha cambiado. Actualiza el listado y vuelve a confirmar.".into(),
            );
        }
        self.catalog.active = id;
        match self.catalog.save(root) {
            Err(error) if !ErrorCode::WriteCommitted.is(&error) => Err(error),
            _ => Ok(()),
        }
    }
}

#[tauri::command]
pub(in crate::desktop) fn inspect_book_catalog(
    app: AppHandle,
    _recovery: State<'_, RecoveryLock>,
) -> CommandResult<RecoveryPreview> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|error| CommandError::from(error.to_string()))?;
    Recovery::inspect(&root)
        .map(|state| state.preview)
        .map_err(CommandError::from)
}

#[tauri::command]
pub(in crate::desktop) fn restore_book_catalog(
    app: AppHandle,
    recovery: State<'_, RecoveryLock>,
    id: Uuid,
    token: String,
) -> CommandResult<()> {
    let result: Result<()> = (|| {
        let mut restarting = recovery.0.lock().map_err(|_| RECOVERY_REQUIRED)?;
        if *restarting {
            return Err("Nexora ya está abriendo el libro seleccionado.".into());
        }
        let root = app
            .path()
            .app_data_dir()
            .map_err(|error| error.to_string())?;
        Recovery::inspect(&root)?.restore(&root, id, &token)?;
        *restarting = true;
        Ok(())
    })();
    result.map_err(CommandError::from)?;
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        domain::{default_boxes, Entry, Kind, Query, Settings},
        security::{Envelope, Generation},
        store::{Action, Store},
    };

    const PASSWORD: &str = "Contraseña de pruebas del catálogo";

    async fn create_book(
        root: &Path,
        id: Uuid,
        label: &str,
        encrypted: bool,
    ) -> (std::path::PathBuf, Uuid, Uuid) {
        create_book_with_movements(root, id, label, encrypted, 1).await
    }

    async fn create_book_with_movements(
        root: &Path,
        id: Uuid,
        label: &str,
        encrypted: bool,
        movements: u32,
    ) -> (std::path::PathBuf, Uuid, Uuid) {
        let directory = Catalog::location(root, id);
        let mut store = Store::open(directory.clone()).await.unwrap();
        store
            .mutate(Action::Initialize {
                settings: Settings {
                    business: label.into(),
                    opening_date: if movements > 1 {
                        "2022-01-01"
                    } else {
                        "2026-01-01"
                    }
                    .into(),
                    opening_cents: "1000".into(),
                    backup_dir: directory.join("backups").to_string_lossy().into(),
                    retention: 2,
                    check_updates: false,
                },
                boxes: default_boxes(),
                confirm_zero: false,
            })
            .await
            .unwrap();
        let receipt = root.join("ticket.png");
        image::RgbImage::from_pixel(8, 8, image::Rgb([17, 81, 135]))
            .save(&receipt)
            .unwrap();
        let movement = store
            .mutate(Action::SaveEntryWithAttachments {
                operation: Uuid::new_v4(),
                entry: Entry {
                    id: String::new(),
                    date: "2026-01-02".into(),
                    position: 0,
                    kind: Kind::Expense,
                    concept: label.into(),
                    cents: "120".into(),
                    category: String::new(),
                    notes: String::new(),
                    boxes: vec![],
                    allocated: false,
                    allocations: vec![],
                    voided: false,
                    version: 0,
                    created_at: String::new(),
                    updated_at: String::new(),
                },
                before_id: None,
                after_id: None,
                attachments: vec![receipt.to_string_lossy().into()],
            })
            .await
            .unwrap();
        let attachment =
            serde_json::to_value(store.movement_attachments(&movement).await.unwrap()).unwrap();
        let receipt_id = Uuid::parse_str(attachment[0]["id"].as_str().unwrap()).unwrap();
        if movements > 1 {
            sqlx::query(
                "WITH RECURSIVE numbers(n) AS (SELECT 2 UNION ALL SELECT n+1 FROM numbers WHERE n < ?)
                 INSERT INTO journal_entries(id,date,position,kind,concept,cents,category,notes,created_at,updated_at)
                 SELECT 'perf-'||n,date('2022-01-01','+'||((n-2)%1826)||' days'),n,
                    CASE WHEN n%3=0 THEN 'expense' ELSE 'other_income' END,
                    ?||' '||(n%200),100,'Rendimiento',printf('%0500d',n),'',''
                 FROM numbers",
            )
            .bind(movements)
            .bind(label)
            .execute(&mut store.conn)
            .await
            .unwrap();
        }
        let identity = store
            .view(Query {
                from: "2026-01-02".into(),
                to: "2026-01-02".into(),
                ..Default::default()
            })
            .await
            .unwrap()
            .book_id
            .unwrap();
        let file = if encrypted {
            let (envelope, key) =
                Envelope::new(PASSWORD, &security::recovery_code().unwrap()).unwrap();
            let generation = Generation::new(Some(envelope));
            let protected = store
                .stage_generation(&generation, Some(key))
                .await
                .unwrap();
            protected.close().await.unwrap();
            store.close().await.unwrap();
            generation.publish(&directory).unwrap();
            generation.cleanup(&directory).unwrap();
            generation.path(&directory)
        } else {
            store.close().await.unwrap();
            directory.join("nexora.sqlite")
        };
        (file, identity, receipt_id)
    }

    #[tokio::test]
    async fn recovery_preserves_the_original_catalog_and_all_book_files() {
        let profile = tempfile::tempdir().unwrap();
        let root = profile.path();
        let protected = Uuid::new_v4();
        let orphan = Uuid::new_v4();
        let (principal, _, _) = create_book(root, Uuid::nil(), "Principal", false).await;
        let (encrypted, identity, receipt) = create_book(root, protected, "Protegido", true).await;
        let (unlisted, _, _) = create_book(root, orphan, "Importado antes del cierre", false).await;
        let mut catalog = Catalog::legacy();
        catalog.books.push(BookAlias {
            id: protected,
            alias: "Café de Málaga".into(),
        });
        catalog.active = protected;
        catalog.save(root).unwrap();
        assert_eq!(
            Catalog::startup_book(root).unwrap(),
            (
                Catalog::location(root, protected),
                Some("Café de Málaga".into())
            )
        );

        let damaged = b"{ catalogo original truncado";
        fs::write(root.join(CATALOG), damaged).unwrap();
        let book_bytes = [&principal, &encrypted, &unlisted].map(|path| fs::read(path).unwrap());
        let plan = Recovery::inspect(root).unwrap();
        let token = plan.preview.token.clone();
        assert_eq!(plan.preview.reason, "damaged");
        assert!(plan.preview.using_snapshot);
        assert_eq!(plan.preview.candidates[0].id, orphan);
        assert!(plan.preview.candidates[0].issue.is_none());
        assert_eq!(fs::read(root.join(CATALOG)).unwrap(), damaged);

        plan.restore(root, protected, &token).unwrap();
        let reopened = Catalog::load(root).unwrap();
        assert_eq!(reopened.active, protected);
        assert_eq!(reopened.books[1].alias, "Café de Málaga");
        assert!(reopened.books.iter().any(|book| book.id == orphan));
        assert_eq!(
            fs::read(root.join(format!(
                "book-catalog-original-{}.json",
                catalog_digest(damaged)
            )))
            .unwrap(),
            damaged
        );
        assert_eq!(
            [&principal, &encrypted, &unlisted].map(|path| fs::read(path).unwrap()),
            book_bytes
        );
        let directory = Catalog::location(root, protected);
        let generation = Generation::load(&directory).unwrap().unwrap();
        let key = generation
            .envelope
            .as_ref()
            .unwrap()
            .unlock(PASSWORD, false)
            .unwrap();
        let (mut store, _) = Store::open_generation(directory, Some(&generation), Some(key))
            .await
            .unwrap();
        let book = store.view(Query::default()).await.unwrap();
        assert_eq!(book.book_id, Some(identity));
        assert_eq!(book.entries[0].entry.concept, "Protegido");
        assert_eq!(
            store
                .attachment_content(receipt)
                .await
                .unwrap()
                .1
                .as_slice(),
            fs::read(root.join("ticket.png")).unwrap()
        );
        store.close().await.unwrap();
    }

    #[tokio::test]
    async fn missing_catalog_is_distinguished_from_a_legacy_install_and_ignores_a_stale_confirmation(
    ) {
        let profile = tempfile::tempdir().unwrap();
        let root = profile.path();
        let (primary, _, _) = create_book(root, Uuid::nil(), "Legado", false).await;
        assert_eq!(
            Catalog::startup_book(root).unwrap(),
            (root.to_path_buf(), None)
        );
        assert!(!root.join(CATALOG).exists());
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let (plain, _, _) = create_book(root, first, "Secundario", false).await;
        fs::create_dir(Catalog::location(root, second)).unwrap();
        assert!(Catalog::startup_book(root)
            .unwrap_err()
            .starts_with(RECOVERY_REQUIRED));
        let plan = Recovery::inspect(root).unwrap();
        assert!(!plan.preview.using_snapshot);
        assert!(plan
            .preview
            .candidates
            .iter()
            .any(|item| item.id == second && item.issue.is_some()));
        let stale_token = plan.preview.token;
        let (late, _, _) = create_book(root, second, "Segundo", false).await;
        assert!(Recovery::inspect(root)
            .unwrap()
            .restore(root, first, &stale_token)
            .is_err());
        assert!(!root.join(CATALOG).exists());
        let files = [&primary, &plain, &late].map(|path| fs::read(path).unwrap());
        let plan = Recovery::inspect(root).unwrap();
        let token = plan.preview.token.clone();
        plan.restore(root, first, &token).unwrap();
        let restored = Catalog::load(root).unwrap();
        assert_eq!(restored.active, first);
        assert_eq!(restored.books.len(), 3);
        assert_eq!(
            [&primary, &plain, &late].map(|path| fs::read(path).unwrap()),
            files
        );
    }

    #[tokio::test]
    async fn missing_active_directory_keeps_its_catalog_entry_when_another_book_opens() {
        let profile = tempfile::tempdir().unwrap();
        let root = profile.path();
        create_book(root, Uuid::nil(), "Principal", false).await;
        let missing = Uuid::new_v4();
        let mut catalog = Catalog::legacy();
        catalog.books.push(BookAlias {
            id: missing,
            alias: "Carpeta temporalmente ausente".into(),
        });
        catalog.active = missing;
        catalog.save(root).unwrap();

        assert!(Catalog::startup_book(root).is_err());
        let plan = Recovery::inspect(root).unwrap();
        assert_eq!(plan.preview.reason, "active_unavailable");
        assert!(plan.preview.books[1].issue.is_some());
        let token = plan.preview.token.clone();
        plan.restore(root, Uuid::nil(), &token).unwrap();
        let reopened = Catalog::load(root).unwrap();
        assert!(reopened.active.is_nil());
        assert_eq!(reopened.books[1].id, missing);
        assert!(!Catalog::location(root, missing).exists());
    }

    #[tokio::test]
    async fn an_interrupted_publish_leaves_the_new_book_recoverable_without_touching_other_books() {
        let profile = tempfile::tempdir().unwrap();
        let root = profile.path();
        let (principal, _, _) = create_book(root, Uuid::nil(), "Principal", false).await;
        Catalog::legacy().save(root).unwrap();
        let new_id = Uuid::new_v4();
        let (new_book, _, _) = create_book(root, new_id, "Importado", false).await;
        let original = fs::read(root.join(CATALOG)).unwrap();
        let mut catalog = Catalog::load(root).unwrap();
        let candidates = unlisted(root, &catalog, discover(root).unwrap());
        assert_eq!(candidates[0].id, new_id);
        assert!(candidates[0].issue.is_none());
        let expected = [&principal, &new_book].map(|path| fs::read(path).unwrap());
        assert_eq!(fs::read(root.join(CATALOG)).unwrap(), original);

        register_candidate(root, &mut catalog, new_id).unwrap();
        let closing = std::sync::atomic::AtomicBool::new(false);
        catalog.select_book(root, new_id, &closing).unwrap();
        let reopened = Catalog::load(root).unwrap();
        assert_eq!(reopened.active, new_id);
        assert_eq!(reopened.books[0].id, Uuid::nil());
        assert_eq!(reopened.books.len(), 2);
        assert_eq!(
            [&principal, &new_book].map(|path| fs::read(path).unwrap()),
            expected
        );
    }

    #[test]
    fn a_changed_snapshot_cannot_supply_book_names() {
        let profile = tempfile::tempdir().unwrap();
        let root = profile.path();
        Catalog::legacy().save(root).unwrap();
        let mut value: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join(SNAPSHOT)).unwrap()).unwrap();
        value["catalog"]["books"][0]["alias"] = "Cambio no verificado".into();
        fs::write(root.join(SNAPSHOT), serde_json::to_vec(&value).unwrap()).unwrap();
        fs::remove_file(root.join(CATALOG)).unwrap();
        let plan = Recovery::inspect(root).unwrap();
        assert!(!plan.preview.using_snapshot);
        assert_eq!(plan.preview.books[0].book.alias, "Libro principal");
        assert!(!root.join(CATALOG).exists());
    }

    #[tokio::test]
    #[ignore = "Genera un perfil ficticio para probar instaladores"]
    async fn create_catalog_smoke_profile() {
        let parent = std::env::var_os("NEXORA_CATALOG_QA_DIR")
            .expect("Indica la carpeta temporal de pruebas");
        let root = Path::new(&parent).join("catalog-qa-fixture");
        fs::create_dir(&root).expect("El perfil de pruebas debe ser nuevo");
        let movements = std::env::var("NEXORA_CATALOG_QA_MOVEMENTS")
            .map(|value| {
                value
                    .parse::<u32>()
                    .expect("Indica un número de movimientos válido")
            })
            .unwrap_or(1);
        assert!((1..=500_000).contains(&movements));
        create_book_with_movements(&root, Uuid::nil(), "Principal QA", false, movements).await;
        let plain = Uuid::new_v4();
        let protected = Uuid::new_v4();
        create_book_with_movements(&root, plain, "Tienda QA", false, movements).await;
        let (_, identity, receipt) =
            create_book_with_movements(&root, protected, "Archivo protegido QA", true, movements)
                .await;
        let directory = Catalog::location(&root, protected);
        let generation = Generation::load(&directory).unwrap().unwrap();
        let key = generation
            .envelope
            .as_ref()
            .unwrap()
            .unlock(PASSWORD, false)
            .unwrap();
        let (mut store, _) = Store::open_generation(directory, Some(&generation), Some(key))
            .await
            .unwrap();
        let book = store
            .view(Query {
                from: "2026-01-02".into(),
                to: "2026-01-02".into(),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(book.book_id, Some(identity));
        let dated_count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM journal_entries WHERE date BETWEEN '2022-01-01' AND '2026-12-31'",
        )
        .fetch_one(&mut store.conn)
        .await
        .unwrap();
        assert_eq!(dated_count, i64::from(movements));
        assert_eq!(
            store
                .attachment_content(receipt)
                .await
                .unwrap()
                .1
                .as_slice(),
            fs::read(root.join("ticket.png")).unwrap(),
        );
        store.close().await.unwrap();
        let mut catalog = Catalog::legacy();
        catalog.books.extend([
            BookAlias {
                id: plain,
                alias: "Tienda QA".into(),
            },
            BookAlias {
                id: protected,
                alias: "Archivo protegido QA".into(),
            },
        ]);
        catalog.active = plain;
        // The published versions use this format without any recovery sidecar.
        fs::write(root.join(CATALOG), serde_json::to_vec(&catalog).unwrap()).unwrap();
    }
}

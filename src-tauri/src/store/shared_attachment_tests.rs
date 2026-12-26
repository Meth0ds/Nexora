//! Recent copies share receipts. These tests only look at files and restored books.
use super::{Action, PreparedRestore, Store};
use crate::error_code::ErrorCode;
use crate::{
    domain::{default_boxes, Entry, Kind, Settings},
    security::{self, Envelope, Generation},
};
use std::{
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

const PASSWORD: &str = "Frase ficticia para adjuntos compartidos";

struct Book {
    root: tempfile::TempDir,
    store: Store,
    protected: bool,
}

fn noise(path: &Path, seed: u32) -> Vec<u8> {
    let mut state = seed;
    image::RgbImage::from_fn(400, 400, |_, _| {
        image::Rgb(std::array::from_fn(|_| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 24) as u8
        }))
    })
    .save(path)
    .unwrap();
    fs::read(path).unwrap()
}

impl Book {
    async fn new(protected: bool) -> Self {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("libro");
        let mut store = Store::open(data.clone()).await.unwrap();
        if protected {
            let code = security::recovery_code().unwrap();
            let (envelope, key) = Envelope::new(PASSWORD, &code).unwrap();
            let generation = Generation::new(Some(envelope));
            let staged = store
                .stage_generation(&generation, Some(key))
                .await
                .unwrap();
            store.close().await.unwrap();
            generation.publish(&data).unwrap();
            store = staged;
        }
        store.enable_durable_backups().await;
        store
            .mutate(Action::Initialize {
                settings: Settings {
                    business: "Libro ficticio con comprobantes".into(),
                    opening_date: "2026-10-10".into(),
                    opening_cents: "0".into(),
                    backup_dir: root.path().join("externa").to_string_lossy().into(),
                    retention: 5,
                    check_updates: false,
                },
                boxes: default_boxes(),
                confirm_zero: true,
            })
            .await
            .unwrap();
        Self {
            root,
            store,
            protected,
        }
    }

    fn data(&self) -> PathBuf {
        self.root.path().join("libro")
    }

    async fn movement(&mut self) -> String {
        self.store
            .mutate(Action::SaveEntry {
                entry: Entry {
                    id: String::new(),
                    date: "2026-10-10".into(),
                    position: 0,
                    kind: Kind::OtherIncome,
                    concept: "Movimiento ficticio".into(),
                    cents: "125".into(),
                    category: String::new(),
                    notes: String::new(),
                    boxes: vec![],
                    allocations: vec![],
                    allocated: false,
                    voided: false,
                    version: 0,
                    created_at: String::new(),
                    updated_at: String::new(),
                },
                before_id: None,
                after_id: None,
            })
            .await
            .unwrap()
    }

    async fn attach(&mut self, entry: &str, seed: u32) -> (Uuid, Vec<u8>) {
        let file = self.root.path().join(format!("ticket-{seed}.png"));
        let bytes = noise(&file, seed);
        let id = self
            .store
            .mutate(Action::AddAttachment {
                operation: Uuid::new_v4(),
                entry: entry.into(),
                path: file.to_string_lossy().into(),
            })
            .await
            .unwrap();
        (Uuid::parse_str(&id).unwrap(), bytes)
    }

    fn newest(&self) -> PathBuf {
        PathBuf::from(&Store::recent_backups(&self.data())[0].path)
    }

    async fn prepare(&self, copy: &Path) -> crate::domain::Result<PreparedRestore> {
        let credential = self
            .protected
            .then(|| (zeroize::Zeroizing::new(PASSWORD.to_owned()), false));
        PreparedRestore::with_credentials(&self.data(), copy, credential, None).await
    }

    async fn restored_attachment(&self, copy: &Path, id: Uuid) -> Vec<u8> {
        let candidate = self.prepare(copy).await.unwrap();
        let folder = self
            .root
            .path()
            .join(format!("restaurado-{}", Uuid::new_v4()));
        let mut store = Store::open(folder).await.unwrap();
        store.restore_prepared(&candidate).await.unwrap();
        store.attachment_content(id).await.unwrap().1.to_vec()
    }
}

fn files(directory: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    for item in fs::read_dir(directory).into_iter().flatten().flatten() {
        if item.path().is_dir() {
            found.extend(files(&item.path()));
        } else {
            found.push(item.path());
        }
    }
    found
}

fn bytes(directory: &Path) -> u64 {
    files(directory)
        .iter()
        .map(|file| fs::metadata(file).unwrap().len())
        .sum()
}

async fn stores_each_receipt_once(protected: bool) {
    let mut book = Book::new(protected).await;
    let entry = book.movement().await;
    let (id, receipt) = book.attach(&entry, 7).await;
    for _ in 0..4 {
        book.movement().await;
    }
    let recent = book.data().join("recent-backups");
    let used = bytes(&recent);
    assert!(
        used < receipt.len() as u64 * 2 + 5 * 1024 * 1024 / 2,
        "{used} bytes para un comprobante de {}",
        receipt.len()
    );
    let containing = files(&recent)
        .iter()
        .filter(|file| fs::metadata(file).unwrap().len() >= receipt.len() as u64)
        .count();
    assert_eq!(containing, 1);
    assert_eq!(book.restored_attachment(&book.newest(), id).await, receipt);
    if protected {
        for file in files(&recent) {
            let stored = fs::read(&file).unwrap();
            assert!(
                !stored.windows(8).any(|part| part == b"\x89PNG\r\n\x1a\n"),
                "{file:?}"
            );
        }
    }
}

#[tokio::test]
async fn plain_recent_copies_store_each_receipt_once_and_restore_it() {
    stores_each_receipt_once(false).await;
}

#[tokio::test]
async fn protected_recent_copies_store_each_receipt_once_and_encrypted() {
    stores_each_receipt_once(true).await;
}

async fn external_copy_is_self_contained(protected: bool) {
    let mut book = Book::new(protected).await;
    let entry = book.movement().await;
    let (id, receipt) = book.attach(&entry, 11).await;
    let job = book.store.mirror_job(true).await.unwrap();
    book.store.complete_mirror(job.execute().await);
    assert!(book.store.backup_health().unwrap().external_current);
    let copies = files(&book.root.path().join("externa"));
    assert_eq!(copies.len(), 1, "{copies:?}");
    let moved = book.root.path().join("otro equipo");
    fs::create_dir(&moved).unwrap();
    let moved = moved.join(copies[0].file_name().unwrap());
    fs::rename(&copies[0], &moved).unwrap();
    assert_eq!(book.restored_attachment(&moved, id).await, receipt);
}

#[tokio::test]
async fn the_external_copy_of_a_plain_book_needs_no_other_file() {
    external_copy_is_self_contained(false).await;
}

#[tokio::test]
async fn the_external_copy_of_a_protected_book_needs_no_other_file() {
    external_copy_is_self_contained(true).await;
}

#[tokio::test]
async fn a_removed_receipt_survives_while_a_copy_needs_it_and_is_then_deleted() {
    let mut book = Book::new(false).await;
    let entry = book.movement().await;
    let (id, receipt) = book.attach(&entry, 13).await;
    let with_receipt = book.newest();
    book.store
        .mutate(Action::RemoveAttachment {
            operation: Uuid::new_v4(),
            id,
        })
        .await
        .unwrap();
    assert_eq!(book.restored_attachment(&with_receipt, id).await, receipt);
    let recent = book.data().join("recent-backups");
    for copy in Store::recent_backups(&book.data()).into_iter().skip(1) {
        fs::remove_file(copy.path).unwrap();
    }
    book.movement().await;
    assert!(files(&recent)
        .iter()
        .all(|file| fs::metadata(file).unwrap().len() < receipt.len() as u64));
}

#[tokio::test]
async fn a_copy_without_its_receipts_is_rejected_with_a_way_out() {
    let mut book = Book::new(false).await;
    let entry = book.movement().await;
    book.attach(&entry, 17).await;
    let alone = book.root.path().join("suelta.sqlite");
    fs::copy(book.newest(), &alone).unwrap();
    let Err(error) = book.prepare(&alone).await else {
        panic!("Una copia sin sus comprobantes no se puede restaurar completa");
    };
    assert!(
        ErrorCode::InvalidData.is(&error) && error.contains("adjuntos"),
        "{error}"
    );
}

#[tokio::test]
async fn checking_the_copies_rewrites_a_damaged_receipt() {
    let mut book = Book::new(true).await;
    let entry = book.movement().await;
    let (id, receipt) = book.attach(&entry, 19).await;
    let vault = book.data().join("recent-backups/adjuntos");
    let stored = files(&vault);
    assert_eq!(stored.len(), 1);
    let mut damaged = fs::read(&stored[0]).unwrap();
    let last = damaged.len() - 1;
    damaged[last] ^= 0xff;
    fs::write(&stored[0], damaged).unwrap();
    assert!(book.prepare(&book.newest()).await.is_err());
    book.store.repair_backup().await;
    assert!(book.store.backup_health().unwrap().local_current);
    assert_eq!(book.restored_attachment(&book.newest(), id).await, receipt);
}

#[tokio::test]
async fn opening_a_book_whose_shared_receipts_are_gone_writes_them_again() {
    let mut book = Book::new(false).await;
    let entry = book.movement().await;
    let (id, receipt) = book.attach(&entry, 29).await;
    fs::remove_dir_all(book.data().join("recent-backups/adjuntos")).unwrap();
    book.store.enable_durable_backups().await;
    assert!(book.store.backup_health().unwrap().local_current);
    assert_eq!(book.restored_attachment(&book.newest(), id).await, receipt);
}

#[tokio::test]
async fn a_shared_copy_keeps_the_same_schema_as_a_complete_one() {
    let mut book = Book::new(false).await;
    let entry = book.movement().await;
    book.attach(&entry, 23).await;
    let complete = book
        .store
        .backup(book.root.path().join("manual"), false)
        .await
        .unwrap();
    let mut schemas = Vec::new();
    for path in [PathBuf::from(complete.path), book.newest()] {
        let mut db = super::protection::open_connection(&path, None, false, true, false)
            .await
            .unwrap();
        let objects: Vec<(String, String, Option<String>)> =
            sqlx::query_as("SELECT type,name,sql FROM sqlite_schema ORDER BY type,name")
                .fetch_all(&mut db)
                .await
                .unwrap();
        let sequence: Vec<(String, i64)> =
            sqlx::query_as("SELECT name,seq FROM sqlite_sequence ORDER BY name")
                .fetch_all(&mut db)
                .await
                .unwrap();
        schemas.push((objects, sequence));
    }
    assert_eq!(schemas[0], schemas[1]);
}

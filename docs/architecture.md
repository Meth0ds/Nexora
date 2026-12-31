# Architecture and invariants

Angular standalone components call a small Tauri command interface through BookService and the typed API adapter. Rust owns persistence, validation, calculation, attribution, ordering, report snapshots, audit, backups and restoration. UI report renderers format returned amounts; they never derive ledger balances. The collection form sums entered allocations using BigInt and Rust independently validates the result.

## Command boundary

- `open_ledger` and `ledger_page` serve the desktop ledger in blocks of 200 movements. The page cursor belongs to one view and becomes stale after a write. `mutate_and_open_ledger` writes and returns the first block in one call.
- `get_book(query)` returns settings, boxes, filtered entries with actual running balances, actual period totals, query totals, daily/monthly summaries and attributed box revenue.
- `mutate(action)` handles initialization, settings, boxes, entry save, void/recovery and movement ordering. Entry updates require the current version to prevent stale overwrites.
- `history(...)` returns audit events in pages, filtered in SQL.
- `report_snapshot(query, ids?, reportKind)` freezes data under the same mutex as writes. Selected IDs may span periods; partial reports retain actual ledger balances internally but do not display them as a continuous selection balance.
- `create_backup`, `inspect_backup`, `restore_backup` manage independent verified SQLite images.
- `write_export_binary` atomically writes explicitly chosen PDF/XLSX/CSV paths, and the stream export commands write large CSV/XLSX files block by block. `print_pdf_binary` prints the same generated PDF through bundled PDFium on Windows and PDFKit on macOS. Both receive raw bytes, not JSON arrays.

Monetary API values are decimal strings containing integer cents. Dates are ISO calendar dates, timestamps are UTC RFC3339. The UI formats timestamps locally.

Errors cross the boundary as `{ code, message, committed }`. Inside Rust they travel as text, and `src-tauri/src/error_code.rs` is the only place that knows how a code is written and read. Add new codes to that enum: a test fails when a source file uses a code that does not exist.

## Protection and remote services

A book can be encrypted with a password and an emergency key. Argon2id derives the key that unwraps the book key, XChaCha20-Poly1305 protects the wrapped key, and SQLCipher encrypts the database. A session identifier ties each webview request to the unlocked book, so requests from an earlier session are rejected. The book can lock on inactivity or when the system session locks.

Accounting data stays on the computer. The updater is the remote service in the standard edition: it reads the release manifest from GitHub and verifies the signature before installing.

## Data safety

One application instance and one asynchronous Store mutex serialize readers, reports and writes. SQLite uses WAL, foreign keys and FULL synchronization. A transaction includes each mutation and all affected audit records. Failed validation rolls back the entire operation. Opening is a separately audited setting, adjustments are classified independently, and voided entries remain stored.

Three kinds of copy exist:

| Copy | Location | Content |
|---|---|---|
| Recent | `recent-backups/` in the data folder, after every change | Complete book, except that receipts are stored once in `recent-backups/adjuntos/` |
| External | Configured folder, about 30 seconds after the last change | Complete and independent |
| Manual, daily and recovery | Configured folder or `recovery/` | Complete and independent |

Receipts never change once added, so `store/attachment_vault.rs` writes each one once and a recent copy keeps its row with empty content. A list next to the copy (`.adjuntos`) names the files it needs. In an encrypted book the files are sealed with a key derived from the book key. Opening a recent copy puts the receipts back and checks their SHA-256 digests. A receipt is deleted when no remaining copy lists it. Versions up to 1.7.7 reject recent copies that share receipts. They can open the external and manual ones.

Retention keeps the 30 newest recent copies and the last one of each of the past seven days. Copies beyond 1 GiB in total are removed from the oldest, but the newest and the daily ones are always kept. `backup_health` reports the space used and warns when the disk is running low.

Complete backups use `VACUUM INTO` for plain books and `sqlcipher_export` for encrypted ones, outside mutation transactions. Validation checks SQLite integrity, foreign keys, schema version and all financial domain rules. Restoration first stages a private candidate and creates a pre-restore backup, then imports all data inside one SQLite transaction. Failed restoration does not replace the active book. Automatic backup filenames include the book identity and a local installation identifier. Retention applies to that pair. Legacy automatic snapshots and manual copies are preserved.

The audit is read-only in the normal UI; it does not claim to resist direct manipulation by the owner of the computer.

## Attribution

A collection has members and either a complete allocation or no allocation. A single box must have a complete allocation. An unknown group counts once in the consolidated ledger. A box subset receives only known allocated amounts; an unknown group can count as a whole only when every member is in the selected subset. Per-box summaries never divide unknown groups.

## Resources

PDFium is downloaded at the pinned release and SHA-256 recorded in `src-tauri/resources/pdfium-version.json`. The DLL and upstream notices are bundled locally. User-supplied brand files are copied unchanged, with application icon sizes generated by Tauri. Fonts are bundled from Inter under its upstream license.

## Angular interface (1.1)

Angular 22 and Material 3 own the complete UI. Signals and OnPush components track presentation state; Reactive Forms own editable drafts. BookService invalidates stale reads when a write completes, preserves selection across periods, and publishes the book returned by the write immediately. After a new movement is saved, the ledger scrolls to it without taking the focus.

Financial data never enters localStorage. It holds interface preferences: theme, density, columns, shortcuts, the last date and saved query used in each book, updater options and column mappings for imports.

PDF and Excel files are generated in `report.worker.ts`, the only worker, which loads the React PDF renderer (React is retained only for this private document engine) and ExcelJS on demand. A prepared report contains its immutable snapshot, options and PDF Blob. Export and print use that same prepared instance. Changed options disable export until regeneration.

The Angular dev server listens on 127.0.0.1:1420. A development-only file replacement enables /bridge, proxied to the isolated Rust harness on 1431. Production builds remove that path and use Tauri IPC. The test report harness is loaded by `environment.development.ts`, so production bundles do not contain it. Tauri packages dist/browser, retaining the identifier, data path, updater key and endpoint.

## Consulta y presentación (1.2)

BookService separates requestedQuery from the successfully applied query. A failed read retains the last book and its query together; retry uses the requested query. Writes invalidate stale readers and publish a consistent book/query pair before refreshing a newer pending query. QueryControls owns filter drafts and period presets; LedgerComponent owns table presentation and emits actions; SelectionComponent resolves selected IDs through the existing immutable report snapshot. No financial command or database schema changed.

The document preview serializes renders, coalesces changes for 500 ms, discards superseded results and disables exports until its prepared snapshot matches the current options. Icon buttons use the supported Material icon-size token and centered layout for the custom SVG component. Debe presents negative operation effects (outgoing cash), Haber positive effects; this is presentation only.

## Checks

`ci.yml` runs on every pull request and on every push to `main`: formatting, ESLint, unit tests, the production build, Rust tests and Clippy. `dependencias.yml` audits npm and Rust dependencies every week. The full Windows and macOS matrix with installers and end-to-end tests stays manual in `checks.yml`. Run `npm run format` before committing.

## Deleted books

`desktop/book_catalog/removal.rs` moves a deleted book to `deleted-books/<id>` and keeps a record next to it. The catalog decides where a book belongs: listed books live in their usual place and recorded books that are not listed live in `deleted-books`. Startup completes an interrupted change from that rule and never overwrites a file. The first book shares its folder with the application, so only the names accepted by `owned` move; a new per-book file must be added there. A catalog may no longer contain the first book, which versions up to 1.8.0 require.

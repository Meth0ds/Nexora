CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL);
CREATE TABLE report_profiles (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
CREATE TABLE cash_boxes (id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE journal_entries (
 id TEXT PRIMARY KEY, date TEXT NOT NULL, position INTEGER NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('collection','other_income','expense','other_outgoing','adjustment_positive','adjustment_negative')),
 concept TEXT NOT NULL, cents INTEGER NOT NULL CHECK(cents > 0),
 category TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
 allocated INTEGER NOT NULL DEFAULT 0, voided INTEGER NOT NULL DEFAULT 0,
 version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX journal_date_position ON journal_entries(date, position, id);
CREATE TABLE entry_box_members (
 entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
 box_id TEXT NOT NULL REFERENCES cash_boxes(id), PRIMARY KEY(entry_id, box_id)
);
CREATE INDEX members_box ON entry_box_members(box_id);
CREATE TABLE entry_allocations (
 entry_id TEXT NOT NULL, box_id TEXT NOT NULL, cents INTEGER NOT NULL CHECK(cents > 0),
 PRIMARY KEY(entry_id, box_id), FOREIGN KEY(entry_id,box_id) REFERENCES entry_box_members(entry_id,box_id) ON DELETE CASCADE
);
CREATE TABLE audit_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT, entry_id TEXT, occurred_at TEXT NOT NULL,
 action TEXT NOT NULL, before_json TEXT, after_json TEXT
);
CREATE INDEX audit_entry ON audit_events(entry_id, id);
PRAGMA user_version = 1;

CREATE TABLE cash_counts (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    recorded_at TEXT NOT NULL,
    details TEXT NOT NULL,
    adjustment_entry_id TEXT REFERENCES journal_entries(id)
);
PRAGMA user_version = 5;

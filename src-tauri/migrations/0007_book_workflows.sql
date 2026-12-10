CREATE TABLE day_closures (
    date TEXT PRIMARY KEY NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('closed', 'open', 'review')),
    revision INTEGER NOT NULL,
    opening_cents INTEGER NOT NULL,
    closing_cents INTEGER NOT NULL,
    counted_cents INTEGER NOT NULL,
    cash_count_id TEXT NOT NULL REFERENCES cash_counts(id),
    closed_at TEXT NOT NULL,
    reason TEXT NOT NULL
);
CREATE TABLE saved_queries (
    id TEXT PRIMARY KEY NOT NULL,
    name_key TEXT NOT NULL UNIQUE,
    value TEXT NOT NULL
);
CREATE TABLE workflow_operations (
    id TEXT PRIMARY KEY NOT NULL,
    request TEXT NOT NULL,
    result TEXT NOT NULL
);
PRAGMA user_version = 7;

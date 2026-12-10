CREATE TABLE movement_attachments (
    id TEXT PRIMARY KEY NOT NULL,
    entry_id TEXT NOT NULL REFERENCES journal_entries(id),
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    digest TEXT NOT NULL,
    content BLOB NOT NULL,
    UNIQUE(entry_id, digest)
);
CREATE TABLE recurring_movements (
    id TEXT PRIMARY KEY NOT NULL,
    template_id TEXT NOT NULL,
    schedule TEXT NOT NULL,
    next_index INTEGER NOT NULL,
    postponed TEXT,
    revision INTEGER NOT NULL
);
CREATE TABLE recurrence_history (
    rule_id TEXT NOT NULL REFERENCES recurring_movements(id),
    occurrence INTEGER NOT NULL,
    due TEXT NOT NULL,
    effective_due TEXT NOT NULL,
    movement TEXT REFERENCES journal_entries(id),
    PRIMARY KEY(rule_id, occurrence)
);
CREATE TABLE import_batches (
    id TEXT PRIMARY KEY NOT NULL,
    label TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    reversed_at TEXT
);
CREATE TABLE import_members (
    batch_id TEXT NOT NULL REFERENCES import_batches(id),
    entry_id TEXT NOT NULL REFERENCES journal_entries(id),
    version INTEGER NOT NULL,
    source_key TEXT NOT NULL,
    reference TEXT,
    PRIMARY KEY(batch_id, entry_id)
);
CREATE UNIQUE INDEX import_member_source ON import_members(source_key);
CREATE INDEX import_member_reference ON import_members(reference) WHERE reference IS NOT NULL;
CREATE INDEX journal_import_candidates ON journal_entries(date,kind,cents,concept) WHERE voided=0;
PRAGMA user_version = 8;

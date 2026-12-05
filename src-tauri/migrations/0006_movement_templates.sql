CREATE TABLE movement_templates (
    id TEXT PRIMARY KEY NOT NULL,
    name_key TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL CHECK (version > 0),
    details TEXT NOT NULL
);
PRAGMA user_version = 6;

-- Keep the single legacy report preference separate from named profiles.
CREATE TABLE report_collections (
    scope TEXT PRIMARY KEY NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    payload TEXT NOT NULL
);
PRAGMA user_version = 12;

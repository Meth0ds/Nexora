CREATE TABLE backup_revision (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision TEXT NOT NULL
);
PRAGMA user_version = 4;

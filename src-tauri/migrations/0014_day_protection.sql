ALTER TABLE day_closures ADD COLUMN box_count_json TEXT;
ALTER TABLE day_closures ADD COLUMN password_verifier TEXT;
ALTER TABLE day_closures ADD COLUMN recovery_verifier TEXT;

CREATE TABLE day_access_attempts (
    day TEXT PRIMARY KEY NOT NULL,
    failures INTEGER NOT NULL,
    retry_after INTEGER NOT NULL,
    last_at TEXT NOT NULL,
    last_result TEXT NOT NULL CHECK (last_result IN ('rejected', 'delayed'))
);

CREATE TABLE day_access_log (
    id INTEGER PRIMARY KEY,
    day TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('rejected', 'delayed')),
    wait_seconds INTEGER NOT NULL
);
CREATE INDEX day_access_log_by_date ON day_access_log(day,id DESC);

CREATE INDEX audit_day_events ON audit_events (
    CASE WHEN json_valid(after_json) THEN json_extract(after_json, '$.date') END, id
) WHERE entry_id IS NULL;

PRAGMA user_version = 14;

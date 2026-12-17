BEGIN;
CREATE TABLE signing_attempts (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 binding_id uuid NOT NULL REFERENCES bindings,
 version text,
 kind text NOT NULL CHECK(kind IN ('renew','status')),
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 result text NOT NULL DEFAULT 'pending' CHECK(result IN ('pending','signed','failed','interrupted')),
 elapsed_ms integer CHECK(elapsed_ms>=0)
);
CREATE INDEX signing_by_time ON signing_attempts(started_at DESC,id DESC);
CREATE INDEX signing_pending ON signing_attempts(started_at) WHERE result='pending';
CREATE TABLE backup_receipts (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 snapshot_at timestamptz NOT NULL CHECK(snapshot_at<=completed_at),
 sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$') UNIQUE
);
CREATE INDEX backup_time ON backup_receipts(snapshot_at DESC);
COMMIT;

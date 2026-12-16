CREATE TABLE movement_compensations (
    adjustment_id TEXT PRIMARY KEY NOT NULL REFERENCES journal_entries(id),
    original_id TEXT NOT NULL REFERENCES journal_entries(id),
    before_cents INTEGER NOT NULL CHECK(before_cents > 0),
    after_cents INTEGER NOT NULL CHECK(after_cents > 0 AND after_cents <> before_cents),
    original_kind TEXT NOT NULL,
    original_date TEXT NOT NULL,
    box_id TEXT REFERENCES cash_boxes(id),
    reason TEXT NOT NULL,
    CHECK(original_id <> adjustment_id)
);
CREATE INDEX compensation_original ON movement_compensations(original_id);
PRAGMA user_version = 9;

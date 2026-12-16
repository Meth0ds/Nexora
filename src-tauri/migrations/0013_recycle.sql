CREATE TABLE recycle_items (
  token TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('template','query')),
  payload TEXT NOT NULL,
  removed_at TEXT NOT NULL
);
CREATE TABLE recycle_policy (
  id INTEGER PRIMARY KEY CHECK(id=1),
  days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 365)
);
PRAGMA user_version=13;

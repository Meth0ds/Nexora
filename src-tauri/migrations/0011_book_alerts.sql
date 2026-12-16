CREATE TABLE book_alerts (
    id INTEGER PRIMARY KEY CHECK(id=1),
    revision INTEGER NOT NULL CHECK(revision>0),
    minimum TEXT NOT NULL,
    closing_time TEXT NOT NULL
);
PRAGMA user_version = 11;

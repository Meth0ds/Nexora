CREATE TABLE category_settings (
    id INTEGER PRIMARY KEY CHECK(id=1),
    value TEXT NOT NULL CHECK(json_valid(value))
);
PRAGMA user_version=10;

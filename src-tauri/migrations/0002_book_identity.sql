CREATE TABLE book_identity (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    identity BLOB NOT NULL CHECK (length(identity) = 16)
);
INSERT INTO book_identity(id, identity) VALUES (1, randomblob(16));
PRAGMA user_version = 2;

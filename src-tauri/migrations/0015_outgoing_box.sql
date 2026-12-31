-- An outgoing may name the box it left from, in entry_box_members and without
-- an amount. The tables stay the same; the version keeps earlier releases, which
-- reject such a movement, from opening the book halfway.
PRAGMA user_version = 15;

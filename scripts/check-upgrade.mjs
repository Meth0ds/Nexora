import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync } from "node:fs";
import { join } from "node:path";

// Compare original columns only. Later migrations may add tables and fields.
export function snapshot(file, layout) {
  const db = new DatabaseSync(file, { readOnly: true });
  const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
  try {
    assert.equal(
      db.prepare("PRAGMA integrity_check").get().integrity_check,
      "ok",
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    layout ??= db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name <> '_sqlx_migrations'",
      )
      .all()
      .map(({ name }) => ({
        table: quote(name),
        columns: db
          .prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid")
          .all(name)
          .map((c) => quote(c.name))
          .join(","),
      }));
    const rows = new Map();
    for (const { table, columns } of layout) {
      const query = db.prepare(
        `SELECT ${columns} FROM ${table} ORDER BY rowid`,
      );
      query.setReadBigInts(true);
      rows.set(table, query.all());
    }
    return {
      layout,
      rows,
      version: db.prepare("PRAGMA user_version").get().user_version,
    };
  } finally {
    db.close();
  }
}

export function checkUpgrade(original, directory) {
  const before = snapshot(original);
  assert.equal(before.version, 8);
  assert.ok(before.rows.get('"journal_entries"').length > 0);
  const current = snapshot(join(directory, "nexora.sqlite"), before.layout);
  assert.ok(current.version >= 13);
  assert.deepEqual(current.rows, before.rows);
  const folder = join(directory, "recovery");
  const backups = readdirSync(folder).filter((name) =>
    name.endsWith(".sqlite"),
  );
  assert.ok(backups.length > 0);
  const copies = backups.map((name) =>
    snapshot(join(folder, name), before.layout),
  );
  assert.ok(copies.some((copy) => copy.version === before.version));
  for (const copy of copies) assert.deepEqual(copy.rows, before.rows);
  console.log(
    `Verificadas ${before.layout.length} tablas y ${copies.length} copias de recuperación.`,
  );
}

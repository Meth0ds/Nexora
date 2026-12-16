import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
export async function temporaryDatabase(t) {
  const s = createServer();
  await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
  const port = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  const dir = await mkdtemp(join(tmpdir(), "nexora-test-"));
  const config = {
    port,
    user: "postgres",
    password: randomBytes(32).toString("hex"),
  };
  const pg = new EmbeddedPostgres({
    ...config,
    databaseDir: join(dir, "pg"),
    persistent: false,
    onLog: () => {},
    authMethod: "scram-sha-256",
  });
  const pool = new Pool({ ...config, database: "postgres", host: "127.0.0.1" });
  t.after(async () => {
    await pool.end();
    await pg.stop();
    await rm(dir, { recursive: true, force: true });
  });
  await pg.initialise();
  await pg.start();
  await pool.query(
    await readFile(new URL("../src/schema.sql", import.meta.url), "utf8"),
  );
  await pool.query(
    "INSERT INTO operators(subject,role) VALUES ('admin','owner'),('read','auditor')",
  );
  return pool;
}

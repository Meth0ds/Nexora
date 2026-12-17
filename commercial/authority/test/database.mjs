import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
// pg-pool resolves end() before every idle client has finished its socket close.
// Wait for the client end events before signaling the embedded PostgreSQL process.
export function testPool(options) {
  const pool = new Pool(options);
  const closing = new Set();
  pool.on("connect", (client) => {
    const done = new Promise((resolve) => client.once("end", resolve));
    closing.add(done);
    done.then(() => closing.delete(done));
  });
  pool.shutdown = async () => {
    await pool.end();
    await Promise.all(closing);
  };
  return pool;
}
export function testRolePool(owner, role, replicas) {
  const pool = testPool({
    ...owner.options,
    password: owner.options.password,
    options: "-c role=" + role,
  });
  replicas.push(pool);
  return pool;
}
export async function temporaryDatabase(t, replicas = []) {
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
  const pool = testPool({ ...config, database: "postgres", host: "127.0.0.1" });
  t.after(async () => {
    for (const replica of replicas) await replica.shutdown();
    await pool.shutdown();
    await pg.stop();
    await rm(dir, { recursive: true, force: true });
  });
  await pg.initialise();
  await pg.start();
  await pool.query(
    await readFile(new URL("../src/schema.sql", import.meta.url), "utf8"),
  );
  await pool.query(
    await readFile(new URL("../src/otp.sql", import.meta.url), "utf8"),
  );
  await pool.query(
    await readFile(new URL("../src/operators.sql", import.meta.url), "utf8"),
  );
  await pool.query(
    await readFile(new URL("../src/monitoring.sql", import.meta.url), "utf8"),
  );
  await pool.query(
    "INSERT INTO operators(subject,role) VALUES ('admin','owner'),('read','auditor')",
  );
  return pool;
}

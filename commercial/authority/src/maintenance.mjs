import { transaction, lockLicense } from "./db.mjs";

export async function maintain(pool) {
  // Sweep in small batches without holding locks during network I/O.
  const { rows } =
    await pool.query(`SELECT DISTINCT license_id FROM bindings WHERE
 (state='retiring' AND held_until<=now()) OR
 (state='pending' AND created_at<=now()-interval '24 hours') LIMIT 100`);
  for (const l of rows)
    await transaction(pool, (db) => lockLicense(db, l.license_id));
  await pool.query(
    "UPDATE signing_attempts SET result='interrupted' WHERE result='pending' AND started_at<now()-interval '10 minutes'",
  );
  await pool.query(
    "DELETE FROM signing_attempts WHERE started_at<now()-interval '30 days'",
  );
  await pool.query(
    "DELETE FROM panel_sessions WHERE least(idle_until,expires_at)<=now()",
  );
  await pool.query(
    "DELETE FROM panel_factors WHERE confirmed_at IS NULL AND setup_until<now()-interval '1 day'",
  );
  for (const table of ["challenges", "service_nonces", "approvals"]) {
    await pool.query("DELETE FROM " + table + " WHERE expires_at<now()");
  }
  await pool.query(
    "DELETE FROM invitations WHERE expires_at<now()-interval '7 days'",
  );
  await pool.query(
    "DELETE FROM operations WHERE actor LIKE 'device:%' AND created_at<now()-interval '8 days'",
  );
  await pool.query(
    "DELETE FROM grants WHERE expires_at<now()-interval '9 days'",
  );
}

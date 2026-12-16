import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { once } from "node:events";

// PostgreSQL resolves connection information from the operator's libpq service.
// Never put a database password in command arguments or write a plain dump here.
export async function snapshot(output, env = process.env) {
  const child = spawn(
    "pg_dump",
    [
      "--no-password",
      "--format=custom",
      "--no-owner",
      "--no-privileges",
      "--exclude-table-data=public.recovery_gate",
      "--exclude-table-data=public.panel_sessions",
      "--exclude-table-data=public.approvals",
      "--exclude-table-data=public.challenges",
      "--exclude-table-data=public.service_nonces",
    ],
    { env, stdio: ["ignore", "pipe", "inherit"] },
  );
  try {
    const [[status]] = await Promise.all([
      once(child, "close"),
      pipeline(child.stdout, output),
    ]);
    if (status !== 0) throw Error("PostgreSQL backup failed");
  } catch (error) {
    child.kill();
    throw error;
  }
}

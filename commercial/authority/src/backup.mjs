import { snapshot } from "./snapshot.mjs";
if (process.stdout.isTTY || !process.env.PGSERVICE)
  throw Error("Set PGSERVICE and pipe to encrypted storage");
await snapshot(process.stdout);

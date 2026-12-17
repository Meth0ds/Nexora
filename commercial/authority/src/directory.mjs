import { compactVerify } from "jose";
import { z } from "zod";
import { requireThat } from "./db.mjs";
const keys = z.record(
  z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  z.string().regex(/^B[A-Za-z0-9_-]{86}$/),
);
export function point(key) {
  const { x, y } = key.export({ format: "jwk" });
  return Buffer.concat([
    Buffer.of(4),
    Buffer.from(x, "base64url"),
    Buffer.from(y, "base64url"),
  ]).toString("base64url");
}
export async function verifyDirectory({
  root,
  rootId,
  environment,
  issuer,
  kid,
  token,
  allowExpired = false,
}) {
  const { payload, protectedHeader } = await compactVerify(token, root, {
    algorithms: ["ES256"],
  });
  const list = z
    .strictObject({
      aud: z.string(),
      nbf: z.int(),
      exp: z.int(),
      revision: z.int().positive(),
      keys,
    })
    .parse(JSON.parse(Buffer.from(payload).toString("utf8")));
  const now = Math.floor(Date.now() / 1000);
  requireThat(
    protectedHeader.typ === "nexora-keys+jwt" &&
      list.aud === "nexora.cashbook." + environment &&
      list.nbf <= now && list.exp > list.nbf &&
      (allowExpired || list.exp > now),
    "invalid_directory",
  );
  requireThat(
    protectedHeader.kid === rootId && list.keys[kid] === point(issuer),
  );
  requireThat(
    Object.keys(list.keys).length <= 8 &&
      !Object.keys(list.keys).includes(rootId) &&
      !Object.values(list.keys).includes(point(root)),
  );
  return list;
}

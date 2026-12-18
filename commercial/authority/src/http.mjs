import { createServer } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";
import { Rejection, requireThat } from "./db.mjs";
import { listOperators, changeOperator } from "./operators.mjs";
import { monitoring } from "./monitoring.mjs";
import { dashboard, accessHistory, operationHistory } from "./dashboard.mjs";
import { budget } from "./limits.mjs";
import { requirePanelSession } from "./otp.mjs";

async function read(req) {
  requireThat(
    req.headers["content-type"] === "application/json" && req.method === "POST",
  );
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    requireThat(size <= 65536);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
function listen(route, admit) {
  return createServer(
    { requestTimeout: 15000, headersTimeout: 10000 },
    async (req, res) => {
      res.setHeader("content-type", "application/json");
      res.setHeader("cache-control", "no-store");
      try {
        admit?.(req);
        const raw = await read(req);
        const result = await route(req, raw);
        res.end(JSON.stringify(result));
      } catch (err) {
        if (err instanceof Rejection && err.message === "rate_limited") {
          res.setHeader("retry-after", "30");
          res.statusCode = 429;
          res.end(JSON.stringify({ error: "rate_limited" }));
          return;
        }
        const known = err instanceof Rejection || err instanceof SyntaxError;
        res.statusCode = !known ? 503 : err.message === "forbidden" ? 403 : 400;
        res.end(
          JSON.stringify({
            error:
              err instanceof Rejection
                ? err.message
                : known
                  ? "invalid"
                  : "unavailable",
          }),
        );
      }
    },
  );
}
export function deviceServer(api, { cloudflareTunnel = false, maxInFlight = 12 } = {}) {
  requireThat(Number.isSafeInteger(maxInFlight) && maxInFlight > 0);
  const admit = cloudflareTunnel
    ? budget({ burst: 60, perMinute: 120, maxSubjects: 20000 })
    : undefined;
  let inFlight = 0;
  return listen(
    async (req, raw) => {
      requireThat(inFlight < maxInFlight, "rate_limited");
      inFlight++;
      try {
        const body = JSON.parse(raw);
        return await (req.url === "/v1/challenge" ? api.challenge(body) : api.prove(body));
      } finally {
        inFlight--;
      }
    },
    (req) => {
      requireThat(["/v1/challenge", "/v1/prove"].includes(req.url));
      if (admit) {
        const address = req.headers["cf-connecting-ip"];
        requireThat(typeof address === "string" && isIP(address), "forbidden");
        admit(address);
      }
    },
  );
}
export function adminServer({ pool, admin, serviceKey, approvals, otp, signingDirectory, localBackupDirectory }) {
  requireThat(
    typeof otp?.session === "function" &&
      serviceKey?.length >= 32 &&
      typeof approvals?.confirm === "function",
  );
  return listen(async (req, raw) => {
    requireThat(
      [
        "/v1/state",
        "/v1/setup",
        "/v1/verify",
        "/v1/logout",
        "/v1/dashboard",
        "/v1/receipts",
        "/v1/access",
        "/v1/keys",
        "/v1/operators",
        "/v1/monitoring",
        "/v1/change",
        "/v1/prepare",
      ].includes(req.url),
    );
    const expected = createHmac("sha256", serviceKey)
      .update(req.url + "\n" + raw)
      .digest();
    const sig = Buffer.from(req.headers["x-panel-signature"] ?? "", "hex");
    requireThat(
      sig.length === expected.length && timingSafeEqual(sig, expected),
      "forbidden",
    );
    const envelope = z
      .strictObject({
        session: z.string().max(64).optional(),
        subject: z.string().min(1).max(256),
        at: z.int(),
        nonce: z.uuid(),
        body: z.record(z.string(), z.unknown()),
      })
      .safeParse(JSON.parse(raw));
    requireThat(envelope.success, "forbidden");
    const { subject, at, nonce, body, session } = envelope.data;
    requireThat(Math.abs(Date.now() - at) < 60000, "forbidden");
    const accepted = await pool.query(
      "INSERT INTO service_nonces VALUES($1,now()+interval '2 minutes') ON CONFLICT DO NOTHING",
      [nonce],
    );
    requireThat(accepted.rowCount === 1, "forbidden");
    if (req.url === "/v1/state") return otp.state(subject, session);
    if (req.url === "/v1/setup") return otp.start(subject);
    if (req.url === "/v1/verify") return otp.verify(subject, body.code);
    if (req.url === "/v1/logout") return otp.logout(subject, session);
    const background = req.url === "/v1/dashboard" && body.background === true;
    requireThat(await otp.session(subject, session, !background), "otp_required");
    if (req.url === "/v1/access") return accessHistory(pool, subject, body);
    if (req.url === "/v1/receipts") return operationHistory(pool, subject, body);
    if (req.url === "/v1/dashboard") return dashboard(pool, subject, body);
    if (req.url === "/v1/operators") return listOperators(pool, subject, body);
    if (req.url === "/v1/monitoring")
      return monitoring(pool, subject, body, signingDirectory, localBackupDirectory);
    if (req.url === "/v1/keys") return approvals.keys(subject);
    if (req.url === "/v1/prepare")
      return approvals.prepare(subject, body, session);
    const verified = await approvals.confirm(
      subject,
      body.command,
      body.proof,
      session,
    );
    requireThat(verified, "forbidden");
    if (body.command.kind === "backup") return verified;
    if (["enroll", "enrollBackup", "removeKey"].includes(body.command.kind))
      return { updated: true };
    const authorize = (db) => requirePanelSession(db, subject, session);
    if (body.command.kind === "operator")
      return changeOperator(pool, subject, body.command, authorize);
    return admin(subject, body.command, authorize);
  });
}

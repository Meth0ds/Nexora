import { env } from "cloudflare:workers";
import { getChatGPTUser } from "../../chatgpt-auth";

export async function POST(request: Request) {
  const fail = (status: number) =>
    Response.json({ error: "unavailable" }, { status });
  const user = await getChatGPTUser();
  if (
    !user ||
    request.headers.get("origin") !== new URL(request.url).origin ||
    request.headers.get("content-type") !== "application/json"
  )
    return fail(403);
  const config = env as unknown as {
    AUTHORITY_URL?: string;
    PANEL_KEY?: string;
  };
  if (
    !config.AUTHORITY_URL?.startsWith("https://") ||
    !config.PANEL_KEY ||
    config.PANEL_KEY.length < 32
  )
    return fail(503);
  const input = (await request.json()) as { action: string; body: unknown };
  if (!["dashboard", "change", "prepare"].includes(input.action))
    return fail(400);
  const path = "/v1/" + input.action;
  const data = JSON.stringify({
    subject: user.userId,
    at: Date.now(),
    nonce: crypto.randomUUID(),
    body: input.body,
  });
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(config.PANEL_KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    enc.encode(path + "\n" + data),
  );
  const signature = Array.from(new Uint8Array(mac), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  const result = await fetch(new URL(path, config.AUTHORITY_URL), {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      "x-panel-signature": signature,
    },
    body: data,
    signal: AbortSignal.timeout(15000),
  });
  return Response.json(await result.json(), {
    status: result.status,
    headers: { "cache-control": "private, no-store" },
  });
}

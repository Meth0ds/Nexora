const cookie = "__Host-nexora-panel";
const maxBodyBytes = 64000;

async function readInput(request: Request) {
  const declared = request.headers.get("content-length");
  if (
    !request.body ||
    (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBodyBytes))
  ) return null;

  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let body = "";
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBodyBytes) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
    const input = JSON.parse(body + decoder.decode());
    if (!input || typeof input.action !== "string" ||
        !input.body || typeof input.body !== "object" || Array.isArray(input.body)) return null;
    return input as { action: string; body: Record<string, unknown> };
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function forward(
  request: Request,
  subject: string,
  config: { PANEL_KEY: string; AUTHORITY_URL: string },
  send: typeof fetch = fetch,
) {
  const fail = (status: number) =>
    Response.json(
      { error: "unavailable" },
      { status, headers: { "cache-control": "private, no-store" } },
    );
  const session = request.headers
    .get("cookie")
    ?.split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith(cookie + "="))
    ?.slice(cookie.length + 1);
  const input = await readInput(request);
  if (
    !input || ![
      "dashboard",
      "receipts",
      "access",
      "keys",
      "operators",
      "monitoring",
      "change",
      "prepare",
      "state",
      "setup",
      "verify",
      "logout",
    ].includes(input.action)
  )
    return fail(400);
  const path = "/v1/" + input.action;
  const data = JSON.stringify({
    subject,
    session,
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
  const result = await send(new URL(path, config.AUTHORITY_URL), {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      "x-panel-signature": signature,
    },
    body: data,
    signal: AbortSignal.timeout(15000),
  });
  const headers = new Headers({
    "cache-control": "private, no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  });
  const delay = result.headers.get("retry-after");
  if (result.status === 429 && delay && /^\d{1,5}$/.test(delay))
    headers.set("retry-after", delay);
  const payload = (await result.json()) as { error?: string; token?: string };
  if (input.action === "verify" && result.ok) {
    if (
      typeof payload.token !== "string" ||
      !/^[-_A-Za-z0-9]{43}$/.test(payload.token)
    )
      return fail(503);
    headers.set(
      "set-cookie",
      cookie +
        "=" +
        payload.token +
        "; Path=/; Max-Age=1800; Secure; HttpOnly; SameSite=Strict",
    );
    return Response.json({ authenticated: true }, { headers });
  }
  if (input.action === "logout" || payload.error === "otp_required") {
    headers.set(
      "set-cookie",
      cookie + "=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict",
    );
  }
  return Response.json(payload, { status: result.status, headers });
}

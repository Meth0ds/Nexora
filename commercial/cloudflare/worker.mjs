import { createRemoteJWKSet, jwtVerify } from "jose";
import { forward } from "../panel/app/api/control/forward.ts";

const origin = "https://licencias.uvh.es";
const authority = "https://control-licencias.uvh.es";
let cached;
function keys(issuer) {
  if (cached?.issuer !== issuer)
    cached = {
      issuer,
      jwks: createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer)),
    };
  return cached.jwks;
}

const fail = (status) =>
  Response.json(
    { error: status === 403 ? "forbidden" : "unavailable" },
    { status },
  );
function secure(response) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), publickey-credentials-get=(self), publickey-credentials-create=(self)",
  );
  return new Response(response.body, { status: response.status, headers });
}

async function route(request, env, getKeys, send) {
  const url = new URL(request.url);
  if (url.origin !== origin) return fail(403);
  if (!/^[a-z0-9-]+$/.test(env.ACCESS_TEAM ?? "") || !env.ACCESS_AUD)
    return fail(503);
  const issuer = "https://" + env.ACCESS_TEAM + ".cloudflareaccess.com";
  const assertion = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!assertion) return fail(403);
  let user;
  try {
    const { payload } = await jwtVerify(assertion, getKeys(issuer), {
      issuer,
      audience: env.ACCESS_AUD,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "iat", "sub", "email"],
    });
    if (
      payload.type !== "app" ||
      payload.common_name ||
      typeof payload.email !== "string" ||
      !payload.email ||
      typeof payload.sub !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(payload.sub)
    )
      return fail(403);
    user = {
      subject: "cf:" + env.ACCESS_TEAM + ":" + payload.sub,
      email: payload.email,
    };
  } catch {
    return fail(403);
  }
  if (request.method === "GET" && url.pathname === "/identity")
    return Response.json(user);
  if (
    request.method === "GET" &&
    ["/", "/panel.js", "/panel.css"].includes(url.pathname)
  ) {
    return env.ASSETS.fetch(new Request(url.toString()));
  }
  if (url.pathname !== "/api/control" || request.method !== "POST")
    return fail(404);
  if (
    request.headers.get("Origin") !== origin ||
    request.headers.get("Content-Type") !== "application/json"
  )
    return fail(403);
  if (
    !env.PANEL_KEY ||
    env.PANEL_KEY.length < 32 ||
    !env.CONTROL_CLIENT_ID ||
    !env.CONTROL_CLIENT_SECRET
  )
    return fail(503);
  const declared = request.headers.get("Content-Length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 64000))
    return fail(400);
  if (!request.body) return fail(400);
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 64000) {
      await reader.cancel();
      return fail(400);
    }
    chunks.push(value);
  }
  if (length === 0) return fail(400);
  const bounded = new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: await new Blob(chunks).arrayBuffer(),
  });
  return forward(
    bounded,
    user.subject,
    { PANEL_KEY: env.PANEL_KEY, AUTHORITY_URL: authority },
    async (target, init) => {
      if (target.origin !== authority) throw Error("Invalid destination");
      const headers = new Headers(init.headers);
      headers.set("CF-Access-Client-Id", env.CONTROL_CLIENT_ID);
      headers.set("CF-Access-Client-Secret", env.CONTROL_CLIENT_SECRET);
      const response = await send(target, { ...init, headers, redirect: "manual" });
      if (
        (response.status >= 300 && response.status < 400) ||
        !response.headers.get("content-type")?.startsWith("application/json")
      ) {
        console.error("Unexpected authority response", response.status);
        return fail(503);
      }
      return response;
    },
  );
}

export function createWorker(getKeys = keys, send = fetch) {
  return {
    async fetch(request, env) {
      try {
        return secure(await route(request, env, getKeys, send));
      } catch (error) {
        console.error("Panel request failed", error?.name);
        return secure(fail(503));
      }
    },
  };
}
export default createWorker();

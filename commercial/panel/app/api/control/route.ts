import { forward } from "./forward";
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
  return forward(request, user.userId, {
    PANEL_KEY: config.PANEL_KEY,
    AUTHORITY_URL: config.AUTHORITY_URL,
  });
}

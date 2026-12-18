export class PanelError extends Error {
  readonly code: string;
  readonly uncertain: boolean;
  constructor(code: string, message: string, uncertain = false) {
    super(message);
    this.code = code;
    this.uncertain = uncertain;
  }
}

const readable = new Set([
  "dashboard",
  "access",
  "monitoring",
  "operators",
  "keys",
  "receipts",
  "state",
]);
let retryAfter = 0;
export async function control<T>(
  action: string,
  body: unknown,
  messages: Record<string, string>,
  signal?: AbortSignal,
): Promise<T> {
  const write = action === "change";
  const failed = () =>
    new PanelError(
      "unavailable",
      write
        ? "Falta confirmar el resultado. Consulta la operación antes de repetirla."
        : "Sin respuesta del servicio. Comprueba la conexión y vuelve a intentarlo.",
      write,
    );
  for (let attempt = 0; ; attempt++) {
    if (action !== "logout" && Date.now() < retryAfter)
      throw new PanelError(
        "rate_limited",
        "Espera hasta las " +
          new Date(retryAfter).toLocaleTimeString("es-ES") +
          " para volver a consultar.",
      );
    const abort = new AbortController();
    const cancel = () => abort.abort();
    signal?.throwIfAborted();
    signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, 18000);
    try {
      const response = await fetch("/api/control", {
        method: "POST",
        cache: "no-store",
        redirect: "error",
        signal: abort.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, body }),
      });
      if (response.status === 429) {
        const seconds = Number(response.headers.get("retry-after")) || 30;
        retryAfter = Date.now() + Math.min(86400, Math.max(1, seconds)) * 1000;
        throw new PanelError(
          "rate_limited",
          "Demasiadas consultas. Vuelve a intentarlo a las " +
            new Date(retryAfter).toLocaleTimeString("es-ES") +
            ".",
        );
      }
      if (response.status >= 500) throw failed();
      if (!response.headers.get("content-type")?.includes("application/json")) {
        if (!write)
          throw new PanelError(
            "access",
            "Comprueba tu acceso a Cloudflare y vuelve a entrar.",
          );
        throw failed();
      }
      const result = (await response.json()) as Record<string, unknown>;
      if (!result || typeof result !== "object") throw failed();
      if (result.error === "otp_required")
        window.dispatchEvent(new Event("nexora-lock"));
      if (!response.ok || result.error) {
        const code =
          typeof result.error === "string" ? result.error : "invalid";
        throw new PanelError(
          code,
          Object.hasOwn(messages, code)
            ? messages[code]
            : "No se pudo completar la solicitud. Actualiza los datos y vuelve a intentarlo.",
        );
      }
      if (
        action === "dashboard" &&
        (!Array.isArray(result.licenses) ||
          !result.role ||
          !result.stats ||
          !result.health)
      )
        throw failed();
      if (action === "receipts" && !Array.isArray(result.items)) throw failed();
      if (
        action === "change" &&
        (body as { command: { op?: string } }).command.op &&
        !Number.isInteger(result.revision)
      )
        throw failed();
      return result as T;
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof PanelError && error.code !== "unavailable")
        throw error;
      if (attempt || !readable.has(action)) throw failed();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
    await new Promise((resolve) =>
      setTimeout(resolve, 300 + Math.random() * 350),
    );
  }
}

"use client";
import { useCallback, useEffect, useRef, useState, FormEvent } from "react";
import { KeyRound, ShieldCheck, ArrowRight } from "lucide-react";
import Console from "./console";

type AccessState = {
  authenticated: boolean;
  enrolled?: boolean;
  canEnroll?: boolean;
  image?: string;
  error?: string;
};
const messages: Record<string, string> = {
  otp_invalid:
    "Código incorrecto, caducado o ya utilizado. Espera al siguiente e inténtalo de nuevo.",
  otp_locked:
    "Acceso bloqueado temporalmente. Vuelve a intentarlo en 15 minutos.",
  enrollment_closed:
    "El alta no está habilitada o ha caducado. Solicita otra ventana de configuración.",
  setup_pending:
    "Ya hay un código QR pendiente. Usa el que escaneaste o espera cinco minutos antes de solicitar otro.",
  forbidden: "Esta cuenta no está autorizada para acceder al panel.",
};
async function request(action: string, body: Record<string, string> = {}) {
  const response = await fetch("/api/control", {
    method: "POST",
    headers: { "content-type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ action, body }),
  });
  const result = (await response.json()) as AccessState;
  if (!response.ok)
    throw Error(
      messages[result.error ?? ""] ??
        "No se ha podido verificar el acceso. Vuelve a intentarlo.",
    );
  return result;
}
export default function Access({
  name,
  subject,
}: {
  name: string;
  subject?: string;
}) {
  const [state, setState] = useState<AccessState>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [image, setImage] = useState("");
  const epoch = useRef(0);
  const run = useCallback(
    async (action: string, body: Record<string, string> = {}) => {
      const ticket = ++epoch.current;
      setBusy(true);
      setError("");
      try {
        const result = await request(action, body);
        if (ticket !== epoch.current) return;
        if (action === "setup") setImage(result.image ?? "");
        else {
          setState(
            action === "logout"
              ? { authenticated: false, enrolled: true }
              : result,
          );
          if (action !== "state" || result.authenticated) setImage("");
        }
      } catch (e) {
        if (ticket === epoch.current) setError((e as Error).message);
      } finally {
        if (ticket === epoch.current) setBusy(false);
      }
    },
    [],
  );
  const lock = useCallback(() => {
    setState({ authenticated: false, enrolled: true });
    setImage("");
    void run("logout");
  }, [run]);
  useEffect(() => {
    void run("state");
    return () => {
      epoch.current++;
    };
  }, [run]);
  useEffect(() => {
    const show = () => {
      if (!document.hidden) void run("state");
    };
    if (!state?.authenticated) {
      document.addEventListener("visibilitychange", show);
      return () => document.removeEventListener("visibilitychange", show);
    }
    const timer = setInterval(async () => {
      try {
        const check = await request("state");
        if (!check.authenticated) setState(check);
      } catch {
        setState({ authenticated: false, enrolled: true });
      }
    }, 30000);
    const hide = () => {
      if (document.hidden) setState(undefined);
      else void run("state");
    };
    const leave = () => setState(undefined);
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) void run("state");
    };
    window.addEventListener("nexora-lock", lock);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", hide);
    return () => {
      clearInterval(timer);
      window.removeEventListener("nexora-lock", lock);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [state?.authenticated, lock, run]);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const code = String(new FormData(form).get("otp"));
    form.reset();
    void run("verify", { code });
  }
  if (state?.authenticated) return <Console name={name} onLock={lock} />;
  const first = state && !state.enrolled && state.canEnroll;
  return (
    <>
      <header className="masthead">
        <div className="brand">
          <span className="brand-mark"><KeyRound size={20} aria-hidden="true" /></span>
          Nexora <span>Licencias</span>
        </div>
      </header>
      <main className="gate">
        <section className="sheet" aria-label="Acceso al panel">
          <div className="access-mark"><ShieldCheck size={29} aria-hidden="true" /></div>
          <h1>
            {first ? "Configura tu autenticador" : "Verifica tu identidad"}
          </h1>
          <p className="account-address">{name}</p>
          {subject && !busy && !state?.enrolled && (
            <details>
              <summary>Mi referencia de operador</summary>
              <p>
                Comunica esta referencia al propietario por el canal acordado.
                No compartas tu código de verificación.
              </p>
              <code>{subject}</code>
            </details>
          )}
          {!state && (
            <div className="gate-retry">
              {busy ? (
                "Comprobando acceso…"
              ) : (
                <button onClick={() => run("state")}>Reintentar</button>
              )}
            </div>
          )}
          {first && (
            <>
              <p>
                Escanea el QR con tu aplicación de autenticación. Guárdalo solo
                en tu autenticador. La vinculación caduca en cinco minutos.
              </p>
              {image ? (
                <img
                  width="260"
                  height="260"
                  src={image}
                  alt="QR para vincular el autenticador"
                />
              ) : (
                <button disabled={busy} onClick={() => run("setup")}>
                  Mostrar código QR
                </button>
              )}
            </>
          )}
          {first || state?.enrolled ? (
            <form onSubmit={submit}>
              <label>
                Código de seis cifras
                <input
                  name="otp"
                  type="text"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  required
                  pattern="[0-9]{6}"
                  maxLength={6}
                  placeholder="000000"
                />
              </label>
              <button className="primary" disabled={busy}>
                {busy ? "Verificando…" : "Verificar acceso"}
                <ArrowRight size={17} />
              </button>
              <small>
                La sesión se bloquea tras 10 minutos sin consultar el servicio y
                dura como máximo 30 minutos.
              </small>
            </form>
          ) : (
            state && (
              <p>
                Tu cuenta necesita autorización para vincular un autenticador.
                Contacta con el responsable del panel.
              </p>
            )
          )}
          {error && <p className="inline-alert" role="alert">{error}</p>}
        </section>
      </main>
    </>
  );
}

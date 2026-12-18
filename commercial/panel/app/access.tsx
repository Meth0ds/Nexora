"use client";
import { Card } from "./material";
import { Button, Field } from "./material";
import { control } from "./transport";
import { Action, Appearance, Progress } from "./material";
import { useCallback, useEffect, useRef, useState, FormEvent } from "react";
import { KeyRound, ShieldCheck, ArrowRight } from "./symbols";
import { lazy, Suspense } from "react";
const Console = lazy(() => import("./console"));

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
  return control<AccessState>(action, body, messages);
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
  const [reference, setReference] = useState(false);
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
  useEffect(() => {
    if (!image) return;
    const timer = setTimeout(() => {
      setImage("");
      void run("state");
    }, 300000);
    return () => clearTimeout(timer);
  }, [image, run]);
  const lock = useCallback(() => {
    setState({ authenticated: false, enrolled: true });
    setImage("");
    window.history.replaceState(null, "", location.pathname);
    void run("logout");
  }, [run]);
  useEffect(() => {
    const timer = setTimeout(() => void run("state"), 0);
    return () => clearTimeout(timer);
  }, [run]);
  useEffect(() => {
    const show = () => {
      if (!document.hidden) void run("state");
      else {
        epoch.current++;
        setImage("");
        setState(undefined);
      }
    };
    if (!state?.authenticated) {
      document.addEventListener("visibilitychange", show);
      return () => document.removeEventListener("visibilitychange", show);
    }
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const check = await request("state");
        if (!cancelled && !check.authenticated) setState(check);
      } catch (e) {
        if (cancelled) return;
        setState(undefined);
        setError((e as Error).message);
      }
    }, 30000);
    const hide = () => {
      if (document.hidden) {
        epoch.current++;
        setState(undefined);
        setImage("");
      } else void run("state");
    };
    const leave = () => {
      epoch.current++;
      setState(undefined);
      setImage("");
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) void run("state");
    };
    window.addEventListener("nexora-lock", lock);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", hide);
    return () => {
      cancelled = true;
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
  if (state?.authenticated)
    return (
      <Suspense fallback={<Progress />}>
        <Console name={name} onLock={lock} />
      </Suspense>
    );
  const first = state && !state.enrolled && state.canEnroll;
  return (
    <>
      <header className="masthead">
        <div className="brand">
          <span className="brand-mark">
            <KeyRound size={20} aria-hidden="true" />
          </span>
          Nexora <span>Licencias</span>
        </div>
        <Appearance />
      </header>
      <main className="gate">
        <Card className="sheet" aria-label="Acceso al panel">
          <div className="access-mark">
            <ShieldCheck size={29} aria-hidden="true" />
          </div>
          <h1>
            {first ? "Configura tu autenticador" : "Verifica tu identidad"}
          </h1>
          <p className="account-address">{name}</p>
          {subject && !busy && !state?.enrolled && (
            <div className="reference">
              <Button
                aria-expanded={reference}
                onClick={() => setReference(!reference)}
              >
                Mi referencia de operador
              </Button>
              {reference && (
                <>
                  <p>
                    Comunica esta referencia al propietario por el canal
                    acordado. No compartas tu código de verificación.
                  </p>
                  <code>{subject}</code>
                  <Button
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(subject);
                        setError("");
                      } catch {
                        setError(
                          "Selecciona la referencia y cópiala manualmente.",
                        );
                      }
                    }}
                  >
                    Copiar referencia
                  </Button>
                </>
              )}
            </div>
          )}
          {!state && (
            <div className="gate-retry">
              {busy ? (
                <Progress />
              ) : (
                <Button onClick={() => run("state")}>Reintentar</Button>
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
                // QR generado por la autoridad, solo en memoria del navegador.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  width="260"
                  height="260"
                  src={image}
                  alt="QR para vincular el autenticador"
                />
              ) : (
                <Button disabled={busy} onClick={() => run("setup")}>
                  Mostrar código QR
                </Button>
              )}
            </>
          )}
          {first || state?.enrolled ? (
            <form onSubmit={submit}>
              <label>
                Código de seis cifras
                <Field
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
              <Action submit disabled={busy}>
                {busy ? "Verificando…" : "Verificar acceso"}
                <ArrowRight size={17} />
              </Action>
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
          {error && (
            <p className="inline-alert" role="alert">
              {error}
            </p>
          )}
        </Card>
      </main>
    </>
  );
}

"use client";
import { useRef, useState } from "react";
import { X } from "lucide-react";
import { approve, date, rpc, signCommand, type Responses } from "./client";

export function Keys() {
  const modal = useRef<HTMLDialogElement>(null);
  const [keys, setKeys] = useState<Responses["keys"]>();
  const [pending, setPending] = useState<Responses["prepare"]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [target, setTarget] = useState<string>();
  async function run(kind: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (kind === "backup") {
        const { registration } = await approve({ kind });
        if (!registration) throw Error("No se pudo autorizar el registro.");
        setPending(registration);
        return;
      }
      if (kind === "enrollBackup" && pending) {
        setPending(undefined);
        await signCommand({ kind }, pending);
      } else if (kind === "removeKey") {
        await approve({ kind, ref: target });
        setTarget(undefined);
      } else if (kind === "enroll") await approve({ kind });
      setKeys(undefined);
      setKeys(await rpc("keys", {}));
      if (kind !== "list")
        setMessage(
          kind === "removeKey" ? "Llave retirada" : "Llave registrada",
        );
    } catch (e) {
      setError(
        e instanceof DOMException
          ? "No se completó la verificación. Comprueba la llave e inténtalo de nuevo."
          : (e as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        onClick={() => {
          modal.current?.showModal();
          void run("list");
        }}
      >
        Mis llaves
      </button>
      <dialog
        aria-labelledby="keys-title"
        ref={modal}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        onClose={() => {
          setMessage("");
          setError("");
          setKeys(undefined);
          setTarget(undefined);
          setPending(undefined);
        }}
      >
        <div className="line">
          <h2 id="keys-title">Mis llaves</h2>
          <button
            disabled={busy}
            aria-label="Cerrar llaves"
            onClick={() => modal.current?.close()}
          >
            <X size={16} />
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        {busy ? (
          <p role="status">Verificando…</p>
        ) : pending ? (
          <>
            <p>
              Usa un segundo autenticador independiente. Guarda la reserva en un
              lugar seguro. La autorización vence en dos minutos.
            </p>
            <button className="primary" onClick={() => run("enrollBackup")}>
              Registrar otra llave
            </button>
          </>
        ) : target ? (
          <>
            <p>
              Vas a retirar la llave {target.slice(0, 12)}. Confirma con otra
              llave de tu cuenta.
            </p>
            <div className="actions">
              <button onClick={() => setTarget(undefined)}>Cancelar</button>
              <button className="danger" onClick={() => run("removeKey")}>
                Confirmar retirada
              </button>
            </div>
          </>
        ) : keys ? (
          keys.length === 0 ? (
            <>
              <p>
                El responsable debe habilitar el alta inicial antes del
                registro.
              </p>
              <button className="primary" onClick={() => run("enroll")}>
                Registrar llave
              </button>
            </>
          ) : (
            <>
              {keys.length === 1 && (
                <p>
                  Solo tienes una llave. Añade una de reserva para conservar el
                  acceso si la pierdes.
                </p>
              )}
              {keys.map((k) => (
                <article key={k.ref} className="line">
                  <div>
                    <b>{k.ref.slice(0, 12)}</b>
                    <small>{date(k.created_at)}</small>
                  </div>
                  {keys.length > 1 && (
                    <button
                      onClick={() => {
                        setTarget(k.ref);
                        setMessage("");
                      }}
                    >
                      Retirar llave
                    </button>
                  )}
                </article>
              ))}
              {keys.length < 5 && (
                <button onClick={() => run("backup")}>
                  Autorizar llave adicional
                </button>
              )}
            </>
          )
        ) : (
          <button onClick={() => run("list")}>Reintentar</button>
        )}
      </dialog>
    </>
  );
}

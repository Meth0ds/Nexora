"use client";
import { History } from "./symbols";
import { Button, Field, Dialog, type DialogHandle } from "./material";
import { useEffect, useRef, useState } from "react";
import { X } from "./symbols";
import { roleNames } from "./operators";
import { date, rpc, type Responses } from "./client";
const accessLabels: Record<string, string> = {
  recovery_hold: "Acceso en revisión tras restauración",
  operator_create: "Operador creado",
  operator_role: "Cambio de rol",
  operator_enable: "Acceso reactivado",
  operator_disable: "Acceso deshabilitado",
  operator_openOtp: "Alta OTP autorizada",
  operator_openKey: "Alta de llave autorizada",
  setup_started: "Configuración de OTP iniciada",
  enrolled: "OTP registrado",
  login: "Inicio de sesión",
  key_enrolled: "Llave principal registrada",
  backup_enrolled: "Llave adicional registrada",
  key_removed: "Llave retirada",
  logout: "Cierre de sesión",
  rejected: "Código rechazado",
  locked: "Bloqueo temporal",
};
export function AccessLog() {
  const modal = useRef<DialogHandle>(null);
  const [open, setOpen] = useState(false);
  const [alerts, setAlerts] = useState(false);
  const [pages, setPages] = useState<string[]>([]);
  const [data, setData] = useState<Responses["access"]>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    let active = true;
    rpc("access", { alerts, before: pages.at(-1) })
      .then((value) => {
        if (active) {
          setData(value);
          setError("");
        }
      })
      .catch((e) => {
        if (active) {
          setError(e.message);
          setData(undefined);
        }
      });
    return () => {
      active = false;
    };
  }, [open, alerts, pages]);
  return (
    <>
      <Button
        onClick={() => {
          setOpen(true);
          modal.current?.show();
        }}
      >
        <History size={18} /> Accesos
      </Button>
      <Dialog
        ref={modal}
        aria-labelledby="access-heading"
        onClose={() => {
          setOpen(false);
          setAlerts(false);
          setPages([]);
          setData(undefined);
        }}
      >
        <div className="line">
          <h2 id="access-heading">Registro de accesos</h2>
          <Button
            aria-label="Cerrar registro"
            onClick={() => modal.current?.close()}
          >
            <X size={16} />
          </Button>
        </div>
        <label>
          <Field
            type="checkbox"
            checked={alerts}
            onChange={(e) => {
              setAlerts(e.target.checked);
              setPages([]);
            }}
          />{" "}
          Solo incidencias
        </label>
        {error ? (
          <p role="alert">{error}</p>
        ) : data ? (
          <>
            <small>
              {data.all ? "Todos los operadores" : "Mi cuenta"} · Página{" "}
              {pages.length + 1}
            </small>
            <div
              style={{
                maxHeight: "48vh",
                overflowY: "auto",
                overflowWrap: "anywhere",
              }}
              key={pages.length}
            >
              {data.events.map((e) => (
                <article key={e.id}>
                  <b>{accessLabels[e.action] ?? e.action}</b>
                  <small>
                    {date(e.occurred_at)} · {e.subject}
                  </small>
                  {e.operator_change && (
                    <div>
                      <small>Cuenta · {e.operator_change.target}</small>
                      {e.action === "operator_role" &&
                        e.operator_change.before && (
                          <small>
                            {roleNames[e.operator_change.before.role]} →{" "}
                            {roleNames[e.operator_change.after.role]}
                          </small>
                        )}
                      {e.operator_change.reason}
                    </div>
                  )}
                </article>
              ))}
              {!data.events.length && <p>Sin registros para este filtro.</p>}
            </div>
            <div className="actions">
              <Button
                disabled={!pages.length}
                onClick={() => setPages(pages.slice(0, -1))}
              >
                Anterior
              </Button>
              <Button
                disabled={!data.more}
                onClick={() =>
                  setPages([...pages, data.events[data.events.length - 1].id])
                }
              >
                Siguiente
              </Button>
            </div>
          </>
        ) : (
          <p role="status">Consultando accesos…</p>
        )}
      </Dialog>
    </>
  );
}

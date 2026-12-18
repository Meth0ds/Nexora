"use client";
import { PanelError } from "./transport";
import { Users } from "./symbols";
import {
  Button,
  Select,
  Option,
  Field,
  Dialog,
  type DialogHandle,
} from "./material";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { X } from "./symbols";
import { rpc, approve, date, type Operator, type Responses } from "./client";

export const roleNames = {
  owner: "Propietario",
  manager: "Gestor",
  support: "Soporte",
  auditor: "Auditor",
};
const actions = {
  create: "Añadir operador",
  role: "Cambiar rol",
  enable: "Reactivar acceso",
  disable: "Deshabilitar acceso",
  openOtp: "Autorizar alta OTP",
  openKey: "Autorizar primera llave",
};
type Action = keyof typeof actions;
type Edit = { action: Action; account?: Operator; op: string };
const effects = {
  create:
    "El alta no da acceso por sí sola. Después de verificar la identidad, autoriza la vinculación del autenticador.",
  role: "Se cerrará la sesión del operador y se cancelarán sus autorizaciones pendientes.",
  enable:
    "El operador deberá iniciar sesión de nuevo. Se conservan sus factores registrados.",
  disable:
    "Se cerrará la sesión y se cancelarán las autorizaciones pendientes. Las licencias emitidas no cambian.",
  openOtp:
    "Tras comprobar la identidad por un segundo canal, permite vincular el autenticador durante diez minutos.",
  openKey:
    "Tras comprobar la identidad, permite registrar la primera llave durante cinco minutos. El gestor debe entrar antes con OTP.",
};
export function Operators() {
  const modal = useRef<DialogHandle>(null);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Responses["operators"]>();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [edit, setEdit] = useState<Edit>();
  const [uncertain, setUncertain] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [role, setRole] = useState<Operator["role"]>("support");

  useEffect(() => {
    if (!open || edit) return;
    let active = true;
    const timer = setTimeout(
      () =>
        rpc("operators", { q, page })
          .then((v) => {
            if (active) setData(v);
          })
          .catch((e) => {
            if (active) setError(e.message);
          }),
      150,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, q, page, refresh, edit]);
  useEffect(() => {
    if (edit)
      modal.current
        ?.querySelector<HTMLElement>(
          "form md-outlined-text-field,form md-outlined-select",
        )
        ?.focus();
  }, [edit]);
  function start(action: Action, account?: Operator) {
    setMessage("");
    setError("");
    setRole(account?.role ?? "support");
    setEdit({ action, account, op: crypto.randomUUID() });
  }
  function reload() {
    setEdit(undefined);
    setError("");
    setData(undefined);
    setRefresh((r) => r + 1);
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!edit || busy || uncertain) return;
    const { action, op, account } = edit;
    const fields = new FormData(e.currentTarget);
    const target = account?.subject ?? String(fields.get("target")).trim();
    const command = {
      kind: "operator",
      action,
      op,
      target,
      revision: account?.revision,
      role: ["create", "role"].includes(action) ? role : undefined,
      reason: fields.get("reason"),
    };
    setError("");
    setBusy(true);
    try {
      await approve(command);
      setMessage("Cambio guardado · " + target);
      setQ(target);
      setPage(0);
      reload();
    } catch (err) {
      if (err instanceof PanelError && err.uncertain) setUncertain(op);
      setError(
        err instanceof DOMException
          ? "Confirmación cancelada. Revisa los datos antes de continuar."
          : (err as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        onClick={() => {
          setOpen(true);
          modal.current?.show();
        }}
      >
        <Users size={18} /> Operadores
      </Button>
      <Dialog
        ref={modal}
        className="operators"
        aria-labelledby="operators-title"
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        onClose={() => {
          setOpen(false);
          setEdit(undefined);
          setQ("");
          setPage(0);
          setData(undefined);
          setMessage("");
          setError("");
        }}
      >
        <div className="line">
          <h2 id="operators-title">
            {edit ? actions[edit.action] : "Operadores"}
          </h2>
          <Button
            aria-label="Cerrar operadores"
            disabled={busy}
            onClick={() => modal.current?.close()}
          >
            <X size={16} />
          </Button>
        </div>
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        {uncertain ? (
          <section>
            <small>Operación · {uncertain}</small>
            <Button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const receipt = (await rpc("receipts", { op: uncertain }))
                    .items[0];
                  if (!receipt) {
                    setError(
                      "Aún no se ha confirmado el cambio. Vuelve a consultar.",
                    );
                    return;
                  }
                  setUncertain(undefined);
                  setMessage(
                    "Cambio confirmado · Revisión " + receipt.revision,
                  );
                  reload();
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Consultar estado
            </Button>
          </section>
        ) : edit ? (
          <form onSubmit={submit} aria-busy={busy}>
            {edit.account ? (
              <div>
                <strong>{edit.account.subject}</strong>
                <small>Rol actual · {roleNames[edit.account.role]}</small>
              </div>
            ) : (
              <label>
                Referencia de operador
                <Field
                  name="target"
                  readOnly={busy}
                  required
                  maxLength={256}
                  pattern="\S+"
                  autoComplete="off"
                />
              </label>
            )}
            {["create", "role"].includes(edit.action) && (
              <label>
                Rol asignado
                <Select
                  disabled={busy}
                  value={role}
                  onChange={(e) => setRole(e.target.value as Operator["role"])}
                >
                  <Option value="support">Soporte</Option>
                  <Option value="auditor">Auditor</Option>
                  <Option value="manager">Gestor</Option>
                </Select>
                <small>
                  {role === "manager"
                    ? "Emite licencias limitadas y gestiona equipos con llave."
                    : role === "auditor"
                      ? "Consulta licencias y el registro global de accesos."
                      : "Consulta licencias sin autorización para modificarlas."}
                </small>
              </label>
            )}
            <div className="capacity">{effects[edit.action]}</div>
            <label>
              Motivo
              <Field
                name="reason"
                readOnly={busy}
                required
                minLength={3}
                maxLength={240}
                autoComplete="off"
              />
            </label>
            <div className="actions">
              <Button type="button" disabled={busy} onClick={reload}>
                Volver
              </Button>
              <Button
                className={edit.action === "disable" ? "danger" : "primary"}
                disabled={
                  busy ||
                  (edit.action === "role" && role === edit.account?.role)
                }
              >
                {busy ? "Verificando…" : "Confirmar"}
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="line">
              <Field
                type="search"
                aria-label="Buscar operador"
                placeholder="Buscar por referencia"
                value={q}
                maxLength={256}
                onChange={(e) => {
                  setData(undefined);
                  setMessage("");
                  setError("");
                  setPage(0);
                  setQ(e.target.value);
                }}
              />
              <Button className="primary" onClick={() => start("create")}>
                Añadir operador
              </Button>
            </div>
            {!data ? (
              error ? (
                <Button onClick={reload}>Reintentar</Button>
              ) : (
                <p role="status">Consultando operadores…</p>
              )
            ) : (
              <>
                <div className="members" key={page}>
                  {data.items.map((o) => (
                    <article key={o.subject}>
                      <div className="line">
                        <strong>{o.subject}</strong>
                        <span
                          className={
                            "badge " + (o.enabled ? "active" : "suspended")
                          }
                        >
                          {o.enabled ? roleNames[o.role] : "Deshabilitado"}
                        </span>
                      </div>
                      <small>
                        {!o.enabled ? roleNames[o.role] + " · " : ""}
                        {o.enrolled ? "OTP vinculado" : "OTP pendiente"} ·{" "}
                        {o.keys} {o.keys === 1 ? "llave" : "llaves"}
                      </small>
                      <small>Último acceso · {date(o.last_login)}</small>
                      {o.otp_until && (
                        <small>
                          Alta OTP disponible hasta {date(o.otp_until)}
                        </small>
                      )}
                      {o.key_until && (
                        <small>
                          Alta de llave disponible hasta {date(o.key_until)}
                        </small>
                      )}
                      {o.role !== "owner" && (
                        <div className="actions">
                          {o.enabled && !o.enrolled && !o.otp_until && (
                            <Button onClick={() => start("openOtp", o)}>
                              {actions.openOtp}
                            </Button>
                          )}
                          {o.enabled &&
                            o.role === "manager" &&
                            o.enrolled &&
                            !o.keys &&
                            !o.key_until && (
                              <Button onClick={() => start("openKey", o)}>
                                {actions.openKey}
                              </Button>
                            )}
                          <Button onClick={() => start("role", o)}>
                            {actions.role}
                          </Button>
                          <Button
                            className={o.enabled ? "danger" : ""}
                            onClick={() =>
                              start(o.enabled ? "disable" : "enable", o)
                            }
                          >
                            {o.enabled ? actions.disable : actions.enable}
                          </Button>
                        </div>
                      )}
                    </article>
                  ))}
                  {!data.items.length && <p>No se encontraron operadores.</p>}
                </div>
                <div className="actions">
                  <Button
                    disabled={!page}
                    onClick={() => {
                      setPage(page - 1);
                      setData(undefined);
                    }}
                  >
                    Anterior
                  </Button>
                  <Button
                    disabled={!data.more}
                    onClick={() => {
                      setPage(page + 1);
                      setData(undefined);
                    }}
                  >
                    Siguiente
                  </Button>
                  <Button onClick={reload}>Actualizar lista</Button>
                </div>
              </>
            )}
          </>
        )}
      </Dialog>
    </>
  );
}

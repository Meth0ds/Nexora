"use client";
import { useEffect, useRef, useState, FormEvent } from "react";
import {
  KeyRound,
  Plus,
  Search,
  Monitor,
  Clock3,
  ShieldCheck,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  X,
  Copy,
  RefreshCw,
} from "lucide-react";
type License = {
  id: string;
  customer: string;
  revision: number;
  seats: number;
  target_seats: number | null;
  state: string;
  expires_at: string | null;
  manual: boolean;
  offline_hours: number;
  used: number;
  pending: number;
  matches: number;
};
type Device = {
  id: string;
  alias: string;
  platform: string;
  state: string;
  last_seen: string;
  held_until: string | null;
};
type Summary = {
  role: string;
  health: { waiting: number; oldest: string | null };
  environment: string;
  stats: { total: number; active: number; pending: number; expiring: number };
  licenses: License[];
  detail?: {
    license: License;
    devices: Device[];
    events: {
      id: string;
      actor: string;
      action: string;
      reason: string;
      occurred_at: string;
      details: {
        before?: { seats: number };
        seats?: number;
        binding?: string;
        expires?: string;
      };
    }[];
  };
};
const labels: Record<string, string> = {
  active: "Activa",
  suspended: "Suspendida",
  revoked: "Revocada",
  expired: "Caducada",
  retiring: "En retirada",
  retired: "Retirado",
  pending: "Pendiente",
  issue: "Emitir licencia",
  invite: "Generar invitación",
  cancelInvites: "Anular invitaciones",
  suspend: "Suspender",
  resume: "Reanudar",
  revoke: "Revocar",
  resize: "Cambiar plazas",
  renew: "Renovar",
  approve: "Aprobar",
  reject: "Rechazar",
  retire: "Retirar",
  register: "Registro de equipo",
  issued: "Permiso emitido",
  release: "Devolución",
  released: "Liberación",
  resize_applied: "Cupo actualizado",
  owner: "Propietario",
  manager: "Gestor",
  auditor: "Auditor",
  support: "Soporte",
};
const errors: Record<string, string> = {
  enrollment_required: "Primero registra una llave de acceso.",
  forbidden: "Esta acción requiere permisos adicionales.",
  capacity: "No quedan plazas libres.",
  stale: "La ficha ha cambiado. Cierra y actualiza antes de continuar.",
  select_devices: "Selecciona los equipos que deben retirarse.",
  invalid: "Revisa los datos y la fecha de vencimiento.",
  binding_changed: "El equipo ha cambiado. Actualiza la ficha.",
};
const date = (s: string | null) =>
  s
    ? new Date(s).toLocaleString("es-ES", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "—";
function state(l: License) {
  return l.state === "active" &&
    l.expires_at &&
    Date.parse(l.expires_at) <= Date.now()
    ? "expired"
    : l.state;
}
type Responses = {
  prepare: { id: string; options: unknown };
  dashboard: Summary;
  change: { id: string; revision: number; invitation?: string };
};
async function rpc<A extends keyof Responses>(
  action: A,
  body: unknown,
): Promise<Responses[A]> {
  const response = await fetch("/api/control", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, body }),
  });
  const result = (await response.json()) as Responses[A] & { error?: string };
  if (result.error === "otp_required")
    window.dispatchEvent(new Event("nexora-lock"));
  if (!response.ok)
    throw Error(
      errors[result.error ?? ""] ??
        "Servicio no disponible. Actualiza la ficha para comprobar el resultado.",
    );
  return result;
}
async function approve(command: Record<string, unknown>) {
  const { id, options } = await rpc("prepare", command);
  const credential = (
    command.kind === "enroll"
      ? await navigator.credentials.create({
          publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(
            options as PublicKeyCredentialCreationOptionsJSON,
          ),
        })
      : await navigator.credentials.get({
          publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(
            options as PublicKeyCredentialRequestOptionsJSON,
          ),
        })
  ) as PublicKeyCredential | null;
  if (!credential) throw Error("Verificación cancelada.");
  return rpc("change", {
    command,
    proof: { id, response: credential.toJSON() },
  });
}
function Badge({ value }: { value: string }) {
  return <span className={"badge " + value}>{labels[value] ?? value}</span>;
}
export default function Console({
  name,
  onLock,
}: {
  name: string;
  onLock: () => void;
}) {
  const [data, setData] = useState<Summary>();
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("total");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("Equipos");
  const [dialog, setDialog] = useState<{
    kind: string;
    device?: Device;
    op: string;
    license?: License;
  }>();
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [formError, setFormError] = useState("");
  const modal = useRef<HTMLDialogElement>(null);
  const request = useRef(0);
  const detail = data?.detail;
  const l = detail?.license;
  const owner = data?.role === "owner";
  const manage = owner || data?.role === "manager";
  const edit =
    manage &&
    l?.state !== "revoked" &&
    (owner || ((l?.seats ?? 0) <= 25 && l?.offline_hours !== 168));
  async function load(q: string, p: number, id?: string) {
    const n = ++request.current;
    setError("");
    try {
      const response = await rpc("dashboard", { q, page: p, id, filter });
      if (n === request.current) setData(response);
    } catch (e) {
      if (n === request.current) {
        setError((e as Error).message);
        setData(undefined);
      }
    }
  }
  useEffect(() => {
    const timer = setTimeout(() => void load(query, page), 200);
    return () => clearTimeout(timer);
  }, [query, page, filter]);
  function open(kind: string, device?: Device) {
    setDialog({ kind, device, op: crypto.randomUUID(), license: l });
    setFormError("");
    setCode("");
    setCopied(false);
    modal.current?.showModal();
  }
  const action = (kind: string, device?: Device) => (
    <button
      type="button"
      className={kind === "revoke" || kind === "retire" ? "danger" : ""}
      onClick={() => open(kind, device)}
    >
      {labels[kind]}
    </button>
  );
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!dialog || busy) return;
    const f = new FormData(e.currentTarget);
    const { kind, op, device, license } = dialog;
    const body: Record<string, unknown> = { kind, op, reason: f.get("reason") };
    if (kind !== "issue")
      Object.assign(body, { id: license?.id, revision: license?.revision });
    if (device) body.binding = device.id;
    if (kind === "issue")
      Object.assign(body, {
        customer: f.get("customer"),
        hours: Number(f.get("hours")),
        manual: !f.has("automatic"),
      });
    if (kind === "resize" || kind === "issue")
      body.seats = Number(f.get("seats"));
    if (kind === "resize") body.retire = f.getAll("retire");
    if (kind === "renew" || kind === "issue")
      body.end = f.get("end")
        ? new Date(String(f.get("end"))).toISOString()
        : null;
    setBusy(true);
    setFormError("");
    try {
      const result = await approve(body);
      if (result.invitation) setCode(result.invitation);
      else if (kind === "invite")
        setFormError("Esta invitación ya se mostró. Anúlala si no se guardó.");
      else modal.current?.close();
      await load(query, page, result.id);
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const kind = dialog?.kind;
  return (
    <>
      <header>
        <div className="brand">
          <KeyRound /> Nexora <span>/ Licencias</span>
        </div>
        <div>
          {name} · {labels[data?.role ?? ""]}
          <button onClick={onLock}>Cerrar sesión</button>
          {manage && (
            <button
              onClick={async () => {
                try {
                  await approve({ kind: "enroll" });
                  setError("");
                  alert("Llave registrada");
                } catch (e) {
                  setError((e as Error).message);
                }
              }}
            >
              Registrar llave
            </button>
          )}
        </div>
      </header>
      <main>
        <div className="line">
          <div>
            <small>
              ADMINISTRACIÓN ·{" "}
              {data?.environment === "production"
                ? "PRODUCCIÓN"
                : data
                  ? "PRUEBAS"
                  : "CONECTANDO"}
            </small>
            <h1>Licencias</h1>
          </div>
          <div className="actions">
            <button
              aria-label="Actualizar"
              onClick={() => load(query, page, l?.id)}
            >
              <RefreshCw size={17} />
            </button>
            {manage && (
              <button className="primary" onClick={() => open("issue")}>
                <Plus size={18} /> Emitir licencia
              </button>
            )}
          </div>
        </div>
        {error && <p role="alert">{error}</p>}
        {!data && !error && <p>Consultando licencias…</p>}
        {data && (
          <>
            <div className="metrics">
              {Object.entries({
                total: "Licencias",
                active: "Activas",
                pending: "Equipos pendientes",
                expiring: "Vencen en 30 días",
              }).map(([k, title], i) => {
                const Icon = [KeyRound, ShieldCheck, Monitor, Clock3][i];
                return (
                  <button
                    key={k}
                    aria-pressed={filter === k}
                    onClick={() => {
                      setFilter(k);
                      setPage(0);
                      setQuery("");
                    }}
                  >
                    <Icon size={20} />
                    {title}
                    <strong>{data.stats[k as keyof Summary["stats"]]}</strong>
                  </button>
                );
              })}
            </div>
            <div className="line">
              <select
                aria-label="Filtrar licencias"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setPage(0);
                }}
              >
                <option value="total">Todas las licencias</option>
                <option value="active">Activas</option>
                <option value="pending">Con solicitudes pendientes</option>
                <option value="expiring">Vencen en 30 días</option>
                <option value="expired">Caducadas</option>
                <option value="suspended">Suspendidas</option>
                <option value="revoked">Revocadas</option>
              </select>
              <small>
                Auditoría ·{" "}
                {data.health.waiting
                  ? data.health.waiting +
                    " eventos por archivar desde " +
                    date(data.health.oldest)
                  : "Al día"}
              </small>
            </div>
            <div className="workspace">
              <section>
                <label className="search">
                  <Search size={18} />
                  <input
                    aria-label="Buscar"
                    placeholder="Cliente, referencia o equipo"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setPage(0);
                    }}
                  />
                </label>
                {data.licenses.map((item) => (
                  <button
                    key={item.id}
                    className="item"
                    aria-pressed={l?.id === item.id}
                    onClick={() => {
                      setTab("Equipos");
                      load(query, page, item.id);
                    }}
                  >
                    <span>
                      <b>{item.customer}</b>
                      <small>
                        {item.id.slice(0, 8)} · {item.used}/{item.seats} plazas{" "}
                        {item.pending > 0
                          ? " · " + item.pending + " pendientes"
                          : ""}
                      </small>
                    </span>
                    <Badge value={state(item)} />
                  </button>
                ))}
                {!data.licenses.length && <p>No hay licencias para mostrar.</p>}
                <footer>
                  <button
                    aria-label="Anterior"
                    disabled={!page}
                    onClick={() => setPage(page - 1)}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  {page + 1}
                  <button
                    aria-label="Siguiente"
                    disabled={
                      (data.licenses[0]?.matches ?? 0) <= (page + 1) * 30
                    }
                    onClick={() => setPage(page + 1)}
                  >
                    <ChevronRight size={16} />
                  </button>
                </footer>
              </section>
              <section className="sheet">
                {l && detail ? (
                  <>
                    <div className="line">
                      <h2>{l.customer}</h2>
                      <Badge value={state(l)} />
                    </div>
                    <small>{l.id}</small>
                    <p>
                      {l.seats} plazas{" "}
                      {l.target_seats
                        ? " → " + l.target_seats + " previstas"
                        : ""}{" "}
                      · {l.manual ? "Aprobación manual" : "Alta automática"} ·{" "}
                      {l.offline_hours} h sin conexión
                    </p>
                    <p>
                      {l.expires_at
                        ? "Fin de vigencia · " + date(l.expires_at)
                        : "Sin fecha de fin"}
                    </p>
                    <div className="actions">
                      {edit && state(l) === "active" && action("invite")}
                      {edit && state(l) === "active" && action("resize")}
                      {edit && action("renew")}
                    </div>
                    <nav>
                      {["Equipos", "Actividad", "Gestión"].map((t) => (
                        <button
                          aria-pressed={tab === t}
                          key={t}
                          onClick={() => setTab(t)}
                        >
                          {t}
                        </button>
                      ))}
                    </nav>
                    {tab === "Equipos" && (
                      <>
                        {!detail.devices.length && (
                          <p>Sin equipos registrados.</p>
                        )}
                        {detail.devices.map((d) => (
                          <article key={d.id}>
                            <div className="line">
                              <b>
                                {d.alias} · {d.platform}
                              </b>
                              <Badge value={d.state} />
                            </div>
                            <small>
                              {d.id.slice(0, 8)} · Último contacto{" "}
                              {date(d.last_seen)}
                            </small>
                            <small>Permiso hasta {date(d.held_until)}</small>
                            <div className="actions">
                              {edit && d.state === "pending" && (
                                <>
                                  {action("approve", d)}
                                  {action("reject", d)}
                                </>
                              )}
                              {owner &&
                                edit &&
                                d.state === "active" &&
                                action("retire", d)}
                            </div>
                          </article>
                        ))}
                      </>
                    )}
                    {tab === "Actividad" &&
                      detail.events.map((e) => (
                        <article key={e.id}>
                          <b>{labels[e.action] ?? e.action}</b>
                          <small>
                            {date(e.occurred_at)} · {e.actor}
                          </small>
                          {e.action === "resize" && (
                            <p>
                              {e.details.before?.seats} → {e.details.seats}{" "}
                              plazas
                            </p>
                          )}
                          {e.details.binding && (
                            <small>
                              Equipo · {e.details.binding.slice(0, 8)}
                            </small>
                          )}
                          {e.details.expires && (
                            <small>
                              Vigencia hasta {date(e.details.expires)}
                            </small>
                          )}
                          {e.reason}
                        </article>
                      ))}
                    {tab === "Gestión" && (
                      <div className="actions">
                        {edit && action("cancelInvites")}
                        {owner && edit && (
                          <>
                            {action(
                              l.state === "suspended" ? "resume" : "suspend",
                            )}
                            {action("revoke")}
                          </>
                        )}
                        {!edit && <p>Consulta de solo lectura.</p>}
                      </div>
                    )}
                  </>
                ) : (
                  <p>Selecciona una licencia o emite la primera.</p>
                )}
              </section>
            </div>
          </>
        )}
      </main>
      <dialog
        ref={modal}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        onClose={() => {
          setCode("");
          setDialog(undefined);
        }}
        aria-labelledby="modal-heading"
      >
        <div className="line">
          <h2 id="modal-heading">
            {code ? "Invitación disponible" : labels[kind ?? ""]}
          </h2>
          <button
            aria-label="Cerrar"
            disabled={busy}
            onClick={() => modal.current?.close()}
          >
            <X size={16} />
          </button>
        </div>
        {code ? (
          <>
            <p>
              Válida durante 24 horas para un único equipo. Solo se muestra una
              vez.
            </p>
            <code>{code}</code>
            <button
              onClick={async () => {
                await navigator.clipboard.writeText(code);
                setCopied(true);
              }}
            >
              <Copy size={16} />
              {copied ? "Copiada" : "Copiar invitación"}
            </button>
          </>
        ) : (
          dialog && (
            <form key={dialog.op} onSubmit={submit}>
              {kind === "issue" ? (
                <>
                  <label>
                    Cliente
                    <input name="customer" required maxLength={100} />
                  </label>
                  <label>
                    Tiempo sin conexión
                    <select name="hours" defaultValue="72">
                      <option value="24">24 horas</option>
                      <option value="72">72 horas</option>
                      {owner && <option value="168">7 días</option>}
                    </select>
                  </label>
                  <label>
                    <input type="checkbox" name="automatic" /> Aprobar
                    automáticamente
                  </label>
                </>
              ) : (
                <p>
                  {dialog.license?.customer} · {dialog.license?.id.slice(0, 8)}{" "}
                  {dialog.device?.alias}
                </p>
              )}
              {(kind === "issue" || kind === "resize") && (
                <label>
                  Plazas
                  <input
                    name="seats"
                    type="number"
                    min={1}
                    max={owner ? 10000 : 25}
                    defaultValue={kind === "issue" ? 1 : dialog.license?.seats}
                    required
                  />
                </label>
              )}
              {kind === "resize" && owner && (
                <fieldset>
                  <legend>Equipos que retirar al reducir plazas</legend>
                  {detail?.devices
                    .filter((d) => d.state === "active")
                    .map((d) => (
                      <label key={d.id}>
                        <input type="checkbox" name="retire" value={d.id} />
                        {d.alias}
                      </label>
                    ))}
                </fieldset>
              )}
              {(kind === "issue" || kind === "renew") && (
                <label>
                  Fin de vigencia local (vacío para perpetua)
                  <input type="datetime-local" name="end" />
                </label>
              )}
              {["revoke", "retire", "suspend", "resize"].includes(
                dialog.kind,
              ) && (
                <p>
                  Los permisos sin conexión pueden seguir vigentes hasta su
                  vencimiento.
                </p>
              )}
              {kind === "revoke" && (
                <label>
                  Acción definitiva. Escribe {dialog.license?.id.slice(0, 8)}
                  <input required pattern={dialog.license?.id.slice(0, 8)} />
                </label>
              )}
              <label>
                Motivo
                <input name="reason" required minLength={3} maxLength={240} />
              </label>
              {formError && <p role="alert">{formError}</p>}
              <button disabled={busy} className="primary">
                {busy ? "Guardando…" : "Confirmar"}
                <ArrowRight size={16} />
              </button>
            </form>
          )
        )}
      </dialog>
    </>
  );
}

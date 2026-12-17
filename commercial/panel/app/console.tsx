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
  LogOut,
} from "lucide-react";
import { Capacity, Resize, Consequences } from "./capacity";
import { Monitoring } from "./monitoring";
import { Operators } from "./operators";
import { Keys } from "./keys";
import { AccessLog } from "./access-log";
import { PolicyFields, Expiry } from "./policy";
import {
  approve,
  rpc,
  date,
  type Summary,
  type License,
  type Device,
} from "./client";
const labels: Record<string, string> = {
  active: "Activa",
  suspended: "Suspendida",
  revoked: "Revocada",
  expired: "Caducada",
  retiring: "En retirada",
  retired: "Retirado",
  pending: "Pendiente",
  issue: "Emitir licencia",
  policy: "Cambiar política",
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
function state(l: License) {
  return l.state === "active" &&
    l.expires_at &&
    Date.parse(l.expires_at) <= Date.now()
    ? "expired"
    : l.state;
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
  const mobileSelection = useRef<string | undefined>(undefined);
  const detailTitle = useRef<HTMLHeadingElement>(null);
  const keysButton = useRef<HTMLButtonElement>(null);
  const detail = data?.detail;
  const l = detail?.license;
  useEffect(() => {
    if (l?.id && mobileSelection.current === l.id) {
      mobileSelection.current = undefined;
      if (window.matchMedia("(max-width: 820px)").matches)
        detailTitle.current?.focus();
    }
  }, [l?.id]);
  const owner = data?.role === "owner";
  const manage = owner || data?.role === "manager";
  const needsKey = manage && data?.key_setup?.ready === false;
  const edit =
    manage && !needsKey &&
    l?.state !== "revoked" &&
    (owner || ((l?.seats ?? 0) <= 25 && l?.offline_hours !== 168));
  const [history, setHistory] = useState<{ binding?: string; pages: string[] }>(
    { pages: [] },
  );
  async function load(
    q: string,
    p: number,
    id?: string,
    selection: typeof history = { pages: [] },
  ) {
    const n = ++request.current;
    setError("");
    try {
      const response = await rpc("dashboard", {
        q,
        page: p,
        id,
        filter,
        binding: selection.binding,
        before: selection.pages.at(-1),
      });
      if (n === request.current) {
        setHistory(selection);
        setData(response);
      }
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
    if (kind === "issue") body.customer = f.get("customer");
    if (kind === "issue" || kind === "policy")
      Object.assign(body, {
        hours: Number(f.get("hours")),
        manual: !f.has("automatic"),
      });
    if (kind === "resize" || kind === "issue")
      body.seats = Number(f.get("seats"));
    if (kind === "resize") {
      const retire = f.getAll("retire");
      const required = Math.max(
        0,
        (detail?.devices.filter((d) => d.state === "active").length ?? 0) -
          Number(body.seats),
      );
      if (retire.length !== required) {
        setFormError(
          "Selecciona los equipos que deben retirarse antes de confirmar.",
        );
        return;
      }
      body.retire = retire;
    }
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
      <header className="masthead">
        <div className="brand">
          <span className="brand-mark"><KeyRound size={20} aria-hidden="true" /></span>
          Nexora <span>Licencias</span>
        </div>
        <div className="account-tools">
          <span className="session-profile">
            <strong>{name}</strong>
            {data?.role && <small>{labels[data.role]}</small>}
          </span>
          {owner && <Operators />}
          {data && <AccessLog />}
          {manage && (
            <Keys
              buttonRef={keysButton}
              windowOpen={data?.key_setup?.window_open}
              onRegistered={() => setData((previous) => previous && {
                ...previous,
                key_setup: { ready: true, window_open: false },
              })}
            />
          )}
          <button className="session-exit" onClick={onLock} aria-label="Cerrar sesión">
            <LogOut size={17} aria-hidden="true" />
            <span>Cerrar sesión</span>
          </button>
        </div>
      </header>
      <main className="license-console">
        <div className="line console-heading">
          <div>
            <h1>Licencias</h1>
            {data && (
              <p>{data.environment === "production" ? "Producción" : "Entorno de pruebas"} · Gestiona clientes, equipos y plazas.</p>
            )}
          </div>
          <div className="actions">
            {(owner || data?.role === "auditor") && (
              <Monitoring
                inspect={(id, binding) => {
                  setTab("Actividad");
                  void load(query, page, id, { binding, pages: [] });
                }}
                expiring={() => {
                  setFilter("offline");
                  setPage(0);
                  setQuery("");
                  setTab("Equipos");
                  if (filter === "offline" && !query && !page) void load("", 0);
                }}
              />
            )}
            <button
              aria-label="Actualizar"
              onClick={() => load(query, page, l?.id)}
            >
              <RefreshCw size={17} />
            </button>
            {manage && (
              <button className="primary" disabled={needsKey} onClick={() => open("issue")}>
                <Plus size={18} /> Emitir licencia
              </button>
            )}
          </div>
        </div>
        {needsKey && (
          <aside className="key-setup-notice" aria-label="Llave de seguridad pendiente">
            <ShieldCheck size={24} aria-hidden="true" />
            <div>
              <strong>Completa el alta para gestionar licencias</strong>
              <p>{data?.key_setup?.window_open
                ? "Registra una llave de seguridad para autorizar emisiones y cambios."
                : "Puedes consultar las licencias. Para emitir o hacer cambios, solicita una nueva ventana de alta de la llave."}</p>
            </div>
            <button onClick={() => keysButton.current?.click()}>Configurar llave</button>
          </aside>
        )}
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
            <div className="line list-filters">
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
                <option value="offline">Permisos que vencen en 24 h</option>
                <option value="pending">Con solicitudes pendientes</option>
                <option value="expiring">Vencen en 30 días</option>
                <option value="expired">Caducadas</option>
                <option value="suspended">Suspendidas</option>
                <option value="revoked">Revocadas</option>
              </select>
              <small className="audit-health" data-pending={Boolean(data.health.waiting)}>
                Auditoría ·{" "}
                {data.health.waiting
                  ? data.health.waiting +
                    (data.health.waiting === 1 ? " evento por archivar desde " : " eventos por archivar desde ") +
                    date(data.health.oldest)
                  : "Al día"}
              </small>
            </div>
            <div className="workspace">
              <section className="license-list" aria-labelledby="license-list-title">
                <h2 id="license-list-title" tabIndex={-1}>Listado de licencias</h2>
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
                      if (window.matchMedia("(max-width: 820px)").matches) {
                        if (l?.id === item.id) detailTitle.current?.focus();
                        else mobileSelection.current = item.id;
                      }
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
              <section className="sheet license-detail" aria-label="Detalle de licencia">
                {l && detail ? (
                  <>
                    <a className="back-to-list" href="#license-list-title"><ChevronLeft size={17} /> Volver al listado</a>
                    <div className="line">
                      <h2 ref={detailTitle} tabIndex={-1}>{l.customer}</h2>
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
                    <Capacity license={l} devices={detail.devices} />
                    <div className="actions">
                      {edit && state(l) === "active" && action("invite")}
                      {edit &&
                        state(l) === "active" &&
                        (owner || !l.target_seats) &&
                        action("resize")}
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
                            {d.held_until && (
                              <small>
                                {d.state === "retiring"
                                  ? "Plaza reservada hasta"
                                  : d.state === "retired"
                                    ? "Último permiso hasta"
                                    : "Permiso hasta"}{" "}
                                {date(d.held_until)}
                              </small>
                            )}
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
                    {tab === "Actividad" && (
                      <>
                        <label>
                          Actividad por equipo
                          <select
                            value={history.binding ?? ""}
                            onChange={(e) =>
                              load(query, page, l.id, {
                                binding: e.target.value || undefined,
                                pages: [],
                              })
                            }
                          >
                            <option value="">Toda la licencia</option>
                            {detail.devices.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.alias} · {d.id.slice(0, 8)}
                              </option>
                            ))}
                          </select>
                        </label>
                        {history.binding && (
                          <small>
                            Solo acciones directas sobre el equipo. Selecciona
                            toda la licencia para ver cambios generales.
                          </small>
                        )}
                        {(history.pages.length > 0 || detail.more) && (
                          <div className="actions">
                            <button
                              disabled={!history.pages.length}
                              onClick={() =>
                                load(query, page, l.id, {
                                  ...history,
                                  pages: history.pages.slice(0, -1),
                                })
                              }
                            >
                              Más recientes
                            </button>
                            <button
                              disabled={!detail.more}
                              onClick={() =>
                                load(query, page, l.id, {
                                  ...history,
                                  pages: [
                                    ...history.pages,
                                    detail.events[detail.events.length - 1].id,
                                  ],
                                })
                              }
                            >
                              Anteriores
                            </button>
                          </div>
                        )}
                        {!detail.events.length && (
                          <p>Sin actividad para este equipo.</p>
                        )}
                        {detail.events.map((e) => (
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
                            {e.details.effectiveAt && (
                              <small>
                                Reducción prevista para el{" "}
                                {date(e.details.effectiveAt)}
                              </small>
                            )}
                            {e.action === "policy" && (
                              <p>
                                {e.details.before?.hours} h ·{" "}
                                {e.details.before?.manual
                                  ? "manual"
                                  : "automática"}{" "}
                                → {e.details.hours} h ·{" "}
                                {e.details.manual ? "manual" : "automática"}
                                {e.details.cancelled !== undefined && (
                                  <small>
                                    Invitaciones anuladas ·{" "}
                                    {e.details.cancelled}
                                  </small>
                                )}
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
                      </>
                    )}
                    {tab === "Gestión" && (
                      <div className="actions">
                        {owner &&
                          edit &&
                          state(l) === "active" &&
                          action("policy")}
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
                </>
              ) : (
                <p>
                  {dialog.license?.customer} · {dialog.license?.id.slice(0, 8)}{" "}
                  {dialog.device?.alias}
                </p>
              )}
              {(kind === "issue" || kind === "policy") && (
                <PolicyFields
                  owner={owner}
                  current={kind === "policy" ? dialog.license : undefined}
                />
              )}
              {kind === "issue" && (
                <label>
                  Plazas
                  <input
                    name="seats"
                    type="number"
                    min={1}
                    max={owner ? 10000 : 25}
                    defaultValue={1}
                    required
                  />
                </label>
              )}
              {kind === "resize" && dialog.license && detail && (
                <Resize
                  license={dialog.license}
                  devices={detail.devices}
                  owner={owner}
                />
              )}
              {kind === "retire" && dialog.device && (
                <p className="capacity">
                  {dialog.device.reserved
                    ? "Plaza reservada hasta " + date(dialog.device.held_until)
                    : "En la última consulta no había un permiso vigente."}
                </p>
              )}
              {(kind === "suspend" || kind === "revoke") && detail && (
                <Consequences devices={detail.devices} kind={kind} />
              )}
              {(kind === "issue" || kind === "renew") && (
                <Expiry owner={owner} />
              )}
              {[
                "revoke",
                "retire",
                "suspend",
                "resize",
                "renew",
                "policy",
              ].includes(dialog.kind) && (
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

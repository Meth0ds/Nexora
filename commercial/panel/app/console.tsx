"use client";
import "@material/web/chips/filter-chip.js";
import "@material/web/chips/chip-set.js";
import "@material/web/checkbox/checkbox.js";
import "@material/web/dialog/dialog.js";
import "@material/web/select/outlined-select.js";
import "@material/web/select/select-option.js";
import "@material/web/tabs/tabs.js";
import "@material/web/tabs/primary-tab.js";
import "@material/web/list/list-item.js";
import "@material/web/list/list.js";
import { Card } from "./material";
import { PanelError } from "./transport";
import { Receipts } from "./receipts";
import {
  BackLink,
  Appearance,
  ChipSet,
  Filter,
  LicenseList,
  LicenseRow,
  Progress,
  Tabs,
  SearchField,
} from "./material";
import {
  Button,
  Select,
  Option,
  Field,
  Dialog,
  type DialogHandle,
} from "./material";
import { useEffectEvent, useEffect, useRef, useState, FormEvent } from "react";
import {
  KeyRound,
  Plus,
  Layers,
  Laptop,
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
} from "./symbols";
import { Capacity, Resize, Consequences } from "./capacity";
import { Monitoring } from "./monitoring-launcher";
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
  const [notice, setNotice] = useState("");
  const [uncertain, setUncertain] = useState<{ op: string; kind: string }>();
  const [review, setReview] = useState<Record<string, unknown>>();
  const [loading, setLoading] = useState(false);
  const [updates, setUpdates] = useState("");
  const [stamp, setStamp] = useState("");
  const [mobile, setMobile] = useState(false);
  const [deviceFilter, setDeviceFilter] = useState("Todos");
  const pendingRequest = useRef<AbortController | undefined>(undefined);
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
  const modal = useRef<DialogHandle>(null);
  const request = useRef(0);
  const mobileSelection = useRef<string | undefined>(undefined);
  const detailTitle = useRef<HTMLHeadingElement>(null);
  const keysButton = useRef<HTMLButtonElement>(null);
  const detail = data?.detail;
  const l = detail?.license;
  useEffect(() => {
    if (mobile && l?.id && mobileSelection.current === l.id) {
      mobileSelection.current = undefined;
      if (window.matchMedia("(max-width: 899px)").matches)
        detailTitle.current?.focus();
    }
  }, [l?.id, mobile, stamp]);
  useEffect(() => {
    const back = () => setMobile(window.location.hash === "#detalle");
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  const owner = data?.role === "owner";
  const manage = owner || data?.role === "manager";
  const needsKey = manage && data?.key_setup?.ready !== true;
  const edit =
    !error &&
    !uncertain &&
    manage &&
    !needsKey &&
    l?.state !== "revoked" &&
    (owner || ((l?.seats ?? 0) <= 25 && l?.offline_hours !== 168));
  const [history, setHistory] = useState<{
    binding?: string;
    event?: string;
    day?: string;
    pages: string[];
  }>({ pages: [] });
  async function load(
    q: string,
    p: number,
    id?: string,
    selection: typeof history = { pages: [] },
  ) {
    const n = ++request.current;
    pendingRequest.current?.abort();
    const controller = new AbortController();
    pendingRequest.current = controller;
    setLoading(true);
    const start = selection.day
      ? new Date(selection.day + "T00:00:00")
      : undefined;
    const end = start ? new Date(start) : undefined;
    if (end) end.setDate(end.getDate() + 1);
    setError("");
    try {
      const response = await rpc(
        "dashboard",
        {
          q,
          page: p,
          id,
          filter,
          binding: selection.binding,
          before: selection.pages.at(-1),
          event: selection.event || undefined,
          since: start?.toISOString(),
          until: end?.toISOString(),
        },
        controller.signal,
      );
      if (!controller.signal.aborted && n === request.current) {
        if (!id) setDeviceFilter("Todos");
        setUpdates("");
        setStamp(new Date().toISOString());
        setHistory(selection);
        setData(response);
      }
    } catch (e) {
      if (!controller.signal.aborted && n === request.current) {
        setError((e as Error).message);
        if (e instanceof PanelError && e.code === "forbidden")
          setData(undefined);
      }
    } finally {
      if (!controller.signal.aborted && n === request.current)
        setLoading(false);
    }
  }
  const search = useEffectEvent(() => load(query, page));
  useEffect(() => {
    pendingRequest.current?.abort();
    const ticket = ++request.current;
    const timer = setTimeout(() => {
      if (request.current === ticket) void search();
    }, 200);
    return () => {
      clearTimeout(timer);
      pendingRequest.current?.abort();
    };
  }, [query, page, filter]);
  useEffect(() => {
    if (!data || loading || error || uncertain || busy) return;
    const controller = new AbortController();
    let timer: number;
    async function check() {
      if (document.hidden || controller.signal.aborted) return;
      try {
        const latest = await rpc(
          "dashboard",
          {
            background: true,
            filter,
            page,
            q: query,
            id: l?.id,
            binding: history.binding,
            event: history.event || undefined,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (latest.role !== data?.role) {
          onLock();
          return;
        }
        if (
          latest.detail?.license.revision !== l?.revision ||
          latest.detail?.license.id !== l?.id
        ) {
          setUpdates(
            "La ficha ha cambiado. Actualízala para revisar las nuevas condiciones.",
          );
        } else if (
          !history.pages.length &&
          !history.day &&
          latest.detail?.events[0]?.id !== detail?.events[0]?.id
        ) {
          setUpdates("Hay actividad nueva en esta licencia.");
        } else if (
          JSON.stringify(data?.stats) !== JSON.stringify(latest.stats)
        ) {
          setUpdates("Han cambiado las solicitudes o las licencias.");
        }
      } catch (e) {
        if (controller.signal.aborted) return;
        if (e instanceof PanelError && e.code === "forbidden") {
          onLock();
          return;
        }
        setUpdates("No se pudo comprobar si hay cambios.");
      }
      if (!controller.signal.aborted) timer = window.setTimeout(check, 60000);
    }
    timer = window.setTimeout(check, 60000);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    data,
    loading,
    error,
    uncertain,
    busy,
    filter,
    page,
    query,
    l,
    history,
    detail,
    onLock,
  ]);
  function inspect(id: string, binding?: string) {
    setTab("Actividad");
    setMobile(true);
    mobileSelection.current = id;
    void load(query, page, id, { binding, pages: [] });
  }
  async function reconcile() {
    if (!uncertain || busy) return;
    setBusy(true);
    try {
      const receipt = (await rpc("receipts", { op: uncertain.op })).items[0];
      if (!receipt) {
        setError(
          "Aún no hay confirmación. Consulta de nuevo en unos instantes.",
        );
        return;
      }
      setUncertain(undefined);
      setNotice(
        uncertain.kind === "invite"
          ? "Invitación creada. Si perdiste el código, anula las invitaciones pendientes antes de emitir otra."
          : "Cambio confirmado · Revisión " + receipt.revision,
      );
      await load(query, page, receipt.id ?? undefined);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function open(kind: string, device?: Device) {
    if (loading || uncertain || error || updates) return;
    setReview(undefined);
    setNotice("");
    setDialog({ kind, device, op: crypto.randomUUID(), license: l });
    setFormError("");
    setCode("");
    setCopied(false);
    modal.current?.show();
  }
  const action = (kind: string, device?: Device) => (
    <Button
      type="button"
      className={kind === "revoke" || kind === "retire" ? "danger" : ""}
      disabled={
        loading ||
        !!updates ||
        !!uncertain ||
        !!error ||
        (kind === "approve" && !!l && l.used >= (l.target_seats ?? l.seats))
      }
      onClick={() => open(kind, device)}
    >
      {labels[kind]}
    </Button>
  );
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!dialog || busy || updates) return;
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
    if (kind === "renew" || kind === "issue") {
      const end = f.get("end");
      if (end && !Number.isFinite(Date.parse(String(end)))) {
        setFormError("Comprueba la fecha y la hora.");
        return;
      }
      body.end = end ? new Date(String(end)).toISOString() : null;
    }
    if (
      !String(body.reason ?? "").trim() ||
      String(body.reason).trim().length < 3
    ) {
      setFormError("Escribe un motivo de al menos tres caracteres.");
      return;
    }
    if (typeof body.end === "string" && Date.parse(body.end) <= Date.now()) {
      setFormError("Elige una fecha futura.");
      return;
    }
    if (!review) {
      setReview(body);
      setFormError("");
      requestAnimationFrame(() =>
        modal.current?.querySelector<HTMLElement>(".review h3")?.focus(),
      );
      return;
    }
    setBusy(true);
    setFormError("");
    try {
      const result = await approve(review);
      setNotice(
        kind === "issue"
          ? "Licencia emitida. Ya puedes generar una invitación."
          : "Cambio guardado · " + labels[kind],
      );
      if (kind === "issue") {
        setTab("Equipos");
        setMobile(true);
        mobileSelection.current = result.id;
      }
      setDeviceFilter("Todos");
      if (result.invitation) setCode(result.invitation);
      else if (kind === "invite")
        setFormError("Esta invitación ya se mostró. Anúlala si no se guardó.");
      else modal.current?.close();
      await load(query, page, result.id);
    } catch (e) {
      if (e instanceof PanelError && e.uncertain) {
        setUncertain({ op, kind });
        modal.current?.close();
      } else if (
        e instanceof PanelError &&
        ["stale", "binding_changed", "capacity", "forbidden"].includes(e.code)
      ) {
        modal.current?.close();
        setError(e.message);
      } else setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const kind = dialog?.kind;
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 8000);
    return () => clearTimeout(timer);
  }, [notice]);
  return (
    <>
      <header className="masthead">
        <div className="brand">
          <span className="brand-mark">
            <Layers size={20} aria-hidden="true" />
          </span>
          Nexora{" "}
          <span>
            {data?.environment === "production"
              ? "Producción"
              : data
                ? "Pruebas"
                : "Licencias"}
          </span>
        </div>
        <div className="account-tools">
          <span className="session-profile">
            <strong>{name}</strong>
            {data?.role && <small>{labels[data.role]}</small>}
          </span>
          <Appearance />
          <Button
            className="session-exit"
            onClick={onLock}
            aria-label="Cerrar sesión"
          >
            <LogOut size={17} aria-hidden="true" />
            <span>Cerrar sesión</span>
          </Button>
        </div>
      </header>
      <div className="shell">
        <aside className="rail" aria-label="Herramientas">
          <Button
            className="current"
            onClick={() => {
              setMobile(false);
              document.getElementById("license-list-title")?.focus();
            }}
          >
            <KeyRound size={18} />
            Licencias
          </Button>
          {manage && <Receipts inspect={inspect} />}
          {(owner || data?.role === "auditor") && (
            <Monitoring
              inspect={(id, binding) => {
                inspect(id, binding);
              }}
              expiring={() => {
                setMobile(false);
                setFilter("offline");
                setPage(0);
                setQuery("");
                setTab("Equipos");
                if (filter === "offline" && !query && !page) void load("", 0);
              }}
            />
          )}
          {owner && <Operators />}
          {data && <AccessLog />}
          {manage && (
            <Keys
              buttonRef={keysButton}
              windowOpen={data?.key_setup?.window_open}
              onRegistered={() =>
                setData(
                  (previous) =>
                    previous && {
                      ...previous,
                      key_setup: { ready: true, window_open: false },
                    },
                )
              }
            />
          )}
        </aside>
        <main className="license-console" data-detail={mobile}>
          <div className="line console-heading">
            <div>
              <h1>Licencias</h1>
              {data && <p>Última consulta · {date(stamp)}</p>}
            </div>
            <div className="actions">
              <Button
                aria-label="Actualizar"
                disabled={loading}
                onClick={() => load(query, page, l?.id, history)}
              >
                <RefreshCw size={17} />
              </Button>
              {manage && (
                <Button
                  className="primary"
                  disabled={
                    needsKey || loading || !!updates || !!error || !!uncertain
                  }
                  onClick={() => open("issue")}
                >
                  <Plus size={18} /> Emitir licencia
                </Button>
              )}
            </div>
          </div>
          {needsKey && (
            <aside
              className="key-setup-notice"
              aria-label="Llave de seguridad pendiente"
            >
              <ShieldCheck size={24} aria-hidden="true" />
              <div>
                <strong>Completa el alta para gestionar licencias</strong>
                <p>
                  {data?.key_setup?.window_open
                    ? "Registra una llave de seguridad para autorizar emisiones y cambios."
                    : "Puedes consultar las licencias. Para emitir o hacer cambios, solicita una nueva ventana de alta de la llave."}
                </p>
              </div>
              <Button onClick={() => keysButton.current?.click()}>
                Configurar llave
              </Button>
            </aside>
          )}
          {loading && <Progress />}
          {updates && (
            <aside className="watch" role="status">
              {updates}
              <Button
                onClick={() =>
                  load(query, page, l?.id, { ...history, pages: [] })
                }
              >
                Ver cambios
              </Button>
            </aside>
          )}
          {notice && <p role="status">{notice}</p>}
          {uncertain && (
            <aside role="alert">
              Resultado sin confirmar · {labels[uncertain.kind]}
              <small>Operación · {uncertain.op}</small>
              <Button disabled={busy} onClick={reconcile}>
                Consultar estado
              </Button>
            </aside>
          )}
          {error && (
            <p role="alert">
              {error}{" "}
              {!uncertain && (
                <Button onClick={() => load(query, page, l?.id, history)}>
                  Actualizar ficha
                </Button>
              )}
            </p>
          )}
          {!data && !error && <p>Consultando licencias…</p>}
          {data && (
            <>
              <div className="metrics">
                <ChipSet label="Resumen de licencias">
                  {Object.entries({
                    total: "Licencias",
                    active: "Activas",
                    pending: "Equipos pendientes",
                    expiring: "Vencen en 30 días",
                  }).map(([k, title], i) => {
                    const Icon = [KeyRound, ShieldCheck, Monitor, Clock3][i];
                    return (
                      <Filter
                        key={k}
                        label={
                          title +
                          " · " +
                          data.stats[k as keyof Summary["stats"]]
                        }
                        selected={filter === k}
                        onClick={() => {
                          setMobile(false);
                          setFilter(k);
                          setPage(0);
                          setQuery("");
                        }}
                      >
                        <Icon size={18} />
                      </Filter>
                    );
                  })}
                </ChipSet>
              </div>
              <div className="line list-filters">
                <Select
                  aria-label="Filtrar licencias"
                  value={filter}
                  onChange={(e) => {
                    setMobile(false);
                    setFilter(e.target.value);
                    setPage(0);
                  }}
                >
                  <Option value="total">Todas las licencias</Option>
                  <Option value="active">Activas</Option>
                  <Option value="offline">Permisos que vencen en 24 h</Option>
                  <Option value="pending">Con solicitudes pendientes</Option>
                  <Option value="expiring">Vencen en 30 días</Option>
                  <Option value="expired">Caducadas</Option>
                  <Option value="suspended">Suspendidas</Option>
                  <Option value="revoked">Revocadas</Option>
                </Select>
                <small
                  className="audit-health"
                  data-pending={Boolean(data.health.waiting)}
                >
                  Auditoría ·{" "}
                  {data.health.waiting
                    ? data.health.waiting +
                      (data.health.waiting === 1
                        ? " evento por archivar desde "
                        : " eventos por archivar desde ") +
                      date(data.health.oldest)
                    : "Al día"}
                </small>
              </div>
              <div className="workspace">
                <Card
                  className="license-list"
                  aria-labelledby="license-list-title"
                >
                  <h2 id="license-list-title" tabIndex={-1}>
                    Listado de licencias
                  </h2>
                  <SearchField
                    value={query}
                    onInput={(q) => {
                      if (q !== query || page !== 0) setLoading(true);
                      setQuery(q);
                      setPage(0);
                    }}
                  />
                  <small>
                    {data.licenses[0]?.matches ?? 0}{" "}
                    {data.licenses[0]?.matches === 1
                      ? "resultado"
                      : "resultados"}
                  </small>
                  <LicenseList>
                    {data.licenses.map((item) => (
                      <LicenseRow
                        key={item.id}
                        active={l?.id === item.id}
                        onClick={() => {
                          setTab("Equipos");
                          setMobile(true);
                          setDeviceFilter("Todos");
                          if (window.matchMedia("(max-width: 899px)").matches) {
                            mobileSelection.current = item.id;
                            if (window.location.hash !== "#detalle")
                              window.history.pushState(null, "", "#detalle");
                          }
                          load(query, page, item.id);
                        }}
                      >
                        <span>
                          <b>{item.customer}</b>
                          <small>
                            {item.id.slice(0, 8)} · {item.used}/{item.seats}{" "}
                            plazas{" "}
                            {item.pending > 0
                              ? " · " +
                                item.pending +
                                (item.pending === 1
                                  ? " pendiente"
                                  : " pendientes")
                              : ""}
                          </small>
                        </span>
                        <span slot="end">
                          <Badge value={state(item)} />
                        </span>
                      </LicenseRow>
                    ))}
                  </LicenseList>
                  {!data.licenses.length && (
                    <div className="empty">
                      <p>No hay licencias para mostrar.</p>
                      {(query || filter !== "total" || page > 0) && (
                        <Button
                          onClick={() => {
                            setFilter("total");
                            setQuery("");
                            setPage(0);
                          }}
                        >
                          Limpiar filtros
                        </Button>
                      )}
                    </div>
                  )}
                  <footer>
                    <Button
                      aria-label="Anterior"
                      disabled={!page}
                      onClick={() => setPage(page - 1)}
                    >
                      <ChevronLeft size={16} />
                    </Button>
                    {page + 1}
                    <Button
                      aria-label="Siguiente"
                      disabled={
                        (data.licenses[0]?.matches ?? 0) <= (page + 1) * 30
                      }
                      onClick={() => setPage(page + 1)}
                    >
                      <ChevronRight size={16} />
                    </Button>
                  </footer>
                </Card>
                <Card
                  className="sheet license-detail"
                  aria-label="Detalle de licencia"
                >
                  {l && detail ? (
                    <>
                      <BackLink
                        onClick={() => {
                          setMobile(false);
                          requestAnimationFrame(() =>
                            document
                              .querySelector<HTMLElement>(
                                ".item[data-active=true]",
                              )
                              ?.focus(),
                          );
                        }}
                      >
                        <ChevronLeft size={17} /> Volver al listado
                      </BackLink>
                      <div className="line">
                        <h2 ref={detailTitle} tabIndex={-1}>
                          {l.customer}
                        </h2>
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
                      <Capacity
                        license={l}
                        devices={detail.devices}
                        filter={deviceFilter}
                        onFilter={(v) => {
                          setTab("Equipos");
                          setDeviceFilter(v);
                        }}
                      />
                      <div className="actions">
                        {edit && state(l) === "active" && action("invite")}
                        {edit &&
                          state(l) === "active" &&
                          (owner || !l.target_seats) &&
                          action("resize")}
                        {edit && (owner || l.expires_at) && action("renew")}
                      </div>
                      <Tabs
                        tabs={["Equipos", "Actividad", "Gestión"]}
                        value={tab}
                        onChange={setTab}
                      />
                      {tab === "Equipos" && (
                        <>
                          {!detail.devices.length && (
                            <p>Sin equipos registrados.</p>
                          )}
                          {detail.devices
                            .filter(
                              (d) =>
                                deviceFilter === "Todos" ||
                                d.state ===
                                  (
                                    {
                                      "En uso": "active",
                                      Reservados: "retiring",
                                      Pendientes: "pending",
                                    } as Record<string, string>
                                  )[deviceFilter],
                            )
                            .sort(
                              (a, b) =>
                                Number(b.state === "pending") -
                                Number(a.state === "pending"),
                            )
                            .map((d) => (
                              <article key={d.id}>
                                <div className="line">
                                  <b>
                                    {d.platform === "windows" ? (
                                      <Monitor size={18} />
                                    ) : (
                                      <Laptop size={18} />
                                    )}{" "}
                                    {d.alias} ·{" "}
                                    {d.platform === "windows"
                                      ? "Windows"
                                      : "macOS"}
                                  </b>
                                  <Badge value={d.state} />
                                </div>
                                <small>
                                  {d.id.slice(0, 8)} · Último contacto{" "}
                                  {date(d.last_seen)}
                                </small>
                                {d.state === "pending" && d.pending_until && (
                                  <small>
                                    Solicitud válida hasta{" "}
                                    {date(d.pending_until)}
                                  </small>
                                )}
                                {d.state === "pending" &&
                                  l.used >= (l.target_seats ?? l.seats) && (
                                    <small>
                                      Sin plazas disponibles. Revisa las
                                      reservas o amplía la capacidad.
                                    </small>
                                  )}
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
                                  {edit &&
                                    state(l) === "active" &&
                                    d.state === "pending" && (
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
                          <div className="event-filters">
                            <label>
                              Tipo de evento
                              <Select
                                aria-label="Tipo de evento"
                                value={history.event ?? ""}
                                onChange={(e) =>
                                  load(query, page, l.id, {
                                    ...history,
                                    event: e.target.value,
                                    pages: [],
                                  })
                                }
                              >
                                <Option value="">Todos</Option>
                                {[
                                  "issue",
                                  "invite",
                                  "register",
                                  "approve",
                                  "reject",
                                  "retire",
                                  "renew",
                                  "resize",
                                  "policy",
                                  "suspend",
                                  "resume",
                                  "revoke",
                                  "cancelInvites",
                                  "release",
                                  "resize_applied",
                                ].map((k) => (
                                  <Option key={k} value={k}>
                                    {labels[k]}
                                  </Option>
                                ))}
                              </Select>
                            </label>
                            <label>
                              Día local
                              <Field
                                type="date"
                                aria-label="Día local"
                                value={history.day ?? ""}
                                onChange={(e) =>
                                  load(query, page, l.id, {
                                    ...history,
                                    day: e.target.value,
                                    pages: [],
                                  })
                                }
                              />
                            </label>
                            <label>
                              Actividad por equipo
                              <Select
                                value={history.binding ?? ""}
                                onChange={(e) =>
                                  load(query, page, l.id, {
                                    ...history,
                                    binding: e.target.value || undefined,
                                    pages: [],
                                  })
                                }
                              >
                                <Option value="">Toda la licencia</Option>
                                {detail.devices.map((d) => (
                                  <Option key={d.id} value={d.id}>
                                    {d.alias} · {d.id.slice(0, 8)}
                                  </Option>
                                ))}
                              </Select>
                            </label>
                          </div>
                          <small>
                            Zona horaria ·{" "}
                            {Intl.DateTimeFormat().resolvedOptions().timeZone}
                          </small>
                          {history.binding && (
                            <small>
                              Solo acciones directas sobre el equipo. Selecciona
                              toda la licencia para ver cambios generales.
                            </small>
                          )}
                          {(history.pages.length > 0 || detail.more) && (
                            <div className="actions">
                              <Button
                                disabled={!history.pages.length}
                                onClick={() =>
                                  load(query, page, l.id, {
                                    ...history,
                                    pages: history.pages.slice(0, -1),
                                  })
                                }
                              >
                                Más recientes
                              </Button>
                              <Button
                                disabled={!detail.more}
                                onClick={() =>
                                  load(query, page, l.id, {
                                    ...history,
                                    pages: [
                                      ...history.pages,
                                      detail.events[detail.events.length - 1]
                                        .id,
                                    ],
                                  })
                                }
                              >
                                Anteriores
                              </Button>
                            </div>
                          )}
                          {!detail.events.length && (
                            <p>Sin actividad para estos filtros.</p>
                          )}
                          {detail.events.map((e) => (
                            <article className="event" key={e.id}>
                              <b>
                                {labels[e.action] ?? "Actividad registrada"} · #
                                {e.id}
                              </b>
                              <small>
                                <time
                                  title={new Date(e.occurred_at).toUTCString()}
                                >
                                  {date(e.occurred_at)}
                                </time>{" "}
                                · {e.actor}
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
                </Card>
              </div>
            </>
          )}
        </main>
      </div>
      <Dialog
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
          <Button
            aria-label="Cerrar"
            disabled={busy}
            onClick={() => modal.current?.close()}
          >
            <X size={16} />
          </Button>
        </div>
        {code ? (
          <>
            <p>
              Válida durante 24 horas para un único equipo. Solo se muestra una
              vez.
            </p>
            <code>{code}</code>
            {formError && <p role="alert">{formError}</p>}
            <Button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(code);
                  setCopied(true);
                } catch {
                  setFormError("Selecciona el código y cópialo manualmente.");
                }
              }}
            >
              <Copy size={16} />
              {copied ? "Copiada" : "Copiar invitación"}
            </Button>
          </>
        ) : (
          dialog && (
            <form onSubmit={submit}>
              <div hidden={!!review}>
                {kind === "cancelInvites" && (
                  <p>
                    Se anularán todas las invitaciones sin consumir de esta
                    licencia.
                  </p>
                )}
                {kind === "issue" ? (
                  <>
                    <label>
                      Cliente
                      <Field name="customer" required maxLength={100} />
                    </label>
                  </>
                ) : (
                  <p>
                    {dialog.license?.customer} ·{" "}
                    {dialog.license?.id.slice(0, 8)} {dialog.device?.alias}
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
                    <Field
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
                      ? "Plaza reservada hasta " +
                        date(dialog.device.held_until)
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
                    <Field required pattern={dialog.license?.id.slice(0, 8)} />
                  </label>
                )}
                <label>
                  Motivo
                  <Field name="reason" required minLength={3} maxLength={240} />
                </label>
              </div>
              {review && (
                <section className="review">
                  <h3 tabIndex={-1}>Revisa antes de firmar</h3>
                  <p>
                    {dialog.license?.customer ?? String(review.customer)} ·{" "}
                    {dialog.license?.id.slice(0, 8)}
                  </p>
                  {dialog.device && (
                    <p>
                      {dialog.device.alias} · {dialog.device.platform}
                    </p>
                  )}
                  {review.seats != null && (
                    <p>
                      Plazas ·{" "}
                      {dialog.license ? dialog.license.seats + " → " : ""}
                      {String(review.seats)}
                    </p>
                  )}
                  {review.hours != null && (
                    <p>
                      {String(review.hours)} h sin conexión ·{" "}
                      {review.manual ? "Manual" : "Automática"}
                    </p>
                  )}
                  {"end" in review && (
                    <p>
                      {review.end
                        ? date(String(review.end)) +
                          " · " +
                          Intl.DateTimeFormat().resolvedOptions().timeZone
                        : "Sin caducidad"}
                    </p>
                  )}
                  {Array.isArray(review.retire) &&
                    review.retire.map((id) => (
                      <p key={id}>
                        Retirar ·{" "}
                        {detail?.devices.find((d) => d.id === id)?.alias}
                      </p>
                    ))}
                  <p>Motivo · {String(review.reason)}</p>
                  {kind === "revoke" && <strong>Revocación definitiva</strong>}
                  {kind === "cancelInvites" && (
                    <strong>
                      Se anularán todas las invitaciones pendientes.
                    </strong>
                  )}
                  {kind === "approve" && dialog.license && (
                    <p>
                      Plazas libres tras aprobar ·{" "}
                      {Math.max(
                        0,
                        (dialog.license.target_seats ?? dialog.license.seats) -
                          dialog.license.used -
                          1,
                      )}
                    </p>
                  )}
                  {kind === "retire" && dialog.device?.reserved && (
                    <p>
                      Plaza reservada hasta {date(dialog.device.held_until)}
                    </p>
                  )}
                  <Button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setReview(undefined);
                      setDialog({ ...dialog, op: crypto.randomUUID() });
                    }}
                  >
                    Editar datos
                  </Button>
                </section>
              )}
              {formError && <p role="alert">{formError}</p>}
              {updates && (
                <p role="alert">
                  {updates} Cierra el diálogo antes de continuar.
                </p>
              )}
              <Button disabled={busy || !!updates} className="primary">
                {busy
                  ? "Confirmando con tu llave…"
                  : review
                    ? "Confirmar"
                    : "Revisar"}
                <ArrowRight size={16} />
              </Button>
            </form>
          )
        )}
      </Dialog>
    </>
  );
}

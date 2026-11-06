import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Filter,
  History,
  Layers,
  List,
  LoaderCircle,
  MoreHorizontal,
  GripVertical,
  Plus,
  Printer,
  Search,
  Settings as SettingsIcon,
  ShieldCheck,
  Wallet,
  X,
} from "lucide-react";
import { api, call, previewOnly, desktop } from "./api";
import { Check, ErrorMessage } from "./components";
import { dateLabel, money, monthRange, parseMoney, today } from "./money";
import { EntryForm, kindLabels, sign } from "./EntryForm";
import Setup from "./Setup";
import { SettingsPanel, HistoryPanel } from "./SettingsPanel";
import { useUpdater } from "./useUpdater";
const Reports = lazy(() =>
  import("./Reports").then((module) => ({ default: module.Reports })),
);
import type { Book, Entry, EntryView, Kind, Query } from "./types";
const initialQuery = (): Query => ({
  ...monthRange(),
  text: "",
  boxes: [],
  kind: "",
  category: "",
  min_cents: "",
  max_cents: "",
  include_voided: false,
  show_empty: false,
});
type Editor = {
  entry?: Entry;
  kind: Kind;
  date: string;
  beforeId?: string;
  afterId?: string;
};
export default function App() {
  const [query, setQuery] = useState<Query>(initialQuery);
  const [book, setBook] = useState<Book | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [detailed, setDetailed] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filters, setFilters] = useState(false);
  const [search, setSearch] = useState("");
  const [min, setMin] = useState("");
  const [max, setMax] = useState("");
  const [settings, setSettings] = useState(false);
  const [history, setHistory] = useState<{ id: string | null } | null>(null);
  const [reports, setReports] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [activeDate, setActiveDate] = useState(today());
  const [menu, setMenu] = useState<string | null>(null);
  const [backupDir, setBackupDir] = useState("");
  const [undo, setUndo] = useState<Entry | null>(null);
  const [mutating, setMutating] = useState(false);
  const updater = useUpdater(!!book?.settings?.check_updates);
  useEffect(() => {
    if (updater.status.phase === "available")
      setNotice(
        `Nexora ${updater.status.version} está disponible. Abre Ajustes → Aplicación para descargarla.`,
      );
  }, [updater.status.phase, updater.status.version]);
  const request = useRef(0);
  const drag = useRef<EntryView | null>(null);
  const load = useCallback(async () => {
    const id = ++request.current;
    setBusy(true);
    try {
      const next = await api.book(query);
      if (id === request.current) {
        setBook(next);
        setError("");
      }
    } catch (e) {
      if (id === request.current) setError(String(e).replace(/^Error: /, ""));
    } finally {
      if (id === request.current) setBusy(false);
    }
  }, [query]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    call<string>("default_backup_dir")
      .then(setBackupDir)
      .catch(() => {});
  }, []);
  useEffect(() => {
    const timer = setTimeout(
      () => setQuery((q) => ({ ...q, text: search })),
      250,
    );
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 6000);
    return () => clearTimeout(timer);
  }, [notice]);
  const openEntry = useCallback(
    (kind: Kind = "collection", date = activeDate) => {
      setMenu(null);
      setEditor({ kind, date });
    },
    [activeDate],
  );
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        document.getElementById("search")?.focus();
      }
      if (e.altKey && e.key.toLowerCase() === "e") {
        e.preventDefault();
        openEntry("collection");
      }
      if (e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        openEntry("expense");
      }
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [openEntry]);
  const contentFiltered = !!(
    query.text ||
    query.boxes.length ||
    query.kind ||
    query.category ||
    query.min_cents ||
    query.max_cents ||
    query.include_voided
  );
  const editingBlocked = previewOnly || busy || mutating || updater.locked;
  async function saved(again: boolean, updated: Book, date: string) {
    ++request.current;
    setBook(updated);
    setBusy(false);
    setError("");
    setExpanded((previous) => new Set([...previous, date]));
    setActiveDate(date);
    setNotice("Movimiento guardado. El saldo está actualizado.");
    if (!again) setEditor(null);
  }
  async function voidEntry(e: Entry, voided = true) {
    setMenu(null);
    if (
      voided &&
      !window.confirm(`¿Anular «${e.concept}»? Se conservará en el historial.`)
    )
      return;
    setMutating(true);
    try {
      await api.mutate({
        type: "void_entry",
        id: e.id,
        version: e.version,
        voided,
      });
      await load();
      setUndo(voided ? { ...e, version: e.version + 1 } : null);
      setNotice(voided ? "Movimiento anulado." : "Movimiento recuperado.");
    } catch (e) {
      setError(String(e));
    } finally {
      setMutating(false);
    }
  }
  async function move(e: Entry, target: string, after = false) {
    if (contentFiltered || mutating) return;
    setMenu(null);
    setMutating(true);
    try {
      await api.mutate({
        type: "move_entry",
        id: e.id,
        version: e.version,
        before_id: after ? null : target,
        after_id: after ? target : null,
      });
      await load();
      setNotice("Orden actualizado.");
    } catch (e) {
      setError(String(e));
    } finally {
      setMutating(false);
    }
  }
  function toggleDay(date: string) {
    setActiveDate(date);
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(date) ? next.delete(date) : next.add(date);
      return next;
    });
  }
  function toggle(ids: string[]) {
    setSelected((prev) => {
      const next = new Set(prev);
      const all = ids.every((id) => next.has(id));
      ids.forEach((id) => (all ? next.delete(id) : next.add(id)));
      return next;
    });
  }
  function clearFilters() {
    setSearch("");
    setMin("");
    setMax("");
    setQuery((q) => ({ ...initialQuery(), from: q.from, to: q.to }));
  }
  function period(name: string) {
    const d = new Date();
    const key = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    let range = { from: "", to: "" };
    if (name === "today") range = { from: today(), to: today() };
    if (name === "yesterday") {
      d.setDate(d.getDate() - 1);
      range = { from: key(d), to: key(d) };
    }
    if (name === "week") {
      const day = (d.getDay() + 6) % 7;
      d.setDate(d.getDate() - day);
      const start = key(d);
      d.setDate(d.getDate() + 6);
      range = { from: start, to: key(d) };
    }
    if (name === "month") range = monthRange();
    if (name === "previous") {
      d.setMonth(d.getMonth() - 1, 1);
      range = monthRange(key(d).slice(0, 7));
    }
    setQuery((q) => ({ ...q, ...range }));
  }
  function changeMonth(offset: number) {
    const d = new Date(`${query.from || today()}T12:00:00`);
    d.setMonth(d.getMonth() + offset, 1);
    setQuery((q) => ({
      ...q,
      ...monthRange(
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
      ),
    }));
  }
  if (!book && busy)
    return (
      <div className="loading-screen">
        <img src="/app-icon.png" alt="" />
        <LoaderCircle className="spin" />
        <p>Abriendo tu libro…</p>
      </div>
    );
  if (!book)
    return (
      <div className="fatal">
        <h1>No se ha podido abrir el libro</h1>
        <ErrorMessage error={error} />
        <button className="button primary" onClick={load}>
          Volver a intentar
        </button>
        <button
          className="button secondary"
          onClick={async () => {
            try {
              const { open } = await import("@tauri-apps/plugin-dialog");
              const path = await open({
                multiple: false,
                filters: [{ name: "Copia de Nexora", extensions: ["sqlite"] }],
              });
              if (
                typeof path === "string" &&
                window.confirm(
                  "¿Recuperar el libro desde esta copia? Los archivos anteriores se conservarán.",
                )
              ) {
                await call("recover_book", { path });
                await load();
              }
            } catch (e) {
              setError(String(e));
            }
          }}
        >
          Recuperar una copia
        </button>
      </div>
    );
  if (!book.settings)
    return <Setup defaultDirectory={backupDir} onDone={load} />;
  const t = book.totals;
  const periodName =
    query.from && query.to && query.from.slice(0, 7) === query.to.slice(0, 7)
      ? dateLabel(query.from, { month: "long", year: "numeric" })
      : query.from || query.to
        ? "Periodo personalizado"
        : "Todo el historial";
  const groupedTitle = query.boxes.length
    ? `Recaudación de ${query.boxes.map((id) => book.boxes.find((b) => b.id === id)?.name).join(" + ")}`
    : "";
  const visibleIds = book.entries.filter((e) => !e.voided).map((e) => e.id);
  return (
    <div
      className="app-shell"
      onClick={() => {
        if (menu) setMenu(null);
      }}
    >
      <header className="topbar">
        <a href="#" className="brand" onClick={(e) => e.preventDefault()}>
          <img src="/app-icon.png" alt="" />
          <span>
            NEXORA<small>Control de cajas y tesorería</small>
          </span>
        </a>
        <div className="topbar-right">
          <span className="local-status">
            <span />
            Guardado en este equipo
          </span>
          <span className="topbar-divider" />
          <span className="business-avatar">
            {book.settings.business.slice(0, 1).toUpperCase()}
          </span>
          <span className="business-name">{book.settings.business}</span>
          <button
            className="icon-button"
            title="Ajustes"
            aria-label="Ajustes"
            onClick={() => setSettings(true)}
          >
            <SettingsIcon size={20} />
          </button>
        </div>
      </header>
      <main className="workspace">
        {previewOnly && (
          <div className="preview-banner">
            Vista de demostración · abre la aplicación de escritorio para
            registrar tus datos.
          </div>
        )}
        <div className="page-heading">
          <div>
            <div className="eyebrow">
              <span className="dot" />
              FONDO GENERAL · EFECTIVO
            </div>
            <h1>Libro de caja</h1>
            <p>Tu recaudación y tus gastos, al día.</p>
          </div>
          <div className="heading-actions">
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => setReports(true)}
            >
              <Printer size={18} />
              Imprimir / Exportar
            </button>
            <button
              className="button secondary outgoing-button"
              disabled={editingBlocked}
              title="Alt + S"
              onClick={() => openEntry("expense")}
            >
              <ArrowUpRight size={18} />
              Salida
            </button>
            <button
              className="button primary"
              disabled={editingBlocked}
              title="Alt + E"
              onClick={() => openEntry("collection")}
            >
              <Plus size={19} />
              Entrada
            </button>
          </div>
        </div>
        <ErrorMessage error={error} />
        {book.backup_error && (
          <div className="error" role="alert">
            No se ha podido crear la copia automática. {book.backup_error}
            <button className="text-button" onClick={() => setSettings(true)}>
              Revisar copias
            </button>
          </div>
        )}
        <section
          className="summary-grid"
          aria-label="Resumen del fondo general"
        >
          <Summary
            label="Saldo inicial del periodo"
            amount={t.opening_cents}
            icon={<Wallet size={19} />}
            help="Efectivo antes del primer día"
          />
          <Summary
            label="Entradas del periodo"
            amount={t.income_cents}
            icon={<ArrowDownLeft size={20} />}
            help="Recaudaciones y otras entradas"
            tone="green"
          />
          <Summary
            label="Salidas del periodo"
            amount={t.outgoing_cents}
            icon={<ArrowUpRight size={20} />}
            help="Gastos y otras salidas"
            tone="red"
          />
          <Summary
            label="Saldo final del periodo"
            amount={t.closing_cents}
            icon={<Layers size={20} />}
            help={
              t.adjustment_cents !== "0"
                ? `Incluye ajustes: ${money(t.adjustment_cents)}`
                : "Efectivo al cierre del periodo"
            }
            tone="dark"
          />
        </section>
        <section className="book-card">
          <div className="book-toolbar">
            <div className="period-switch">
              <button
                className="icon-button"
                aria-label="Mes anterior"
                onClick={() => changeMonth(-1)}
              >
                <ChevronLeft size={18} />
              </button>
              <label className="month-label">
                <CalendarDays size={18} />
                <span>{periodName}</span>
                <input
                  aria-label="Seleccionar mes"
                  type="month"
                  value={query.from.slice(0, 7)}
                  onChange={(e) => {
                    if (e.target.value)
                      setQuery((q) => ({
                        ...q,
                        ...monthRange(e.target.value),
                      }));
                  }}
                />
              </label>
              <button
                className="icon-button"
                aria-label="Mes siguiente"
                onClick={() => changeMonth(1)}
              >
                <ChevronRight size={18} />
              </button>
              <button
                className="button small secondary"
                onClick={() => period("today")}
              >
                Hoy
              </button>
            </div>
            <div className="toolbar-right">
              <div className="search">
                <Search size={17} />
                <input
                  id="search"
                  aria-label="Buscar movimientos"
                  placeholder="Buscar un movimiento…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                {search && (
                  <button
                    className="icon-button"
                    aria-label="Borrar búsqueda"
                    onClick={() => setSearch("")}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
              <button
                className={`button small ${filters || contentFiltered ? "active-filter" : "secondary"}`}
                onClick={() => setFilters(!filters)}
              >
                <Filter size={16} />
                Filtros{contentFiltered && <span className="filter-dot" />}
              </button>
              <div className="view-switch">
                <button
                  aria-label="Resumen diario"
                  title="Resumen diario"
                  className={!detailed ? "active" : ""}
                  onClick={() => setDetailed(false)}
                >
                  <Layers size={16} />
                </button>
                <button
                  aria-label="Libro detallado"
                  title="Libro detallado"
                  className={detailed ? "active" : ""}
                  onClick={() => setDetailed(true)}
                >
                  <List size={17} />
                </button>
              </div>
            </div>
          </div>
          {filters && (
            <div className="filter-panel">
              <div className="period-presets">
                {[
                  ["today", "Hoy"],
                  ["yesterday", "Ayer"],
                  ["week", "Esta semana"],
                  ["month", "Este mes"],
                  ["previous", "Mes anterior"],
                  ["all", "Todo el historial"],
                ].map(([id, label]) => (
                  <button className="chip" key={id} onClick={() => period(id)}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="filter-grid">
                <label>
                  Desde
                  <input
                    type="date"
                    value={query.from}
                    onChange={(e) =>
                      setQuery({ ...query, from: e.target.value })
                    }
                  />
                </label>
                <label>
                  Hasta
                  <input
                    type="date"
                    value={query.to}
                    onChange={(e) => setQuery({ ...query, to: e.target.value })}
                  />
                </label>
                <label>
                  Clase
                  <select
                    value={query.kind}
                    onChange={(e) =>
                      setQuery({ ...query, kind: e.target.value })
                    }
                  >
                    <option value="">Todas las clases</option>
                    {Object.entries(kindLabels).map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Categoría
                  <select
                    value={query.category}
                    onChange={(e) =>
                      setQuery({ ...query, category: e.target.value })
                    }
                  >
                    <option value="">Todas</option>
                    {book.categories.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Importe mínimo (€)
                  <input
                    inputMode="decimal"
                    value={min}
                    onChange={(e) => setMin(e.target.value)}
                    onBlur={() => {
                      try {
                        setQuery({
                          ...query,
                          min_cents: min ? parseMoney(min, true) : "",
                        });
                      } catch (e) {
                        setError(String(e));
                      }
                    }}
                  />
                </label>
                <label>
                  Importe máximo (€)
                  <input
                    inputMode="decimal"
                    value={max}
                    onChange={(e) => setMax(e.target.value)}
                    onBlur={() => {
                      try {
                        setQuery({
                          ...query,
                          max_cents: max ? parseMoney(max, true) : "",
                        });
                      } catch (e) {
                        setError(String(e));
                      }
                    }}
                  />
                </label>
              </div>
              <div className="filter-boxes">
                <span>Procedencia</span>
                {book.boxes.map((b) => (
                  <label
                    key={b.id}
                    className={`chip ${query.boxes.includes(b.id) ? "chosen" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={query.boxes.includes(b.id)}
                      onChange={() =>
                        setQuery({
                          ...query,
                          boxes: query.boxes.includes(b.id)
                            ? query.boxes.filter((id) => id !== b.id)
                            : [...query.boxes, b.id],
                        })
                      }
                    />
                    {b.name}
                  </label>
                ))}
              </div>
              <div className="filter-bottom">
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={query.include_voided}
                    onChange={(e) =>
                      setQuery({ ...query, include_voided: e.target.checked })
                    }
                  />
                  Mostrar anulados
                </label>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={query.show_empty}
                    onChange={(e) =>
                      setQuery({ ...query, show_empty: e.target.checked })
                    }
                  />
                  Mostrar días sin movimientos
                </label>
                <button className="text-button" onClick={clearFilters}>
                  Limpiar filtros
                </button>
              </div>
            </div>
          )}
          {contentFiltered && (
            <div className="query-summary">
              <Filter size={16} />
              <div>
                <strong>{groupedTitle || "Totales de la consulta"}</strong>
                <span>
                  Entradas atribuibles: {money(t.query_income_cents)} · Salidas:{" "}
                  {money(t.query_outgoing_cents)}
                  {t.pending_count > 0 &&
                    ` · ${t.pending_count} agrupaciones sin desglose`}
                </span>
              </div>
              <button className="text-button" onClick={clearFilters}>
                Limpiar filtros
              </button>
            </div>
          )}
          <div className="table-caption">
            <div>
              <strong>{detailed ? "Libro detallado" : "Resumen diario"}</strong>
              <span>
                {book.days.length} días · {visibleIds.length} movimientos
              </span>
              {busy && <LoaderCircle size={14} className="spin" />}
            </div>
            <button
              className="text-button"
              onClick={() => {
                if (expanded.size || detailed) {
                  setExpanded(new Set());
                  setDetailed(false);
                } else setExpanded(new Set(book.days.map((d) => d.date)));
              }}
            >
              {expanded.size || detailed ? "Contraer todos" : "Expandir todos"}
              <ChevronDown size={14} />
            </button>
          </div>
          <div className="table-scroll">
            <table className="cashbook">
              <thead>
                <tr>
                  <th className="select-col">
                    <Check
                      checked={
                        visibleIds.length > 0 &&
                        visibleIds.every((id) => selected.has(id))
                      }
                      partial={
                        visibleIds.some((id) => selected.has(id)) &&
                        !visibleIds.every((id) => selected.has(id))
                      }
                      onChange={() => toggle(visibleIds)}
                      label="Seleccionar todos los movimientos visibles"
                    />
                  </th>
                  <th>FECHA / CONCEPTO</th>
                  <th className="origin-col">PROCEDENCIA</th>
                  <th className="number">DEBE · ENTRADAS</th>
                  <th className="number">HABER · SALIDAS</th>
                  <th className="number">SALDO REAL</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {book.days.map((day) => {
                  const entries = book.entries.filter(
                    (e) => e.date === day.date,
                  );
                  const ids = entries.filter((e) => !e.voided).map((e) => e.id);
                  const opened = detailed || expanded.has(day.date);
                  return (
                    <DayRows
                      key={day.date}
                      day={day}
                      entries={entries}
                      opened={opened}
                      selected={selected}
                      ids={ids}
                      book={book}
                      menu={menu}
                      disabled={editingBlocked}
                      contentFiltered={contentFiltered}
                      toggle={() => toggle(ids)}
                      toggleDay={() => toggleDay(day.date)}
                      toggleEntry={(id) => toggle([id])}
                      onAdd={() => openEntry("collection", day.date)}
                      onMenu={(id) => setMenu(menu === id ? null : id)}
                      onEdit={(entry) => {
                        setMenu(null);
                        setEditor({
                          entry,
                          kind: entry.kind,
                          date: entry.date,
                        });
                      }}
                      onInsert={(entry, after) => {
                        setMenu(null);
                        setEditor({
                          kind: "expense",
                          date: entry.date,
                          ...(after
                            ? { afterId: entry.id }
                            : { beforeId: entry.id }),
                        });
                      }}
                      onHistory={(id) => {
                        setMenu(null);
                        setHistory({ id });
                      }}
                      onVoid={voidEntry}
                      onMove={move}
                      drag={drag}
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
          {!book.days.length && (
            <div className="empty-state">
              <div className="empty-icon">
                <Wallet size={28} />
              </div>
              <h3>
                {contentFiltered
                  ? "No hay movimientos con estos filtros"
                  : "Tu libro está listo"}
              </h3>
              <p>
                {contentFiltered
                  ? "Prueba con otras fechas o limpia los filtros."
                  : "Registra la primera recaudación o salida. Nexora se encarga de los saldos."}
              </p>
              {contentFiltered ? (
                <button className="button secondary" onClick={clearFilters}>
                  Limpiar filtros
                </button>
              ) : (
                <button
                  className="button primary"
                  disabled={editingBlocked}
                  onClick={() => openEntry("collection")}
                >
                  <Plus size={17} />
                  Registrar primera entrada
                </button>
              )}
            </div>
          )}
          <div className="book-footer">
            <span>
              <ShieldCheck size={15} />
              Los cambios conservan su historial.
            </span>
            <button
              className="text-button"
              disabled={editingBlocked}
              onClick={() => openEntry("adjustment_positive")}
            >
              Ajustar el fondo
              <ArrowRight size={14} />
            </button>
          </div>
        </section>
        <footer className="workspace-footer">
          <span>
            <span className="dot" />
            Sin bloqueos de días · saldos automáticos
          </span>
          <span>Alt + E: entrada · Alt + S: salida · Ctrl + F: buscar</span>
        </footer>
      </main>
      {selected.size > 0 && (
        <div className="selection-bar">
          <CheckCircle2 size={20} />
          <strong>{selected.size} movimientos seleccionados</strong>
          <span>La selección se conserva al cambiar de periodo.</span>
          <button className="button primary" onClick={() => setReports(true)}>
            <Printer size={17} />
            Preparar informe
          </button>
          <button
            className="icon-button"
            aria-label="Quitar selección"
            onClick={() => setSelected(new Set())}
          >
            <X size={19} />
          </button>
        </div>
      )}
      {notice && (
        <div className="toast" role="status">
          <CheckCircle2 size={19} />
          {notice}
          {undo && (
            <button
              className="text-button"
              disabled={mutating}
              onClick={() => voidEntry(undo, false)}
            >
              Deshacer
            </button>
          )}
          <button
            className="icon-button"
            aria-label="Cerrar notificación"
            onClick={() => setNotice("")}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {editor && (
        <EntryForm
          key={
            editor.entry?.id ??
            `${editor.kind}-${editor.date}-${editor.beforeId ?? editor.afterId ?? ""}`
          }
          book={book}
          initial={editor.entry}
          kind={editor.kind}
          date={editor.date}
          beforeId={editor.beforeId}
          afterId={editor.afterId}
          onClose={() => setEditor(null)}
          onSaved={saved}
          onRefresh={load}
        />
      )}
      {settings && (
        <SettingsPanel
          book={book}
          onClose={() => setSettings(false)}
          onSaved={load}
          onHistory={() => setHistory({ id: null })}
          updater={updater}
        />
      )}
      {history && (
        <HistoryPanel
          id={history.id}
          book={book}
          onClose={() => setHistory(null)}
        />
      )}
      {reports && (
        <Suspense
          fallback={
            <div className="toast" role="status">
              Preparando informes…
            </div>
          }
        >
          <Reports
            book={book}
            selected={[...selected]}
            onClose={() => setReports(false)}
            onExported={(message) => setNotice(message)}
          />
        </Suspense>
      )}
    </div>
  );
}
function Summary({
  label,
  amount,
  help,
  icon,
  tone = "",
}: {
  label: string;
  amount: string;
  help: string;
  icon: React.ReactNode;
  tone?: string;
}) {
  return (
    <article className={`summary-card ${tone}`}>
      <div>
        <span>{label}</span>
        <span className="summary-icon">{icon}</span>
      </div>
      <strong>{money(amount)}</strong>
      <p>{help}</p>
    </article>
  );
}
function DayRows({
  day,
  entries,
  opened,
  selected,
  ids,
  book,
  menu,
  disabled,
  contentFiltered,
  toggle,
  toggleDay,
  toggleEntry,
  onAdd,
  onMenu,
  onEdit,
  onInsert,
  onHistory,
  onVoid,
  onMove,
  drag,
}: {
  day: Book["days"][number];
  entries: EntryView[];
  opened: boolean;
  selected: Set<string>;
  ids: string[];
  book: Book;
  menu: string | null;
  disabled: boolean;
  contentFiltered: boolean;
  toggle: () => void;
  toggleDay: () => void;
  toggleEntry: (id: string) => void;
  onAdd: () => void;
  onMenu: (id: string) => void;
  onEdit: (entry: Entry) => void;
  onInsert: (entry: Entry, after: boolean) => void;
  onHistory: (id: string) => void;
  onVoid: (entry: Entry, voided?: boolean) => void;
  onMove: (entry: Entry, target: string, after?: boolean) => void;
  drag: React.MutableRefObject<EntryView | null>;
}) {
  const [dropTarget, setDropTarget] = useState<{
    id: string;
    after: boolean;
  } | null>(null);
  return (
    <>
      <tr className={`day-row ${opened ? "opened" : ""}`}>
        <td>
          <Check
            checked={ids.length > 0 && ids.every((id) => selected.has(id))}
            partial={
              ids.some((id) => selected.has(id)) &&
              !ids.every((id) => selected.has(id))
            }
            onChange={toggle}
            label={`Seleccionar día ${day.date}`}
          />
        </td>
        <td>
          <button className="day-toggle" onClick={toggleDay}>
            <ChevronRight size={17} className={opened ? "turn" : ""} />
            <span>
              {dateLabel(day.date, {
                weekday: "short",
                day: "2-digit",
                month: "short",
              })}
            </span>
            {day.date === today() && <small>Hoy</small>}
            <em>{day.count} mov.</em>
          </button>
        </td>
        <td className="origin-col">
          <span className="day-description">
            {opened
              ? "Saldo al inicio: " + money(day.opening_cents)
              : "Resumen de la jornada"}
          </span>
        </td>
        <td className="number income">{money(day.income_cents)}</td>
        <td className="number outgoing">{money(day.outgoing_cents)}</td>
        <td className="number balance">
          {money(day.closing_cents)}
          {day.adjustment_cents !== "0" && (
            <small>Ajustes {money(day.adjustment_cents)}</small>
          )}
        </td>
        <td>
          <button
            className="icon-button"
            aria-label={`Añadir movimiento al ${day.date}`}
            disabled={disabled}
            onClick={onAdd}
          >
            <Plus size={17} />
          </button>
        </td>
      </tr>
      {opened &&
        entries.map((e, index) => (
          <tr
            key={e.id}
            className={`movement-row ${e.voided ? "voided" : ""} ${selected.has(e.id) ? "selected" : ""} ${dropTarget?.id === e.id ? (dropTarget.after ? "drop-after" : "drop-before") : ""}`}
            draggable={!contentFiltered && !e.voided && !disabled}
            onDragStart={(event) => {
              drag.current = e;
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", e.id);
              event.currentTarget.classList.add("dragging");
            }}
            onDragEnd={(event) => {
              drag.current = null;
              setDropTarget(null);
              event.currentTarget.classList.remove("dragging");
            }}
            onDragOver={(event) => {
              if (
                drag.current?.date === e.date &&
                drag.current.id !== e.id &&
                !contentFiltered &&
                !e.voided &&
                !disabled
              ) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                const bounds = event.currentTarget.getBoundingClientRect();
                setDropTarget({
                  id: e.id,
                  after: event.clientY > bounds.top + bounds.height / 2,
                });
              }
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (
                drag.current &&
                drag.current.id !== e.id &&
                drag.current.date === e.date
              )
                onMove(
                  drag.current,
                  e.id,
                  dropTarget?.id === e.id ? dropTarget.after : false,
                );
              drag.current = null;
              setDropTarget(null);
            }}
          >
            <td>
              <input
                aria-label={`Seleccionar ${e.concept}`}
                type="checkbox"
                disabled={e.voided}
                checked={selected.has(e.id)}
                onChange={() => toggleEntry(e.id)}
              />
            </td>
            <td>
              <div className="movement-concept">
                <span
                  className={`drag-handle ${contentFiltered || e.voided || disabled ? "inactive" : ""}`}
                  title={
                    contentFiltered
                      ? "Limpia los filtros para reordenar"
                      : "Arrastra para cambiar el orden dentro del día"
                  }
                  aria-label={`Arrastrar ${e.concept}`}
                >
                  <GripVertical size={17} />
                </span>
                <span
                  className={`movement-symbol ${sign(e.kind) > 0 ? "in" : "out"}`}
                >
                  {sign(e.kind) > 0 ? (
                    <ArrowDownLeft size={16} />
                  ) : (
                    <ArrowUpRight size={16} />
                  )}
                </span>
                <button
                  className="concept-button"
                  disabled={e.voided || disabled}
                  onClick={() => onEdit(e)}
                >
                  <strong>{e.concept}</strong>
                  <small>
                    {e.position}. {kindLabels[e.kind]}
                    {e.category && ` · ${e.category}`}
                    {e.voided && " · Anulado"}
                  </small>
                </button>
              </div>
            </td>
            <td className="origin-col">
              <div className="origin-tags">
                {e.boxes.length ? (
                  e.boxes.map((id) => (
                    <span key={id}>
                      {book.boxes.find((b) => b.id === id)?.name ?? id}
                    </span>
                  ))
                ) : (
                  <span className="general-tag">Fondo general</span>
                )}
              </div>
              {e.pending && (
                <small className="pending-label">Sin desglose</small>
              )}
            </td>
            <td className="number">
              {sign(e.kind) > 0 ? money(e.query_cents) : "—"}
            </td>
            <td className="number">
              {sign(e.kind) < 0 ? money(e.query_cents) : "—"}
            </td>
            <td className="number">
              {e.voided ? "—" : money(e.balance_cents)}
            </td>
            <td className="row-actions">
              <button
                className="icon-button"
                aria-label={`Acciones ${e.concept}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onMenu(e.id);
                }}
              >
                <MoreHorizontal size={19} />
              </button>
              {menu === e.id && (
                <div
                  className="row-menu"
                  onClick={(event) => event.stopPropagation()}
                >
                  {!e.voided && (
                    <>
                      <button disabled={disabled} onClick={() => onEdit(e)}>
                        Editar movimiento
                      </button>
                      <button
                        disabled={disabled || contentFiltered}
                        onClick={() => onInsert(e, false)}
                      >
                        Insertar antes
                      </button>
                      <button
                        disabled={disabled || contentFiltered}
                        onClick={() => onInsert(e, true)}
                      >
                        Insertar después
                      </button>
                      {index > 0 && (
                        <button
                          disabled={disabled || contentFiltered}
                          onClick={() => onMove(e, entries[index - 1].id)}
                        >
                          Subir una posición
                        </button>
                      )}
                      {index < entries.length - 1 && (
                        <button
                          disabled={disabled || contentFiltered}
                          onClick={() => onMove(e, entries[index + 1].id, true)}
                        >
                          Bajar una posición
                        </button>
                      )}
                    </>
                  )}
                  <button onClick={() => onHistory(e.id)}>
                    <History size={14} />
                    Ver historial
                  </button>
                  <button
                    className={e.voided ? "" : "danger-text"}
                    disabled={disabled}
                    onClick={() => onVoid(e, !e.voided)}
                  >
                    {e.voided ? "Recuperar movimiento" : "Anular movimiento"}
                  </button>
                </div>
              )}
            </td>
          </tr>
        ))}
    </>
  );
}

import { useEffect, useState, type FormEvent } from "react";
import {
  Archive,
  CheckCircle2,
  Download,
  FolderOpen,
  History,
  Plus,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { Modal, ErrorMessage } from "./components";
import { api, call, chooseDirectory, desktop } from "./api";
import { inputMoney, money, parseMoney } from "./money";
import type { Audit, BackupInfo, Book, CashBox, Settings } from "./types";
import { kindLabels } from "./EntryForm";
export function HistoryPanel({
  id,
  book,
  onClose,
}: {
  id: string | null;
  book: Book;
  onClose: () => void;
}) {
  const [items, setItems] = useState<Audit[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    api
      .history(id)
      .then(setItems)
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, [id]);
  const labels: Record<string, string> = {
    date: "Fecha",
    position: "Orden",
    kind: "Clase",
    concept: "Concepto",
    cents: "Importe",
    category: "Categoría",
    notes: "Observaciones",
    boxes: "Cajas",
    allocations: "Desglose",
    voided: "Anulado",
    business: "Negocio",
    opening_date: "Fecha de apertura",
    opening_cents: "Efectivo inicial",
    backup_dir: "Carpeta de copias",
    retention: "Copias conservadas",
    check_updates: "Buscar actualizaciones",
    name: "Nombre de caja",
    active: "Activa",
  };
  function display(key: string, value: unknown): string {
    if (value === null || value === undefined || value === "") return "—";
    if (typeof value === "boolean") return value ? "Sí" : "No";
    if (key === "cents" || key === "opening_cents") return money(String(value));
    if (key === "kind")
      return kindLabels[value as keyof typeof kindLabels] ?? String(value);
    if (key === "boxes" && Array.isArray(value))
      return value
        .map((id) => book.boxes.find((b) => b.id === id)?.name ?? id)
        .join(" + ");
    if (key === "allocations" && Array.isArray(value))
      return (
        value
          .map(
            (a) =>
              `${book.boxes.find((b) => b.id === a.box_id)?.name ?? a.box_id}: ${money(a.cents)}`,
          )
          .join(" · ") || "Sin desglose"
      );
    return String(value);
  }
  return (
    <Modal
      title={id ? "Historial del movimiento" : "Historial del libro"}
      subtitle="Los cambios se conservan aunque corrijas fechas anteriores."
      onClose={onClose}
      wide
    >
      <div className="history-list">
        <ErrorMessage error={error} />
        {loading && <p>Cargando historial…</p>}
        {!loading && !items.length && (
          <p className="muted">Todavía no hay cambios.</p>
        )}
        {items.map((item) => {
          const before = item.before_json ? JSON.parse(item.before_json) : {};
          const after = item.after_json ? JSON.parse(item.after_json) : {};
          const changed = Object.keys(labels).filter(
            (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
          );
          return (
            <article className="history-item" key={item.id}>
              <div className="history-title">
                <strong>{item.action}</strong>
                <time>
                  {new Date(item.occurred_at).toLocaleString("es-ES")}
                </time>
              </div>
              {changed.map((key) => (
                <div className="history-change" key={key}>
                  <span>{labels[key]}</span>
                  <del>{display(key, before[key])}</del>
                  <strong>{display(key, after[key])}</strong>
                </div>
              ))}
              {!changed.length && (
                <p className="help">Operación registrada en el libro.</p>
              )}
            </article>
          );
        })}
      </div>
    </Modal>
  );
}
export function SettingsPanel({
  book,
  onClose,
  onSaved,
  onHistory,
}: {
  book: Book;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onHistory: () => void;
}) {
  const [tab, setTab] = useState("general");
  const [settings, setSettings] = useState<Settings>({ ...book.settings! });
  const [opening, setOpening] = useState(inputMoney(settings.opening_cents));
  const [boxes, setBoxes] = useState(book.boxes);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [candidate, setCandidate] = useState<BackupInfo | null>(null);
  const [restorePath, setRestorePath] = useState("");
  async function work(action: () => Promise<unknown>, success: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
      await onSaved();
      setMessage(success);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const next = { ...settings, opening_cents: parseMoney(opening, true) };
      if (
        (next.opening_cents !== book.settings!.opening_cents ||
          next.opening_date !== book.settings!.opening_date) &&
        !window.confirm(
          "Cambiar la apertura recalculará los saldos del libro. Se conservará una copia previa y el historial. ¿Continuar?",
        )
      )
        return;
      await work(async () => {
        await api.mutate({ type: "save_settings", settings: next });
        setSettings(next);
      }, "Ajustes guardados.");
    } catch (e) {
      setError(String(e));
    }
  }
  async function saveBox(b: CashBox) {
    await work(async () => {
      const id = await api.mutate({ type: "save_box", cash_box: b });
      setBoxes((current) =>
        current.some((old) => old.id === id)
          ? current.map((old) => (old.id === id ? b : old))
          : [...current, { ...b, id }],
      );
      setName("");
    }, "Caja guardada.");
  }
  async function inspect(path: string) {
    await work(
      async () => setCandidate(await api.inspect(path)),
      "Copia comprobada. Revisa los datos antes de restaurar.",
    );
  }
  async function update() {
    await work(async () => {
      if (!(await call<boolean>("update_configured")))
        throw new Error(
          "El canal de actualizaciones aún no está conectado a una publicación de Nexora.",
        );
      if (!desktop)
        throw new Error("Abre Nexora desde el escritorio para actualizar.");
      const { check } = await import("@tauri-apps/plugin-updater");
      const update = await check();
      if (!update) {
        setMessage("Ya tienes la última versión.");
        return;
      }
      if (
        window.confirm(
          `Nexora ${update.version} está disponible. Se cerrará la aplicación al instalar. ¿Actualizar ahora?`,
        )
      )
        await update.downloadAndInstall();
    }, "Comprobación de actualizaciones finalizada.");
  }
  return (
    <Modal
      title="Ajustes de Nexora"
      subtitle="Configura tu libro, las cajas y la conservación de tus datos."
      onClose={() => {
        if (!busy) onClose();
      }}
      wide
    >
      <div className="settings-tabs" role="tablist">
        {[
          ["general", "Mi libro"],
          ["boxes", "Cajas de venta"],
          ["backups", "Copias y recuperación"],
          ["app", "Aplicación"],
        ].map(([id, label]) => (
          <button
            role="tab"
            aria-selected={tab === id}
            key={id}
            className={tab === id ? "active" : ""}
            onClick={() => {
              setTab(id);
              setError("");
              setMessage("");
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="settings-body">
        <ErrorMessage error={error} />
        {message && (
          <p className="success" role="status">
            <CheckCircle2 size={17} />
            {message}
          </p>
        )}
        {tab === "general" && (
          <form onSubmit={save}>
            <label>
              Nombre del negocio
              <input
                required
                maxLength={200}
                value={settings.business}
                onChange={(e) =>
                  setSettings({ ...settings, business: e.target.value })
                }
              />
            </label>
            <div className="form-grid">
              <label>
                Fecha de apertura
                <input
                  required
                  type="date"
                  value={settings.opening_date}
                  onChange={(e) =>
                    setSettings({ ...settings, opening_date: e.target.value })
                  }
                />
              </label>
              <label>
                Efectivo inicial (€)
                <input
                  required
                  inputMode="decimal"
                  value={opening}
                  onChange={(e) => setOpening(e.target.value)}
                />
              </label>
            </div>
            <p className="help">
              Modificar la apertura cambia los saldos calculados. El historial
              de movimientos se conserva.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="button secondary"
                onClick={onHistory}
              >
                <History size={16} />
                Ver historial del libro
              </button>
              <button className="button primary" disabled={busy}>
                Guardar ajustes
              </button>
            </div>
          </form>
        )}
        {tab === "boxes" && (
          <>
            <p className="help">
              Las cajas indican la procedencia de las recaudaciones.
              Desactivarlas conserva todo su historial.
            </p>
            <div className="settings-box-list">
              {boxes.map((b) => (
                <div key={b.id}>
                  <input
                    aria-label={`Nombre ${b.name}`}
                    maxLength={100}
                    value={b.name}
                    onChange={(e) =>
                      setBoxes(
                        boxes.map((old) =>
                          old.id === b.id
                            ? { ...b, name: e.target.value }
                            : old,
                        ),
                      )
                    }
                  />
                  <label className="check-label">
                    <input
                      type="checkbox"
                      checked={b.active}
                      onChange={(e) =>
                        setBoxes(
                          boxes.map((old) =>
                            old.id === b.id
                              ? { ...b, active: e.target.checked }
                              : old,
                          ),
                        )
                      }
                    />
                    Activa
                  </label>
                  <button
                    className="button secondary"
                    disabled={busy}
                    onClick={() => saveBox(b)}
                  >
                    Guardar
                  </button>
                </div>
              ))}
            </div>
            <form
              className="input-action add-box"
              onSubmit={(e) => {
                e.preventDefault();
                saveBox({ id: "", name, active: true });
              }}
            >
              <input
                required
                aria-label="Nueva caja"
                placeholder="Nombre de la nueva caja"
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button className="button primary" disabled={busy}>
                <Plus size={16} />
                Añadir caja
              </button>
            </form>
          </>
        )}
        {tab === "backups" && (
          <>
            <div className="backup-status">
              <ShieldCheck size={30} />
              <div>
                <strong>
                  {book.last_backup
                    ? "Última copia comprobada"
                    : "Protección del libro"}
                </strong>
                <p>
                  {book.last_backup
                    ? new Date(book.last_backup).toLocaleString("es-ES")
                    : "La primera copia automática se creará antes del siguiente cambio."}
                </p>
              </div>
            </div>
            <form onSubmit={save}>
              <label>
                Carpeta de copias automáticas
                <div className="input-action">
                  <input
                    required
                    value={settings.backup_dir}
                    onChange={(e) =>
                      setSettings({ ...settings, backup_dir: e.target.value })
                    }
                  />
                  <button
                    type="button"
                    className="button secondary"
                    onClick={async () => {
                      const directory = await chooseDirectory();
                      if (directory)
                        setSettings({ ...settings, backup_dir: directory });
                    }}
                  >
                    <FolderOpen size={17} />
                    Elegir
                  </button>
                </div>
              </label>
              <label>
                Copias automáticas que se conservarán
                <input
                  required
                  type="number"
                  min={1}
                  max={365}
                  value={settings.retention}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      retention: Number(e.target.value),
                    })
                  }
                />
              </label>
              <button className="button primary" disabled={busy}>
                Guardar configuración
              </button>
            </form>
            <hr />
            <div className="backup-buttons">
              <button
                className="button secondary"
                disabled={busy}
                onClick={() =>
                  work(async () => {
                    const destination =
                      (await chooseDirectory()) ?? settings.backup_dir;
                    const copy = await api.backup(destination);
                    setMessage(`Copia guardada en ${copy.path}`);
                  }, "Copia de seguridad creada y comprobada.")
                }
              >
                <Archive size={17} />
                Crear copia ahora
              </button>
              <button
                className="button secondary"
                disabled={busy}
                onClick={async () => {
                  if (desktop) {
                    const { open } = await import("@tauri-apps/plugin-dialog");
                    const path = await open({
                      multiple: false,
                      filters: [
                        { name: "Copia de Nexora", extensions: ["sqlite"] },
                      ],
                      title: "Seleccionar copia de Nexora",
                    });
                    if (typeof path === "string") {
                      setRestorePath(path);
                      await inspect(path);
                    }
                  }
                }}
              >
                <FolderOpen size={17} />
                Elegir copia para restaurar
              </button>
            </div>
            {!desktop && (
              <div className="input-action">
                <input
                  aria-label="Ruta de copia"
                  value={restorePath}
                  onChange={(e) => setRestorePath(e.target.value)}
                />
                <button
                  className="button secondary"
                  onClick={() => inspect(restorePath)}
                >
                  Comprobar copia
                </button>
              </div>
            )}
            {candidate && (
              <div className="restore-card">
                <h3>Restaurar esta copia</h3>
                <p>
                  <strong>{candidate.business}</strong> · {candidate.entries}{" "}
                  movimientos
                </p>
                <p>{new Date(candidate.created_at).toLocaleString("es-ES")}</p>
                <p className="help">
                  Se sustituirá el contenido actual. Antes se conservará una
                  copia de recuperación del estado actual.
                </p>
                <button
                  disabled={busy}
                  className="button danger"
                  onClick={() => {
                    if (
                      window.confirm(
                        "¿Sustituir el libro actual por la copia comprobada?",
                      )
                    )
                      work(async () => {
                        await api.restore(candidate.path);
                        setCandidate(null);
                        onClose();
                      }, "Copia restaurada.");
                  }}
                >
                  Restaurar copia
                </button>
              </div>
            )}
          </>
        )}
        {tab === "app" && (
          <>
            <div className="about">
              <img src="/app-icon.png" alt="" />
              <div>
                <h3>
                  Nexora <span>1.0.0</span>
                </h3>
                <p>Control de cajas y tesorería</p>
                <p className="help">
                  Los datos de tu libro se guardan localmente en este equipo.
                </p>
              </div>
            </div>
            <form onSubmit={save}>
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={settings.check_updates}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      check_updates: e.target.checked,
                    })
                  }
                />
                Comprobar actualizaciones al iniciar
              </label>
              <button className="button primary" disabled={busy}>
                Guardar preferencia
              </button>
            </form>
            <hr />
            <button
              className="button secondary"
              disabled={busy}
              onClick={update}
            >
              <RefreshCw size={17} />
              Buscar actualizaciones
            </button>
            <p className="help">
              Las actualizaciones se verifican mediante firma antes de
              instalarse.
            </p>
            <div className="info-panel">
              <Download size={22} />
              <p>
                Puedes registrar, consultar, imprimir y crear copias sin
                conexión a Internet.
              </p>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

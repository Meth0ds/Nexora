import {
  CheckCircle2,
  CloudDownload,
  Download,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import type { UpdaterController } from "./useUpdater";
const mb = (bytes: number) =>
  `${(bytes / 1024 / 1024).toLocaleString("es-ES", { maximumFractionDigits: 1 })} MB`;
export function UpdaterPanel({
  updater,
  unsaved = false,
}: {
  updater: UpdaterController;
  unsaved?: boolean;
}) {
  const { status: s, currentVersion, check, download, install } = updater;
  const busy = ["checking", "downloading", "backing_up", "installing"].includes(
    s.phase,
  );
  const progress = s.total
    ? Math.min(100, Math.round((s.received / s.total) * 100))
    : null;
  const titles = {
    idle: "Actualizaciones de Nexora",
    checking: "Comprobando nuevas versiones…",
    current: "Nexora está al día",
    available: `Nexora ${s.version} está disponible`,
    downloading: "Descargando actualización…",
    downloaded: "Actualización lista para instalar",
    backing_up: "Protegiendo tu libro…",
    installing: "Instalando la nueva versión…",
    error: "No se ha completado la actualización",
  };
  return (
    <section
      className={`updater-card ${s.phase === "error" ? "update-error" : ""}`}
      aria-label="Actualizaciones"
    >
      <div className="updater-heading">
        {busy ? (
          <LoaderCircle className="spin" size={25} />
        ) : s.phase === "error" ? (
          <TriangleAlert size={25} />
        ) : s.phase === "current" ? (
          <CheckCircle2 size={25} />
        ) : (
          <CloudDownload size={25} />
        )}
        <div>
          <h3 aria-live="polite">{titles[s.phase]}</h3>
          <p>
            Versión instalada: {currentVersion || "Consultando…"}
            {s.checkedAt &&
              ` · Última comprobación: ${new Date(s.checkedAt).toLocaleString("es-ES")}`}
          </p>
        </div>
      </div>
      {s.notes &&
        ["available", "downloading", "downloaded"].includes(s.phase) && (
          <div className="update-notes">
            <strong>Novedades</strong>
            <p>{s.notes}</p>
          </div>
        )}
      {s.phase === "downloading" && (
        <div className="update-progress">
          <progress
            aria-label="Progreso de descarga"
            max={100}
            {...(progress !== null ? { value: progress } : {})}
          />
          <span aria-live="polite">
            {mb(s.received)}
            {s.total ? ` de ${mb(s.total)} · ${progress} %` : ""}
          </span>
        </div>
      )}
      {s.phase === "error" && (
        <p className="error" role="alert">
          {s.error}
        </p>
      )}
      {s.phase === "backing_up" && (
        <p role="status">
          Creando y comprobando una copia de seguridad antes de instalar.
        </p>
      )}
      {s.phase === "installing" && (
        <p role="status">
          El instalador se está iniciando. Nexora se cerrará para sustituir sus
          archivos. Tus datos se conservan.
        </p>
      )}
      {s.phase === "downloaded" && (
        <p className="help">
          <ShieldCheck size={15} />
          La descarga está completa y su firma se ha verificado. Antes de
          instalar se guardará una copia del libro.
        </p>
      )}
      {unsaved && ["available", "downloaded"].includes(s.phase) && (
        <p className="help">
          Guarda los cambios de Ajustes antes de instalar una actualización.
        </p>
      )}
      <div className="updater-actions">
        {["idle", "current", "error"].includes(s.phase) && (
          <button className="button secondary" onClick={check}>
            <RefreshCw size={16} />
            {s.phase === "error"
              ? "Volver a comprobar"
              : "Buscar actualizaciones"}
          </button>
        )}
        {s.phase === "available" && (
          <button className="button primary" onClick={download}>
            <Download size={16} />
            Descargar {s.version}
          </button>
        )}
        {s.phase === "downloaded" && (
          <button
            className="button primary"
            disabled={unsaved}
            onClick={install}
          >
            Crear copia e instalar {s.version}
          </button>
        )}
      </div>
      <p className="help">
        Descarga desde el repositorio oficial. Firma verificada antes de
        instalar. Puedes seguir trabajando durante la descarga.
      </p>
    </section>
  );
}

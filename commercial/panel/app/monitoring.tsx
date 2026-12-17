"use client";
import { useEffect, useRef, useState } from "react";
import { Activity, X } from "lucide-react";
import { date, rpc, type Responses } from "./client";

const alertText: Record<string, string> = {
  renewals: "Más del 5 % de firmas de renovación fallidas en diez minutos.",
  stalled: "Hay firmas pendientes desde hace más de dos minutos.",
  archive:
    "La auditoría lleva más de cinco minutos sin completar el archivo de algún evento.",
  backup: "Sin confirmación de copia externa en las últimas 24 horas.",
  directory_soon: "El directorio de firma vence en los próximos 14 días. Prepara una revisión nueva para mantener la emisión de licencias.",
  directory_expired: "El directorio de firma ha caducado. Publica una nueva revisión para reanudar la emisión de licencias.",
};
const causes: Record<string, string> = {
  pending: "Pendiente",
  interrupted: "Interrumpida",
  failed: "Fallida",
};
const os = (platform: string) => (platform === "macos" ? "macOS" : "Windows");

export function Monitoring({
  inspect,
  expiring,
}: {
  inspect: (license: string, binding: string) => void;
  expiring: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [minutes, setMinutes] = useState(60);
  const [platform, setPlatform] = useState("");
  const [version, setVersion] = useState("");
  const [cause, setCause] = useState("");
  const [pages, setPages] = useState<string[]>([]);
  const [data, setData] = useState<Responses["monitoring"]>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setData(undefined);
    setError("");
    const timer = setTimeout(
      () =>
        rpc("monitoring", {
          minutes,
          platform: platform || undefined,
          version: version || undefined,
          cause: cause || undefined,
          before: pages.at(-1),
        })
          .then((v) => {
            if (active) setData(v);
          })
          .catch((e) => {
            if (active) setError(e.message);
          }),
      120,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, minutes, platform, version, cause, pages, refresh]);
  return (
    <>
      <button
        onClick={() => {
          setOpen(true);
          ref.current?.showModal();
        }}
      >
        <Activity size={17} />
        Supervisión
      </button>
      <dialog
        className="monitor"
        ref={ref}
        aria-labelledby="monitor-title"
        onClose={() => {
          setOpen(false);
          setData(undefined);
          setPages([]);
        }}
      >
        <div className="line">
          <h2 id="monitor-title">Supervisión</h2>
          <button
            aria-label="Cerrar supervisión"
            onClick={() => ref.current?.close()}
          >
            <X size={16} />
          </button>
        </div>
        <div className="line">
          <small>
            Servicio completo · {date(data?.service.checked_at ?? null)}
          </small>
          <button
            onClick={() => {
              setPages([]);
              setRefresh((r) => r + 1);
            }}
          >
            Actualizar datos
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        {data && (
          <>
            {data.alerts.length ? (
              <div className="watch" role="status">
                {data.alerts.map((a) => (
                  <p key={a}>{alertText[a]}</p>
                ))}
              </div>
            ) : (
              <p>Sin alertas en los indicadores supervisados.</p>
            )}
            <dl className="vitals">
              <div>
                <dt>Firmas de renovación · 10 min</dt>
                <dd>
                  {data.recent.failures} fallidas de {data.recent.attempts}
                </dd>
              </div>
              <div>
                <dt>En espera más de 2 min</dt>
                <dd>{data.service.stalled}</dd>
              </div>
              <div>
                <dt>Eventos por archivar</dt>
                <dd>{data.service.queued}</dd>
                {data.service.oldest && (
                  <small>Desde {date(data.service.oldest)}</small>
                )}
              </div>
              <div>
                <dt>Última copia externa confirmada</dt>
                <dd>
                  {data.service.backup_at
                    ? date(data.service.backup_at)
                    : "Sin confirmar"}
                </dd>
              </div>
              {data.service.local_backup && (
                <div>
                  <dt>Última copia cifrada en el Mac</dt>
                  <dd>{data.service.local_backup.unavailable
                    ? "Carpeta no disponible"
                    : data.service.local_backup.completed_at
                      ? date(data.service.local_backup.completed_at)
                      : "Sin copias locales"}</dd>
                </div>
              )}
              {data.service.signing_directory && (
                <div>
                  <dt>Directorio de firma</dt>
                  <dd>Revisión {data.service.signing_directory.revision}</dd>
                  <small>Vence el {date(data.service.signing_directory.expires_at)}</small>
                </div>
              )}
            </dl>
            <button
              onClick={() => {
                ref.current?.close();
                expiring();
              }}
            >
              Permisos que vencen en 24 h · {data.service.expiring}
            </button>
          </>
        )}
        <h3>Actividad del firmante</h3>
        <div className="monitor-filters">
          <label>
            Periodo
            <select
              value={minutes}
              onChange={(e) => {
                setMinutes(Number(e.target.value));
                setPages([]);
              }}
            >
              {[
                [10, "10 minutos"],
                [60, "1 hora"],
                [1440, "24 horas"],
                [10080, "7 días"],
              ].map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Plataforma
            <select
              value={platform}
              onChange={(e) => {
                setPlatform(e.target.value);
                setPages([]);
              }}
            >
              <option value="">Todas</option>
              <option value="macos">macOS</option>
              <option value="windows">Windows</option>
            </select>
          </label>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setVersion(
                String(new FormData(e.currentTarget).get("version")).trim(),
              );
              setPages([]);
            }}
          >
            <label>
              Versión de Nexora
              <input
                name="version"
                placeholder="Todas"
                maxLength={48}
                defaultValue={version}
                pattern={String.raw`\d+\.\d+\.\d+([\-+][\w.\-]+)?`}
                title="Indica la versión completa, por ejemplo 1.7.1"
              />
            </label>
            <button>Aplicar</button>
          </form>
        </div>
        {!data && !error && <p role="status">Consultando actividad…</p>}
        {data && (
          <>
            {data.stats.map((row) => (
              <article key={row.platform}>
                <b>{os(row.platform)}</b> · {row.attempts}{" "}
                {row.attempts === 1 ? "firma" : "firmas"} de renovación ·{" "}
                {row.failures} {row.failures === 1 ? "fallida" : "fallidas"}
                <small>
                  Tiempo de firma p95 ·{" "}
                  {row.p95 === null ? "Sin muestras" : row.p95 + " ms"} ·
                  Errores de consulta de estado · {row.status_failures}
                </small>
              </article>
            ))}
            {!data.stats.length && (
              <p>Sin actividad registrada con estos filtros.</p>
            )}
            <small>
              Se cuentan las solicitudes que llegaron al firmante. Se excluyen
              las denegaciones comerciales y las peticiones que no llegaron al
              servidor.
            </small>
            <div className="line">
              <h3>Incidencias por equipo</h3>
              <select
                value={cause}
                aria-label="Resultado de la firma"
                onChange={(e) => {
                  setCause(e.target.value);
                  setPages([]);
                }}
              >
                <option value="">Todas</option>
                {Object.entries(causes).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            {data.incidents.map((item) => (
              <article className="line" key={item.id}>
                <div>
                  <strong>{item.alias}</strong> · {os(item.platform)} ·{" "}
                  {item.version ?? "Versión desconocida"}
                  <small>
                    {date(item.started_at)} ·{" "}
                    {item.kind === "renew" ? "Renovación" : "Consulta"} ·{" "}
                    {causes[item.result]}
                  </small>
                </div>
                <button
                  onClick={() => {
                    ref.current?.close();
                    inspect(item.license_id, item.binding);
                  }}
                >
                  Ver equipo
                </button>
              </article>
            ))}
            {!data.incidents.length && (
              <p>Sin incidencias para esta selección.</p>
            )}
            {(data.more || pages.length > 0) && (
              <div className="actions">
                <button
                  disabled={!pages.length}
                  onClick={() => setPages(pages.slice(0, -1))}
                >
                  Anterior
                </button>
                <button
                  disabled={!data.more}
                  onClick={() =>
                    setPages([
                      ...pages,
                      data.incidents[data.incidents.length - 1].id,
                    ])
                  }
                >
                  Siguiente
                </button>
              </div>
            )}
          </>
        )}
      </dialog>
    </>
  );
}

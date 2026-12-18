"use client";
import {
  Button,
  Select,
  Option,
  Field,
  Dialog,
  type DialogHandle,
} from "./material";
import { useEffect, useRef, useState } from "react";
import { X } from "./symbols";
import { date, rpc, type Responses } from "./client";

const alertText: Record<string, string> = {
  renewals: "Más del 5 % de firmas de renovación fallidas en diez minutos.",
  stalled: "Hay firmas pendientes desde hace más de dos minutos.",
  archive:
    "La auditoría lleva más de cinco minutos sin completar el archivo de algún evento.",
  backup: "Sin confirmación de copia externa en las últimas 24 horas.",
  local_backup_missing:
    "No se pudo confirmar una copia local de las últimas 24 horas. Revisa la tarea de copias del Mac.",
  local_backup_behind:
    "Hay eventos registrados desde el inicio de la última copia local. Genera otra copia y verifica la restauración antes de usarla.",
  directory_soon:
    "El directorio de firma vence en los próximos 14 días. Prepara una revisión nueva para mantener la emisión de licencias.",
  directory_expired:
    "El directorio de firma ha caducado. Publica una nueva revisión para reanudar la emisión de licencias.",
};
const causes: Record<string, string> = {
  pending: "Pendiente",
  interrupted: "Interrumpida",
  failed: "Fallida",
};
const os = (platform: string) => (platform === "macos" ? "macOS" : "Windows");

export default function MonitoringDialog({
  close,
  inspect,
  expiring,
}: {
  close: () => void;
  inspect: (license: string, binding: string) => void;
  expiring: () => void;
}) {
  const ref = useRef<DialogHandle>(null);
  useEffect(() => {
    void ref.current?.show();
  }, []);
  const [minutes, setMinutes] = useState(60);
  const [platform, setPlatform] = useState("");
  const [version, setVersion] = useState("");
  const [cause, setCause] = useState("");
  const [pages, setPages] = useState<string[]>([]);
  const [data, setData] = useState<Responses["monitoring"]>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      setData(undefined);
      setError("");
      void rpc("monitoring", {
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
        });
    }, 120);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [minutes, platform, version, cause, pages, refresh]);
  return (
    <>
      <Dialog
        className="monitor"
        ref={ref}
        aria-labelledby="monitor-title"
        onClose={close}
      >
        <div className="line">
          <h2 id="monitor-title">Supervisión</h2>
          <Button
            aria-label="Cerrar supervisión"
            onClick={() => ref.current?.close()}
          >
            <X size={16} />
          </Button>
        </div>
        <div className="line">
          <small>
            Servicio completo · {date(data?.service.checked_at ?? null)}
          </small>
          <Button
            onClick={() => {
              setPages([]);
              setRefresh((r) => r + 1);
            }}
          >
            Actualizar datos
          </Button>
        </div>
        {error && <p role="alert">{error}</p>}
        {data && (
          <>
            {data.alerts.length ? (
              <div className="watch" role="status">
                {data.alerts.map((a) => (
                  <p key={a}>
                    {alertText[a] ??
                      "Hay una alerta de servicio. Actualiza el panel para ver los detalles."}
                  </p>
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
                  <dt>
                    {data.service.local_backup.started_at
                      ? "Inicio de la última copia cifrada en el Mac"
                      : "Última copia cifrada en el Mac"}
                  </dt>
                  <dd>
                    {data.service.local_backup.unavailable
                      ? "Carpeta no disponible"
                      : data.service.local_backup.completed_at
                        ? date(
                            data.service.local_backup.started_at ??
                              data.service.local_backup.completed_at,
                          )
                        : "Sin copias locales"}
                  </dd>
                </div>
              )}
              {data.service.signing_directory && (
                <div>
                  <dt>Directorio de firma</dt>
                  <dd>Revisión {data.service.signing_directory.revision}</dd>
                  <small>
                    Vence el {date(data.service.signing_directory.expires_at)}
                  </small>
                </div>
              )}
            </dl>
            <Button
              onClick={() => {
                ref.current?.close();
                expiring();
              }}
            >
              Permisos que vencen en 24 h · {data.service.expiring}
            </Button>
          </>
        )}
        <h3>Actividad del firmante</h3>
        <div className="monitor-filters">
          <label>
            Periodo
            <Select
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
                <Option key={value} value={value}>
                  {label}
                </Option>
              ))}
            </Select>
          </label>
          <label>
            Plataforma
            <Select
              value={platform}
              onChange={(e) => {
                setPlatform(e.target.value);
                setPages([]);
              }}
            >
              <Option value="">Todas</Option>
              <Option value="macos">macOS</Option>
              <Option value="windows">Windows</Option>
            </Select>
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
              <Field
                name="version"
                placeholder="Todas"
                maxLength={48}
                defaultValue={version}
                pattern={String.raw`\d+\.\d+\.\d+([\-+][\w.\-]+)?`}
                title="Indica la versión completa, por ejemplo 1.7.1"
              />
            </label>
            <Button>Aplicar</Button>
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
              <Select
                value={cause}
                aria-label="Resultado de la firma"
                onChange={(e) => {
                  setCause(e.target.value);
                  setPages([]);
                }}
              >
                <Option value="">Todas</Option>
                {Object.entries(causes).map(([v, label]) => (
                  <Option key={v} value={v}>
                    {label}
                  </Option>
                ))}
              </Select>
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
                <Button
                  onClick={() => {
                    ref.current?.close();
                    inspect(item.license_id, item.binding);
                  }}
                >
                  Ver equipo
                </Button>
              </article>
            ))}
            {!data.incidents.length && (
              <p>Sin incidencias para esta selección.</p>
            )}
            {(data.more || pages.length > 0) && (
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
                    setPages([
                      ...pages,
                      data.incidents[data.incidents.length - 1].id,
                    ])
                  }
                >
                  Siguiente
                </Button>
              </div>
            )}
          </>
        )}
      </Dialog>
    </>
  );
}

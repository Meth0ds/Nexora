import { useEffect, useRef, useState } from "react";
import { Download, FileSpreadsheet, LoaderCircle, Printer } from "lucide-react";
import { Modal, ErrorMessage } from "./components";
import { api, call, desktop, saveFile } from "./api";
import type { Book } from "./types";
import { dateLabel, today } from "./money";
import {
  generateCsv,
  generatePdf,
  generateXlsx,
  reportLabels,
  type ReportKind,
  type ReportOptions,
} from "./reportDocument";
export function Reports({
  book,
  selected,
  onClose,
  onExported,
}: {
  book: Book;
  selected: string[];
  onClose: () => void;
  onExported: (message: string) => void;
}) {
  const [scope, setScope] = useState(selected.length ? "selection" : "query");
  const [kind, setKind] = useState<ReportKind>(
    selected.length ? "custom" : "detailed",
  );
  const [paper, setPaper] = useState<"A4" | "A3">("A4");
  const [landscape, setLandscape] = useState(false);
  const [corporate, setCorporate] = useState(true);
  const [notes, setNotes] = useState(false);
  const [breakdown, setBreakdown] = useState(false);
  const [snapshot, setSnapshot] = useState<Book | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [exporting, setExporting] = useState(false);
  const generation = useRef(0);
  const q = book.query;
  const filtered = !!(
    q.text ||
    q.boxes.length ||
    q.kind ||
    q.category ||
    q.min_cents ||
    q.max_cents
  );
  const partial =
    scope === "selection" ||
    filtered ||
    ["boxes", "outgoing", "income", "custom"].includes(kind);
  const scopeText =
    scope === "selection"
      ? `${selected.length} movimientos seleccionados · pueden pertenecer a distintos periodos`
      : `Consulta completa · ${q.from ? dateLabel(q.from) : "Inicio del libro"} — ${q.to ? dateLabel(q.to) : "Último movimiento"}${filtered ? " · Con filtros activos" : ""}`;
  const options: ReportOptions = {
    kind,
    paper,
    landscape,
    corporate,
    notes,
    breakdown,
    partial,
    scope: scopeText,
  };
  useEffect(() => {
    let cancelled = false;
    call<Partial<ReportOptions> | null>("report_preferences")
      .then((p) => {
        if (!p || cancelled) return;
        if (p.paper) setPaper(p.paper);
        if (p.landscape !== undefined) setLandscape(p.landscape);
        if (p.corporate !== undefined) setCorporate(p.corporate);
        if (p.notes !== undefined) setNotes(p.notes);
        if (p.breakdown !== undefined) setBreakdown(p.breakdown);
        if (!selected.length && p.kind && p.kind !== "custom") setKind(p.kind);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  async function close() {
    if (exporting) return;
    try {
      await api.mutate({
        type: "save_report_preferences",
        preferences: { kind, paper, landscape, corporate, notes, breakdown },
      });
    } catch {
      /* Presentation preferences do not affect financial data. */
    }
    onClose();
  }
  useEffect(() => {
    let cancelled = false;
    const id = ++generation.current;
    setBusy(true);
    setError("");
    setBlob(null);
    setSnapshot(null);
    api
      .snapshot(q, scope === "selection" ? selected : null, kind)
      .then(async (data) => {
        const result = await generatePdf(data, {
          kind,
          paper,
          landscape,
          corporate,
          notes,
          breakdown,
          partial,
          scope: scopeText,
        });
        if (!cancelled && id === generation.current) {
          setSnapshot(data);
          setBlob(result);
        }
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    q,
    scope,
    kind,
    paper,
    landscape,
    corporate,
    notes,
    breakdown,
    partial,
    scopeText,
  ]);
  useEffect(() => {
    if (!blob) {
      setUrl("");
      return;
    }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  async function exportFile(type: "pdf" | "xlsx" | "csv") {
    if (!snapshot || !blob) return;
    setExporting(true);
    setError("");
    try {
      const bytes =
        type === "pdf"
          ? new Uint8Array(await blob.arrayBuffer())
          : type === "csv"
            ? generateCsv(snapshot, options)
            : await generateXlsx(snapshot, options);
      if (await saveFile(`Nexora-${kind}-${today()}.${type}`, bytes))
        onExported(`Archivo ${type.toUpperCase()} guardado.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setExporting(false);
    }
  }
  async function print() {
    if (!blob) return;
    setExporting(true);
    try {
      if (desktop) {
        const completed = await call<boolean>("print_pdf", {
          bytes: Array.from(new Uint8Array(await blob.arrayBuffer())),
        });
        if (completed) onExported("Documento enviado a la impresora.");
      } else {
        const win = window.open(url, "_blank");
        if (!win) throw new Error("Permite abrir la vista PDF para imprimir.");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setExporting(false);
    }
  }
  return (
    <Modal
      title="Preparar informe"
      subtitle="Revisa el contenido antes de imprimir o exportar."
      onClose={close}
      wide
    >
      <div className="report-layout">
        <aside className="report-options">
          <label>
            Contenido
            <select value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="query">Consulta completa</option>
              <option value="selection" disabled={!selected.length}>
                Movimientos seleccionados ({selected.length})
              </option>
            </select>
          </label>
          <label>
            Tipo de informe
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as ReportKind)}
            >
              {Object.entries(reportLabels).map(([id, name]) => (
                <option value={id} key={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <div className="form-grid">
            <label>
              Papel
              <select
                value={paper}
                onChange={(e) => setPaper(e.target.value as "A4" | "A3")}
              >
                <option>A4</option>
                <option>A3</option>
              </select>
            </label>
            <label>
              Orientación
              <select
                value={landscape ? "h" : "v"}
                onChange={(e) => setLandscape(e.target.value === "h")}
              >
                <option value="v">Vertical</option>
                <option value="h">Horizontal</option>
              </select>
            </label>
          </div>
          <label>
            Estilo
            <select
              value={corporate ? "corporate" : "classic"}
              onChange={(e) => setCorporate(e.target.value === "corporate")}
            >
              <option value="corporate">Corporativo Nexora</option>
              <option value="classic">Clásico · blanco y negro</option>
            </select>
          </label>
          <label className="check-label">
            <input
              type="checkbox"
              checked={notes}
              onChange={(e) => setNotes(e.target.checked)}
            />
            Mostrar observaciones
          </label>
          <label className="check-label">
            <input
              type="checkbox"
              checked={breakdown}
              onChange={(e) => setBreakdown(e.target.checked)}
            />
            Mostrar desglose por caja
          </label>
          <hr />
          <button
            className="button primary"
            disabled={!blob || busy || exporting}
            onClick={print}
          >
            <Printer size={16} />
            Imprimir
          </button>
          <button
            className="button secondary"
            disabled={!blob || busy || exporting}
            onClick={() => exportFile("pdf")}
          >
            <Download size={16} />
            Guardar PDF
          </button>
          <button
            className="button secondary"
            disabled={!blob || busy || exporting}
            onClick={() => exportFile("xlsx")}
          >
            <FileSpreadsheet size={16} />
            Exportar Excel
          </button>
          <button
            className="button secondary"
            disabled={!blob || busy || exporting}
            onClick={() => exportFile("csv")}
          >
            Exportar CSV
          </button>
        </aside>
        <section className="report-preview">
          <ErrorMessage error={error} />
          <p className="report-summary">
            {snapshot
              ? `${snapshot.days.length} días · ${snapshot.entries.length} movimientos`
              : "Preparando documento…"}
          </p>
          {partial && (
            <div className="report-partial">
              Informe parcial: sus totales no representan el efectivo
              disponible. No se muestra una cadena de saldos entre movimientos
              omitidos.
            </div>
          )}
          {busy ? (
            <div className="report-loading">
              <LoaderCircle className="spin" />
              Generando PDF…
            </div>
          ) : url ? (
            <iframe src={url} title="Vista previa del informe PDF" />
          ) : (
            <div className="report-loading">
              No se ha generado el documento.
            </div>
          )}
        </section>
      </div>
    </Modal>
  );
}

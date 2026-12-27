import { spreadsheetAmount } from "../report-workbook";
import { EXCEL_CURRENCY } from "../report-xlsx";
import { encodeCsvRow } from "../report-csv";
import {
  table,
  journal,
  issues,
  summary,
  documents,
  type Table,
} from "./reports";
import {
  MAX_ATTACHMENT_BYTES,
  net,
  type FileInfo,
  type Row,
  type Summary,
} from "./model";
import { attachmentFormats } from "../movement-attachment";
import { zipSync } from "fflate";
export type Format = "pdf" | "xlsx" | "csv";
export type Options = {
  s: Summary;
  heading: string;
  logo?: Uint8Array;
  cancel: () => void;
};
const encode = (value: string) => new TextEncoder().encode(value);
export const csv = (rows: Table) =>
  encode("\uFEFF" + rows.map(encodeCsvRow).join("\r\n"));
const pageInfo = (o: Options) =>
  [
    o.s.business,
    o.s.from + " — " + o.s.to,
    "Todas las procedencias · Fecha de registro",
    o.heading,
  ].filter(Boolean);
export async function sheet(data: Table, options: Options) {
  const { default: ExcelJS } = await import("exceljs");
  const book = new ExcelJS.Workbook(),
    ws = book.addWorksheet("Detalle");
  const info = pageInfo(options);
  for (const text of info)
    ws.addRow([text]).font = { bold: true, color: { argb: "FF135F61" } };
  const header = ws.addRow(data[0]);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.eachCell(
    (c) =>
      (c.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF12495A" },
      }),
  );
  data[0].forEach(
    (name, i) =>
      (ws.getColumn(i + 1).width = Math.max(
        19,
        Math.min(
          54,
          Math.max(...data.slice(0, 100).map((row) => (row[i] || "").length)) +
            3,
        ),
      )),
  );
  const amounts = new Set([
    "Entradas",
    "Salidas",
    "Ajustes",
    "Neto",
    "Cierre",
    "Efecto",
    "Importe original",
    "Importe documental",
    "Esperado",
    "Contado",
    "Inicial",
    "Ajuste",
    "Final",
    "Pendiente",
  ]);
  for (const row of data.slice(1)) {
    const output = ws.addRow(row);
    row.forEach((value, i) => {
      if (!amounts.has(data[0][i]) || !value.endsWith(" €")) return;
      const cell = output.getCell(i + 1);
      cell.value = spreadsheetAmount(
        value
          .replaceAll(".", "")
          .replace(",", "")
          .replace("−", "-")
          .slice(0, -2),
      );
      cell.numFmt = EXCEL_CURRENCY;
    });
  }
  ws.views = [{ state: "frozen", ySplit: info.length + 1 }];
  ws.autoFilter = {
    from: { row: info.length + 1, column: 1 },
    to: { row: info.length + 1, column: data[0].length },
  };
  return new Uint8Array(await book.xlsx.writeBuffer());
}
export async function pdf(title: string, data: Table, opts: Options) {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica),
    bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = opts.logo ? await doc.embedPng(opts.logo) : null;
  const ink = rgb(0.05, 0.18, 0.25),
    teal = rgb(0.02, 0.38, 0.38);
  const wide = data[0].length > 5,
    W = wide ? 842 : 595,
    H = wide ? 595 : 842;
  const safe = (v: string) =>
    v.replaceAll("−", "-").replace(/[^\x20-\x7e\xa0-\xff€—–]/gu, "?");
  const width = (W - 60) / data[0].length;
  let page: ReturnType<typeof doc.addPage>,
    y = 0;
  function text(v: string, x: number, top: number, size = 9, strong = false) {
    page.drawText(safe(v), {
      x,
      y: H - top,
      size,
      font: strong ? bold : font,
      color: strong ? teal : ink,
    });
  }
  function start() {
    opts.cancel();
    page = doc.addPage([W, H]);
    text(title, 30, 35, 16, true);
    text(opts.s.business.slice(0, 70), 30, 51, 9);
    text(
      [opts.s.from + " — " + opts.s.to, opts.heading]
        .filter(Boolean)
        .join(" · "),
      30,
      65,
      8,
    );
    if (logo) {
      const dim = logo.scaleToFit(68, 28);
      page.drawImage(logo, { x: W - 34 - dim.width, y: H - 42, ...dim });
    }
    text(
      "Nexora   /   " +
        opts.s.revision.split("/")[1] +
        "    ·    " +
        doc.getPageCount(),
      30,
      H - 18,
      8,
    );
    y = 80;
    draw(data[0], true);
  }
  function draw(row: string[], heading = false) {
    const size = width < 90 ? 7 : 9;
    const lines = row.map((value) => {
      const result: string[] = [];
      let line = "";
      for (const c of safe(value)) {
        if (
          (heading ? bold : font).widthOfTextAtSize(line + c, size) >
          width - 10
        ) {
          result.push(line);
          line = "";
        }
        line += c;
      }
      return [...result, line];
    });
    const height = Math.max(...lines.map((a) => a.length));
    for (let j = 0; j < height; j++) {
      if (y > H - 42) start();
      if (heading)
        page.drawRectangle({
          x: 30,
          y: H - y - 6,
          width: W - 60,
          height: 13,
          color: rgb(0.9, 0.95, 0.95),
        });
      lines.forEach((parts, i) =>
        text(parts[j] || "", 35 + i * width, y + 2, size, heading),
      );
      y += 12;
    }
    y += 6;
    page.drawLine({
      start: { x: 30, y: H - y + 4 },
      end: { x: W - 30, y: H - y + 4 },
      color: rgb(0.85, 0.89, 0.9),
      thickness: 0.5,
    });
  }
  start();
  for (const r of data.slice(1)) draw(r);
  return doc.save();
}
export async function reportBytes(
  format: Format,
  title: string,
  data: Table,
  o: Options,
) {
  if (format === "csv") return csv([...pageInfo(o).map((v) => [v]), ...data]);
  if (format === "xlsx") return sheet(data, o);
  return pdf(title, data, o);
}
async function digest(bytes: Uint8Array) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)),
    ),
  )
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
}
export async function archive(
  o: Options,
  rows: Row[],
  files: FileInfo[],
  read: (id: string) => Promise<ArrayBuffer>,
  onlyFiles = false,
) {
  const { s, cancel } = o;
  const data: Record<string, Uint8Array> = {};
  const index: Table = [
    ["ID movimiento", "Archivo original", "Ruta", "Bytes", "SHA-256"],
  ];
  const approved = new Set(files.map((f) => f.id));
  const authorized = new Set(approved);
  if (files.reduce((sum, f) => sum + f.size, 0) > MAX_ATTACHMENT_BYTES)
    throw Error(
      "La selección supera 96 MiB. Reduce el periodo o selecciona menos documentos.",
    );
  for (const r of rows)
    for (const f of r.files) {
      if (!approved.has(f.id) || (!onlyFiles && r.voided)) continue;
      cancel();
      const content = new Uint8Array(await read(f.id));
      cancel();
      if (content.length !== f.size || (await digest(content)) !== f.digest)
        throw Error(
          "El documento ha cambiado o está dañado. Actualiza el periodo.",
        );
      const path =
        "Justificantes/" + f.id + "." + attachmentFormats[f.mime].extensions[0];
      data[path] = content;
      index.push([r.id, f.name, path, String(content.length), f.digest]);
      approved.delete(f.id);
    }
  if (approved.size)
    throw Error("La selección contiene documentos fuera del periodo.");
  data["Indice_documental.csv"] = csv(index);
  if (!onlyFiles) {
    const ledger = journal(rows);
    for (const [i, r] of rows.entries())
      ledger[i + 1].push(
        r.cents,
        String(
          r.voided
            ? 0n
            : BigInt(r.cents) *
                (r.kind === "expense" ||
                r.kind === "other_outgoing" ||
                r.kind === "adjustment_negative"
                  ? -1n
                  : 1n),
        ),
      );
    ledger[0].push("Original en céntimos", "Efecto en céntimos");
    data["01_Resumen.pdf"] = await pdf("Resumen económico", summary(s), o);
    cancel();
    data["02_Libro.xlsx"] = await sheet(ledger, o);
    cancel();
    data["03_Movimientos.csv"] = csv(ledger);
    data["Anexo_actividad.csv"] = csv(table(8, s, rows));
    data["04_Cierres.pdf"] = await pdf(
      "Cierres y ajustes",
      table(6, s, rows),
      o,
    );
    cancel();
    data["05_Incidencias.pdf"] = await pdf(
      "Incidencias documentales y de cierre",
      issues(rows, s),
      o,
    );
    cancel();
    if (files.length)
      data["06_Documentos.csv"] = csv(
        documents(
          rows
            .map((r) => ({
              ...r,
              files: r.files.filter((f) => authorized.has(f.id)),
            }))
            .filter((r) => r.files.length),
        ),
      );
  }
  // A download of selected documents must not disclose unrelated ledger data.
  const scope = onlyFiles
    ? { scope: "Documentos seleccionados" }
    : {
        book: s.business,
        revision: s.revision,
        from: s.from,
        to: s.to,
        scope: "Todas las procedencias · Fecha de registro",
        rows: rows.length,
        active: s.total.count,
        opening: s.opening,
        totals: s.total,
        closing: String(BigInt(s.opening) + net(s.total)),
        missing: s.missing,
      };
  const manifest = {
    format: 1,
    created: new Date().toISOString(),
    ...scope,
    attached: index.length - 1,
    files: [] as { name: string; size: number; sha256: string }[],
  };
  for (const [name, b] of Object.entries(data)) {
    cancel();
    manifest.files.push({ name, size: b.length, sha256: await digest(b) });
  }
  data["Manifiesto.json"] = encode(JSON.stringify(manifest, null, 2));
  cancel();
  return zipSync(data, { level: 0 });
}

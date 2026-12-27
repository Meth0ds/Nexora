import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { PDFDocument } from "pdf-lib";
import ExcelJS from "exceljs";
import { archive, csv, sheet } from "./export";
import {
  balances,
  delta,
  net,
  periods,
  prior,
  type FileInfo,
  type Row,
  type Summary,
} from "./model";
import { journal, table } from "./reports";
import { tasks } from "./tasks";
import { defaults } from "./preferences";
import type { Book } from "../types";
const total = { income: "0", outgoing: "125050", adjustment: "0", count: 1 };
const s: Summary = {
  business: "Café Pérez",
  revision: "libro/34/2/0",
  from: "2026-01-01",
  to: "2026-01-31",
  opening: "200000",
  total,
  days: { "2026-01-02": total },
  categories: { Papel: total },
  boxes: [],
  closures: [],
  missing: 0,
  files: 1,
  bytes: 3,
};
const f: FileInfo = {
  id: "test",
  name: "../../documento.pdf",
  mime: "application/pdf",
  note: null,
  size: 3,
  digest: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
};
const r: Row = {
  date: "2026-01-02",
  version: 1,
  concept: "=SUM(1)",
  category: "Papel",
  notes: "",
  kind: "expense",
  voided: false,
  cents: "125050",
  id: "a",
  files: [f],
  boxes: [],
};
const rows = [r, { ...r, id: "b", voided: true, files: [] }];
const o = { s, heading: "Enero", cancel: () => {} };
const read = async () => new TextEncoder().encode("abc").buffer;
describe("operaciones", () => {
  it("calcula calendarios naturales y periodos equivalentes", () => {
    expect(periods(2, "2024-03-30")[0].to).toBe("2024-02-29");
    expect(periods(1, "2026-01-01")[1]).toEqual({
      from: "2025-12-29",
      to: "2026-01-04",
    });
    expect(periods(4, "2026-01-01")[0].from).toBe("2025-10-01");
    expect(periods(3, "2026-12-17")[0].to).toBe("2025-12-31");
    expect(prior({ from: "2026-01-01", to: "2026-01-05" }).from).toBe(
      "2025-12-27",
    );
  });
  it("conserva los céntimos y no contabiliza anulaciones", () => {
    expect(net(total)).toBe(-125050n);
    expect(delta(rows[1])).toBe(0n);
    expect(balances(s).at(-1)?.value).toBe(74950n);
    expect(table(2, s, rows)[1].at(-1)).toBe("749,50 €");
    expect(strFromU8(csv(journal(rows)))).toContain("'=SUM");
  });
  it("abre el ZIP, comprueba los PDF, el detalle en Excel y el índice", async () => {
    const data = unzipSync(await archive(o, rows, [f], read));
    const meta = JSON.parse(strFromU8(data["Manifiesto.json"]));
    expect(meta).toMatchObject({
      revision: s.revision,
      rows: 2,
      active: 1,
      attached: 1,
      closing: "74950",
    });
    expect(Object.keys(data).every((p) => !p.includes(".."))).toBe(true);
    expect(strFromU8(data["Justificantes/test.pdf"])).toBe("abc");
    for (const n of ["01_Resumen.pdf", "04_Cierres.pdf", "05_Incidencias.pdf"])
      expect((await PDFDocument.load(data[n])).getPageCount()).toBe(1);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(new Uint8Array(data["02_Libro.xlsx"]).buffer);
    expect(wb.worksheets[0].getRow(6).getCell(5).value).toBe(-1250.5);
    expect(wb.worksheets[0].lastRow?.getCell(12).value).toBe("0");
    expect(wb.worksheets[0].getRow(6).getCell(12).value).toBe("-125050");
  });
  it("ajusta cada columna de Excel a su texto más largo", async () => {
    const long = { ...r, concept: "Reparación de la cámara frigorífica" };
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      (await sheet(journal([r, long, { ...r, notes: "x".repeat(200) }]), o))
        .buffer,
    );
    const width = (column: number) => wb.worksheets[0].getColumn(column).width;
    expect(width(1)).toBe(19);
    expect(width(2)).toBe(long.concept.length + 3);
    expect(width(10)).toBe(54);
  });
  it("excluye documentos por defecto y rechaza adjuntos alterados o externos", async () => {
    const data = unzipSync(await archive(o, rows, [], read));
    expect(Object.keys(data).some((p) => p.startsWith("Justificantes"))).toBe(
      false,
    );
    await expect(
      archive(o, rows, [f], async () => new ArrayBuffer(0)),
    ).rejects.toThrow("dañado");
    await expect(archive(o, [], [f], read)).rejects.toThrow(
      "fuera del periodo",
    );
  });
  it("excluye las fichas y los bytes de adjuntos sin autorización", async () => {
    const secret = { ...f, id: "private", name: "privado.pdf" };
    const files = unzipSync(
      await archive(o, [{ ...r, files: [f, secret] }], [f], read),
    );
    expect(Object.keys(files)).not.toContain("Justificantes/private.pdf");
    expect(strFromU8(files["06_Documentos.csv"])).not.toContain("privado.pdf");
    expect(strFromU8(files["Indice_documental.csv"])).not.toContain(
      "privado.pdf",
    );
  });
  it("mantiene los avisos urgentes y respeta opciones de documentación", () => {
    const b = { backup_error: "Error" } as Book;
    expect(
      tasks(b, defaults, { ...s, missing: 1 }, true, 0).map((t) => t.id),
    ).toEqual(["backup", "close"]);
    expect(
      tasks(
        b,
        { ...defaults, missing: true },
        { ...s, missing: 1 },
        true,
        0,
      ).map((t) => t.id),
    ).toContain("missing");
  });
});

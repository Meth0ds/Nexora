import {
  Document,
  Page,
  Text,
  View,
  Font,
  StyleSheet,
  pdf,
} from "@react-pdf/renderer";
import { Buffer } from "buffer";
if (!("Buffer" in globalThis)) Object.assign(globalThis, { Buffer });
const regular = "/fonts/inter-latin-400-normal.woff";
const bold = "/fonts/inter-latin-600-normal.woff";
import type { Book } from "./types";
import type { ComparisonDocument } from "./comparison-model";
import {
  reportLabels,
  reportOpeningCash,
  type ReportOptions,
} from "./report-model";
import { reportScopeLabel } from "./report-model";
import { reportRows } from "./report-table";
export * from "./report-model";
export * from "./report-table";
import { debitMoney, money } from "./money";
Font.register({
  family: "Inter",
  fonts: [
    { src: regular, fontWeight: 400 },
    { src: bold, fontWeight: 600 },
  ],
});
Font.registerHyphenationCallback((word) => [word]);

export function generateComparisonPdf(data: ComparisonDocument) {
  const widths = ["40%", "16%", "16%", "16%", "12%"];
  return pdf(
    <Document title="Comparación de periodos" author={data.business}>
      <Page
        size="A4"
        orientation="landscape"
        style={{ fontFamily: "Inter", padding: 32, fontSize: 9 }}
      >
        <View fixed style={{ paddingBottom: 14 }}>
          <Text style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>
            Comparación de periodos
          </Text>
          <Text>{data.business}</Text>
          <Text>{data.perspective}</Text>
          <Text>Periodo A · {data.first}</Text>
          <Text>Periodo B · {data.second}</Text>
        </View>
        <View
          fixed
          style={{ flexDirection: "row", paddingVertical: 6, fontWeight: 600 }}
        >
          {[
            "Indicador",
            "Periodo A",
            "Periodo B",
            "Diferencia",
            "Variación",
          ].map((item, index) => (
            <Text
              key={item}
              style={{
                width: widths[index],
                textAlign: index ? "right" : "left",
              }}
            >
              {item}
            </Text>
          ))}
        </View>
        {data.rows.map((row) => (
          <View
            key={row.label}
            wrap={false}
            style={{
              flexDirection: "row",
              borderBottomWidth: 0.5,
              borderColor: "#D8DFE4",
              paddingVertical: 5,
            }}
          >
            {[
              row.label,
              money(row.first),
              money(row.second),
              money(row.difference),
              row.variation,
            ].map((item, index) => (
              <Text
                key={index}
                style={{
                  width: widths[index],
                  textAlign: index ? "right" : "left",
                }}
              >
                {item}
              </Text>
            ))}
          </View>
        ))}
      </Page>
    </Document>,
  ).toBlob();
}
const styles = StyleSheet.create({
  page: {
    fontFamily: "Inter",
    fontSize: 8,
    color: "#222222",
    paddingTop: 124,
    paddingBottom: 50,
    paddingHorizontal: 30,
  },
  header: {
    position: "absolute",
    top: 23,
    left: 30,
    right: 30,
    height: 76,
  },
  heading: { textAlign: "left" },
  title: { fontSize: 13, fontWeight: 600, marginBottom: 5 },
  business: { fontSize: 10, marginBottom: 5 },
  scope: { fontSize: 7, color: "#555555", lineHeight: 1.3 },
  row: {
    flexDirection: "row",
    borderBottomWidth: 0.5,
    borderBottomColor: "#dddddd",
    paddingVertical: 6,
  },
  cell: { paddingHorizontal: 5, lineHeight: 1.35, fontSize: 8 },
  tableHead: {
    position: "absolute",
    top: 102,
    left: 30,
    right: 30,
    flexDirection: "row",
    paddingVertical: 6,
    borderBottomWidth: 0.75,
    borderBottomColor: "#555555",
    fontSize: 7,
    fontWeight: 600,
  },
  footer: {
    position: "absolute",
    bottom: 23,
    left: 30,
    right: 30,
    flexDirection: "row",
    justifyContent: "space-between",
    fontSize: 6.5,
    color: "#555555",
    borderTopWidth: 0.5,
    borderTopColor: "#dddddd",
    paddingTop: 8,
  },
  openingNote: {
    fontSize: 7.5,
    color: "#526572",
    marginTop: 4,
    fontWeight: 400,
  },
  totals: {
    paddingVertical: 10,
    paddingHorizontal: 5,
    marginTop: 14,
    borderTopWidth: 0.75,
    borderTopColor: "#555555",
  },
  totalLine: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 6,
  },
  notice: {
    fontSize: 7,
    color: "#555555",
    lineHeight: 1.4,
    marginTop: 12,
  },
  opening: {
    paddingVertical: 8,
    paddingHorizontal: 5,
    marginBottom: 4,
    fontWeight: 600,
  },
  day: {
    backgroundColor: "#f4f8fa",
    padding: 8,
    fontWeight: 600,
    marginTop: 12,
  },
});
export function ReportDocument({
  book,
  options: o,
  part,
  section,
  preparedTable,
}: {
  book: Book;
  options: ReportOptions;
  preparedTable?: ReturnType<typeof reportRows>;
  part?: {
    begin: number;
    end: number;
  };
  section?: { first: boolean; last: boolean };
}) {
  const table = preparedTable ?? reportRows(book, { ...o, notes: false });
  const detailed = !["daily", "monthly", "boxes"].includes(o.kind);
  const opening = reportOpeningCash(book, o);
  const columns = table.widths.map((width, index) => ({
    width: `${width}%`,
    paddingHorizontal: 5,
    textAlign: table.moneyColumns.includes(index)
      ? ("right" as const)
      : ("left" as const),
  }));
  const cells = columns.map((column) => ({ ...styles.cell, ...column }));
  // React PDF repeatedly lays out the remainder of a wrapping Page. Bound
  // that work while allowing content, including notes, to wrap inside each batch.
  const batchSize = part ? 40 : 200;
  const begin = part?.begin ?? 0;
  const end = part?.end ?? table.rows.length;
  const batchCount = Math.max(1, Math.ceil((end - begin) / batchSize));
  return (
    <Document
      title={reportLabels[o.kind]}
      author={book.settings?.business ?? ""}
      subject={reportScopeLabel(book, o)}
    >
      {Array.from({ length: batchCount }, (_, batch) => {
        const start = begin + batch * batchSize;
        const rows = table.rows.slice(start, Math.min(start + batchSize, end));
        return (
          <Page
            key={batch}
            size={o.paper}
            orientation={o.landscape ? "landscape" : "portrait"}
            style={styles.page}
            wrap
          >
            <View style={styles.header} fixed>
              <View style={styles.heading}>
                <Text style={styles.title}>{reportLabels[o.kind]}</Text>
                <Text style={styles.business}>{book.settings?.business}</Text>
                <Text style={styles.scope}>{reportScopeLabel(book, o)}</Text>
              </View>
            </View>
            <View style={styles.tableHead} fixed>
              {table.headers.map((h, i) => (
                <Text key={h} style={columns[i]}>
                  {h}
                </Text>
              ))}
            </View>
            {section?.first !== false &&
              start === 0 &&
              !o.partial &&
              !o.hide_balance &&
              (o.kind === "detailed" || opening) && (
                <View style={styles.opening} wrap={false}>
                  <Text>
                    Saldo al inicio del periodo:{" "}
                    {money(book.totals.opening_cents)}
                  </Text>
                  {opening && (
                    <Text style={styles.openingNote}>
                      {opening.description}
                    </Text>
                  )}
                </View>
              )}
            {rows.length ? (
              rows.map((row, localIndex) => {
                const index = start + localIndex;
                return (
                  <View key={index}>
                    <View style={styles.row} wrap={false}>
                      {row.map((cell, i) => (
                        <Text key={i} style={cells[i]}>
                          {cell}
                        </Text>
                      ))}
                    </View>
                    {detailed && o.notes && book.entries[index]?.notes && (
                      <Text
                        style={{
                          fontSize: 7,
                          lineHeight: 1.4,
                          padding: 8,
                          color: "#555555",
                        }}
                      >
                        Observaciones: {book.entries[index].notes}
                      </Text>
                    )}
                  </View>
                );
              })
            ) : (
              <Text style={{ padding: 20, color: "#555555" }}>
                No hay movimientos en este alcance.
              </Text>
            )}
            {section?.last !== false &&
              end === table.rows.length &&
              batch === batchCount - 1 && (
                <>
                  <View style={styles.totals} wrap={false}>
                    <Text style={{ fontWeight: 600, marginBottom: 10 }}>
                      {o.partial
                        ? "Totales de la selección o consulta"
                        : "Totales del periodo"}
                    </Text>
                    {[
                      ...(opening
                        ? [
                            [
                              "Saldo al inicio del periodo",
                              book.totals.opening_cents,
                            ],
                            ["Efectivo de apertura", opening.cents],
                          ]
                        : []),
                      ["Entradas", book.totals.query_income_cents],
                      ["Salidas", book.totals.query_outgoing_cents],
                      ["Ajustes", book.totals.query_adjustment_cents],
                      ...(!o.partial && !o.hide_balance
                        ? [
                            [
                              "Saldo real al final del periodo",
                              book.totals.closing_cents,
                            ],
                          ]
                        : []),
                    ].map(([label, value]) => (
                      <View key={label} style={styles.totalLine}>
                        <Text>{label}</Text>
                        <Text>
                          {label === "Salidas"
                            ? debitMoney(value)
                            : money(value)}
                        </Text>
                      </View>
                    ))}
                  </View>
                  {o.partial && (
                    <Text style={styles.notice}>
                      INFORME PARCIAL. Los totales corresponden exclusivamente a
                      los registros incluidos y no representan el efectivo
                      disponible del fondo general. Se omite el saldo acumulado
                      para evitar una continuidad ficticia.
                    </Text>
                  )}
                  {book.totals.pending_count > 0 && (
                    <Text style={styles.notice}>
                      {book.totals.pending_count} agrupaciones sin desglose. El
                      importe conjunto se contabiliza una sola vez. Los importes
                      individuales pendientes no se reparten entre las cajas.
                    </Text>
                  )}
                </>
              )}
            <View style={styles.footer} fixed>
              <Text>
                Generado: {new Date(book.generated_at).toLocaleString("es-ES")}
              </Text>
              {!part && !section && (
                <Text
                  render={({ pageNumber, totalPages }) =>
                    `Página ${pageNumber} de ${totalPages}`
                  }
                />
              )}
            </View>
          </Page>
        );
      })}
    </Document>
  );
}
export async function generatePdf(
  book: Book,
  options: ReportOptions,
  profile?: { sample: (phase: string) => void; partSize?: number },
): Promise<Blob> {
  const table = reportRows(book, { ...options, notes: false });
  profile?.sample("rows");
  const partSize = profile?.partSize ?? 500;
  if (table.rows.length <= partSize) {
    const blob = await pdf(
      <ReportDocument book={book} options={options} preparedTable={table} />,
    ).toBlob();
    profile?.sample("render");
    return blob;
  }

  async function* parts() {
    for (let begin = 0; begin < table.rows.length; begin += partSize) {
      yield pdf(
        <ReportDocument
          book={book}
          options={options}
          preparedTable={table}
          part={{ begin, end: Math.min(begin + partSize, table.rows.length) }}
        />,
      ).toBlob();
    }
  }
  return assemblePdf(book, options, parts(), profile?.sample);
}

export async function generatePagedPdf(
  summary: Book,
  options: ReportOptions,
  count: number,
  read: (index: number) => Promise<Book["entries"]>,
): Promise<Blob> {
  if (!count || ["daily", "monthly", "boxes"].includes(options.kind))
    return generatePdf(summary, options);
  async function* parts() {
    for (let index = 0; index < count; index++) {
      const book = { ...summary, entries: await read(index) };
      yield pdf(
        <ReportDocument
          book={book}
          options={options}
          part={{ begin: 0, end: book.entries.length }}
          section={{ first: index === 0, last: index === count - 1 }}
        />,
      ).toBlob();
    }
  }
  return assemblePdf(summary, options, parts());
}

async function assemblePdf(
  book: Book,
  options: ReportOptions,
  parts: AsyncIterable<Blob>,
  sample?: (phase: string) => void,
): Promise<Blob> {
  // Keep compressed pages while laying out one block of movements at a time.
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const output = await PDFDocument.create();
  output.setTitle(reportLabels[options.kind]);
  output.setAuthor(book.settings?.business ?? "");
  output.setSubject(reportScopeLabel(book, options));
  for await (const blob of parts) {
    sample?.("render");
    const source = await PDFDocument.load(await blob.arrayBuffer());
    for (const page of await output.copyPages(source, source.getPageIndices()))
      output.addPage(page);
    sample?.("merge");
  }
  const pages = output.getPages();
  const font = await output.embedFont(StandardFonts.Helvetica);
  for (const [index, page] of pages.entries()) {
    const text = `Página ${index + 1} de ${pages.length}`;
    const size = 6.5;
    page.drawText(text, {
      font,
      size,
      x: page.getWidth() - 30 - font.widthOfTextAtSize(text, size),
      y: 24,
      color: rgb(1 / 3, 1 / 3, 1 / 3),
    });
  }
  sample?.("numbering");
  const bytes = await output.save();
  sample?.("serialization");
  return new Blob([new Uint8Array(bytes).buffer], {
    type: "application/pdf",
  });
}

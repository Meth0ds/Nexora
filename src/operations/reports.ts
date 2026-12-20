import { controlSummary, difference } from "../control-model";
import { money } from "../money";
import {
  delta,
  kindLabels,
  missing,
  net,
  type Metric,
  type Row,
  type Summary,
} from "./model";

export const catalog = [
  "Libro de caja",
  "Resumen diario",
  "Resumen mensual",
  "Resumen anual",
  "Gastos por categoría",
  "Ingresos por procedencia",
  "Cierres y ajustes",
  "Descuadres",
  "Actividad del libro",
  "Justificantes",
  "Comparar periodos",
];
export const columns = [
  "Fecha",
  "Concepto",
  "Clase",
  "Categoría",
  "Efecto",
  "Importe original",
  "Reparto en céntimos",
  "Estado",
  "ID",
  "Observaciones",
];
export type Table = string[][];
export function journal(rows: Row[], selected = columns): Table {
  const idx = columns
    .map((_, i) => i)
    .filter((i) => selected.includes(columns[i]));
  return [
    idx.map((i) => columns[i]),
    ...rows.map((r) => {
      const values = [
        r.date,
        r.concept,
        kindLabels[r.kind],
        r.category,
        money(delta(r)),
        money(r.cents),
        r.boxes.map(([n, c]) => n + " · " + c).join(" / "),
        r.voided ? "Anulado" : "Vigente",
        r.id,
        r.notes,
      ];
      return idx.map((i) => values[i]);
    }),
  ];
}
export function documents(rows: Row[]): Table {
  const table = [
    [
      "ID movimiento",
      "Fecha de pago",
      "Concepto",
      "Documento",
      "Tipo",
      "Proveedor",
      "Referencia",
      "Emisión",
      "Importe documental",
      "Estado",
      "Bytes",
      "SHA-256",
    ],
  ];
  for (const r of rows) {
    if (r.voided) continue;
    if (missing(r))
      table.push([
        r.id,
        r.date,
        r.concept,
        "Sin justificante",
        "",
        "",
        "",
        "",
        "",
        "Pendiente",
        "",
        "",
      ]);
    for (const f of r.files) {
      const n = f.note;
      table.push([
        r.id,
        r.date,
        r.concept,
        f.name,
        n?.class || "",
        n?.supplier || "",
        n?.reference || "",
        n?.issued || "",
        n?.amount ? money(n.amount) : "",
        n?.verified ? "Verificado" : "Sin verificar",
        String(f.size),
        f.digest,
      ]);
    }
  }
  return table;
}
export function issues(rows: Row[], s: Summary): Table {
  const data = [["Fecha", "Concepto", "Incidencia", "ID"]];
  for (const r of rows) {
    if (r.voided) continue;
    if (missing(r)) data.push([r.date, r.concept, "Sin justificante", r.id]);
    if (!r.category && !r.kind.startsWith("adjustment"))
      data.push([r.date, r.concept, "Sin categoría", r.id]);
  }
  for (const d of s.closures.map(difference))
    if (d.state === "review" || d.residual !== 0n)
      data.push([
        d.date,
        "Cierre",
        d.state === "review"
          ? "Pendiente de revisión"
          : "Diferencia pendiente de " + money(d.residual),
        "",
      ]);
  return data;
}
export function summary(s: Summary): Table {
  const t = s.total,
    c = controlSummary(s.closures.map(difference));
  return [
    ["Concepto", "Valor"],
    ["Fondo al inicio", money(s.opening)],
    ["Entradas", money(t.income)],
    ["Salidas", money(t.outgoing)],
    ["Ajustes", money(t.adjustment)],
    ["Variación neta", money(net(t))],
    ["Fondo al cierre", money(BigInt(s.opening) + net(t))],
    ["Movimientos vigentes", String(t.count)],
    ["Gastos sin justificante", String(s.missing)],
    ["Desviación absoluta de cierres vigentes", money(c.absolute)],
    ["Cierres en revisión", String(c.pending)],
  ];
}
export function table(
  index: number,
  s: Summary,
  rows: Row[],
  selected = columns,
): Table {
  if (index === 0) return journal(rows, selected);
  if (index === 9) return documents(rows);
  if (index === 8)
    return [
      ["Jornada", "Fecha de registro", "Acción", "ID movimiento"],
      ...(s.events ?? []).map(([date, time, action, id]) => [
        date,
        time,
        action,
        id || "Jornada",
      ]),
    ];
  if (index === 5)
    return [
      ["Procedencia", "Entradas"],
      ...s.boxes.map(([b, c]) => [b, money(c)]),
    ];
  if (index === 6 || index === 7)
    return [
      [
        "Fecha",
        "Esperado",
        "Contado",
        "Inicial",
        "Ajuste",
        "Final",
        "Pendiente",
        "Estado",
        "Motivo",
      ],
      ...s.closures
        .map(difference)
        .filter(
          (d) =>
            index === 6 ||
            d.initial !== 0n ||
            d.residual !== 0n ||
            d.state === "review",
        )
        .map((d) => [
          d.date,
          d.expected === null ? "Sin dato" : money(d.expected),
          money(d.counted),
          d.initial === null ? "Sin dato" : money(d.initial),
          d.adjustment === null ? "Sin dato" : money(d.adjustment),
          money(d.closing),
          money(d.residual),
          d.state === "review" ? "En revisión" : "Cerrado",
          d.cause || d.reason,
        ]),
    ];
  if (index === 4)
    return [
      ["Categoría", "Salidas", "Peso"],
      ...Object.entries(s.categories)
        .filter(([, m]) => BigInt(m.outgoing) > 0n)
        .sort((a, b) => Number(BigInt(b[1].outgoing) - BigInt(a[1].outgoing)))
        .map(([k, m]) => [
          k || "Sin categoría",
          money(m.outgoing),
          percent(m.outgoing, s.total.outgoing),
        ]),
    ];
  const groups = new Map<string, Metric>();
  for (const [date, m] of Object.entries(s.days).sort()) {
    const key = date.slice(0, index === 1 ? 10 : index === 2 ? 7 : 4);
    const a = groups.get(key) || {
      count: 0,
      income: "0",
      outgoing: "0",
      adjustment: "0",
    };
    for (const k of ["income", "outgoing", "adjustment"] as const)
      a[k] = String(BigInt(a[k]) + BigInt(m[k]));
    a.count += m.count;
    groups.set(key, a);
  }
  let balance = BigInt(s.opening);
  return [
    [
      "Periodo",
      "Movimientos",
      "Entradas",
      "Salidas",
      "Ajustes",
      "Neto",
      "Cierre",
    ],
    ...Array.from(groups, ([k, m]) => [
      k,
      String(m.count),
      money(m.income),
      money(m.outgoing),
      money(m.adjustment),
      money(net(m)),
      money((balance += net(m))),
    ]),
  ];
}
export function percent(value: string, base: string) {
  return BigInt(base)
    ? (Number((BigInt(value) * 1000n) / BigInt(base)) / 10).toLocaleString(
        "es-ES",
      ) + " %"
    : "—";
}

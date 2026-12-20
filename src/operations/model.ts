import { monthRange, today, localBookDate, MIN_BOOK_DATE } from "../money";
import type { Closing } from "../control-model";
import type { MovementAttachment } from "../movement-attachment";
import type { Kind } from "../types";
export interface DocumentNote {
  supplier: string;
  reference: string;
  class: string;
  amount: string;
  issued: string;
  verified: boolean;
}
export interface FileInfo extends MovementAttachment {
  digest: string;
  note: DocumentNote | null;
}
export interface Row {
  id: string;
  date: string;
  kind: Kind;
  concept: string;
  category: string;
  notes: string;
  cents: string;
  voided: boolean;
  files: FileInfo[];
  boxes: [string, string][];
  version: number;
}
export interface Metric {
  income: string;
  outgoing: string;
  adjustment: string;
  count: number;
}
export interface Period {
  from: string;
  to: string;
}
export interface Summary extends Period {
  events?: [string, string, string, string | null][];
  business: string;
  revision: string;
  opening: string;
  total: Metric;
  categories: Record<string, Metric>;
  days: Record<string, Metric>;
  boxes: [string, string][];
  closures: Closing[];
  missing: number;
  files: number;
  bytes: number;
}
export type Cursor = [date: string, position: string, id: string];
export type Page = { rows: Row[]; cursor: Cursor | null; revision: string };
export const net = (m: Metric) =>
  BigInt(m.income) - BigInt(m.outgoing) + BigInt(m.adjustment);
export const kindLabels: Record<Kind, string> = {
  collection: "Cobro",
  other_income: "Otro ingreso",
  expense: "Gasto",
  other_outgoing: "Otra salida",
  adjustment_negative: "Ajuste negativo",
  adjustment_positive: "Ajuste positivo",
};
export const outgoing = (r: Row) =>
  r.kind === "expense" || r.kind === "other_outgoing";
export const missing = (r: Row) => !r.voided && outgoing(r) && !r.files.length;
export const delta = (r: Row) =>
  r.voided
    ? 0n
    : (outgoing(r) || r.kind === "adjustment_negative" ? -1n : 1n) *
      BigInt(r.cents);
export const sections = [
  ["overview", "Resumen", "dashboard"],
  ["days", "Jornadas", "calendar"],
  ["documents", "Documentos", "folder"],
  ["analysis", "Informes por periodo", "chart"],
  ["package", "Paquete de asesoría", "file"],
  ["tasks", "Tareas pendientes", "check"],
  ["automation", "Automatizaciones", "settings"],
] as const;
export type Section = (typeof sections)[number][0];
export const presets = [
  "Hoy",
  "Semana",
  "Mes",
  "Mes interanual",
  "Trimestre",
  "Año",
];
export function periods(index: number, day = today()): [Period, Period] {
  const [y, m, d] = day.split("-").map(Number);
  const iso = (month: number, date: number) =>
    localBookDate(new Date(y, month - 1, date, 12));
  const shift = (n: number) => iso(m, d + n);
  if (!index)
    return [
      { from: shift(-1), to: shift(-1) },
      { from: day, to: day },
    ];
  if (index === 1) {
    const off = (new Date(y, m - 1, d).getDay() + 6) % 7;
    return [
      { from: shift(-off - 7), to: shift(-off - 1) },
      { from: shift(-off), to: shift(6 - off) },
    ];
  }
  const span = index === 4 ? 3 : index === 5 ? 12 : 1;
  const start = m - ((m - 1) % span),
    prev = start - (index === 3 ? 12 : span);
  return [
    { from: iso(prev, 1), to: iso(prev + span, 0) },
    { from: iso(start, 1), to: iso(start + span, 0) },
  ];
}
export function prior(p: Period): Period {
  const month = monthRange(p.from.slice(0, 7));
  if (month.from === p.from && month.to === p.to) return periods(2, p.from)[0];
  const time = Date.parse(p.from),
    day = 86400000;
  const iso = (n: number) =>
    new Date(Math.max(Date.parse(MIN_BOOK_DATE), n)).toISOString().slice(0, 10);
  return {
    from: iso(time - (Date.parse(p.to) - time) - day),
    to: iso(time - day),
  };
}
export function balances(s: Summary) {
  let balance = BigInt(s.opening);
  const rows = Object.entries(s.days)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, m]) => ({ date, value: (balance += net(m)) }));
  const all = [{ date: s.from, value: BigInt(s.opening) }, ...rows];
  const lo = all.reduce((a, b) => (a < b.value ? a : b.value), all[0].value),
    high = all.reduce((a, b) => (a > b.value ? a : b.value), all[0].value);
  return all.map((v, i) => ({
    ...v,
    x: (i * 600) / Math.max(1, all.length - 1),
    y: high === lo ? 70 : 130 - Number(((v.value - lo) * 120n) / (high - lo)),
  }));
}

export const MAX_ATTACHMENT_BYTES = 96 * 1024 * 1024;

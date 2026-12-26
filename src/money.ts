export const MAX_AMOUNT_CENTS = 9_000_000_000_000n;
export const MIN_BOOK_DATE = "1900-01-01";
export const MAX_BOOK_DATE = "9999-12-31";

export function isBookDate(value: string): boolean {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value < MIN_BOOK_DATE ||
    value > MAX_BOOK_DATE
  )
    return false;
  const date = new Date(value + "T00:00:00Z");
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}
export function shiftBookDay(value: string, delta: -1 | 1): string | null {
  if (!isBookDate(value)) return null;
  const date = new Date(value + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + delta);
  const next = date.toISOString().split("T")[0];
  return isBookDate(next) ? next : null;
}

export function localBookDate(date: Date): string {
  return [
    String(date.getFullYear()).padStart(4, "0"),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}
export function parseMoney(value: string, allowZero = false): string {
  const clean = value.trim().replace(/\s*€$/, "");
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(clean))
    throw new Error(
      "Introduce un importe como 125,50, con un máximo de dos decimales.",
    );
  const [whole, decimal = ""] = clean.replaceAll(".", "").split(",");
  const cents = BigInt(whole) * 100n + BigInt(decimal.padEnd(2, "0"));
  if (cents > MAX_AMOUNT_CENTS || (!allowZero && cents === 0n))
    throw new Error(
      allowZero
        ? "El importe no puede superar 90.000.000.000 €."
        : "El importe debe ser mayor que cero y no superar 90.000.000.000 €.",
    );
  return cents.toString();
}
export function money(cents: string | bigint | null | undefined): string {
  if (cents === null || cents === undefined) return "Pendiente";
  const n = BigInt(cents);
  const abs = n < 0n ? -n : n;
  return `${n < 0n ? "−" : ""}${(abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${(abs % 100n).toString().padStart(2, "0")} €`;
}
/** Importe de una salida: el dato se guarda en positivo y solo la presentación lleva el signo. */
export function debitMoney(cents: string | bigint | null | undefined): string {
  if (cents === null || cents === undefined) return "Pendiente";
  const value = BigInt(cents);
  return money(value < 0n ? value : -value);
}
export function isNegative(cents: string | bigint | null | undefined): boolean {
  if (cents === null || cents === undefined) return false;
  return BigInt(cents) < 0n;
}
export function inputMoney(cents: string): string {
  const n = BigInt(cents);
  const abs = n < 0n ? -n : n;
  return `${n < 0n ? "-" : ""}${abs / 100n},${(abs % 100n).toString().padStart(2, "0")}`;
}
export function today(): string {
  return localBookDate(new Date());
}
export function monthRange(month = today().slice(0, 7)): {
  from: string;
  to: string;
} {
  const [y, m] = month.split("-").map(Number);
  return {
    from: `${month}-01`,
    to: `${month}-${new Date(Date.UTC(y, m, 0)).getUTCDate()}`,
  };
}
const dateFormats = new Map<string, Intl.DateTimeFormat>();
const defaultDateFormat = {
  day: "2-digit",
  month: "short",
  year: "numeric",
} as const;

export function dateLabel(
  date: string,
  options: Intl.DateTimeFormatOptions = defaultDateFormat,
): string {
  const value = new Date(`${date}T00:00:00Z`);
  // Keep the native behavior for invalid dates and unusual option combinations.
  if (
    !Number.isFinite(value.getTime()) ||
    options.timeStyle ||
    !(
      options.dateStyle ||
      options.year ||
      options.month ||
      options.day ||
      options.weekday
    )
  ) {
    return value.toLocaleDateString("es-ES", { ...options, timeZone: "UTC" });
  }
  const key = JSON.stringify(options);
  let format = dateFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat("es-ES", { ...options, timeZone: "UTC" });
    if (dateFormats.size >= 24) dateFormats.clear();
    dateFormats.set(key, format);
  }
  return format.format(value);
}

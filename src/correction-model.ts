import { isBookDate, parseMoney } from "./money";
import type { Entry } from "./types";

export interface CorrectionDraft {
  id: string;
  version: number;
  corrected_cents: string;
  reason: string;
  box_id: string | null;
  compensation_date: string | null;
}

export interface CorrectionPreview {
  date: string;
  closing_before: string;
  closing_after: string;
  delta_cents: string;
  affected_days: string[];
  closure_revision: number;
  protected?: boolean;
  book_revision: string | null;
}

export interface CorrectionLink {
  original_id: string;
  original_date: string;
  adjustment_id: string;
  adjustment_date: string;
  before_cents: string;
  after_cents: string;
  reason: string;
  active: boolean;
}

export function correctionDraft(
  entry: Pick<
    Entry,
    "id" | "version" | "date" | "allocated" | "allocations" | "cents"
  >,
  input: { amount: string; reason: string; date: string | null; box: string },
  today: string,
): CorrectionDraft {
  const corrected = parseMoney(input.amount);
  const reason = input.reason.trim();
  if (corrected === entry.cents)
    throw Error("El importe coincide con el original.");
  if (!reason || reason.length > 500)
    throw Error(
      "Indica el motivo de la corrección en un máximo de 500 caracteres.",
    );
  if (
    input.date !== null &&
    (!isBookDate(input.date) || input.date <= entry.date || input.date > today)
  )
    throw Error(
      "Elige una jornada abierta posterior al movimiento y no posterior a hoy.",
    );
  if (entry.allocated) {
    const row = entry.allocations.find((item) => item.box_id === input.box);
    if (!row) throw Error("Elige la caja a la que corresponde la diferencia.");
    if (BigInt(row.cents) + BigInt(corrected) <= BigInt(entry.cents))
      throw Error(
        "La caja debe conservar un importe positivo. Para modificar todo el reparto, reabre la jornada.",
      );
  }
  return {
    id: entry.id,
    version: entry.version,
    corrected_cents: corrected,
    reason,
    box_id: entry.allocated ? input.box : null,
    compensation_date: input.date,
  };
}

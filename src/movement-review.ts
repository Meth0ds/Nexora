import { call } from "./api";
import { exceedsLimit, type CategorySettings } from "./category-model";
import { money } from "./money";
import type { EntryDraft } from "./types";

type Candidate = Pick<EntryDraft, "id" | "kind" | "concept" | "date" | "cents">;

export async function movementWarning(
  { id, kind, concept, date, cents }: Candidate,
  settings?: CategorySettings,
) {
  // Earlier versions of the bridge do not expose the category configuration or duplicate check.
  if (!settings) return "";
  const duplicate = await call<boolean>("possible_duplicate", {
    candidate: { id, kind, concept, date, cents },
  });
  const messages = [];
  if (duplicate)
    messages.push(
      "Ya hay un movimiento de la misma clase, fecha, concepto e importe.",
    );
  if (exceedsLimit(cents, settings))
    messages.push(
      `El importe de ${money(cents)} supera el límite de ${money(settings.limit_cents)}.`,
    );
  return messages.join(" ");
}

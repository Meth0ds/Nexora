import { isOutgoing, sign } from "./domain";
import { inputMoney } from "./money";
import type {
  CashBox,
  Entry,
  Kind,
  MovementTemplateDraft,
  TemplateKind,
} from "./types";

export const templateKinds: readonly TemplateKind[] = [
  "collection",
  "other_income",
  "expense",
  "other_outgoing",
];

export function isTemplateKind(kind: Kind): kind is TemplateKind {
  return templateKinds.some((option) => option === kind);
}

export function templateFromEntry(entry?: Entry): MovementTemplateDraft {
  const collection = entry?.kind === "collection";
  return {
    name: "",
    kind: entry && isTemplateKind(entry.kind) ? entry.kind : "expense",
    concept: entry?.concept ?? "",
    category: entry?.category ?? "",
    notes: entry?.notes ?? "",
    boxes:
      entry && (collection || isOutgoing(entry.kind))
        ? entry.boxes.slice()
        : [],
    split: collection && (entry.boxes.length === 1 || entry.allocated),
    fixed_cents: entry?.cents ?? null,
    allocations: collection && entry.boxes.length > 1 ? entry.allocations : [],
  };
}

export function inTemplateDirection(kind: Kind, direction?: "in" | "out") {
  return (
    !direction || (sign(kind) < 0 ? direction === "out" : direction === "in")
  );
}

export function movementSeed(
  source: Entry | MovementTemplateDraft | undefined,
  boxes: readonly CashBox[],
  preserveInactive = false,
) {
  const missing = (id: string) =>
    !boxes.some((box) => box.id === id && box.active);
  // An outgoing goes on without a retired box: nothing depends on it.
  const optional = !!source && isOutgoing(source.kind);
  const reassign =
    !preserveInactive && !optional && !!source?.boxes.some(missing);
  const kept = (source?.boxes ?? []).filter(
    (id) => preserveInactive || !optional || !missing(id),
  );
  const cents =
    source && ("fixed_cents" in source ? source.fixed_cents : source.cents);
  return {
    reassign,
    boxes: reassign ? [] : kept,
    split:
      reassign ||
      !source ||
      ("split" in source ? source.split : source.allocated),
    amounts: Object.fromEntries(
      (reassign ? [] : (source?.allocations ?? [])).map((a) => [
        a.box_id,
        inputMoney(a.cents),
      ]),
    ),
    amount: cents ? inputMoney(cents) : "",
    kind: source?.kind,
    concept: source?.concept ?? "",
    category: source?.category ?? "",
    notes: source?.notes ?? "",
  };
}

/** What an outgoing template says about the box it leaves from. */
export function originNote(
  template: MovementTemplateDraft,
  boxes: readonly CashBox[],
) {
  if (!isOutgoing(template.kind) || !template.boxes.length) return "";
  const origin = boxes.find((box) => box.id === template.boxes[0]);
  return origin?.active
    ? "Sale de " + origin.name
    : "Su caja está inactiva: se registrará sin indicar";
}

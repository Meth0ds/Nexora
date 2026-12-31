import { isOutgoing } from "./domain";
import { errorText } from "./ipc-error";
import { inputMoney, isBookDate, MAX_AMOUNT_CENTS, parseMoney } from "./money";
import type { Entry, EntryDraft } from "./types";

type EntryInput = Pick<
  Entry,
  "date" | "kind" | "concept" | "category" | "notes"
> & {
  amount: string;
  openingDate: string;
  boxes: string[];
  amounts: Record<string, string>;
  split: boolean;
  suggested: string;
  initial?: Entry;
  allocationOnly?: boolean;
};

type Validation =
  | { field: "boxes" | "concept" }
  | { field: "date" | "amount" | "total"; message: string }
  | { field: "allocations"; errors: Record<string, string> }
  | { field: "valid"; entry: EntryDraft };

export function parseAllocations(
  boxes: string[],
  amounts: Record<string, string>,
) {
  const allocations: Entry["allocations"] = [];
  const errors: Record<string, string> = {};
  let sum = 0n;
  for (const id of boxes) {
    try {
      const cents = parseMoney(amounts[id] ?? "");
      allocations.push({ box_id: id, cents });
      sum += BigInt(cents);
    } catch (error) {
      errors[id] = amounts[id]?.trim()
        ? errorText(error)
        : "Indica el importe de esta caja.";
    }
  }
  return { allocations, errors, cents: sum.toString() };
}

/** Never turn a partial allocation into a confirmed total. */
export function amountAfterSplit(
  boxes: string[],
  amounts: Record<string, string>,
  previous: string,
) {
  const entered = boxes.filter((id) => Object.hasOwn(amounts, id));
  // Switching back without filling the split retains the original amount,
  // including a single amount carried over when adding the second box.
  if (
    !entered.length ||
    (entered.length === 1 && amounts[entered[0]] === previous)
  )
    return previous;
  const { cents, errors } = parseAllocations(boxes, amounts);
  return Object.keys(errors).length ? "" : inputMoney(cents);
}

export function validateEntryDraft(input: EntryInput): Validation {
  const collection = input.kind === "collection";
  // In an outgoing the box only says where the money left from: it is never
  // given an amount, so it cannot turn into a balance of its own.
  const named = isOutgoing(input.kind) && input.boxes.length === 1;
  const boxes = collection || named ? input.boxes : [];
  if (collection && !boxes.length) return { field: "boxes" };
  if (!isBookDate(input.date))
    return { field: "date", message: "Elige una fecha entre 1900 y 9999." };
  if (input.date < input.openingDate)
    return {
      field: "date",
      message: "Elige una fecha a partir de la apertura del libro.",
    };

  let cents: string;
  let allocations: Entry["allocations"] = [];
  if (collection && boxes.length > 1 && input.split) {
    const parsed = parseAllocations(boxes, input.amounts);
    if (Object.keys(parsed.errors).length)
      return { field: "allocations", errors: parsed.errors };
    allocations = parsed.allocations;
    cents = parsed.cents;
  } else {
    try {
      cents = parseMoney(input.amount);
    } catch (error) {
      return {
        field: "amount",
        message: input.amount.trim()
          ? errorText(error)
          : "Indica el importe del movimiento.",
      };
    }
    if (collection && boxes.length === 1)
      allocations.push({ box_id: boxes[0], cents });
  }
  if (BigInt(cents) > MAX_AMOUNT_CENTS)
    return {
      field: "total",
      message: "La suma del reparto supera 90.000.000.000 €.",
    };
  if (input.allocationOnly && input.initial?.cents !== cents)
    return {
      field: "total",
      message: "El reparto debe coincidir con el importe total del movimiento.",
    };
  const concept = input.concept.trim() || input.suggested;
  if (!concept) return { field: "concept" };
  return {
    field: "valid",
    entry: {
      id: input.initial?.id ?? "",
      date: input.date,
      kind: input.kind,
      concept,
      cents,
      category: input.category,
      notes: input.notes,
      boxes,
      allocations,
      allocated: allocations.length > 0,
      version: input.initial?.version ?? 0,
    },
  };
}

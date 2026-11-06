import { useState, type FormEvent } from "react";
import { ArrowDownLeft, ArrowUpRight, ChevronDown, Plus } from "lucide-react";
import { Modal, ErrorMessage } from "./components";
import { api } from "./api";
import { inputMoney, money, parseMoney, today } from "./money";
import type { Book, Entry, Kind } from "./types";
export const kindLabels: Record<Kind, string> = {
  collection: "Recaudación de cajas",
  other_income: "Otra entrada",
  expense: "Gasto",
  other_outgoing: "Otra salida",
  adjustment_positive: "Ajuste · aumenta el fondo",
  adjustment_negative: "Ajuste · reduce el fondo",
};
export function sign(kind: Kind): number {
  return ["expense", "other_outgoing", "adjustment_negative"].includes(kind)
    ? -1
    : 1;
}
export function EntryForm({
  book,
  initial,
  kind,
  date,
  beforeId = null,
  afterId = null,
  onClose,
  onSaved,
  onRefresh,
}: {
  book: Book;
  initial?: Entry;
  kind: Kind;
  date?: string;
  beforeId?: string | null;
  afterId?: string | null;
  onClose: () => void;
  onSaved: (again: boolean, book: Book, date: string) => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const [type, setType] = useState<Kind>(initial?.kind ?? kind);
  const [entryDate, setDate] = useState(initial?.date ?? date ?? today());
  const [concept, setConcept] = useState(initial?.concept ?? "");
  const [value, setValue] = useState(initial ? inputMoney(initial.cents) : "");
  const [boxes, setBoxes] = useState<string[]>(initial?.boxes ?? []);
  const [split, setSplit] = useState(initial?.allocated ?? true);
  const [amounts, setAmounts] = useState<Record<string, string>>(
    Object.fromEntries(
      initial?.allocations.map((a) => [a.box_id, inputMoney(a.cents)]) ?? [],
    ),
  );
  const [category, setCategory] = useState(initial?.category ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [advanced, setAdvanced] = useState(
    !!initial?.notes || !!initial?.category,
  );
  const [position, setPosition] = useState(
    beforeId ? `before:${beforeId}` : afterId ? `after:${afterId}` : "",
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(false);
  const collection = type === "collection";
  const grouped = collection && boxes.length > 1;
  const outgoing = sign(type) < 0;
  const sum = () =>
    boxes
      .reduce((total, id) => total + BigInt(parseMoney(amounts[id] ?? "")), 0n)
      .toString();
  let total = "";
  try {
    total = grouped && split ? sum() : value ? parseMoney(value) : "";
  } catch {
    /* incomplete form */
  }
  const suggested = collection
    ? boxes
        .map((id) => book.boxes.find((b) => b.id === id)?.name)
        .filter(Boolean)
        .join(" + ")
    : "";
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError("");
    try {
      const cents = grouped && split ? sum() : parseMoney(value);
      const allocations = collection
        ? grouped
          ? split
            ? boxes.map((id) => ({
                box_id: id,
                cents: parseMoney(amounts[id] ?? ""),
              }))
            : []
          : boxes.map((id) => ({ box_id: id, cents }))
        : [];
      const entry: Entry = {
        id: initial?.id ?? "",
        date: entryDate,
        position: initial?.position ?? 0,
        kind: type,
        concept: concept.trim() || suggested,
        cents,
        category,
        notes,
        boxes: collection ? boxes : [],
        allocations,
        allocated: collection && (!grouped || split),
        voided: false,
        version: initial?.version ?? 0,
        created_at: initial?.created_at ?? "",
        updated_at: "",
      };
      setBusy(true);
      const duplicates = book.entries.some(
        (e) =>
          !e.voided &&
          e.id !== entry.id &&
          e.date === entry.date &&
          e.cents === entry.cents &&
          e.concept.toLowerCase() === entry.concept.toLowerCase(),
      );
      if (
        duplicates &&
        !window.confirm(
          "Ya hay un movimiento con la misma fecha, concepto e importe. ¿Quieres guardarlo igualmente?",
        )
      ) {
        setBusy(false);
        return;
      }
      const previousEffect = initial
        ? BigInt(initial.cents) * BigInt(sign(initial.kind))
        : 0n;
      const change = BigInt(cents) * BigInt(sign(type)) - previousEffect;
      if (
        change < 0n &&
        BigInt(book.totals.closing_cents) + change < 0n &&
        !window.confirm(
          "Esta salida puede dejar el fondo en negativo. ¿Quieres continuar?",
        )
      ) {
        setBusy(false);
        return;
      }
      const [where, id] = position.split(":");
      const updated = await api.mutateAndRead(
        {
          type: "save_entry",
          entry,
          before_id: where === "before" ? id : null,
          after_id: where === "after" ? id : null,
        },
        book.query,
      );
      await onSaved(again && !initial, updated, entryDate);
      if (again && !initial) {
        setValue("");
        setConcept("");
        setNotes("");
        setAmounts({});
        setPosition("");
        setAgain(false);
      }
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
      await onRefresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={
        initial
          ? "Editar movimiento"
          : type.startsWith("adjustment")
            ? "Ajustar el fondo"
            : outgoing
              ? "Nueva salida"
              : "Nueva entrada"
      }
      subtitle="El saldo se actualizará automáticamente al guardar."
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form onSubmit={submit} className="entry-form">
        <ErrorMessage error={error} />
        <div className={`form-banner ${outgoing ? "out" : "in"}`}>
          {outgoing ? <ArrowUpRight size={20} /> : <ArrowDownLeft size={20} />}
          <span>
            {outgoing
              ? "Sale efectivo del fondo general"
              : "Entra efectivo al fondo general"}
          </span>
        </div>
        <div className="form-grid">
          <label>
            Fecha
            <input
              required
              type="date"
              value={entryDate}
              min={book.settings!.opening_date}
              onChange={(e) => {
                setDate(e.target.value);
                setPosition("");
              }}
            />
          </label>
          <label>
            Clase
            <select
              value={type}
              onChange={(e) => setType(e.target.value as Kind)}
            >
              {(type.startsWith("adjustment")
                ? ["adjustment_positive", "adjustment_negative"]
                : outgoing
                  ? ["expense", "other_outgoing"]
                  : ["collection", "other_income"]
              ).map((k) => (
                <option key={k} value={k}>
                  {kindLabels[k as Kind]}
                </option>
              ))}
            </select>
          </label>
        </div>
        {collection && (
          <fieldset>
            <legend>¿De qué cajas viene?</legend>
            <div className="box-choices">
              {book.boxes
                .filter((b) => b.active || initial?.boxes.includes(b.id))
                .map((b) => (
                  <label
                    className={`box-choice ${boxes.includes(b.id) ? "chosen" : ""}`}
                    key={b.id}
                  >
                    <input
                      type="checkbox"
                      checked={boxes.includes(b.id)}
                      onChange={() =>
                        setBoxes(
                          boxes.includes(b.id)
                            ? boxes.filter((id) => id !== b.id)
                            : [...boxes, b.id],
                        )
                      }
                    />
                    {b.name}
                    {!b.active && " · inactiva"}
                  </label>
                ))}
            </div>
          </fieldset>
        )}
        <label>
          Concepto
          <input
            autoFocus={!collection}
            required={!suggested}
            maxLength={500}
            list="concept-suggestions"
            placeholder={suggested || "Por ejemplo, material de limpieza"}
            value={concept}
            onChange={(e) => setConcept(e.target.value)}
          />
          <datalist id="concept-suggestions">
            {book.concepts.map((c) => (
              <option value={c} key={c} />
            ))}
          </datalist>
        </label>
        {grouped && (
          <div className="split-options">
            <label>
              <input
                type="radio"
                name="split"
                checked={split}
                onChange={() => setSplit(true)}
              />
              Desglosar por caja
            </label>
            <label>
              <input
                type="radio"
                name="split"
                checked={!split}
                onChange={() => setSplit(false)}
              />
              Solo importe conjunto
            </label>
          </div>
        )}
        {grouped && split ? (
          <div className="allocation-list">
            {boxes.map((id) => (
              <label key={id}>
                <span>{book.boxes.find((b) => b.id === id)?.name}</span>
                <div className="money-input">
                  <input
                    aria-label={`Importe ${book.boxes.find((b) => b.id === id)?.name}`}
                    required
                    inputMode="decimal"
                    placeholder="0,00"
                    value={amounts[id] ?? ""}
                    onChange={(e) =>
                      setAmounts({ ...amounts, [id]: e.target.value })
                    }
                  />
                  <span>€</span>
                </div>
              </label>
            ))}
            <div className="allocation-total">
              <span>Entrada total</span>
              <strong>{total ? money(total) : "—"}</strong>
            </div>
          </div>
        ) : (
          <label>
            Importe
            <div className="money-input big">
              <input
                aria-label="Importe"
                required
                inputMode="decimal"
                placeholder="0,00"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
              <span>€</span>
            </div>
          </label>
        )}
        {grouped && !split && (
          <p className="help pending-note">
            El total se suma una sola vez. La recaudación individual quedará
            pendiente de desglose.
          </p>
        )}
        {type.startsWith("adjustment") && (
          <p className="help">
            Explica el motivo en el concepto. El ajuste se mostrará separado de
            recaudaciones y gastos.
          </p>
        )}
        <button
          type="button"
          className="text-button disclosure"
          onClick={() => setAdvanced(!advanced)}
        >
          <ChevronDown size={16} className={advanced ? "rotate" : ""} />
          Opciones adicionales
        </button>
        {advanced && (
          <div className="advanced">
            <label>
              Categoría
              <input
                maxLength={100}
                list="categories"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              />
              <datalist id="categories">
                {book.categories.map((c) => (
                  <option value={c} key={c} />
                ))}
              </datalist>
            </label>
            <label>
              Observaciones
              <textarea
                rows={3}
                maxLength={5000}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>
            <label>
              Posición
              <select
                value={position}
                onChange={(e) => setPosition(e.target.value)}
              >
                <option value="">
                  {initial && entryDate === initial.date
                    ? "Mantener posición"
                    : "Al final del día"}
                </option>
                {book.entries
                  .filter(
                    (e) =>
                      e.date === entryDate && e.id !== initial?.id && !e.voided,
                  )
                  .flatMap((e) => [
                    <option key={`b${e.id}`} value={`before:${e.id}`}>
                      Antes de {e.concept}
                    </option>,
                    <option key={`a${e.id}`} value={`after:${e.id}`}>
                      Después de {e.concept}
                    </option>,
                  ])}
              </select>
            </label>
          </div>
        )}
        <div className="modal-actions">
          <button
            type="button"
            className="button secondary"
            onClick={onClose}
            disabled={busy}
          >
            Cancelar
          </button>
          <div>
            {!initial && (
              <button
                type="submit"
                className="button secondary"
                disabled={busy}
                onClick={() => setAgain(true)}
              >
                <Plus size={16} />
                Guardar y añadir otra
              </button>
            )}
            <button
              type="submit"
              className="button primary"
              disabled={busy}
              onClick={() => setAgain(false)}
            >
              {busy ? "Guardando…" : "Guardar movimiento"}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

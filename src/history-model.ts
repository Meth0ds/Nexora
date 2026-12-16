import { kindLabels } from "./domain";
import { dateLabel, money } from "./money";
import { reportLabels, type ReportKind } from "./report-model";
import type { Audit, Entry, HistoryField, HistorySide, Kind } from "./types";

export function historyDateBoundary(day: string, nextDay = false) {
  const [year, month, date] = day.split("-").map(Number);
  const boundary = new Date(0);
  boundary.setFullYear(year, month - 1, date + (nextDay ? 1 : 0));
  boundary.setHours(0, 0, 0, 0);
  return boundary.toISOString();
}

export const historyActions = [
  { label: "Creación", actions: ["creación"] },
  { label: "Edición", actions: ["edición"] },
  {
    label: "Anulación y recuperación",
    actions: ["anulación", "recuperación", "recuperación de valores"],
  },
  { label: "Cierres y compensaciones", actions: ["cierre de jornada", "reapertura de jornada", "compensación vinculada", "cierre pendiente de revisión"] },
  { label: "Orden", actions: ["orden"] },
  {
    label: "Apertura y ajustes",
    actions: ["apertura", "ajustes", "preferencias de informe"],
  },
  { label: "Cajas", actions: ["caja"] },
  {
    label: "Restauración de copias",
    actions: [
      "restauración",
      "recuperación al iniciar",
      "carpeta de copias restaurada",
    ],
  },
] as const;

const actionLabels: Record<string, string> = {
  "compensación vinculada": "Compensación vinculada",
  creación: "Movimiento creado",
  edición: "Movimiento editado",
  anulación: "Movimiento anulado",
  recuperación: "Movimiento recuperado",
  "recuperación de valores": "Valores recuperados",
  orden: "Orden modificado",
  ajustes: "Ajustes modificados",
  apertura: "Apertura del libro",
  caja: "Caja modificada",
  restauración: "Copia restaurada",
  "preferencias de informe": "Preferencias de informe",
  "recuperación al iniciar": "Copia recuperada al iniciar",
  "carpeta de copias restaurada": "Carpeta de copias actualizada",
};

const labels: Record<string, string> = {
  reason: "Motivo",
  adjustment_id: "Identificador de la compensación",
  date: "Fecha contable",
  position: "Orden",
  kind: "Clase",
  concept: "Concepto",
  cents: "Importe",
  category: "Categoría",
  notes: "Observaciones",
  boxes: "Cajas",
  allocated: "Atribución por caja",
  allocations: "Desglose",
  voided: "Anulado",
  business: "Negocio",
  opening_date: "Fecha de apertura",
  opening_cents: "Efectivo inicial",
  backup_dir: "Carpeta de copias",
  retention: "Copias conservadas",
  check_updates: "Buscar actualizaciones",
  name: "Nombre de caja",
  active: "Activa",
  source: "Archivo de copia",
  copy_created_at: "Fecha de la copia",
  paper: "Papel",
  landscape: "Orientación horizontal",
  corporate: "Estilo corporativo",
  breakdown: "Mostrar desglose por caja",
};

const fieldLabels: Record<HistoryField, string> = {
  date: "Fecha contable",
  concept: "Concepto",
  amount: "Importe",
  cash: "Clase",
  category: "Categoría",
  notes: "Observaciones",
};

export function auditRecord(json: string | null): Record<string, unknown> {
  if (json === null) return {};
  const record: unknown = JSON.parse(json);
  if (record === null) return {};
  if (typeof record !== "object" || Array.isArray(record))
    throw new Error("Detalle de historial no válido.");
  return record as Record<string, unknown>;
}

export function entrySnapshot(item: Audit, side: HistorySide): Entry | null {
  try {
    const record = auditRecord(
      side === "before" ? item.before_json : item.after_json,
    );
    if (
      item.entry_id &&
      record["id"] === item.entry_id &&
      typeof record["concept"] === "string" &&
      typeof record["date"] === "string" &&
      Array.isArray(record["boxes"]) &&
      Array.isArray(record["allocations"])
    ) {
      return record as unknown as Entry;
    }
  } catch {
    // Keep an unreadable event in the timeline.
  }
  return null;
}

const timestamp = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? "Fecha desconocida"
    : date.toLocaleString("es-ES");
};
export const changeTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? "Hora desconocida"
    : date.toLocaleTimeString("es-ES", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
};
export const changeDay = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? "Fecha desconocida"
    : date.toLocaleDateString("es-ES", {
        day: "numeric",
        month: "long",
        year: "numeric",
      });
};

export function eventDescription(item: Audit): {
  concept: string;
  date: string;
} {
  try {
    const snapshot = auditRecord(item.after_json ?? item.before_json);
    return {
      concept:
        typeof snapshot["concept"] === "string"
          ? snapshot["concept"]
          : String(
              snapshot["name"] ??
                snapshot["business"] ??
                snapshot["source"] ??
                "",
            ),
      date: typeof snapshot["date"] === "string" ? snapshot["date"] : "",
    };
  } catch {
    return { concept: "", date: "" };
  }
}

export function historyChanges(item: Audit, boxName: (id: string) => string) {
  try {
    const before = auditRecord(item.before_json);
    const after = auditRecord(item.after_json);
    const preferences = item.action === "preferencias de informe";
    const name = (id: string) => item.context?.boxes?.[id] ?? boxName(id);
    const display = (key: string, value: unknown): string => {
      if (value === null || value === undefined || value === "") return "—";
      if (key === "allocated") return value ? "Por caja" : "Sin desglose";
      if (typeof value === "boolean") return value ? "Sí" : "No";
      if (key === "date" || key === "opening_date")
        return dateLabel(String(value));
      if (key === "copy_created_at") return timestamp(String(value));
      if (key === "cents" || key === "opening_cents")
        return /^-?\d+$/.test(String(value))
          ? money(String(value))
          : "Importe ilegible";
      if (key === "kind")
        return (
          (preferences
            ? reportLabels[value as ReportKind]
            : kindLabels[value as Kind]) ?? String(value)
        );
      if (key === "boxes" && Array.isArray(value))
        return value.map(name).join(" · ") || "—";
      if (key === "allocations" && Array.isArray(value)) {
        return (
          value
            .map((allocation) => {
              if (!allocation || typeof allocation.box_id !== "string")
                return "Desglose ilegible";
              return `${name(allocation.box_id)}: ${display("cents", allocation.cents)}`;
            })
            .join(" · ") || "—"
        );
      }
      return String(value);
    };
    return Object.entries(labels)
      .filter(
        ([key]) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
      )
      .filter(
        ([key]) =>
          key !== "allocated" ||
          [
            ...(Array.isArray(before["boxes"]) ? before["boxes"] : []),
            ...(Array.isArray(after["boxes"]) ? after["boxes"] : []),
          ].length > 0,
      )
      .map(([key, label]) => ({
        key,
        label:
          preferences && key === "kind"
            ? "Tipo de informe"
            : preferences && key === "notes"
              ? "Mostrar observaciones"
              : label,
        before: display(key, before[key]),
        after: display(key, after[key]),
      }));
  } catch {
    return [
      {
        key: "invalid",
        label: "Detalle del evento",
        before: "—",
        after: "El detalle de este evento no se puede interpretar.",
      },
    ];
  }
}

export function eventTitle(
  item: Audit,
  changes: ReturnType<typeof historyChanges>,
) {
  if (item.action === "edición") {
    if (changes.length === 1 && changes[0].key === "cents")
      return "Importe corregido";
    if (
      changes.some(({ key }) => key === "date") &&
      changes.every(({ key }) => key === "date" || key === "position")
    )
      return "Fecha contable cambiada";
  }
  return actionLabels[item.action] ?? item.action;
}

export function recoveryOptions(current: Entry, historical: Entry) {
  const collection =
    current.kind === "collection" || historical.kind === "collection";
  const fields: HistoryField[] = [
    "date",
    "concept",
    "cash",
    "category",
    "notes",
  ];
  if (!collection) fields.splice(3, 0, "amount");
  return fields
    .map((key) => {
      let differs: boolean;
      if (key === "amount") differs = current.cents !== historical.cents;
      else if (key === "cash")
        differs =
          current.kind !== historical.kind ||
          (collection &&
            (current.cents !== historical.cents ||
              current.allocated !== historical.allocated ||
              JSON.stringify(current.boxes) !==
                JSON.stringify(historical.boxes) ||
              JSON.stringify(current.allocations) !==
                JSON.stringify(historical.allocations)));
      else differs = current[key] !== historical[key];
      return {
        key,
        label:
          key === "cash" && collection
            ? "Clase, importe, cajas y desglose"
            : fieldLabels[key],
        differs,
      };
    })
    .filter(({ differs }) => differs);
}

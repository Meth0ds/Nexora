import { today } from "../money";
import { periods, type Summary } from "./model";
import type { Preferences } from "./preferences";
import type { Book } from "../types";
export interface Task {
  id: string;
  title: string;
  target: string;
  urgent: boolean;
}
export function tasks(
  b: Book,
  p: Preferences,
  s: Summary | null,
  closing: boolean,
  recurring: number,
  now = Date.now(),
) {
  const items: Task[] = [];
  function add(id: string, title: string, target: string, urgent = false) {
    items.push({ id, title, target, urgent });
  }
  const backup = b.backup_health?.local_at || b.last_backup;
  if (b.backup_error || b.backup_health?.blocked || b.backup_status_warning)
    add("backup", "Comprueba el destino de las copias", "health", true);
  else if (
    p.backup &&
    (!backup || now - Date.parse(backup) > p.backup * 86400000)
  )
    add("backup", "La copia local supera el plazo configurado", "health", true);
  if (closing) add("close", "Cierra la jornada de hoy", "close", true);
  const pending = s?.closures.filter(
    (c) => c.state === "review" || c.counted !== c.closing,
  ).length;
  if (pending)
    add(
      "closures",
      "Cierres que requieren atención · " + pending,
      "differences",
      true,
    );
  if (recurring)
    add("recurrences", "Movimientos recurrentes · " + recurring, "recurrence");
  if (p.missing && s?.missing)
    add("missing", "Gastos sin justificante · " + s.missing, "missing");
  const prev = periods(2, today())[0];
  if (prev.to >= (b.settings?.opening_date || "")) {
    for (const [key, label] of [
      ["monthly", "Resumen mensual"],
      ["advisor", "Paquete para la asesoría"],
    ] as const) {
      const id = key + "-" + prev.from.slice(0, 7);
      if (p[key] && !p.done[id])
        add(id, label + " · " + prev.from.slice(0, 7), key);
    }
  }
  return items.sort((a, b) => Number(b.urgent) - Number(a.urgent));
}

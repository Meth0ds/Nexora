import type { BookCommand } from "../command-dialog.component";
import { sections } from "./model";
export const bookGroups = [
  { title: "Operaciones", ids: ["adjust", "import"] },
  { title: "Organización", ids: ["templates", "recurrence"] },
  { title: "Consultas", ids: ["counts", "history", "voided"] },
];
export const rail = [
  "overview",
  "ledger",
  "days",
  "documents",
  "analysis",
  "tasks",
];
export const toolGroups = [
  { title: "Jornada", ids: ["close", "cash", "differences"] },
  { title: "Revisión", ids: ["review", "health"] },
  { title: "Sistema", ids: ["automation", "updates"] },
];
const icons: Record<string, string> = {
  ledger: "book",
  collection: "plus",
  expense: "minus",
  search: "search",
  report: "print",
  queries: "folder",
  settings: "settings",
  categories: "filter",
  alerts: "calendar",
  close: "calendar",
  review: "search",
  health: "shield",
  adjust: "edit",
  import: "down",
  templates: "file",
  recurrence: "calendar",
  counts: "history",
  history: "book",
  voided: "restore",
  cash: "check",
  differences: "chart",
  compare: "chart",
  updates: "down",
};
export function actions(commands: BookCommand[], ids: string[]) {
  return ids.flatMap((id) => {
    const c = commands.find((c) => c.id === id);
    return c
      ? [
          {
            ...c,
            icon: sections.find((s) => s[0] === id)?.[2] || icons[id] || "book",
          },
        ]
      : [];
  });
}

export const reportChoices = [
  {
    id: "report",
    icon: "book",
    title: "Vista actual del libro",
    hint: "Filtros y selección de movimientos",
  },
  {
    id: "analysis",
    icon: "chart",
    title: "Informes por periodo",
    hint: "Todas las procedencias, sin filtros",
  },
  { id: "compare", icon: "calendar", title: "Comparar periodos", hint: "" },
  { id: "package", icon: "file", title: "Paquete de asesoría", hint: "" },
];
export const toolLabel = (item: BookCommand) =>
  item.id === "close"
    ? "Cierre de jornada"
    : item.id === "cash"
      ? "Cuadrar efectivo"
      : item.title;

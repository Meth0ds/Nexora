import { isBookDate } from "../money";
import { catalog, columns } from "./reports";
import { optionsKey, storedOptions } from "./preference-storage";

export const defaults = {
  home: false,
  chart: true,
  categories: true,
  recent: true,
  missing: false,
  backup: 0,
  monthly: false,
  advisor: false,
  favorites: [] as string[],
  columns: ["Fecha", "Concepto", "Clase", "Categoría", "Efecto"],
  deferred: {} as Record<string, string>,
  done: {} as Record<string, string>,
};
export type Preferences = typeof defaults;
function choices(value: unknown, allowed: string[]) {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (item): item is string =>
          typeof item === "string" && allowed.includes(item),
      ),
    ),
  ];
}

function validDates(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      ([, date]) => typeof date === "string" && isBookDate(date),
    ),
  );
}

export function readOptions(id?: string | null): Preferences {
  const saved = storedOptions(id);
  const result = structuredClone(defaults);
  for (const key of [
    "home",
    "chart",
    "categories",
    "recent",
    "missing",
    "monthly",
    "advisor",
  ] as const) {
    if (typeof saved[key] === "boolean") result[key] = saved[key];
  }
  if (
    typeof saved.backup === "number" &&
    [0, 1, 3, 7, 14, 30].includes(saved.backup)
  )
    result.backup = saved.backup;
  result.favorites = choices(saved.favorites, catalog);
  const selected = choices(saved.columns, columns);
  if (selected.length) result.columns = selected;
  result.done = validDates(saved.done);
  result.deferred = validDates(saved.deferred);
  return result;
}
export function saveOptions(id: string, p: Preferences) {
  localStorage.setItem(optionsKey(id), JSON.stringify(p));
}

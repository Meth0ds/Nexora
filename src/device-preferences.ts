import { Injectable, signal } from "@angular/core";

export const deviceOptions = {
  sidebar: ["auto", "expanded", "compact"],
  scale: [100, 90, 110, 125, 150],
  accent: ["teal", "blue", "violet", "clay"],
  startup: ["month", "today", "last", "favorite"],
  entryDate: ["current", "today", "last"],
  width: ["auto", "narrow", "wide"],
  source: [true, false],
  balance: [true, false],
  dayOrder: ["newest", "oldest"],
  reverse: [false, true],
  autoDownload: [true, false],
  updateNotes: [true, false],
  resumeView: [true, false],
  updateReminder: [24, 4, 72],
  privacy: [false, true],
  incomeKey: ["e", "i", "a", "s", "g"],
  expenseKey: ["s", "g", "a", "i", "e"],
} as const;
export type DevicePreferences = {
  -readonly [
    K in keyof typeof deviceOptions
  ]: (typeof deviceOptions)[K][number];
};
const key = "nexora.device.v1";
export function decodePreferences(value: unknown): DevicePreferences {
  const values =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const prefs = Object.fromEntries(
    Object.entries(deviceOptions).map(([field, options]) => [
      field,
      (options as readonly unknown[]).includes(values[field])
        ? values[field]
        : options[0],
    ]),
  ) as DevicePreferences;
  if (prefs.incomeKey === prefs.expenseKey) {
    prefs.incomeKey = "e";
    prefs.expenseKey = "s";
  }
  return prefs;
}
export function readPreferences() {
  try {
    return decodePreferences(JSON.parse(localStorage.getItem(key) || "{}"));
  } catch {
    return decodePreferences({});
  }
}

@Injectable({ providedIn: "root" })
export class DeviceSettings {
  readonly recentEntry = signal<{ book: string; date: string } | null>(null);
  private readonly state = signal(readPreferences());
  readonly value = this.state.asReadonly();
  readonly temporary = signal(false);
  constructor() {
    this.render();
  }

  update(patch: Partial<DevicePreferences>) {
    const next = decodePreferences({ ...this.value(), ...patch });
    this.state.set(next);
    this.render();
    try {
      localStorage.setItem(key, JSON.stringify(next));
      this.temporary.set(false);
    } catch {
      this.temporary.set(true);
    }
  }
  private render() {
    const root = document.documentElement;
    const value = this.value();
    root.dataset.accent = value.accent;
    root.style.setProperty("--ledger-scale", String(value.scale / 100));
    root.dataset.ledgerWidth = value.width;
    root.classList.toggle("hide-source", !value.source);
    root.classList.toggle("hide-balance", !value.balance);
    root.classList.toggle("private-ledger", value.privacy);
  }
}

export function rememberChoice(
  bookId: string | null | undefined,
  field: "date" | "query",
  value: string,
) {
  if (!bookId) return;
  try {
    localStorage.setItem("nexora." + field + "." + bookId, value);
  } catch {
    /* Optional local hint. */
  }
}
export function lastChoice(
  bookId: string | null | undefined,
  field: "date" | "query",
) {
  if (!bookId) return "";
  try {
    return localStorage.getItem("nexora." + field + "." + bookId) ?? "";
  } catch {
    return "";
  }
}

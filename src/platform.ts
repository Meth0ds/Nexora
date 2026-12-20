export function isMacPlatform(platform = navigator.platform): boolean {
  return /mac/i.test(platform);
}
export function movementShortcut(
  event: Pick<
    KeyboardEvent,
    "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "isComposing"
  >,
  mac = isMacPlatform(),
  keys = { incomeKey: "e", expenseKey: "s" },
): "collection" | "expense" | null {
  if (event.isComposing) return null;
  const modifier = mac
    ? event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey
    : event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
  if (!modifier) return null;
  return event.key.toLowerCase() === keys.incomeKey
    ? "collection"
    : event.key.toLowerCase() === keys.expenseKey
      ? "expense"
      : null;
}

export function entryKeys(
  keys: { incomeKey: string; expenseKey: string },
  mac = isMacPlatform(),
) {
  const prefix = mac ? "Cmd + Mayús + " : "Alt + ";
  const mod = mac ? "Cmd" : "Ctrl";
  return {
    income: prefix + keys.incomeKey.toUpperCase(),
    expense: prefix + keys.expenseKey.toUpperCase(),
    search: mod + " + F",
    save: mod + " + Intro",
    again: mod + " + Mayús + Intro",
    commands: mod + " + K",
  };
}

export function saveKey(
  event: Pick<
    KeyboardEvent,
    "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"
  >,
  mac = isMacPlatform(),
) {
  if (
    event.key !== "Enter" ||
    event.altKey ||
    !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  )
    return null;
  return event.shiftKey ? "again" : "save";
}

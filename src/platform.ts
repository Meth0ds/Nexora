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

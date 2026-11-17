export function isMacPlatform(platform = navigator.platform): boolean {
  return /mac/i.test(platform);
}
export function movementShortcut(
  event: Pick<
    KeyboardEvent,
    "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "isComposing"
  >,
  mac = isMacPlatform(),
): "collection" | "expense" | null {
  if (event.isComposing) return null;
  const modifier = mac
    ? event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey
    : event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
  if (!modifier) return null;
  return event.key.toLowerCase() === "e"
    ? "collection"
    : event.key.toLowerCase() === "s"
      ? "expense"
      : null;
}

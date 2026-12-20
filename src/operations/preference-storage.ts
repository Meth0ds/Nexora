export const optionsKey = (id: string) => "nx.operations.v1." + id;

// Keep startup independent of the lazy report catalog.
export function storedOptions(id?: string | null): Record<string, unknown> {
  if (!id) return {};
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(optionsKey(id)) ?? "{}",
    );
    if (value && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    // Local storage may be unavailable, or a previous write incomplete.
  }
  return {};
}

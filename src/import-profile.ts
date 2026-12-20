import { importFields, type Mapping } from "./import-mapping";

async function fingerprint(parts: unknown[]) {
  const input = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest)).join("-");
}

// Keep file names, paths and sample values out of the stored profile.
export async function profileIdentity(
  book: string,
  path: string,
  sheet: { sheet: string | null; separator: string | null; headers: string[] },
) {
  const parts = path.split(/[\\/]/);
  const filename = parts.pop() ?? "";
  const extension = filename.split(".").pop()?.toLowerCase();
  const origin = await fingerprint([parts, extension, sheet.sheet]);
  return {
    key: "nexora.format.v1." + book + "." + origin,
    signature: await fingerprint([sheet.headers, sheet.separator]),
  };
}

export function readMapping(
  raw: string,
  signature: string,
  columns: number,
): Mapping | null {
  const profile = JSON.parse(raw);
  if (
    profile?.format !== signature ||
    !profile.mapping ||
    typeof profile.mapping !== "object"
  )
    return null;
  const mapping: Mapping = {};
  for (const { key } of importFields) {
    const value = profile.mapping[key];
    if (value === undefined) continue;
    if (!Number.isInteger(value) || value < 0 || value >= columns) return null;
    mapping[key] = value;
  }
  for (const key of ["decimal_comma", "cents"] as const) {
    const value = profile.mapping[key];
    if (value === undefined) continue;
    if (typeof value !== "boolean") return null;
    mapping[key] = value;
  }
  const format = profile.mapping.date_format ?? "auto";
  if (!["auto", "iso", "day_first", "month_first"].includes(format))
    return null;
  mapping.date_format = format;
  return mapping;
}

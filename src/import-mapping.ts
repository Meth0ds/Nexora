type Column = "date" | "concept" | "amount" | "debit" | "credit" | "kind" | "cash_box" | "category" | "notes" | "reference";
export type DateFormat = "auto" | "iso" | "day_first" | "month_first";
export type Mapping = Partial<Record<Column, number>> & { cents?: boolean; decimal_comma?: boolean; date_format?: DateFormat };

export const importFields: { key: Column; label: string }[] = [
  { key: "date", label: "Fecha" }, { key: "concept", label: "Concepto" },
  { key: "amount", label: "Importe" }, { key: "debit", label: "Debe" }, { key: "credit", label: "Haber" },
  { key: "kind", label: "Clase" }, { key: "cash_box", label: "Caja" }, { key: "category", label: "Categoría" },
  { key: "notes", label: "Observaciones" }, { key: "reference", label: "Referencia" },
];

export function suggestImportMapping(headers: readonly string[]): Mapping {
  const mapping: Mapping = { decimal_comma: true, date_format: "auto" };
  const names = headers.map((header) => header.trim().toLowerCase());
  for (const field of importFields) {
    const index = names.indexOf(field.label.toLowerCase());
    if (index >= 0) mapping[field.key] = index;
  }
  const cents = names.indexOf("importe céntimos");
  const provenance = names.indexOf("procedencia");
  const external = names.indexOf("id");
  if (provenance >= 0 && mapping.cash_box === undefined) mapping.cash_box = provenance;
  if (cents >= 0) {
    // A Nexora export can show only some boxes in Procedencia. Its gross
    // amount includes every box, even the ones outside the exported query.
    const attributed = names.indexOf("importe atribuible céntimos");
    const native = external >= 0 && (provenance >= 0 || names.includes("efecto fondo euros")) && names.includes("estado") &&
      names.includes("efecto fondo céntimos");
    mapping.amount = native && attributed >= 0 ? attributed : cents;
    mapping.debit = undefined;
    mapping.credit = undefined;
    mapping.cents = true;
  }
  if (external >= 0 && cents >= 0 && mapping.reference === undefined) mapping.reference = external;
  return mapping;
}

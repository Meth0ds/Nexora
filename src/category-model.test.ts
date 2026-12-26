import { describe, expect, it } from "vitest";
import {
  activeCategoryNames,
  categoryDraft,
  categoryName,
  exceedsLimit,
  newCategory,
  saveCategory,
  suggestedCategory,
  type CategorySettings,
} from "./category-model";

const settings: CategorySettings = {
  revision: 1,
  items: [
    newCategory("Electricidad"),
    newCategory("Luz"),
    newCategory("Lámparas"),
  ],
  rules: [
    { contains: "Endesa", category: "Luz" },
    { contains: "pago", category: "Lámparas" },
  ],
  limit_cents: "50000",
};

describe("Categorías del libro", () => {
  it("una fusión conserva los nombres exactos y dirige las reglas a la categoría vigente", () => {
    const merged = saveCategory(
      settings,
      "Luz",
      settings.items[1],
      "Electricidad",
    );
    expect(categoryName("Luz", merged)).toBe("Electricidad");
    expect(categoryName("luz", merged)).toBe("luz");
    expect(suggestedCategory("Pago ENDESA", merged)).toBe("Electricidad");
    expect(suggestedCategory("Otro proveedor", merged)).toBe("");
    expect(settings.rules[0].category).toBe("Luz");
    const renamed = saveCategory(
      merged,
      "Electricidad",
      newCategory("Suministro eléctrico"),
    );
    expect(categoryName("Luz", renamed)).toBe("Suministro eléctrico");
    expect(categoryName("Electricidad", renamed)).toBe("Suministro eléctrico");
    expect(() => saveCategory(renamed, "", newCategory("Luz"))).toThrow(
      /en uso/,
    );
  });

  it("los nombres históricos y archivados no vuelven como sugerencias al abrir el libro", () => {
    const merged = saveCategory(
      settings,
      "Luz",
      settings.items[1],
      "Electricidad",
    );
    const book = {
      categories: ["Luz", "Electricidad", "Sin categoría", "Otras"],
      category_settings: {
        ...merged,
        items: [...merged.items, { ...newCategory("Otras"), archived: true }],
      },
    };
    expect(activeCategoryNames(book)).toEqual([
      "Electricidad",
      "Lámparas",
      "Sin categoría",
    ]);
    expect(categoryDraft(book).items.map((x) => x.name)).toContain("Otras");
    expect(categoryName("", merged)).toBe("");
  });

  it("mantiene los hijos de la categoría fusionada y evita convertirlos en sus propios padres", () => {
    const parent = {
      ...settings,
      items: [
        ...settings.items,
        { ...newCategory("Proveedor"), parent: "Luz" },
      ],
    };
    expect(() =>
      saveCategory(parent, "Luz", parent.items[1], "Proveedor"),
    ).toThrow(/subcategorías/);
    const merged = saveCategory(parent, "Luz", parent.items[1], "Electricidad");
    expect(merged.items.find((x) => x.name === "Proveedor")?.parent).toBe(
      "Electricidad",
    );
  });

  it("sólo avisa cuando el importe supera estrictamente el límite configurado", () => {
    expect(exceedsLimit("49999", settings)).toBe(false);
    expect(exceedsLimit("50000", settings)).toBe(false);
    expect(exceedsLimit("50001", settings)).toBe(true);
    expect(exceedsLimit("50001", { ...settings, limit_cents: "" })).toBe(false);
    expect(exceedsLimit("50001")).toBe(false);
  });
});

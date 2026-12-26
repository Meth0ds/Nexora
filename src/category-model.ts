import type { Book } from "./types";

export interface Category {
  name: string;
  aliases: string[];
  parent: string;
  archived: boolean;
  color: string;
  icon: string;
}

export interface CategorySettings {
  revision: number;
  items: Category[];
  rules: { contains: string; category: string }[];
  limit_cents: string;
}

export const newCategory = (name = ""): Category => ({
  name,
  aliases: [],
  parent: "",
  archived: false,
  color: "#006f68",
  icon: "◆",
});

export function categoryName(
  name: string,
  settings?: CategorySettings,
): string {
  return (
    settings?.items.find((item) => item.aliases.includes(name))?.name ?? name
  );
}

/** Legacy categories stay exact even if they differ only in case or accents. */
export function categoryDraft(
  book: Pick<Book, "category_settings" | "categories">,
): CategorySettings {
  const saved = book.category_settings ?? {
    revision: 0,
    items: [],
    rules: [],
    limit_cents: "",
  };
  const known = new Set(
    saved.items.flatMap((item) => [item.name, ...item.aliases]),
  );
  return {
    ...saved,
    items: [
      ...saved.items,
      ...book.categories.filter((name) => !known.has(name)).map(newCategory),
    ],
  };
}

export function suggestedCategory(
  concept: string,
  settings?: CategorySettings,
) {
  const text = concept.toLocaleLowerCase("es");
  return (
    settings?.rules.find((rule) =>
      text.includes(rule.contains.toLocaleLowerCase("es")),
    )?.category ?? ""
  );
}

export function activeCategoryNames(
  book: Pick<Book, "category_settings" | "categories">,
) {
  return categoryDraft(book)
    .items.filter((item) => !item.archived)
    .map((item) => item.name);
}

export function exceedsLimit(cents: string, settings?: CategorySettings) {
  return (
    !!settings?.limit_cents && BigInt(cents) > BigInt(settings.limit_cents)
  );
}

export function saveCategory(
  draft: CategorySettings,
  original: string,
  input: Category,
  mergeInto = "",
): CategorySettings {
  const name = input.name.trim();
  const previous = draft.items.find((item) => item.name === original);
  const target = draft.items.find((item) => item.name === mergeInto);
  if (!name || Array.from(name).length > 100)
    throw Error("Escribe un nombre de hasta 100 caracteres.");
  const others = draft.items.filter((item) => item !== previous);
  if (
    mergeInto &&
    (!previous || !target || target === previous || target.archived)
  ) {
    throw Error("Elige otra categoría activa.");
  }
  if (
    !target &&
    others.some((item) => item.name === name || item.aliases.includes(name))
  ) {
    throw Error(
      "Ese nombre ya está en uso. Elige otro o utiliza la opción de fusionar.",
    );
  }
  const base = target ?? input;
  const finalName = base.name.trim();
  const aliases = [
    ...new Set([
      ...(target?.aliases ?? []),
      ...(previous?.aliases ?? []),
      original,
    ]),
  ].filter((alias) => alias && alias !== finalName);
  const next = { ...base, name: finalName, aliases };
  if (
    previous &&
    (next.parent || next.archived) &&
    draft.items.some((item) => item.parent === original)
  ) {
    throw Error(
      "Reasigna primero las subcategorías a otra categoría principal.",
    );
  }
  if (next.archived && draft.rules.some((rule) => rule.category === original)) {
    throw Error("Quita primero las reglas que usan esta categoría.");
  }
  const items = (target ? others : draft.items).map((item) => {
    if (item === (target ?? previous)) return next;
    return original && item.parent === original
      ? { ...item, parent: finalName }
      : item;
  });
  if (!previous) items.push(next);
  const rules = draft.rules.map((rule) =>
    rule.category === original ? { ...rule, category: finalName } : rule,
  );
  return { ...draft, items, rules };
}

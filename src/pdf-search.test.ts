import { expect, it } from "vitest";
import { findInPage, indexPage, type TextRun } from "./pdf-search";

/** Places runs side by side; a gap leaves room for a space between them. */
function runs(...parts: [text: string, gap?: number][]): TextRun[] {
  let x = 0;
  return parts.map(([str, gap = 20]) => {
    const run = { str, transform: [10, 0, 0, 10, x, 700], width: str.length };
    x += str.length + gap;
    return run;
  });
}
const page = (...parts: [string, number?][]) =>
  indexPage(1, runs(...parts), { width: 600, height: 800 });
const found = (index: ReturnType<typeof page>, query: string) =>
  findInPage(index, query).map((hit) => hit.parts);

it("encuentra sin distinguir mayúsculas ni acentos", () => {
  const index = page(["Panadería Ruiz"], ["PANADERIA"]);
  expect(found(index, "panaderia")).toEqual([
    [{ run: 0, from: 0, to: 9 }],
    [{ run: 1, from: 0, to: 9 }],
  ]);
  expect(found(index, "Ruíz")).toHaveLength(1);
});
it("encuentra importes con o sin punto de miles y con cualquier signo menos", () => {
  const index = page(["\u22121.124,40\u00a0€"], ["21/12/2026"]);
  for (const query of ["1.124,40", "1124,40", "-1124,40", "1124,40 €"])
    expect(found(index, query), query).toHaveLength(1);
  expect(found(index, "1124,40")).toEqual([[{ run: 0, from: 1, to: 9 }]]);
  expect(found(index, "21/12/2026")).toHaveLength(1);
  expect(found(index, "2112")).toEqual([]);
});
it("une un texto partido en dos trozos o en dos líneas", () => {
  expect(found(page(["Pana", 0], ["dería"]), "panadería")).toEqual([
    [
      { run: 0, from: 0, to: 4 },
      { run: 1, from: 0, to: 5 },
    ],
  ]);
  expect(
    found(page(["Reparación de la"], ["cafetera"]), "la cafetera"),
  ).toEqual([
    [
      { run: 0, from: 14, to: 16 },
      { run: 1, from: 0, to: 8 },
    ],
  ]);
});
it("no busca con una sola letra ni con espacios", () => {
  const index = page(["a b c"]);
  for (const query of ["", " ", "a", " a "])
    expect(found(index, query)).toEqual([]);
});
it("sitúa cada resultado en la hoja", () => {
  expect(findInPage(page(["Uno"], ["Dos"]), "dos")[0]).toMatchObject({
    page: 1,
    x: 23 / 600,
    y: 90 / 800,
  });
});

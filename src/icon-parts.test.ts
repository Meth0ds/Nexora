import { expect, it } from "vitest";
import { contours, iconParts } from "./icon-parts";
import { iconPaths } from "./material-icons";

it("separa los trazos conservando su posición", () => {
  expect(contours("M10-20h5v5Zm30 40h5Zm-10 0 5 5Z")).toEqual([
    "M10 -20h5v5Z",
    "M40 20h5Z",
    "M30 20l 5 5Z",
  ]);
});
it("ninguna pieza se pierde ni se repite al separar un icono", () => {
  for (const [name, path] of Object.entries(iconPaths)) {
    const parts = iconParts(name);
    // These two are redrawn; the browser test compares their pixels.
    if (parts.length === 1 || ["trash", "lock"].includes(name)) continue;
    expect(parts.flatMap((part) => contours(part)).sort(), name).toEqual(
      contours(path).sort(),
    );
  }
});
it("un nombre desconocido usa el icono del libro", () => {
  expect(iconParts("no-existe")).toEqual(iconParts("book"));
});

import { describe, expect, it } from "vitest";
import { dateDisplay, editDate } from "./date-edit";

describe("edición posicional de fechas", () => {
  function type(value: string, keys: string[], caret = 0) {
    for (const key of keys) {
      const edit = editDate(value, caret, caret, key)!;
      ({ value, caret } = edit);
    }
    return { value, caret };
  }

  it("sobrescribe día y mes, salta las barras y conserva el año", () => {
    expect(type("16/12/2026", ["2"])).toEqual({
      value: "26/12/2026",
      caret: 1,
    });
    expect(type("16/12/2026", ["2", "5"])).toEqual({
      value: "25/12/2026",
      caret: 3,
    });
    expect(type("16/12/2026", ["2", "5", "0", "3"])).toEqual({
      value: "25/03/2026",
      caret: 6,
    });
  });

  it("permite escribir las ocho cifras desde un campo vacío", () => {
    expect(type("", ["2"])).toEqual({ value: "2_/__/____", caret: 1 });
    expect(type("", [..."29022024"])).toEqual({
      value: "29/02/2024",
      caret: 10,
    });
    expect(type("", [..."9/2/2024"])).toEqual({
      value: "09/02/2024",
      caret: 10,
    });
  });

  it("preserva la posición al editar el año y al navegar", () => {
    expect(type("16/12/2026", ["5"], 9)).toEqual({
      value: "16/12/2025",
      caret: 10,
    });
    expect(type("16/12/2026", ["ArrowRight"], 1).caret).toBe(3);
    expect(type("16/12/2026", ["ArrowLeft"], 3).caret).toBe(1);
    expect(type("16/12/2026", ["Home"], 6).caret).toBe(0);
    expect(type("16/12/2026", ["End"], 1).caret).toBe(10);
    expect(type("16/12/2026", ["9"], 10).value).toBe("16/12/2026");
  });

  it("borra cifras sin desplazar las demás ni dejar una fecha válida oculta", () => {
    expect(type("16/12/2026", ["Backspace"], 3)).toEqual({
      value: "1_/12/2026",
      caret: 1,
    });
    expect(type("16/12/2026", ["Delete"], 3)).toEqual({
      value: "16/_2/2026",
      caret: 3,
    });
    expect(editDate("16/12/2026", 0, 10, "Backspace")).toEqual({
      value: "",
      caret: 0,
    });
    expect(editDate("16/12/2026", 0, 10, "2")).toEqual({
      value: "2_/__/____",
      caret: 1,
    });
    expect(editDate("16/12/2026", 3, 5, "0")).toEqual({
      value: "16/0_/2026",
      caret: 4,
    });
  });

  it("no corrige fechas imposibles ni intercepta atajos ajenos", () => {
    expect(type("16/12/2026", [..."3102"]).value).toBe("31/02/2026");
    expect(editDate("16/12/2026", 0, 0, "Tab")).toBeNull();
    expect(editDate("16/12/2026", 0, 0, "Enter")).toBeNull();
    expect(editDate("9/2/2024", 1, 1, "Backspace")).toBeNull();
  });

  it.each([
    ["25122026", "25/12/2026"],
    ["2026-12-25", "25/12/2026"],
    ["9/2/2024", "09/02/2024"],
    ["31/02/2026", "31/02/2026"],
    ["2026-12", null],
    ["fecha", null],
  ])("normaliza el texto completo %s", (raw, expected) => {
    expect(dateDisplay(raw)).toBe(expected);
  });
});

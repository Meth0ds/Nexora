import "@angular/compiler";
import { expect, it } from "vitest";
import { SettingsBoxes } from "./settings-boxes";

it("conserva la última caja activa hasta confirmar el alta de otra", () => {
  const first = { id: "1", name: "Principal", active: true };
  const editor = new SettingsBoxes([first], () => false);
  editor.updateBox("1", { active: false });
  expect(editor.hasChanges()).toBe(true);
  expect(editor.canSaveBox(editor.boxes()[0])).toBe(false);
  editor.newBox.setValue("Caja 2");
  expect(editor.lastActive(first)).toBe(true);
  editor.accept({ id: "", name: "Caja 2", active: true }, "2");
  expect(editor.newBox.value).toBe("");
  expect(editor.canSaveBox(editor.boxes()[0])).toBe(true);
  editor.accept(editor.boxes()[0], "1");
  expect(editor.hasChanges()).toBe(false);
  expect(editor.lastActive(editor.boxes()[1])).toBe(true);
  expect(first.active).toBe(true);
});

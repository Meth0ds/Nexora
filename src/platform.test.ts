import { describe, expect, it } from "vitest";
import { movementShortcut } from "./platform";
const key = {
  key: "e",
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  isComposing: false,
};
describe("atajos por plataforma", () => {
  it("respeta Option y la composición de caracteres de macOS", () => {
    expect(movementShortcut({ ...key, altKey: true }, true)).toBeNull();
    expect(
      movementShortcut({ ...key, metaKey: true, shiftKey: true }, true),
    ).toBe("collection");
    expect(
      movementShortcut(
        { ...key, metaKey: true, shiftKey: true, isComposing: true },
        true,
      ),
    ).toBeNull();
    expect(
      movementShortcut(
        { ...key, key: "S", metaKey: true, shiftKey: true },
        true,
      ),
    ).toBe("expense");
  });
  it("conserva Alt+E/S en Windows", () => {
    expect(movementShortcut({ ...key, altKey: true }, false)).toBe(
      "collection",
    );
    expect(movementShortcut({ ...key, key: "s", altKey: true }, false)).toBe(
      "expense",
    );
    expect(
      movementShortcut({ ...key, metaKey: true, shiftKey: true }, false),
    ).toBeNull();
  });
});

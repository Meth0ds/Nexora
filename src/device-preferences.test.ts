import { expect, it } from "vitest";
import { decodePreferences } from "./device-preferences";
import { settingsDestination, settingsMatches } from "./settings-index";
import { movementShortcut } from "./platform";

it("recupera valores válidos sin confiar en datos locales incompatibles", () => {
  expect(
    decodePreferences({
      scale: 999,
      privacy: true,
      accent: "invalid",
      startup: "last",
    }),
  ).toMatchObject({
    scale: 100,
    privacy: true,
    accent: "teal",
    startup: "last",
  });
  expect(decodePreferences({ incomeKey: "i", expenseKey: "i" })).toMatchObject({
    incomeKey: "e",
    expenseKey: "s",
  });
});
it("asigna teclas alternativas sin capturar combinaciones de edición", () => {
  const keys = decodePreferences({ incomeKey: "i", expenseKey: "g" });
  const event = {
    key: "I",
    altKey: true,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
  };
  expect(movementShortcut(event, false, keys)).toBe("collection");
  expect(movementShortcut({ ...event, key: "e" }, false, keys)).toBeNull();
  expect(movementShortcut({ ...event, ctrlKey: true }, false, keys)).toBeNull();
});
it("encuentra opciones de Ajustes por alias, acentos y varias palabras", () => {
  expect(settingsMatches("app", "densidad compacta")).toBe(true);
  expect(settingsMatches("security", "BLOQUEO automatico")).toBe(true);
  expect(settingsMatches("alerts", "minimo")).toBe(true);
  expect(settingsMatches("app", "carpeta")).toBe(false);
  expect(settingsMatches("workspace", "view")).toBe(false);
  expect(settingsDestination("app", "tamaño")).toBe("#settings-scale");
  expect(settingsDestination("categories", "LÍMITE")).toBe("#category-limit");
  expect(settingsDestination("backups", "carpeta de copias")).toBe(
    "#backup-folder",
  );
  expect(settingsDestination("backups", "Restaurar")).toBe(
    "#restore-section-title",
  );
});

it("abre por las jornadas recientes sin cambiar las columnas de Debe y Haber", () => {
  expect(decodePreferences({ reverse: true })).toMatchObject({
    dayOrder: "newest",
    reverse: true,
  });
  expect(decodePreferences({ dayOrder: "oldest" })).toMatchObject({
    dayOrder: "oldest",
    reverse: false,
  });
  expect(decodePreferences({ dayOrder: "invalid" }).dayOrder).toBe("newest");
});

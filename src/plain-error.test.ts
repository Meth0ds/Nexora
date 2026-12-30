import { expect, it } from "vitest";
import { errorDetail, plainError } from "./plain-error";
import { IpcError, errorCode, errorText } from "./ipc-error";

const store = "No se ha guardado la operación: ";
it.each([
  ["Failed to fetch", "conexión"],
  ["Load failed", "conexión"],
  ["Failed to fetch dynamically imported module: tauri://x.js", "abrirla"],
  [
    store + "error returned from database: (code: 5) database is locked",
    "ocupado",
  ],
  [
    store + "error returned from database: (code: 13) database or disk is full",
    "espacio",
  ],
  ["No space left on device (os error 28)", "espacio"],
  ["Espacio en disco insuficiente. (os error 112)", "espacio"],
  [store + "Permission denied (os error 13)", "permisos"],
  ["Acceso denegado. (os error 5)", "permisos"],
  ["Read-only file system (os error 30)", "solo lectura"],
  ["attempt to write a readonly database", "solo lectura"],
  ["No such file or directory (os error 2)", "No se encuentra"],
  [
    "El sistema no puede encontrar la ruta especificada. (os error 3)",
    "No se encuentra",
  ],
  ["The process cannot access the file (os error 32)", "Otro programa"],
  [
    "error returned from database: (code: 11) database disk image is malformed",
    "copia reciente",
  ],
  ["file is not a database", "copia reciente"],
  [
    "error returned from database: (code: 2067) UNIQUE constraint failed: boxes.id",
    "datos guardados",
  ],
  ["operation timed out", "tardado demasiado"],
  ["Cannot read properties of undefined (reading 'id')", "inesperado"],
  ["undefined is not an object (evaluating 'a.b')", "inesperado"],
  ["command report_page not found", "inesperado"],
  ["RuntimeError: unreachable", "inesperado"],
  ["SQLITE_TEST: fallo", "inesperado"],
  ["error returned from database: (code: 1) no such table: x", "inesperado"],
  ["algo raro (os error 99)", "inesperado"],
])("explica «%s»", (technical, expected) => {
  const text = plainError(technical);
  expect(text).toContain(expected);
  expect(text).not.toMatch(/os error|code:|database|fetch|undefined|SQLITE/);
  // Two sentences at least: what happened and what to do.
  expect(text.split(". ").length).toBeGreaterThan(1);
  expect(errorDetail(text)).toBe(technical);
});
it("conserva lo que ya se explica en español", () => {
  for (const text of [
    "El comprobante supera 10 MiB.",
    "No se encuentra el archivo de copia.",
    "La conexión ha tardado demasiado. Comprueba Internet.",
    "",
  ]) {
    expect(plainError(text)).toBe(text);
    expect(errorDetail(text)).toBe("");
  }
});
it("mantiene el contexto en español que precede al fallo técnico", () => {
  expect(
    plainError("No se pudo guardar el PDF. Permission denied (os error 13)"),
  ).toMatch(/^No se pudo guardar el PDF\. El sistema no permite/);
});
it("traduce el mensaje sin perder el código", () => {
  const error = new IpcError({
    code: "SECURITY_IO",
    message: "No such file or directory (os error 2)",
  });
  expect(errorText(error)).toContain("No se encuentra");
  expect(errorCode(error)).toBe("SECURITY_IO");
  expect(errorText(new TypeError("x is not a function"))).toContain(
    "inesperado",
  );
});

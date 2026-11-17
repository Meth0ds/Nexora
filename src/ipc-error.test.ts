import { expect, it } from "vitest";
import { IpcError, errorCode, errorText, writeCommitted } from "./ipc-error";
it("mantiene código y confirmación sin depender del texto traducido", () => {
  const error = new IpcError({
    code: "WRITE_COMMITTED",
    message: "Lectura fallida",
    committed: true,
  });
  expect(errorText(error)).toBe("Lectura fallida");
  expect(writeCommitted(error)).toBe(true);
  expect(
    errorCode(
      new IpcError({
        code: "CONFLICT",
        message: "Texto que no contiene palabras especiales",
      }),
    ),
  ).toBe("CONFLICT");
  expect(writeCommitted(new Error("Disco lleno"))).toBe(false);
  expect(
    writeCommitted(new Error("NEXORA_WRITE_COMMITTED:Error antiguo")),
  ).toBe(true);
});

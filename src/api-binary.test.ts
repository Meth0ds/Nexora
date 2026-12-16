// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ invoke: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  isTauri: () => true,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: mocks.save }));
import {
  callBinary,
  saveFile,
  savePdfWithPassword,
  setBookSession,
} from "./api";
beforeEach(() => {
  vi.resetAllMocks();
  setBookSession(null);
});

it("envía los bytes originales y codifica las rutas Unicode en cabeceras", async () => {
  const bytes = new Uint8Array([0, 127, 255]);
  const path = "C:\\Copias de María\\Informe €.pdf";
  mocks.save.mockResolvedValue(path);
  mocks.invoke.mockResolvedValue(null);
  expect(await saveFile("Informe.pdf", bytes)).toBe(true);
  expect(mocks.invoke).toHaveBeenCalledWith("write_export_binary", bytes, {
    headers: {
      "x-nexora-path": encodeURIComponent(path),
      "x-nexora-format": "pdf",
    },
  });
  expect(mocks.invoke.mock.calls[0][1]).toBe(bytes);
});
it("cancelar el diálogo no inicia una escritura binaria", async () => {
  mocks.save.mockResolvedValue(null);
  expect(await saveFile("Informe.csv", new Uint8Array([1]))).toBe(false);
  expect(mocks.invoke).not.toHaveBeenCalled();
});
it("conserva código y mensaje de los errores del transporte binario", async () => {
  mocks.invoke.mockRejectedValue({
    code: "EXPORT_FAILED",
    message: "Destino bloqueado",
    committed: false,
  });
  await expect(
    callBinary("print_pdf_binary", new Uint8Array([1])),
  ).rejects.toMatchObject({
    code: "EXPORT_FAILED",
    message: "Destino bloqueado",
    committed: false,
  });
});

it("envía la contraseña del PDF en el cuerpo binario y limpia la copia del transporte", async () => {
  const session = "sesión de prueba";
  setBookSession(session);
  mocks.save.mockResolvedValue("/copias/Informe Ñ.pdf");
  const password = "Frase segura para Nexora 42";
  const pdf = new TextEncoder().encode("%PDF-prueba");
  let sent!: Uint8Array;
  mocks.invoke.mockImplementation(
    async (command, bytes: Uint8Array, { headers }) => {
      sent = bytes;
      expect(command).toBe("write_encrypted_pdf");
      expect(headers).toEqual({
        "x-nexora-path": encodeURIComponent("/copias/Informe Ñ.pdf"),
        "x-nexora-session": session,
      });
      const length = bytes[0];
      expect(new TextDecoder().decode(bytes.subarray(1, 1 + length))).toBe(
        password,
      );
      expect(Array.from(bytes.subarray(1 + length))).toEqual(Array.from(pdf));
    },
  );
  expect(await savePdfWithPassword("Informe.pdf", pdf, password, session)).toBe(
    true,
  );
  expect(sent.every((byte) => byte === 0)).toBe(true);
});

it("cancelar o cerrar la sesión durante el diálogo no envía el PDF", async () => {
  setBookSession("anterior");
  mocks.save.mockResolvedValueOnce(null).mockImplementationOnce(async () => {
    setBookSession("nueva");
    return "/copias/Informe.pdf";
  });
  const save = () =>
    savePdfWithPassword(
      "Informe.pdf",
      new Uint8Array([37]),
      "contraseña de prueba",
      "anterior",
    );
  expect(await save()).toBe(false);
  await expect(save()).rejects.toMatchObject({ code: "BOOK_LOCKED" });
  expect(mocks.invoke).not.toHaveBeenCalled();
});

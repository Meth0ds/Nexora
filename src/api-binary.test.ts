import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ invoke: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  isTauri: () => true,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: mocks.save }));
import { callBinary, saveFile } from "./api";
beforeEach(() => vi.resetAllMocks());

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

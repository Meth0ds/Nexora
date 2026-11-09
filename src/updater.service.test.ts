// @vitest-environment jsdom
import "@angular/compiler";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  check: vi.fn(),
  download: vi.fn(),
  install: vi.fn(),
  close: vi.fn(),
}));
vi.mock("./api", () => ({ desktop: true, call: mocks.call }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: mocks.check }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.1" }));
import { UpdaterService } from "./updater.service";
const available = () => ({
  version: "1.0.2",
  body: "Mejoras de Nexora",
  download: mocks.download,
  install: mocks.install,
  close: mocks.close,
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.call.mockImplementation(async (command: string) =>
    command === "update_configured"
      ? true
      : command === "prepare_update"
        ? "C:/recovery/copy.sqlite"
        : null,
  );
  mocks.check.mockResolvedValue(available());
});

describe("proceso de actualización", () => {
  it("comprueba sin bloquear el libro y muestra la versión actual", async () => {
    const service = new UpdaterService();
    await service.check();
    expect(service.status().phase).toBe("available");
    expect(service.status().version).toBe("1.0.2");
    await vi.waitFor(() => expect(service.currentVersion()).toBe("1.0.1"));
    expect(service.locked()).toBe(false);
    expect(mocks.check).toHaveBeenCalledWith({ timeout: 10000 });
  });
  it("muestra el progreso y copia el libro antes de instalar", async () => {
    mocks.download.mockImplementation(async (listener) => {
      listener({ event: "Started", data: { contentLength: 100 } });
      listener({ event: "Progress", data: { chunkLength: 100 } });
    });
    const service = new UpdaterService();
    await service.check();
    await service.download();
    expect(service.status().phase).toBe("downloaded");
    expect(service.status().received).toBe(100);
    expect(mocks.install).not.toHaveBeenCalled();
    await service.install();
    expect(service.status().phase).toBe("installing");
    expect(service.locked()).toBe(true);
    expect(mocks.call.mock.calls.some((c) => c[0] === "prepare_update")).toBe(
      true,
    );
    expect(mocks.install).toHaveBeenCalledOnce();
  });
  it("rechaza firma inválida sin instalar ni crear copia", async () => {
    mocks.download.mockRejectedValue(
      new Error("signature verification failed"),
    );
    const service = new UpdaterService();
    await service.check();
    await service.download();
    expect(service.status().phase).toBe("error");
    expect(service.status().error).toContain("firma");
    expect(mocks.install).not.toHaveBeenCalled();
    expect(mocks.call.mock.calls.some((c) => c[0] === "prepare_update")).toBe(
      false,
    );
  });
  it("si falla la copia no inicia el instalador y libera el bloqueo", async () => {
    mocks.call.mockImplementation(async (command: string) => {
      if (command === "prepare_update") throw new Error("Disco lleno");
      return command === "update_configured" ? true : null;
    });
    const service = new UpdaterService();
    await service.check();
    await service.download();
    await service.install();
    expect(service.status().phase).toBe("error");
    expect(service.locked()).toBe(false);
    expect(mocks.install).not.toHaveBeenCalled();
    expect(service.retryInstall()).toBe(true);
    mocks.call.mockResolvedValue("C:/recovery/copy.sqlite");
    await service.install();
    expect(mocks.download).toHaveBeenCalledOnce();
    expect(mocks.install).toHaveBeenCalledOnce();
  });
  it("reintenta una instalación rechazada con la descarga ya verificada", async () => {
    mocks.install.mockRejectedValueOnce(new Error("Instalador ocupado"));
    const service = new UpdaterService();
    await service.check();
    await service.download();
    await service.install();
    expect(mocks.call).toHaveBeenCalledWith("finish_update");
    expect(service.retryInstall()).toBe(true);
    await service.install();
    expect(mocks.download).toHaveBeenCalledOnce();
    expect(mocks.install).toHaveBeenCalledTimes(2);
  });
  it("permite reintentar después de perder la conexión", async () => {
    mocks.check
      .mockRejectedValueOnce(new Error("network error"))
      .mockResolvedValueOnce(null);
    const service = new UpdaterService();
    await service.check();
    expect(service.status().error).toContain("Internet");
    await service.check();
    expect(service.status().phase).toBe("current");
  });
});

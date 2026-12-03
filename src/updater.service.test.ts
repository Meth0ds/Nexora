// @vitest-environment jsdom
import "@angular/compiler";
import { beforeEach, describe, it, expect, vi } from "vitest";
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
  mocks.close.mockResolvedValue(undefined);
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
    expect(mocks.download).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 1_200_000,
    });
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
  it("reintenta solo el reinicio si el instalador ya terminó", async () => {
    let restarts = 0;
    mocks.call.mockImplementation(async (command: string) => {
      if (command === "restart_app" && ++restarts === 1)
        throw new Error("No se pudo reabrir");
      return command === "update_configured" ? true : null;
    });
    const service = new UpdaterService();
    await service.check();
    await service.download();
    await service.install();
    expect(service.status().phase).toBe("restart_pending");
    expect(service.locked()).toBe(false);
    await service.check();
    await service.install();
    await service.restart();
    expect(mocks.check).toHaveBeenCalledOnce();
    expect(mocks.install).toHaveBeenCalledOnce();
    expect(restarts).toBe(2);
  });
  it("reinicia el progreso tras una descarga interrumpida", async () => {
    const service = new UpdaterService();
    mocks.download.mockImplementationOnce(async (listener) => {
      listener({ event: "Progress", data: { chunkLength: 25 } });
      expect(service.status().received).toBe(25);
      throw new Error("network interrupted");
    });
    mocks.download.mockImplementationOnce(async (listener) => {
      expect(service.status().received).toBe(0);
      listener({ event: "Progress", data: { chunkLength: 40 } });
    });
    await service.check();
    await service.download();
    expect(service.retryDownload()).toBe(true);
    expect(service.locked()).toBe(false);
    expect(service.status().error).toContain("Internet");
    await service.install();
    expect(mocks.install).not.toHaveBeenCalled();
    await service.download();
    expect(service.status()).toMatchObject({
      phase: "downloaded",
      received: 40,
    });
  });

  it("una extracción fallida libera el libro y exige buscar otro paquete", async () => {
    mocks.install.mockRejectedValueOnce(
      new Error("failed to unpack ._Nexora.app"),
    );
    const service = new UpdaterService();
    await service.check();
    await service.download();
    await service.install();
    expect(service.status().error).toContain("No se ha podido extraer");
    expect(service.locked()).toBe(false);
    expect(service.retryInstall()).toBe(false);
    expect(mocks.call).toHaveBeenCalledWith("finish_update");
    await service.install();
    expect(mocks.install).toHaveBeenCalledOnce();
    await service.check();
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(service.status().phase).toBe("available");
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

  it.each([
    "the platform `darwin-aarch64` was not found in the response `platforms` object",
    'None of the fallback platforms `["darwin-aarch64-app", "darwin-aarch64"]` were found in the response `platforms` object',
  ])(
    "informa de la ausencia de paquete y permite volver a comprobar",
    async (failure) => {
      mocks.check.mockRejectedValueOnce(failure);
      const service = new UpdaterService();
      await service.check();
      expect(service.status()).toMatchObject({
        phase: "unavailable",
        error: "",
      });
      expect(service.status().checkedAt).not.toBe("");
      expect(service.locked()).toBe(false);
      expect(mocks.call).toHaveBeenCalledWith("update_event", {
        event: "platform_unavailable",
        detail: "",
      });
      await service.check();
      expect(service.status().phase).toBe("available");
    },
  );

  it("busca otra versión aunque el recurso anterior ya esté cerrado", async () => {
    mocks.close.mockRejectedValueOnce(new Error("bad resource id"));
    const service = new UpdaterService();
    await service.check();
    await service.check();
    expect(mocks.check).toHaveBeenCalledTimes(2);
    expect(service.status().phase).toBe("available");
  });
});

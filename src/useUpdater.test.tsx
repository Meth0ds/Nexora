// @vitest-environment jsdom
import { act, renderHook, waitFor, cleanup } from "@testing-library/react";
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
import { useUpdater } from "./useUpdater";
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
afterEach(cleanup);
describe("proceso de actualización", () => {
  it("comprueba sin bloquear el libro y muestra la versión actual", async () => {
    const { result } = renderHook(() => useUpdater(false));
    await act(() => result.current.check());
    expect(result.current.status.phase).toBe("available");
    expect(result.current.status.version).toBe("1.0.2");
    await waitFor(() => expect(result.current.currentVersion).toBe("1.0.1"));
    expect(result.current.locked).toBe(false);
    expect(mocks.check).toHaveBeenCalledWith({ timeout: 10000 });
  });
  it("muestra el progreso y copia el libro antes de instalar", async () => {
    mocks.download.mockImplementation(async (listener) => {
      listener({ event: "Started", data: { contentLength: 100 } });
      listener({ event: "Progress", data: { chunkLength: 100 } });
    });
    const { result } = renderHook(() => useUpdater(false));
    await act(() => result.current.check());
    await act(() => result.current.download());
    expect(result.current.status.phase).toBe("downloaded");
    expect(result.current.status.received).toBe(100);
    expect(mocks.install).not.toHaveBeenCalled();
    await act(() => result.current.install());
    expect(result.current.status.phase).toBe("installing");
    expect(result.current.locked).toBe(true);
    expect(mocks.call.mock.calls.some((c) => c[0] === "prepare_update")).toBe(
      true,
    );
    expect(mocks.install).toHaveBeenCalledOnce();
  });
  it("rechaza firma inválida sin instalar ni crear copia", async () => {
    mocks.download.mockRejectedValue(
      new Error("signature verification failed"),
    );
    const { result } = renderHook(() => useUpdater(false));
    await act(() => result.current.check());
    await act(() => result.current.download());
    expect(result.current.status.phase).toBe("error");
    expect(result.current.status.error).toContain("firma");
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
    const { result } = renderHook(() => useUpdater(false));
    await act(() => result.current.check());
    await act(() => result.current.download());
    await act(() => result.current.install());
    expect(result.current.status.phase).toBe("error");
    expect(result.current.locked).toBe(false);
    expect(mocks.install).not.toHaveBeenCalled();
    expect(mocks.call).toHaveBeenCalledWith("finish_update");
  });
  it("permite reintentar después de perder la conexión", async () => {
    mocks.check
      .mockRejectedValueOnce(new Error("network error"))
      .mockResolvedValueOnce(null);
    const { result } = renderHook(() => useUpdater(false));
    await act(() => result.current.check());
    expect(result.current.status.error).toContain("Internet");
    await act(() => result.current.check());
    expect(result.current.status.phase).toBe("current");
  });
});

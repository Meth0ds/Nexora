// @vitest-environment jsdom
import "@angular/compiler";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({ call: vi.fn(), session: vi.fn() }));
vi.mock("./api", () => ({
  desktop: true,
  call: mocks.call,
  currentBookSession: mocks.session,
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.6.4" }));
import { UpdaterService } from "./updater.service";
const found = {
  version: "1.7.0",
  notes: "Novedades",
  phase: "available",
  received: 0,
  total: 0,
};
const ready = { ...found, phase: "downloaded", received: 100, total: 100 };
const calls = (name: string) =>
  mocks.call.mock.calls.filter(([cmd]) => cmd === name);
let handlers: Record<string, () => unknown>;
beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  mocks.session.mockReturnValue("A");
  handlers = {
    update_configured: () => true,
    check_release: () => found,
    download_release: () => ready,
  };
  mocks.call.mockImplementation(async (command: string) =>
    handlers[command]?.(),
  );
});
afterEach(() => vi.useRealTimers());
async function prepared() {
  const u = new UpdaterService();
  await u.check();
  await u.download();
  return u;
}
describe("actualizaciones integradas", () => {
  it("omite la recuperación y las consultas si la edición carece de canal", async () => {
    vi.useFakeTimers();
    handlers.update_configured = () => false;
    const u = new UpdaterService();
    u.configure(true);
    await u.initialize(() => null, () => true);
    await vi.advanceTimersByTimeAsync(3000);
    await u.check();
    expect(u.channelUnavailable()).toBe(true);
    expect(u.status().phase).toBe("idle");
    expect(calls("update_configured")).toHaveLength(1);
    expect(calls("restore_release")).toHaveLength(0);
    expect(calls("check_release")).toHaveLength(0);
  });
  it("consulta una sola vez, sin bloquear el libro", async () => {
    const u = new UpdaterService();
    await Promise.all([u.check(), u.check()]);
    expect(u.status().phase).toBe("available");
    expect(calls("check_release")).toHaveLength(1);
    await vi.waitFor(() => expect(u.currentVersion()).toBe("1.6.4"));
    expect(u.locked()).toBe(false);
  });
  it("distingue un resultado vacío de una plataforma ausente y permite repetir", async () => {
    const u = new UpdaterService();
    for (const failure of [
      "the platform `darwin-aarch64` was not found in the response `platforms` object",
      'None of the fallback platforms `["darwin-aarch64-app"]` were found in the response `platforms` object',
    ]) {
      handlers.check_release = () => {
        throw Error(failure);
      };
      await u.check();
      expect(u.status().phase).toBe("unavailable");
    }
    handlers.check_release = () => null;
    await u.check();
    expect(u.status().phase).toBe("current");
  });
  it("limita la descarga automática a la preferencia del libro y equipo", async () => {
    vi.useFakeTimers();
    const u = new UpdaterService();
    u.configure(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls("check_release")).toHaveLength(0);
    u.configure(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(u.status().phase).toBe("downloaded");
    expect(calls("install_release")).toHaveLength(0);
    localStorage.setItem("nexora.device.v1", '{"autoDownload":false}');
    const second = new UpdaterService();
    second.configure(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(second.status().phase).toBe("available");
  });
  it("informa de progreso sin total y espera la verificación", async () => {
    const u = new UpdaterService();
    await u.check();
    handlers.download_release = () => {
      u.onProgress({ received: 25, total: 0 });
      expect(u.progress()).toBe(0);
      u.onProgress({ received: 100, total: 100, verifying: true });
      expect(u.status().phase).toBe("verifying");
      return ready;
    };
    await u.download();
    expect(u.progress()).toBe(100);
    await Promise.all([u.install(), u.install()]);
    expect(calls("install_release")).toEqual([
      ["install_release", { version: "1.7.0", restart: true, session: "A" }],
    ]);
    expect(u.locked()).toBe(true);
  });
  it("impide instalar bytes sin firma", async () => {
    handlers.download_release = () => {
      throw Error("signature verification failed");
    };
    const u = await prepared();
    expect(u.status().error).toContain("firma");
    await u.install();
    expect(calls("install_release")).toHaveLength(0);
  });
  it("no repite la descarga al fallar la copia", async () => {
    const u = await prepared();
    handlers.install_release = () => {
      throw Error("Disco lleno");
    };
    await u.install();
    expect(u.retryInstall()).toBe(true);
    expect(u.locked()).toBe(false);
    expect(calls("restart_app")).toHaveLength(0);
    delete handlers.install_release;
    await u.install();
    expect(calls("download_release")).toHaveLength(1);
    expect(calls("restart_app")).toHaveLength(1);
  });
  it("recupera el reinicio sin reinstalar", async () => {
    const u = await prepared();
    handlers.restart_app = () => {
      throw Error("ocupado");
    };
    await u.install();
    expect(u.status().phase).toBe("restart_pending");
    expect(calls("finish_update")).toHaveLength(1);
    delete handlers.restart_app;
    await u.install();
    await u.restart();
    expect(calls("install_release")).toHaveLength(1);
    expect(calls("restart_app")).toHaveLength(2);
  });
  it("una extracción fallida exige otro paquete", async () => {
    const u = await prepared();
    handlers.install_release = () => {
      u.onInstalling();
      throw Error("failed to unpack");
    };
    await u.install();
    expect(u.status().error).toContain("extraer");
    expect(u.retryInstall()).toBe(false);
  });
  it("recupera la red y comprueba la versión antes de reanudar", async () => {
    handlers.download_release = () => {
      throw Error("network interrupted");
    };
    const u = await prepared();
    expect(u.status().error).toContain("Internet");
    expect(u.retryDownload()).toBe(true);
    handlers.check_release = () => ({ ...found, version: "2.0.0" });
    await u.download();
    expect(u.status().version).toBe("2.0.0");
    expect(calls("download_release")).toHaveLength(1);
  });
  it("conserva un parcial entre sesiones y permite descartarlo", async () => {
    handlers.restore_release = () => ({
      ...ready,
      phase: "paused",
      received: 40,
    });
    const u = new UpdaterService();
    await u.initialize(
      () => null,
      () => true,
    );
    expect(u.progress()).toBe(40);
    await u.stop(true);
    expect(u.status().phase).toBe("idle");
    expect(calls("discard_release")).toHaveLength(1);
  });
  it("no instala al salir si cambia el libro o hay trabajo pendiente", async () => {
    const u = await prepared();
    await u.schedule(true);
    mocks.session.mockReturnValue("B");
    expect(await u.exit()).toBe(false);
    expect(calls("install_release")).toHaveLength(0);
    await u.schedule(true);
    await u.exit();
    expect(calls("restart_app")[0][1]).toEqual({ exitOnly: true });
    const b = new UpdaterService();
    handlers.restore_release = () => ready;
    await b.initialize(
      () => null,
      () => false,
    );
    await b.install();
    expect(calls("install_release")).toHaveLength(1);
  });
  it("al salir solicita una sola instalación sin relanzar la aplicación", async () => {
    const u = await prepared();
    await u.schedule(true);
    await Promise.all([u.exit(), u.exit()]);
    expect(calls("install_release")).toEqual([
      ["install_release", { version: "1.7.0", restart: false, session: "A" }],
    ]);
    expect(calls("restart_app")).toEqual([["restart_app", { exitOnly: true }]]);
    expect(u.scheduled()).toBe(false);
  });
  it("conserva la sesión si falla la copia al salir y exige otra decisión", async () => {
    const u = await prepared();
    await u.schedule(true);
    handlers.install_release = () => {
      throw Error("No se pudo crear la copia de recuperación");
    };
    expect(await u.exit()).toBe(false);
    expect(u.retryInstall()).toBe(true);
    expect(u.locked()).toBe(false);
    expect(u.scheduled()).toBe(false);
    expect(await u.exit()).toBe(false);
    expect(calls("install_release")).toHaveLength(1);
    expect(calls("restart_app")).toHaveLength(0);
  });
  it("reconcilia sin red y restaura exclusivamente el periodo del libro", async () => {
    const u = new UpdaterService();
    const view = {
      id: "libro",
      mode: "summary" as const,
      from: "2026-03-01",
      to: "2026-03-31",
    };
    handlers.restore_release = () => ready;
    await u.initialize(
      () => view,
      () => true,
    );
    await u.install();
    handlers.restore_release = () => ({ ...ready, phase: "installed" });
    const b = new UpdaterService();
    await b.initialize(
      () => null,
      () => true,
    );
    expect(b.pendingView()).toMatchObject(view);
    expect(calls("check_release")).toHaveLength(0);
    expect(localStorage.getItem("nexora.updates.view")).toBeNull();
  });
  it("aplaza el aviso por versión durante 24 horas", async () => {
    vi.useFakeTimers();
    const u = await prepared();
    u.defer();
    expect(u.notice()).toBe("");
    await vi.advanceTimersByTimeAsync(86400000);
    expect(u.notice()).toContain("reiniciar");
  });
});

describe("primera apertura tras instalar", () => {
  it("espera una lectura válida y conserva el intento tras fallar", async () => {
    const u = new UpdaterService();
    handlers.restore_release = () => ({ ...ready, phase: "pending" });
    handlers.confirm_update = () => {
      throw Error("Abre el libro original");
    };
    await u.initialize(
      () => null,
      () => true,
    );
    expect(u.completed()).toBe(false);
    expect(calls("confirm_update")).toHaveLength(0);
    await u.confirmBook();
    expect(u.status().phase).toBe("recovery");
    expect(u.completed()).toBe(false);
    await u.check();
    expect(calls("check_release")).toHaveLength(0);
    handlers.confirm_update = () => null;
    await Promise.all([u.confirmBook(), u.confirmBook()]);
    expect(calls("confirm_update")).toHaveLength(2);
    expect(u.completed()).toBe(true);
    expect(u.status().phase).toBe("installed");
  });
  it("tras un cierre inesperado exige renovar la programación", async () => {
    const u = await prepared();
    await u.schedule(true);
    handlers.restore_release = () => ready;
    const next = new UpdaterService();
    await next.initialize(
      () => null,
      () => true,
    );
    expect(next.resumeSchedule()).toBe(true);
    expect(next.scheduled()).toBe(false);
    expect(calls("install_release")).toHaveLength(0);
  });
  it("comprueba periódicamente y respeta la desactivación", async () => {
    vi.useFakeTimers();
    const u = new UpdaterService();
    handlers.check_release = () => null;
    u.configure(true);
    await vi.advanceTimersByTimeAsync(12 * 3600 * 1000 + 3000);
    expect(calls("check_release").length).toBeGreaterThanOrEqual(2);
    const count = calls("check_release").length;
    u.configure(false);
    await vi.advanceTimersByTimeAsync(24 * 3600 * 1000);
    u.checkWhenDue(true);
    expect(calls("check_release")).toHaveLength(count);
  });
});

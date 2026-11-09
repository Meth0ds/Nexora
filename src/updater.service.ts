import { version } from "../package.json";
import { Injectable, signal, computed } from "@angular/core";
import type { Update } from "@tauri-apps/plugin-updater";
import { call, desktop } from "./api";
export type UpdatePhase =
  | "idle"
  | "checking"
  | "current"
  | "available"
  | "downloading"
  | "downloaded"
  | "backing_up"
  | "installing"
  | "error";
export interface UpdateStatus {
  phase: UpdatePhase;
  version: string;
  notes: string;
  received: number;
  total: number;
  error: string;
  checkedAt: string;
  backupPath: string;
}
const initial: UpdateStatus = {
  phase: "idle",
  version: "",
  notes: "",
  received: 0,
  total: 0,
  error: "",
  checkedAt: "",
  backupPath: "",
};
export function updateError(error: unknown): string {
  const text = String(error).replace(/^Error: /, "");
  if (/signature|pubkey|public key|minisign/i.test(text))
    return "No se ha podido verificar la firma de esta actualización. Se ha rechazado el paquete y no se ha instalado. Vuelve a comprobar la versión disponible.";
  if (/timeout|timed out/i.test(text))
    return "La conexión ha tardado demasiado. Comprueba Internet y vuelve a intentarlo. Puedes seguir usando Nexora.";
  if (/network|fetch|connect|dns|error sending request|offline/i.test(text))
    return "No se ha podido conectar con el servidor de actualizaciones. Comprueba Internet y vuelve a intentarlo. Tu libro sigue disponible.";
  return text;
}

@Injectable({ providedIn: "root" })
export class UpdaterService {
  readonly status = signal<UpdateStatus>(initial);
  readonly currentVersion = signal(version);
  readonly retryInstall = signal(false);
  readonly retryDownload = signal(false);
  readonly locked = computed(() =>
    ["backing_up", "installing"].includes(this.status().phase),
  );
  private update: Update | null = null;
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  constructor() {
    if (desktop)
      import("@tauri-apps/api/app")
        .then((m) => m.getVersion())
        .then((v) => this.currentVersion.set(v))
        .catch(() => {});
  }
  configure(auto: boolean) {
    clearTimeout(this.timer);
    if (auto && desktop && this.status().phase === "idle")
      this.timer = setTimeout(() => void this.check(), 2500);
  }
  private set(value: Partial<UpdateStatus>) {
    this.status.update((s) => ({ ...s, ...value }));
  }
  private log(event: string, detail = "") {
    if (desktop) void call("update_event", { event, detail }).catch(() => {});
  }
  async check() {
    if (this.running || this.locked()) return;
    this.running = true;
    this.retryInstall.set(false);
    this.retryDownload.set(false);
    this.set({ phase: "checking", error: "" });
    this.log("checking");
    try {
      if (!desktop || !(await call<boolean>("update_configured")))
        throw new Error(
          "El canal de actualizaciones no está disponible en esta vista. Abre Nexora en la aplicación de escritorio.",
        );
      if (this.update) {
        await this.update.close();
        this.update = null;
      }
      const { check } = await import("@tauri-apps/plugin-updater");
      this.update = await check({ timeout: 10000 });
      this.set({
        phase: this.update ? "available" : "current",
        version: this.update?.version ?? "",
        notes: this.update?.body ?? "",
        received: 0,
        total: 0,
        checkedAt: new Date().toISOString(),
      });
      this.log(
        this.update ? "available" : "current",
        this.update?.version ?? "",
      );
    } catch (e) {
      this.set({ phase: "error", error: updateError(e) });
      this.log("check_failed", updateError(e));
    } finally {
      this.running = false;
    }
  }
  async download() {
    if (
      this.running ||
      !this.update ||
      (this.status().phase !== "available" && !this.retryDownload())
    )
      return;
    this.running = true;
    this.retryDownload.set(false);
    this.set({ phase: "downloading", error: "", received: 0, total: 0 });
    this.log("download_started", this.update.version);
    try {
      let received = 0;
      await this.update.download(
        (event) => {
          if (event.event === "Started")
            this.set({ total: event.data.contentLength ?? 0 });
          if (event.event === "Progress") {
            received += event.data.chunkLength;
            this.set({ received });
          }
        },
        { timeout: 120000 },
      );
      this.set({ phase: "downloaded" });
      this.log("download_verified", this.update.version);
    } catch (e) {
      this.retryDownload.set(
        !/signature|pubkey|public key|minisign/i.test(String(e)),
      );
      this.set({ phase: "error", error: updateError(e) });
      this.log("download_failed", updateError(e));
    } finally {
      this.running = false;
    }
  }
  async install() {
    if (
      this.running ||
      !this.update ||
      (this.status().phase !== "downloaded" && !this.retryInstall())
    )
      return;
    this.running = true;
    this.retryInstall.set(false);
    this.set({ phase: "backing_up", error: "", backupPath: "" });
    this.log("backup_started");
    let prepared = false;
    try {
      const path = await call<string>("prepare_update");
      prepared = true;
      this.set({ phase: "installing", backupPath: path });
      this.log("install_started", this.update.version);
      await this.update.install();
      try {
        await call("restart_app");
      } catch {
        await call("finish_update").catch(() => {});
        this.set({
          phase: "error",
          error:
            "La actualización ya está instalada. Cierra y vuelve a abrir Nexora para usarla.",
        });
      }
    } catch (e) {
      if (prepared) await call("finish_update").catch(() => {});
      this.retryInstall.set(true);
      this.set({ phase: "error", error: updateError(e) });
      this.log("install_failed", updateError(e));
    } finally {
      this.running = false;
    }
  }
}

import { version } from "../package.json";
import { Injectable, signal, computed } from "@angular/core";
import type { Update } from "@tauri-apps/plugin-updater";
import { call, desktop } from "./api";

type Stage = "check" | "download" | "backup" | "install";
type Recovery = "check" | "download" | "install";
type Progress = { received: number; total: number };
type State =
  | { phase: "idle" | "checking" | "current" | "unavailable" }
  | { phase: "available"; update: Update }
  | { phase: "downloading"; update: Update; progress: Progress }
  | { phase: "downloaded"; update: Update; progress: Progress }
  | { phase: "backing_up"; update: Update }
  | {
      phase: "installing" | "restart_pending";
      update: Update;
      backupPath: string;
    }
  | { phase: "error"; stage: Stage; error: string; recovery: "check" }
  | {
      phase: "error";
      stage: Stage;
      error: string;
      recovery: Exclude<Recovery, "check">;
      update: Update;
    };

export type UpdatePhase = State["phase"];
const DOWNLOAD_TIMEOUT = 20 * 60 * 1000;

function platformPackageUnavailable(error: unknown): boolean {
  // The updater serializes TargetNotFound and TargetsNotFound as strings.
  return /^(the platform `[\w-]+` was not found|None of the fallback platforms `[^\r\n]+` were found) in the response `platforms` object$/i.test(
    String(error).replace(/^Error: /, ""),
  );
}

function describeFailure(
  stage: Stage,
  error: unknown,
): { error: string; recovery: Recovery } {
  const text = String(error).replace(/^Error: /, "");
  if (stage === "backup")
    return {
      error: `No se ha podido proteger el libro antes de actualizar. ${text}`,
      recovery: "install",
    };
  if (/signature|pubkey|public key|minisign/i.test(text))
    return {
      error:
        "No se ha podido verificar la firma de esta actualización. Se ha rechazado el paquete y no se ha instalado. Vuelve a comprobar la versión disponible.",
      recovery: "check",
    };
  if (stage === "install") {
    if (/unpack|extract|invalid archive|archivo comprimido/i.test(text))
      return {
        error: `No se ha podido extraer la actualización. Vuelve a buscar una versión disponible. ${text}`,
        recovery: "check",
      };
    return { error: text, recovery: "install" };
  }
  const recovery = stage === "check" ? "check" : "download";
  if (/timeout|timed out/i.test(text))
    return {
      error:
        "La conexión ha tardado demasiado. Comprueba Internet y vuelve a intentarlo. Puedes seguir usando Nexora.",
      recovery,
    };
  if (/network|fetch|connect|dns|error sending request|offline/i.test(text))
    return {
      error:
        "No se ha podido conectar con el servidor de actualizaciones. Comprueba Internet y vuelve a intentarlo. Tu libro sigue disponible.",
      recovery,
    };
  return { error: text, recovery };
}

@Injectable({ providedIn: "root" })
export class UpdaterService {
  private readonly state = signal<State>({ phase: "idle" });
  private readonly checkedAt = signal("");
  readonly status = computed(() => {
    const state = this.state();
    const release = "update" in state ? state.update : null;
    return {
      phase: state.phase,
      version: release?.version ?? "",
      notes: release?.body ?? "",
      received: "progress" in state ? state.progress.received : 0,
      total: "progress" in state ? state.progress.total : 0,
      backupPath: "backupPath" in state ? state.backupPath : "",
      error: state.phase === "error" ? state.error : "",
      checkedAt: this.checkedAt(),
    };
  });
  readonly currentVersion = signal(version);
  readonly retryInstall = computed(() => this.canRetry("install"));
  readonly retryDownload = computed(() => this.canRetry("download"));
  readonly locked = computed(() =>
    ["backing_up", "installing"].includes(this.state().phase),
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
    if (auto && desktop && this.state().phase === "idle")
      this.timer = setTimeout(() => void this.check(), 2500);
  }

  private canRetry(action: Recovery) {
    const state = this.state();
    return state.phase === "error" && state.recovery === action;
  }

  private fail(stage: Stage, cause: unknown, update?: Update) {
    const { error, recovery } = describeFailure(stage, cause);
    if (recovery === "check" || !update)
      this.state.set({ phase: "error", stage, error, recovery: "check" });
    else this.state.set({ phase: "error", stage, error, recovery, update });
    this.log(stage === "backup" ? "backup_failed" : `${stage}_failed`, error);
  }

  private log(event: string, detail = "") {
    if (desktop) void call("update_event", { event, detail }).catch(() => {});
  }

  async check() {
    if (
      this.running ||
      this.locked() ||
      this.state().phase === "restart_pending"
    )
      return;
    this.running = true;
    this.state.set({ phase: "checking" });
    this.log("checking");
    try {
      if (!desktop || !(await call<boolean>("update_configured")))
        throw new Error(
          "El canal de actualizaciones no está disponible en esta vista. Abre Nexora en la aplicación de escritorio.",
        );
      const previous = this.update;
      this.update = null;
      if (previous) await previous.close().catch(() => {});
      const { check } = await import("@tauri-apps/plugin-updater");
      this.update = await check({ timeout: 10000 });
      this.checkedAt.set(new Date().toISOString());
      this.state.set(
        this.update
          ? { phase: "available", update: this.update }
          : { phase: "current" },
      );
      this.log(this.update ? "available" : "current", this.update?.version);
    } catch (error) {
      if (platformPackageUnavailable(error)) {
        this.checkedAt.set(new Date().toISOString());
        this.state.set({ phase: "unavailable" });
        this.log("platform_unavailable");
      } else {
        this.fail("check", error);
      }
    } finally {
      this.running = false;
    }
  }

  async download() {
    const state = this.state();
    if (
      this.running ||
      !("update" in state) ||
      (state.phase !== "available" && !this.retryDownload())
    )
      return;
    const { update } = state;
    this.running = true;
    const progress = { received: 0, total: 0 };
    let active = true;
    this.state.set({ phase: "downloading", update, progress: { ...progress } });
    this.log("download_started", update.version);
    try {
      await update.download(
        (event) => {
          if (!active) return;
          if (event.event === "Started")
            progress.total = event.data.contentLength ?? 0;
          if (event.event === "Progress")
            progress.received += event.data.chunkLength;
          this.state.set({
            phase: "downloading",
            update,
            progress: { ...progress },
          });
        },
        { timeout: DOWNLOAD_TIMEOUT },
      );
      this.state.set({ phase: "downloaded", update, progress });
      this.log("download_verified", update.version);
    } catch (error) {
      this.fail("download", error, update);
    } finally {
      active = false;
      this.running = false;
    }
  }

  async install() {
    const state = this.state();
    if (
      this.running ||
      !("update" in state) ||
      (state.phase !== "downloaded" && !this.retryInstall())
    )
      return;
    const { update } = state;
    this.running = true;
    this.state.set({ phase: "backing_up", update });
    this.log("backup_started");
    let stage: "backup" | "install" = "backup";
    try {
      const backupPath = await call<string>("prepare_update");
      stage = "install";
      this.state.set({ phase: "installing", update, backupPath });
      this.log("install_started", update.version);
      await update.install();
      await this.requestRestart(update, backupPath);
    } catch (error) {
      if (stage === "install") await call("finish_update").catch(() => {});
      this.fail(stage, error, update);
    } finally {
      this.running = false;
    }
  }

  async restart() {
    const state = this.state();
    if (this.running || state.phase !== "restart_pending") return;
    this.running = true;
    try {
      await this.requestRestart(state.update, state.backupPath);
    } finally {
      this.running = false;
    }
  }

  private async requestRestart(update: Update, backupPath: string) {
    this.state.set({ phase: "installing", update, backupPath });
    try {
      await call("restart_app");
    } catch {
      await call("finish_update").catch(() => {});
      this.state.set({ phase: "restart_pending", update, backupPath });
      this.log("restart_failed");
    }
  }
}

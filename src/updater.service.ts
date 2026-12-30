import { version } from "../package.json";
import { Injectable, signal, computed } from "@angular/core";
import { readPreferences } from "./device-preferences";
import { call, desktop, currentBookSession } from "./api";

type Stage = "check" | "download" | "backup" | "install";
type Recovery = "check" | "download" | "install";
interface Progress {
  received: number;
  total: number;
  speed?: number;
  verifying?: boolean;
}
export type UpdatePhase =
  | "idle"
  | "checking"
  | "current"
  | "unavailable"
  | "available"
  | "downloading"
  | "paused"
  | "verifying"
  | "downloaded"
  | "backing_up"
  | "installing"
  | "restart_pending"
  | "pending"
  | "recovery"
  | "installed"
  | "superseded"
  | "interrupted"
  | "error";
interface UpdateRecord {
  id: string;
  from: string;
  target: string;
  phase: string;
  started: number;
  updated: number;
  book: string | null;
}
/** Phases that hold a version the user has not installed yet. */
const waiting: UpdatePhase[] = ["available", "downloaded", "paused"];
const scheduleKey = "nexora.updates.exit";
interface Release extends Progress {
  version: string;
  notes: string;
  phase: UpdatePhase;
}
const empty: Release = {
  version: "",
  notes: "",
  received: 0,
  total: 0,
  phase: "idle",
};
const reminderKey = "nexora.updates.reminder";
const viewKey = "nexora.updates.view";
export interface UpdateView {
  id: string;
  from: string;
  to: string;
  mode: "movements" | "day" | "summary";
}
function getLocal(key: string) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}
function saveLocal(key: string, value: unknown) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* optional preferences */
  }
}

function platformPackageUnavailable(error: unknown): boolean {
  // The updater serializes TargetNotFound and TargetsNotFound as strings.
  return /^(the platform `[\w-]+` was not found|None of the fallback platforms `[^\r\n]+` were found) in the response `platforms` object$/i.test(
    String(error).replace(/^Error: /, ""),
  );
}

/** The published version cannot be known right now, unlike a rejected one. */
function connectionFailed(text: string) {
  return /timeout|timed out|network|fetch|connect|dns|error sending request|offline/i.test(
    text,
  );
}

function describeFailure(
  stage: Stage,
  error: unknown,
): { error: string; recovery: Recovery } {
  const text = String(error).replace(/^Error: /, "");
  if (stage === "backup" && !/firma|signature|unpack|extract/i.test(text))
    return {
      error: `No se ha podido proteger el libro antes de actualizar. ${text}`,
      recovery: "install",
    };
  if (/firma|signature|pubkey|public key|minisign/i.test(text))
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
  if (connectionFailed(text))
    return {
      error:
        "No se ha podido conectar con el servidor de actualizaciones. Comprueba Internet y vuelve a intentarlo. Tu libro sigue disponible.",
      recovery,
    };
  return { error: text, recovery };
}

@Injectable({ providedIn: "root" })
export class UpdaterService {
  private readonly state = signal<Release>({ ...empty });
  private readonly failure = signal({
    error: "",
    recovery: "check" as Recovery,
  });
  private readonly checkedAt = signal("");
  readonly status = computed(() => ({
    ...this.state(),
    error: this.state().phase === "error" ? this.failure().error : "",
    checkedAt: this.checkedAt(),
  }));
  readonly currentVersion = signal(version);
  readonly retryInstall = computed(
    () =>
      this.status().phase === "error" && this.failure().recovery === "install",
  );
  readonly retryDownload = computed(
    () =>
      this.status().phase === "error" && this.failure().recovery === "download",
  );
  /** Installing starts by making sure the package is still the latest one. */
  private readonly preparing = signal(false);
  readonly locked = computed(
    () =>
      this.preparing() ||
      ["backing_up", "installing"].includes(this.state().phase),
  );
  /** What that check changed: a newer version replaced ours, or ours was withdrawn. */
  readonly outcome = signal<"" | "newer" | "withdrawn">("");
  readonly scheduled = signal(false);
  readonly pendingView = signal<UpdateView | null>(null);
  readonly progress = computed(() => {
    const s = this.state();
    return s.total
      ? Math.min(100, Math.floor((100 * s.received) / s.total))
      : 0;
  });
  readonly completed = signal(false);
  readonly healthError = signal("");
  readonly history = signal<UpdateRecord[]>([]);
  readonly historyError = signal(false);
  readonly resumeSchedule = signal(false);
  private lastCheck = 0;
  private nextCheck = 0;
  private checkingBook = false;

  async loadHistory() {
    try {
      const entries = await call<UpdateRecord[]>("update_history");
      this.history.set(entries ?? []);
      this.historyError.set(false);
    } catch {
      this.historyError.set(true);
    }
  }

  async confirmBook() {
    if (
      this.checkingBook ||
      !["pending", "recovery"].includes(this.state().phase)
    )
      return;
    this.checkingBook = true;
    const session = currentBookSession();
    try {
      await call("confirm_update", { session });
      this.healthError.set("");
      this.state.update((s) => ({ ...s, phase: "installed" }));
      this.completed.set(true);
      this.configure(this.auto);
    } catch (e) {
      this.healthError.set(String(e).replace(/^Error: /, ""));
      this.state.update((s) => ({ ...s, phase: "recovery" }));
    } finally {
      this.checkingBook = false;
      void this.loadHistory();
    }
  }

  checkWhenDue(reconnected = false) {
    if (
      !this.auto ||
      !desktop ||
      this.running ||
      this.scheduled() ||
      ![
        ...waiting,
        "idle",
        "current",
        "installed",
        "superseded",
        "unavailable",
        "error",
      ].includes(this.state().phase)
    )
      return;
    if (this.state().phase === "error" && this.failure().recovery !== "check")
      return;
    const now = Date.now();
    if (
      now >= this.nextCheck ||
      (reconnected && now - this.lastCheck >= 300000)
    )
      void this.check(true);
  }
  private readonly deferred = signal("");
  readonly notice = computed(() => {
    const s = this.status();
    if (this.deferred() === s.version && s.version) return "";
    if (this.scheduled()) return "Actualizar al salir";
    switch (s.phase) {
      case "downloading":
        return s.total
          ? "Descargando · " + this.progress() + " %"
          : "Descargando…";
      case "paused":
        return "Descarga pausada";
      case "verifying":
        return "Verificando…";
      case "available":
        return "Actualización disponible";
      case "downloaded":
        return "Actualización pendiente";
      case "restart_pending":
        return "Reiniciar Nexora";
      case "pending":
        return "Comprobando el libro";
      case "recovery":
      case "interrupted":
        return "Revisar actualización";
      case "error":
        return "Revisar actualización";
      case "installed":
        return readPreferences().updateNotes ? "Ver novedades" : "";
      default:
        return "";
    }
  });
  private running = false;
  /** A silent check, so that a click made meanwhile waits instead of being lost. */
  private background: Promise<void> = Promise.resolve();
  private auto = false;
  private timer?: ReturnType<typeof setTimeout>;
  private reminder?: ReturnType<typeof setTimeout>;
  private capture: () => UpdateView | null = () => null;
  private canInstall: () => boolean = () => true;
  private scheduledSession: string | null = null;
  constructor() {
    if (desktop)
      void import("@tauri-apps/api/app")
        .then((m) => m.getVersion())
        .then((v) => this.currentVersion.set(v))
        .catch(() => {});
  }
  async initialize(
    capture: () => UpdateView | null,
    canInstall: () => boolean,
  ) {
    this.capture = capture;
    this.canInstall = canInstall;
    if (!desktop || this.running) return;
    this.running = true;
    try {
      if (!(await call<boolean>("update_configured"))) return;
      const result = await call<Release | null>("restore_release");
      const planned = getLocal(scheduleKey);
      saveLocal(scheduleKey, null);
      if (!result) return;
      this.resumeSchedule.set(
        result.phase === "downloaded" && planned === result.version,
      );
      this.accept(result);
      if (result.phase === "installed" || result.phase === "pending") {
        const view = getLocal(viewKey);
        if (
          readPreferences().resumeView &&
          view?.version === result.version &&
          typeof view.id === "string" &&
          ["movements", "day", "summary"].includes(view.mode)
        )
          this.pendingView.set(view);
        this.completed.set(result.phase === "installed");
      }
      saveLocal(viewKey, null);
    } catch (error) {
      this.fail("check", error);
    } finally {
      this.running = false;
      this.configure(this.auto);
    }
  }
  configure(auto: boolean) {
    this.auto = auto;
    clearTimeout(this.timer);
    if (auto && desktop && !this.running) {
      const delay =
        this.state().phase === "idle" ||
        (!this.lastCheck && waiting.includes(this.state().phase))
          ? 2500
          : 3600000 * (6 + Math.random() * 6);
      this.nextCheck = Date.now() + delay;
      this.timer = setTimeout(() => this.checkWhenDue(), delay + 1);
    }
  }
  private accept(s: Release) {
    this.state.set({ ...empty, ...s });
    const saved = getLocal(reminderKey);
    clearTimeout(this.reminder);
    const remaining = saved?.until - Date.now();
    const hidden =
      saved?.version === s.version &&
      remaining > 0 &&
      remaining <= 72 * 3600000 &&
      ["downloaded", "available"].includes(s.phase);
    this.deferred.set(hidden ? s.version : "");
    if (hidden)
      this.reminder = setTimeout(() => this.deferred.set(""), remaining);
  }
  defer() {
    const s = this.state();
    saveLocal(reminderKey, {
      version: s.version,
      until: Date.now() + readPreferences().updateReminder * 3600000,
    });
    this.accept(s);
    this.deferred.set(s.version);
  }
  private fail(stage: Stage, cause: unknown) {
    this.failure.set(describeFailure(stage, cause));
    this.state.update((s) => ({ ...s, phase: "error" }));
    this.log(stage + "_failed");
  }
  private log(event: string, detail = "") {
    if (desktop) void call("update_event", { event, detail }).catch(() => {});
  }
  async check(background = false) {
    if (
      this.running ||
      this.locked() ||
      this.scheduled() ||
      ["restart_pending", "pending", "recovery"].includes(this.state().phase)
    )
      return;
    const quiet = background && waiting.includes(this.state().phase);
    const task = this.look(background, quiet);
    if (quiet) this.background = task;
    await task;
  }
  private async look(background: boolean, quiet: boolean) {
    const previous = this.state();
    this.running = true;
    if (!quiet) this.state.set({ ...empty, phase: "checking" });
    this.outcome.set("");
    this.lastCheck = Date.now();
    this.log("checking");
    try {
      if (!desktop || !(await call<boolean>("update_configured")))
        throw Error(
          "El canal de actualizaciones no está disponible en esta vista. Abre Nexora en la aplicación de escritorio.",
        );
      const found = await call<Release | null>("check_release");
      this.checkedAt.set(new Date().toISOString());
      const unchanged =
        quiet &&
        found?.version === previous.version &&
        (previous.phase !== "downloaded" || found.phase === "downloaded");
      if (!unchanged) this.accept(found ?? { ...empty, phase: "current" });
      this.log(found ? "available" : "current", found?.version);
    } catch (error) {
      if (platformPackageUnavailable(error)) {
        this.checkedAt.set(new Date().toISOString());
        if (!quiet) this.state.set({ ...empty, phase: "unavailable" });
        this.log("platform_unavailable");
      } else if (quiet) this.log("check_failed");
      else this.fail("check", error);
    } finally {
      this.running = false;
      this.configure(this.auto);
    }
    if (
      background &&
      this.auto &&
      readPreferences().autoDownload &&
      this.state().phase === "available" &&
      !this.deferred() &&
      // The user paused or cancelled this same version.
      !(quiet && this.state().version === previous.version)
    )
      await this.fetchRelease();
  }
  onProgress(p: Progress) {
    if (this.state().phase === "downloading")
      this.state.update((s) => ({
        ...s,
        ...p,
        phase: p.verifying ? "verifying" : "downloading",
      }));
  }
  onInstalling() {
    if (this.state().phase === "backing_up")
      this.state.update((s) => ({ ...s, phase: "installing" }));
  }
  async download() {
    await this.background;
    if (this.running || this.locked()) return;
    const previous = this.state();
    if (previous.phase === "paused" || this.retryDownload()) {
      await this.check();
      if (this.state().version !== previous.version) return;
    }
    await this.fetchRelease();
  }
  private async fetchRelease() {
    if (this.running || this.state().phase !== "available") return;
    this.running = true;
    try {
      await this.receive();
    } finally {
      this.running = false;
    }
  }
  private async receive() {
    const s = this.state();
    this.state.set({ ...s, phase: "downloading", speed: 0 });
    this.log("download_started", s.version);
    try {
      const result = await call<Release>("download_release", {
        version: s.version,
      });
      this.accept(result);
      if (result.phase === "downloaded")
        this.log("download_verified", s.version);
    } catch (error) {
      this.fail("download", error);
    }
  }
  async stop(cancel = false) {
    if (this.state().phase === "downloading") {
      await call("stop_download", { cancel }).catch(() => {});
    } else if (cancel) {
      await this.background;
      if (this.running || this.locked()) return;
      try {
        await call("discard_release");
        this.scheduled.set(false);
        this.state.set({ ...empty });
      } catch (e) {
        this.fail("check", e);
      }
    }
  }
  async schedule(enabled: boolean) {
    if (enabled) await this.background;
    if (enabled && this.state().phase !== "downloaded") return;
    try {
      await call("schedule_update", { enabled });
      this.scheduledSession = enabled ? currentBookSession() : null;
      saveLocal(scheduleKey, enabled ? this.state().version : null);
      this.resumeSchedule.set(false);
      this.scheduled.set(enabled);
    } catch (e) {
      this.fail("install", e);
    }
  }
  async exit() {
    const valid =
      this.scheduled() && this.scheduledSession === currentBookSession();
    saveLocal(scheduleKey, null);
    this.scheduled.set(false);
    try {
      if (!valid || !this.canInstall()) return false;
      await this.install(false);
    } finally {
      await call("schedule_update", { enabled: false }).catch(() => {});
    }
    return this.locked();
  }
  private installable() {
    return this.state().phase === "downloaded" || this.retryInstall();
  }
  async install(restart = true) {
    if (this.preparing() || !this.canInstall() || !this.installable()) return;
    const session = currentBookSession();
    this.preparing.set(true);
    try {
      await this.background;
      if (this.running) return;
      this.running = true;
      if (
        (await this.refresh()) &&
        this.canInstall() &&
        currentBookSession() === session
      )
        await this.apply(restart);
    } finally {
      this.running = false;
      this.preparing.set(false);
      if (this.outcome() === "newer") this.outcome.set("");
    }
  }
  /** Leaves the latest version downloaded; false when there is nothing to install. */
  private async refresh(): Promise<boolean> {
    const previous = this.state();
    if (previous.phase !== "available" && !this.installable()) return false;
    this.state.set({ ...previous, phase: "checking" });
    this.outcome.set("");
    this.lastCheck = Date.now();
    this.log("checking");
    let found: Release | null;
    try {
      found = await call<Release | null>("check_release");
    } catch (error) {
      if (
        previous.phase !== "available" &&
        (connectionFailed(String(error)) || platformPackageUnavailable(error))
      ) {
        // The verified package is the latest one this device can know about.
        this.state.set({ ...previous, phase: "downloaded" });
        return true;
      }
      this.fail("check", error);
      return false;
    }
    this.checkedAt.set(new Date().toISOString());
    this.accept(found ?? { ...empty, phase: "current" });
    this.log(found ? "available" : "current", found?.version);
    if (!found) {
      this.outcome.set("withdrawn");
      return false;
    }
    if (found.phase === "available") {
      if (found.version !== previous.version) this.outcome.set("newer");
      await this.receive();
    }
    return this.state().phase === "downloaded";
  }
  private async apply(restart: boolean) {
    const s = this.state();
    this.state.set({ ...s, phase: "backing_up" });
    this.log("backup_started");
    try {
      if (this.scheduled()) await this.schedule(false);
      const view = this.capture();
      saveLocal(
        viewKey,
        view && readPreferences().resumeView
          ? { ...view, version: s.version }
          : null,
      );
      await call("install_release", {
        version: s.version,
        restart,
        session: currentBookSession(),
      });
      this.onInstalling();
      await this.requestRestart(!restart);
    } catch (error) {
      saveLocal(viewKey, null);
      this.fail(
        this.state().phase === "installing" ? "install" : "backup",
        error,
      );
    }
  }
  async restart() {
    if (
      this.running ||
      !this.canInstall() ||
      this.state().phase !== "restart_pending"
    )
      return;
    this.running = true;
    try {
      await this.requestRestart(false);
    } finally {
      this.running = false;
    }
  }
  private async requestRestart(exitOnly: boolean) {
    this.state.update((s) => ({ ...s, phase: "installing" }));
    try {
      await call("restart_app", { exitOnly });
    } catch {
      await call("finish_update").catch(() => {});
      this.state.update((s) => ({ ...s, phase: "restart_pending" }));
      this.log("restart_failed");
    }
  }
}

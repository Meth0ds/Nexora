import { DestroyRef, Injectable, NgZone, inject, signal } from "@angular/core";
import { listen } from "@tauri-apps/api/event";
import { call, desktop, setBookSession } from "./api";
import { errorCode, errorText } from "./ipc-error";

export type ProtectionPhase =
  | "plain"
  | "locked"
  | "unlocking"
  | "unlocked"
  | "locking"
  | "working"
  | "recovery";
export type ProtectionChange =
  | "enable"
  | "change_password"
  | "renew_recovery"
  | "recover_password"
  | "disable";
export interface AutoLockPreference {
  enabled: boolean;
  minutes: number;
}
export const defaultAutoLock: AutoLockPreference = {
  enabled: false,
  minutes: 5,
};
export interface ProtectionSnapshot {
  phase: ProtectionPhase;
  protected: boolean;
  revision: number;
  lockRevision?: number;
  session: string | null;
  operation: string | null;
  step: string | null;
  cancellable: boolean;
  message: string | null;
  errorCode: string | null;
  notice: string | null;
  metadataAvailable: boolean;
  autoLock: AutoLockPreference;
  autoLockError: string | null;
  autoLocked: boolean;
  systemLocked?: boolean;
  bookAlias?: string | null;
}
export const protectionSteps: Record<string, string> = {
  checking_credential: "Comprobando credenciales…",
  opening: "Abriendo el libro protegido…",
  converting: "Convirtiendo y comprobando el libro…",
  publishing: "Guardando el cambio…",
  closing: "Bloqueando el libro…",
};

@Injectable({ providedIn: "root" })
export class BookSecurity {
  readonly state = signal<ProtectionSnapshot | null>(null);
  readonly error = signal("");
  readonly catalogRecovery = signal(false);
  readonly switchingBook = signal<string | null>(null);
  private readonly destroy = inject(DestroyRef);
  private readonly zone = inject(NgZone);
  private connecting?: Promise<void>;
  private trackingActivity = false;

  connect() {
    if (this.connecting) return this.sync();
    return (this.connecting = this.subscribe());
  }

  private async subscribe() {
    try {
      const stop = await listen<ProtectionSnapshot>(
        "nexora:security",
        (event) => {
          this.apply(event.payload);
        },
      );
      if (this.destroy.destroyed) {
        stop();
        return;
      }
      this.destroy.onDestroy(stop);
      this.trackActivity();
      await this.sync();
    } catch (error) {
      this.connecting = undefined;
      this.error.set(errorText(error));
    }
  }

  private trackActivity() {
    if (this.trackingActivity) return;
    this.trackingActivity = true;
    const listeners = new AbortController();
    this.destroy.onDestroy(() => listeners.abort());
    let session: string | null = null;
    let lastSent = -Infinity;
    const activity = (event: Event) => {
      const state = this.state();
      if (
        !event.isTrusted ||
        document.hidden ||
        !document.hasFocus() ||
        state?.phase !== "unlocked" ||
        !state.protected ||
        !state.autoLock?.enabled ||
        !state.session
      )
        return;
      const now = performance.now();
      if (state.session === session && now - lastSent < 1000) return;
      session = state.session;
      lastSent = now;
      // Rust ignores expired sessions even when this is the first event after resume.
      void call("security_activity", { session }).catch(() => {});
    };
    this.zone.runOutsideAngular(() => {
      for (const event of ["pointerdown", "pointermove", "keydown", "wheel"]) {
        window.addEventListener(event, activity, {
          capture: true,
          passive: true,
          signal: listeners.signal,
        });
      }
    });
  }

  private apply(snapshot: ProtectionSnapshot) {
    if (this.state() && snapshot.revision <= this.state()!.revision) return;
    const open = snapshot.phase === "plain" || snapshot.phase === "unlocked";
    setBookSession(open ? snapshot.session : null);
    this.state.set(snapshot);
    this.error.set("");
  }

  async sync() {
    if (desktop) {
      try {
        this.apply(await call<ProtectionSnapshot>("security_status"));
        this.catalogRecovery.set(false);
        this.error.set("");
      } catch (error) {
        this.catalogRecovery.set(errorCode(error) === "CATALOG_RECOVERY");
        this.error.set(errorText(error));
      }
    }
  }

  async run(command: string, args?: Record<string, unknown>) {
    try {
      await call(command, args);
    } finally {
      await this.sync();
    }
  }

  async switchBook(action: object, title: string) {
    if (this.switchingBook()) return;
    this.switchingBook.set(title);
    try {
      await this.run("change_book", { action });
    } finally {
      if (!this.destroy.destroyed) this.switchingBook.set(null);
    }
  }
}

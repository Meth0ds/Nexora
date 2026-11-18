import { DestroyRef, Injectable, inject, signal } from "@angular/core";
import { listen } from "@tauri-apps/api/event";
import { call, desktop, setBookSession } from "./api";
import { errorText } from "./ipc-error";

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
export interface ProtectionSnapshot {
  phase: ProtectionPhase;
  protected: boolean;
  revision: number;
  session: string | null;
  operation: string | null;
  step: string | null;
  cancellable: boolean;
  message: string | null;
  errorCode: string | null;
  notice: string | null;
  metadataAvailable: boolean;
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
  private readonly destroy = inject(DestroyRef);
  private connecting?: Promise<void>;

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
      await this.sync();
    } catch (error) {
      this.connecting = undefined;
      this.error.set(errorText(error));
    }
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
        this.error.set("");
      } catch (error) {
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
}

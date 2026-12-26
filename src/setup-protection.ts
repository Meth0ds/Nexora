import { computed, DestroyRef, inject, signal } from "@angular/core";
import { call } from "./api";

// Same separators and letter case that the engine ignores in a key.
const recoveryKey = (code: string) => code.replace(/[-\s]/g, "").toLowerCase();

export class SetupProtection {
  private readonly destroy = inject(DestroyRef);
  readonly choice = signal<"encrypted" | "plain" | null>(null);
  readonly stage = signal<"choice" | "password" | "recovery">("choice");
  readonly password = signal("");
  readonly repeated = signal("");
  readonly recovery = signal("");
  readonly confirmation = signal("");
  readonly copyStatus = signal("");
  readonly needsInput = computed(() => {
    if (this.stage() === "choice") return this.choice() === null;
    return this.stage() === "recovery" && !this.confirmation().trim();
  });

  readonly confirmed = computed(
    () =>
      !!this.recovery() &&
      recoveryKey(this.confirmation()) === recoveryKey(this.recovery()),
  );
  readonly ready = computed(() =>
    this.stage() === "choice"
      ? this.choice() === "plain"
      : this.stage() === "recovery" && this.confirmed(),
  );

  constructor() {
    this.destroy.onDestroy(() => this.clearCredentials());
  }

  choose(choice: "encrypted" | "plain") {
    if (choice === "plain") this.clearCredentials();
    this.choice.set(choice);
  }

  private clearRecovery() {
    this.recovery.set("");
    this.confirmation.set("");
    this.copyStatus.set("");
  }

  clearCredentials() {
    this.password.set("");
    this.repeated.set("");
    this.clearRecovery();
  }

  back() {
    if (this.stage() === "recovery") {
      this.clearRecovery();
      this.stage.set("password");
    } else {
      this.clearCredentials();
      this.stage.set("choice");
    }
  }

  async generateRecovery() {
    const code = await call<string>("security_new_code", {
      change: "enable",
      current: null,
    });
    if (this.destroy.destroyed) return;
    this.clearRecovery();
    this.repeated.set("");
    this.recovery.set(code);
    this.stage.set("recovery");
  }

  async copyRecovery() {
    const code = this.recovery();
    if (!code) return;
    let message: string;
    try {
      await navigator.clipboard.writeText(code);
      message = "Clave copiada. Pégala en un lugar seguro.";
    } catch {
      message = "Selecciona la clave para copiarla o anótala en papel.";
    }
    if (!this.destroy.destroyed && this.recovery() === code)
      this.copyStatus.set(message);
  }
}

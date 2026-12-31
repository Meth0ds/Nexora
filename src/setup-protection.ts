import { computed, DestroyRef, inject, signal } from "@angular/core";
import { call } from "./api";
import { sameRecoveryKey } from "./recovery-key.component";

export class SetupProtection {
  private readonly destroy = inject(DestroyRef);
  readonly choice = signal<"encrypted" | "plain" | null>(null);
  readonly stage = signal<"choice" | "password" | "recovery">("choice");
  readonly password = signal("");
  readonly repeated = signal("");
  readonly recovery = signal("");
  readonly confirmation = signal("");
  readonly needsInput = computed(() => {
    if (this.stage() === "choice") return this.choice() === null;
    return this.stage() === "recovery" && !this.confirmation().trim();
  });

  readonly confirmed = computed(() =>
    sameRecoveryKey(this.recovery(), this.confirmation()),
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
}

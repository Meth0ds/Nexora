import { DestroyRef, inject, signal } from "@angular/core";
import { api, currentBookSession } from "./api";
import { BookSecurity } from "./book-security.service";
import { BookService } from "./book.service";
import { writeCommitted } from "./ipc-error";
import type { SetupDraft } from "./setup-draft";
import type { SetupProtection } from "./setup-protection";

export class SetupOpening {
  private readonly destroy = inject(DestroyRef);
  private readonly security = inject(BookSecurity);
  private readonly store = inject(BookService);
  private readonly created = signal(false);
  readonly initialized = this.created.asReadonly();

  constructor(private readonly protection: SetupProtection) {}

  async open(draft: SetupDraft) {
    const encrypted = this.protection.choice() === "encrypted";
    // Once creation commits, retries must only read the existing book.
    const retry = this.created();
    if (!retry) {
      try {
        const action = draft.prepare();
        if (encrypted) await this.initializeEncrypted(action);
        else await api.mutate(action);
      } catch (error) {
        if (writeCommitted(error)) this.markCreated();
        throw error;
      }
      this.markCreated();
    }
    if (this.destroy.destroyed) return;
    // BookSecurity.run already synchronizes a new encrypted session.
    if (encrypted && (retry || this.security.state()?.phase !== "unlocked")) {
      await this.security.sync();
      if (this.destroy.destroyed) return;
    }
    const opened = encrypted
      ? this.security.state()?.phase === "unlocked" &&
        (await this.store.refresh()) === "applied"
      : await this.store.load();
    if (!opened && !this.destroy.destroyed)
      throw Error(
        "El libro ya está configurado. Reintenta actualizar la vista.",
      );
  }

  private markCreated() {
    this.created.set(true);
    this.protection.clearCredentials();
  }

  private async initializeEncrypted(action: ReturnType<SetupDraft["prepare"]>) {
    const session = currentBookSession();
    if (!session)
      throw Error("No se pudo comprobar la sesión. Vuelve a intentarlo.");
    const initialize = this.security.run("security_initialize_book", {
      session,
      request: {
        settings: action.settings,
        boxes: action.boxes,
        confirmZero: action.confirm_zero,
        password: this.protection.password(),
        recovery: this.protection.recovery(),
        confirmation: this.protection.confirmation(),
      },
    });
    this.protection.confirmation.set("");
    await initialize;
  }
}

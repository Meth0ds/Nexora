import { DestroyRef, inject, linkedSignal, signal } from "@angular/core";
import { currentBookSession } from "./api";
import { BookService, errorText } from "./book.service";
import { UpdaterService } from "./updater.service";

/** A committed write and its subsequent read have different retry rules. */
export class SettingsOperations {
  private readonly store = inject(BookService);
  private readonly updater = inject(UpdaterService);
  private readonly destroyRef = inject(DestroyRef);
  readonly error = signal("");
  readonly message = signal("");
  /** Keeps the place of the last message while working, so nothing jumps. */
  readonly heldMessage = linkedSignal<
    { message: string; busy: boolean },
    string
  >({
    source: () => ({ message: this.message(), busy: this.busy() }),
    computation: ({ message, busy }, previous) =>
      message || (busy ? (previous?.value ?? "") : ""),
  });
  readonly busy = signal(false);

  async run(
    fn: () => Promise<void>,
    success: string,
    refresh: "write" | "backup" | "none" = "write",
  ) {
    if (
      this.destroyRef.destroyed ||
      this.busy() ||
      this.updater.locked() ||
      (refresh === "write" && this.store.refreshRequired())
    )
      return false;
    this.busy.set(true);
    this.error.set("");
    this.message.set("");
    const session = currentBookSession();
    const isCurrent = () =>
      !this.destroyRef.destroyed && session === currentBookSession();
    try {
      await fn();
      if (!isCurrent()) return false;
      if (refresh !== "none") {
        const result = await this.store.refresh();
        if (!isCurrent()) return false;
        if (result !== "applied") {
          this.message.set(success);
          this.error.set(
            refresh === "write"
              ? this.store.requireRefresh().message
              : "La copia se ha creado. Actualiza el libro para consultar su estado.",
          );
          return false;
        }
      }
      this.message.set(success);
      return true;
    } catch (e) {
      if (isCurrent()) this.error.set(errorText(e));
      return false;
    } finally {
      this.busy.set(false);
    }
  }
}

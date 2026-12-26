import { computed, effect, signal, type Signal } from "@angular/core";
import { call, currentBookSession, desktop } from "./api";
import type { BookService } from "./book.service";
import type { Recurrence } from "./recurrence-model";

export function pendingRecurrences(
  store: BookService,
  localDay: Signal<string>,
  protectedScreen: Signal<boolean>,
) {
  const dates = signal<string[]>([]);
  effect((cleanup) => {
    if (!desktop || protectedScreen() || !store.book()?.settings) {
      dates.set([]);
      return;
    }
    const session = currentBookSession();
    let active = true;
    cleanup(() => {
      active = false;
    });
    void call<Recurrence[]>("recurrences")
      .then((rules) => {
        if (active && session === currentBookSession()) {
          dates.set(
            rules.flatMap(({ schedule, due }) =>
              !schedule.paused && due ? [due] : [],
            ),
          );
        }
      })
      .catch(() => {
        // Keep the last confirmed due dates when a refresh fails.
      });
  });
  return computed(() => {
    const now = localDay();
    return dates().filter((due) => due <= now).length;
  });
}

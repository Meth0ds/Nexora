import { signal } from "@angular/core";
import { FormControl } from "@angular/forms";
import type { CashBox } from "./types";

export class SettingsBoxes {
  readonly boxes = signal<CashBox[]>([]);
  readonly newBox = new FormControl("", { nonNullable: true });
  private readonly saved = new Map<string, CashBox>();
  private activeCount = 0;

  constructor(
    initial: readonly CashBox[],
    private readonly blocked: () => boolean,
  ) {
    this.boxes.set(initial.map((box) => ({ ...box })));
    for (const box of initial) this.remember(box);
  }

  private remember(box: CashBox) {
    if (this.saved.get(box.id)?.active) this.activeCount--;
    if (box.active) this.activeCount++;
    this.saved.set(box.id, box);
  }

  savedBox(id: string) {
    return this.saved.get(id);
  }

  matchesSaved(box: CashBox) {
    const saved = this.savedBox(box.id);
    return saved?.name === box.name && saved.active === box.active;
  }

  hasChanges() {
    return (
      !!this.newBox.value.trim() ||
      this.boxes().some(
        (box) => !this.matchesSaved({ ...box, name: box.name.trim() }),
      )
    );
  }

  lastActive(box: CashBox) {
    return this.activeCount === 1 && !!this.savedBox(box.id)?.active;
  }

  canSaveBox(box: CashBox) {
    return (
      !this.blocked() &&
      !!box.name.trim() &&
      (box.active || !this.lastActive(box)) &&
      !this.matchesSaved(box)
    );
  }

  updateBox(id: string, patch: Partial<CashBox>) {
    this.boxes.update((boxes) =>
      boxes.map((box) => (box.id === id ? { ...box, ...patch } : box)),
    );
  }

  accept(input: CashBox, id: string) {
    const saved = { ...input, id };
    this.remember(saved);
    if (input.id) this.updateBox(id, saved);
    else {
      this.boxes.update((boxes) => [...boxes, saved]);
      this.newBox.setValue("");
    }
  }
}

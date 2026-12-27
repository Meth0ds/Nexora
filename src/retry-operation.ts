/**
 * Identifies a write so that retrying it never saves it twice. Call saved()
 * once it succeeds: the same values sent again are then a new operation.
 */
export class RetryOperation {
  private pending?: { key: string; id: string };

  id(action: object): string {
    const key = JSON.stringify(action);
    if (this.pending?.key !== key)
      this.pending = { key, id: crypto.randomUUID() };
    return this.pending.id;
  }

  saved() {
    this.pending = undefined;
  }
}

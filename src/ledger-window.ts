/** Prefix heights allow variable-height rows without mounting the whole ledger. */
export class LedgerWindow {
  private heights: Float64Array;
  private offsets: Float64Array;
  constructor(
    readonly count: number,
    estimate: number,
  ) {
    this.heights = new Float64Array(count).fill(estimate);
    this.offsets = new Float64Array(count + 1);
    this.rebuild(0);
  }
  private rebuild(from: number) {
    for (let i = from; i < this.count; i++)
      this.offsets[i + 1] = this.offsets[i] + this.heights[i];
  }
  measure(rows: { index: number; height: number }[]) {
    let first = this.count;
    for (const { index, height } of rows) {
      if (
        index < 0 ||
        index >= this.count ||
        height <= 0 ||
        Math.abs(this.heights[index] - height) < 0.5
      )
        continue;
      this.heights[index] = height;
      first = Math.min(first, index);
    }
    if (first < this.count) this.rebuild(first);
    return first < this.count;
  }
  offset(index: number) {
    return this.offsets[Math.max(0, Math.min(this.count, index))];
  }
  private indexAt(height: number) {
    let low = 0,
      high = this.count;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.offsets[mid + 1] <= height) low = mid + 1;
      else high = mid;
    }
    return low;
  }
  range(top: number, bottom: number): { start: number; end: number } {
    if (bottom < 0 || top > this.offset(this.count))
      return { start: 0, end: 0 };
    const start = Math.max(0, this.indexAt(Math.max(0, top)) - 8);
    return {
      start,
      end: Math.min(
        this.count,
        start + 120,
        this.indexAt(Math.max(0, bottom)) + 9,
      ),
    };
  }
}

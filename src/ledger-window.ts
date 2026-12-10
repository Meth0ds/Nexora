/** Index measured row heights without rebuilding the offsets of later rows. */
export class LedgerWindow {
  private readonly heights: Float64Array;
  // Each node of this Fenwick tree sums the rows in its last (index & -index) positions.
  private readonly heightSums: Float64Array;
  private readonly firstSearchStep: number;
  constructor(
    readonly count: number,
    estimate: number,
  ) {
    this.heights = new Float64Array(count).fill(estimate);
    this.heightSums = new Float64Array(count + 1);
    for (let index = 1; index <= count; index++)
      this.heightSums[index] = estimate * (index & -index);
    this.firstSearchStep = count ? 2 ** Math.floor(Math.log2(count)) : 0;
  }
  measure(rows: { index: number; height: number }[]) {
    let changed = false;
    for (const { index, height } of rows) {
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= this.count ||
        !Number.isFinite(height) ||
        height <= 0 ||
        Math.abs(this.heights[index] - height) < 0.5
      )
        continue;
      const difference = height - this.heights[index];
      this.heights[index] = height;
      for (let node = index + 1; node <= this.count; node += node & -node)
        this.heightSums[node] += difference;
      changed = true;
    }
    return changed;
  }
  offset(index: number) {
    let height = 0;
    for (let node = Math.min(this.count, index); node > 0; node -= node & -node)
      height += this.heightSums[node];
    return height;
  }
  private indexAt(height: number) {
    let index = 0;
    for (let step = this.firstSearchStep; step > 0; step >>>= 1) {
      const next = index + step;
      if (next <= this.count && this.heightSums[next] <= height) {
        height -= this.heightSums[next];
        index = next;
      }
    }
    return index;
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

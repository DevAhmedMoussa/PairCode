/**
 * Latency histogram with 0.1 ms buckets up to 60 s. Fixed-size, so workers can send theirs
 * to the main thread as one buffer and merging is just adding arrays.
 */
const RESOLUTION_MS = 0.1;
const MAX_MS = 60_000;
const BUCKETS = Math.ceil(MAX_MS / RESOLUTION_MS) + 1;

export class Histogram {
  readonly counts: Uint32Array;

  constructor(counts?: Uint32Array) {
    this.counts = counts ?? new Uint32Array(BUCKETS);
  }

  record(ms: number): void {
    const index = Math.min(BUCKETS - 1, Math.max(0, Math.round(ms / RESOLUTION_MS)));
    this.counts[index] = (this.counts[index] ?? 0) + 1;
  }

  merge(other: Histogram): void {
    for (let i = 0; i < BUCKETS; i++)
      this.counts[i] = (this.counts[i] ?? 0) + (other.counts[i] ?? 0);
  }

  get total(): number {
    let n = 0;
    for (const c of this.counts) n += c;
    return n;
  }

  /** The value below which `q` (0..1) of the samples fall, in ms. */
  quantile(q: number): number {
    const total = this.total;
    if (total === 0) return Number.NaN;
    const target = Math.ceil(q * total);
    let seen = 0;
    for (let i = 0; i < BUCKETS; i++) {
      seen += this.counts[i] ?? 0;
      if (seen >= target) return i * RESOLUTION_MS;
    }
    return MAX_MS;
  }

  /** Share of samples above `ms`. */
  fractionAbove(ms: number): number {
    const total = this.total;
    if (total === 0) return 0;
    const limit = Math.round(ms / RESOLUTION_MS);
    let above = 0;
    for (let i = limit + 1; i < BUCKETS; i++) above += this.counts[i] ?? 0;
    return above / total;
  }
}

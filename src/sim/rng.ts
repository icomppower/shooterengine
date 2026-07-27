/**
 * Deterministic RNG. Every stochastic decision in the sim draws from one of
 * these — spread cones, spawn choice, speed jitter, card draws.
 *
 * The capture harness depends on this completely: same seed must mean same
 * frame, or pixel diff is noise and the whole gate ladder is worthless.
 * Never call Math.random() inside src/sim.
 */
export class Rng {
  private s: number;

  constructor(seed = 1) {
    // Avoid the zero state, which is a fixed point for xorshift.
    this.s = (seed >>> 0) || 0x9e3779b9;
  }

  /** mulberry32 — small, fast, and good enough for gameplay. */
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(lo: number, hi: number): number {
    return lo + (hi - lo) * this.next();
  }

  int(n: number): number {
    return Math.floor(this.next() * n) % Math.max(1, n);
  }

  pick<T>(arr: readonly T[]): T {
    return arr[this.int(arr.length)];
  }

  /** Symmetric jitter around 1, e.g. jitter(0.15) -> [0.85, 1.15]. */
  jitter(amount: number): number {
    return 1 + (this.next() * 2 - 1) * amount;
  }

  /** Weighted pick. Entries with no weight count as 1. */
  weighted<T>(arr: readonly T[], weightOf: (t: T) => number): T {
    let total = 0;
    for (const a of arr) total += Math.max(0, weightOf(a));
    if (total <= 0) return this.pick(arr);
    let r = this.next() * total;
    for (const a of arr) {
      r -= Math.max(0, weightOf(a));
      if (r <= 0) return a;
    }
    return arr[arr.length - 1];
  }

  /** Snapshot/restore, so the harness can fork a run without disturbing it. */
  getState(): number { return this.s; }
  setState(s: number): void { this.s = s >>> 0; }
}

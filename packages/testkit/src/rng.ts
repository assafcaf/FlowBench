/** One seeded random source (mulberry32): every generated case replays from its seed. */
export interface Rng {
  /** A number in [0, 1). */
  (): number;
  seed: number;
  /** An integer in [lo, hi]. */
  int(lo: number, hi: number): number;
  pick<T>(xs: readonly T[]): T;
  chance(p: number): boolean;
  shuffle<T>(xs: readonly T[]): T[];
}

export function rng(seed: number): Rng {
  let a = seed >>> 0;
  const next = (() => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }) as Rng;
  next.seed = seed;
  next.int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  next.pick = (xs) => {
    const x = xs[Math.floor(next() * xs.length)];
    if (x === undefined) throw new Error('pick from nothing: the list is empty');
    return x;
  };
  next.chance = (p) => next() < p;
  next.shuffle = (xs) => {
    const out = [...xs];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      const a = out[i];
      const b = out[j];
      if (a === undefined || b === undefined) throw new Error(`shuffle: index ${i} or ${j} is outside the list`);
      out[i] = b;
      out[j] = a;
    }
    return out;
  };
  return next;
}

/** Seeds for a test run: FB_SEEDS=1000 for more, FB_SEED=42 to replay one. */
export function seeds(dflt: number, env: Record<string, string | undefined> = process.env): number[] {
  const one = env['FB_SEED'];
  if (one) return [whole(one, 'FB_SEED')];
  const n = whole(env['FB_SEEDS'] ?? String(dflt), 'FB_SEEDS');
  const base = whole(env['FB_SEED_BASE'] ?? '1', 'FB_SEED_BASE');
  return Array.from({ length: n }, (_, i) => base + i);
}

/** A whole number from the environment, or a failure that names the variable (R4: configuration is checked). */
function whole(v: string, name: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number, is "${v}"`);
  return n;
}

/**
 * Deterministic random numbers. Every procedural object in the universe is
 * derived from a seed through these functions, so the same seed always
 * produces the same galaxy for every player (single-player or multiplayer).
 */

/** 32-bit string hash (FNV-1a variant with avalanche finalizer). */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return mix32(h);
}

/** Murmur3 finalizer: spreads bits so nearby inputs give unrelated outputs. */
export function mix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Hash any combination of integers and strings into one 32-bit seed. */
export function hash(...parts: (number | string)[]): number {
  let h = 0x9e3779b9;
  for (const p of parts) {
    const v = typeof p === 'number' ? mix32(Math.floor(p) | 0) : hashString(p);
    h = mix32(h ^ v ^ (h << 6) ^ (h >>> 2));
  }
  return h >>> 0;
}

/** sfc32-based generator: fast, good statistical quality, 128-bit state. */
export class RNG {
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(seed: number) {
    this.a = 0x9e3779b9;
    this.b = 0x243f6a88;
    this.c = 0xb7e15162;
    this.d = seed >>> 0;
    for (let i = 0; i < 12; i++) this.next();
  }

  /** Uniform float in [0, 1). */
  next(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return (t >>> 0) / 4294967296;
  }

  float(min = 0, max = 1): number {
    return min + (max - min) * this.next();
  }

  /** Integer in [min, max] inclusive. */
  int(min: number, max: number): number {
    return Math.floor(min + (max - min + 1) * this.next());
  }

  chance(p: number): boolean {
    return this.next() < p;
  }

  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length)];
  }

  /** Standard normal via Box–Muller. */
  gauss(mean = 0, sigma = 1): number {
    let u = 0;
    while (u === 0) u = this.next();
    const v = this.next();
    return mean + sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** Log-uniform between min and max (both > 0). */
  logUniform(min: number, max: number): number {
    return Math.exp(this.float(Math.log(min), Math.log(max)));
  }

  weighted<T>(items: readonly [T, number][]): T {
    let total = 0;
    for (const [, w] of items) total += w;
    let r = this.next() * total;
    for (const [item, w] of items) {
      r -= w;
      if (r <= 0) return item;
    }
    return items[items.length - 1][0];
  }

  /** Unit vector uniformly distributed on the sphere. */
  onSphere(): [number, number, number] {
    const z = this.float(-1, 1);
    const t = this.float(0, Math.PI * 2);
    const r = Math.sqrt(1 - z * z);
    return [r * Math.cos(t), r * Math.sin(t), z];
  }

  /** Independent child generator derived from this one and a tag. */
  fork(tag: string | number): RNG {
    return new RNG(hash(Math.floor(this.next() * 4294967296), tag));
  }
}

/** Short, pronounceable unique id (not cryptographic). */
export function uid(prefix = ''): string {
  const r = Math.floor(Math.random() * 0xffffffff).toString(36);
  const t = Date.now().toString(36).slice(-5);
  return `${prefix}${t}${r}`;
}

/**
 * Seeded gradient noise for terrain and scattering: 2D Perlin noise with a
 * permutation table per seed, fractal sums and a ridged variant. Everything
 * the explorer generates (heights, biomes, plant and rock placement) comes
 * from these functions, so the same seed always yields the same world.
 */

export class Noise2 {
  private p = new Uint8Array(512);
  private gx = new Float32Array(256);
  private gy = new Float32Array(256);

  constructor(seed: number) {
    let s = (seed >>> 0) || 1;
    const rnd = () => { s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; s ^= s >>> 12; return (s >>> 0) / 4294967296; };
    const perm = new Uint8Array(256);
    for (let i = 0; i < 256; i++) perm[i] = i;
    for (let i = 255; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
    for (let i = 0; i < 512; i++) this.p[i] = perm[i & 255];
    for (let i = 0; i < 256; i++) { const a = rnd() * Math.PI * 2; this.gx[i] = Math.cos(a); this.gy[i] = Math.sin(a); }
  }

  /** Perlin noise in about [-0.7, 0.7]. */
  n(x: number, y: number): number {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const X = xi & 255, Y = yi & 255;
    const p = this.p;
    const a = p[p[X] + Y], b = p[p[X + 1] + Y], c = p[p[X] + Y + 1], d = p[p[X + 1] + Y + 1];
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const ga = this.gx[a] * xf + this.gy[a] * yf;
    const gb = this.gx[b] * (xf - 1) + this.gy[b] * yf;
    const gc = this.gx[c] * xf + this.gy[c] * (yf - 1);
    const gd = this.gx[d] * (xf - 1) + this.gy[d] * (yf - 1);
    const x1 = ga + (gb - ga) * u;
    const x2 = gc + (gd - gc) * u;
    return x1 + (x2 - x1) * v;
  }

  /** Fractal sum, roughly in [-1, 1]. */
  fbm(x: number, y: number, oct: number, lac = 2.03, gain = 0.5): number {
    let a = 1, f = 1, t = 0, norm = 0;
    for (let i = 0; i < oct; i++) {
      t += a * this.n(x * f + i * 17.13, y * f - i * 9.71);
      norm += a;
      f *= lac;
      a *= gain;
    }
    return (t / norm) * 1.45;
  }

  /** Ridged multifractal in [0, 1]: sharp crests where the noise crosses zero. */
  ridged(x: number, y: number, oct: number): number {
    let a = 0.5, f = 1, t = 0, w = 1;
    for (let i = 0; i < oct; i++) {
      let s = 1 - Math.abs(this.n(x * f + i * 31.7, y * f + i * 5.3) * 1.4);
      s *= s;
      s *= w;
      w = Math.min(1, Math.max(0, s * 2));
      t += s * a;
      f *= 2.1;
      a *= 0.5;
    }
    return Math.min(1, t);
  }
}

/** Integer hash of a grid cell to [0, 1). */
export function cellHash(x: number, y: number, s: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(s | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** A small deterministic stream for scattering things inside one cell. */
export class CellRng {
  private s: number;
  constructor(x: number, y: number, salt: number) { this.s = Math.floor(cellHash(x, y, salt) * 4294967296) || 7; }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a: number, b: number): number { return a + (b - a) * this.next(); }
  int(a: number, b: number): number { return Math.floor(this.range(a, b + 1)); }
}

export function smooth(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

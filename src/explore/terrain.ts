/**
 * The ground of one world, as functions of position: height, colour, and
 * what grows or lies on it. A surface region is an endless plane mapped onto
 * the globe (x east, z south, in metres), so you can walk or fly in any
 * direction and the land keeps changing: continents and seas, ridged
 * mountain ranges, terraced mesas, dunes, craters on airless worlds.
 *
 * Plants, mineral deposits, points of interest and animal herds are placed
 * by hashing grid cells, so they are always in the same place and nothing has
 * to be stored except what you have mined away.
 */
import { CellRng, Noise2, cellHash, smooth } from './noise';
import type { DepositInfo, FaunaSpecies, FloraSpecies, RGB, WorldProfile } from './world';

export const PROP_CELL = 48;
export const POI_CELL = 900;
export const HERD_CELL = 360;

export type PoiKind = 'beacon' | 'cache' | 'probe' | 'shelter' | 'pillar';

export interface Prop {
  id: string;
  type: 'flora' | 'deposit' | 'grass';
  /** Index into world.flora or world.deposits. */
  index: number;
  x: number;
  y: number;
  z: number;
  scale: number;
  rot: number;
  /** Resource units left to mine. */
  amount: number;
  /** Collision/selection radius (m). */
  radius: number;
  /** Height of the selectable part above y (m). */
  height: number;
}

export interface Poi { id: string; kind: PoiKind; x: number; y: number; z: number; rot: number; seed: number }

export interface Herd { id: string; species: number; x: number; z: number; count: number; seed: number }

export class TerrainField {
  readonly w: WorldProfile;
  readonly seaLevel: number;
  private n1: Noise2; private n2: Noise2; private n3: Noise2; private n4: Noise2; private n5: Noise2; private n6: Noise2;
  private cells = new Map<string, Prop[]>();
  private salt: number;
  harvested = new Set<string>();
  /** Height above which the Wren leaves the atmosphere (m). */
  readonly ceiling: number;

  constructor(w: WorldProfile) {
    this.w = w;
    const s = w.seed;
    this.salt = s % 9973;
    this.n1 = new Noise2(s + 1); this.n2 = new Noise2(s + 2); this.n3 = new Noise2(s + 3);
    this.n4 = new Noise2(s + 4); this.n5 = new Noise2(s + 5); this.n6 = new Noise2(s + 6);
    this.seaLevel = w.sea ? 0 : -Infinity;
    this.ceiling = Math.max(2600, w.terrain.amp * 4.6 + 1400);
  }

  /** Ground height (m) at x, z. */
  height(x: number, z: number): number {
    const t = this.w.terrain, A = t.amp;
    let h = this.n1.fbm(x / 5200, z / 5200, 4) * A * 1.1;
    h += this.n2.fbm(x / 420, z / 420, 4) * A * 0.28 * t.rough;
    const mMask = smooth(-0.15, 0.45, this.n3.fbm(x / 7400 + 50, z / 7400 - 20, 3));
    if (mMask > 0) { const r = this.n3.ridged(x / 1500, z / 1500, 5); h += r * r * A * 2.2 * t.mountains * mMask; }
    h += this.n4.fbm(x / 46, z / 46, 3) * 2.0 * t.rough;
    if (t.mesas) {
      const m = smooth(0.0, 0.35, this.n5.fbm(x / 3000, z / 3000 + 9, 2));
      if (m > 0) {
        const step = A * 0.38;
        const q = h / step, f = q - Math.floor(q);
        const terr = (Math.floor(q) + smooth(0.7, 0.95, f)) * step;
        h = h + (terr - h) * m;
      }
    }
    if (t.dunes) {
      const dm = smooth(0.1, 0.6, -this.n5.fbm(x / 2600 - 40, z / 2600, 2));
      if (dm > 0) {
        const d = Math.sin((x * 0.8 + z * 0.6) / 34 + this.n6.n(x / 260, z / 260) * 5);
        h += Math.pow(0.5 + 0.5 * d, 3) * 6 * dm;
      }
    }
    if (t.craters) h += this.craters(x, z, 640, 0.42) * t.craters + this.craters(x, z, 150, 0.35) * t.craters;
    if (t.sea) h -= A * (t.sea * 1.1 - 0.25);
    return h;
  }

  private craters(x: number, z: number, size: number, p: number): number {
    const cx = Math.floor(x / size), cz = Math.floor(z / size);
    let out = 0;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const gx = cx + i, gz = cz + j;
      const hsh = cellHash(gx, gz, this.salt + size);
      if (hsh > p) continue;
      const ox = (gx + 0.2 + 0.6 * cellHash(gx, gz, this.salt + 1)) * size;
      const oz = (gz + 0.2 + 0.6 * cellHash(gx, gz, this.salt + 2)) * size;
      const r = size * (0.12 + 0.3 * cellHash(gx, gz, this.salt + 3));
      const d = Math.hypot(x - ox, z - oz) / r;
      if (d > 1.5) continue;
      if (d < 1) out += r * 0.24 * (d * d - 1);
      out += r * 0.07 * Math.exp(-(((d - 1) / 0.16) ** 2));
    }
    return out;
  }

  /** 0 dry .. 1 wet: drives plant cover and colours. */
  moisture(x: number, z: number): number {
    return Math.min(1, Math.max(0, this.n6.fbm(x / 2600, z / 2600, 3) * 0.6 + 0.5 + (this.w.sea ? 0.15 : 0)));
  }

  /** Ground colour at a point with height h and slope (0 flat .. 1 vertical). */
  color(x: number, z: number, h: number, slope: number): RGB {
    const w = this.w, t = w.terrain, g = w.ground;
    const f = smooth(-t.amp * 0.4, t.amp * 1.8, h);
    let c = mixc(g.low, g.high, f);
    const m = this.moisture(x, z);
    if (w.life !== 'none') {
      const cover = (w.life === 'rich' ? 0.9 : w.life === 'moderate' ? 0.6 : 0.25) * smooth(0.25, 0.65, m) * (1 - smooth(0.2, 0.45, slope)) * (1 - smooth(t.amp * 0.9, t.amp * 2.2, h));
      c = mixc(c, mixc(g.grass, [g.grass[0] * 1.3, g.grass[1] * 1.25, g.grass[2] * 1.1], this.n4.n(x / 9, z / 9) + 0.5), cover);
    } else c = mixc(c, g.sand, smooth(0.55, 0.2, m) * 0.35);
    if (this.seaLevel > -1e9 && h < this.seaLevel + 4) c = mixc(c, g.sand, smooth(this.seaLevel + 4, this.seaLevel + 0.5, h) * 0.8);
    c = mixc(c, g.rock, smooth(0.28, 0.6, slope));
    if (h > t.snowLine) c = mixc(c, g.snow, smooth(t.snowLine, t.snowLine + 60, h) * (1 - smooth(0.35, 0.7, slope)));
    const k = 0.9 + 0.2 * (this.n5.n(x / 3.1, z / 3.1) + 0.5);
    return [c[0] * k, c[1] * k, c[2] * k];
  }

  /** Approximate slope (0 flat, 1 vertical) from finite differences. */
  slope(x: number, z: number, e = 2): number {
    const hx = this.height(x + e, z) - this.height(x - e, z);
    const hz = this.height(x, z + e) - this.height(x, z - e);
    const ny = 1 / Math.hypot(hx / (2 * e), hz / (2 * e), 1);
    return 1 - ny;
  }

  // ---------------------------------------------------------------- props
  /** Props in one cell, generated on first use and cached. */
  cell(cx: number, cz: number): Prop[] {
    const key = `${cx},${cz}`;
    let list = this.cells.get(key);
    if (list) return list;
    list = this.genCell(cx, cz);
    if (this.cells.size > 6000) { const first = this.cells.keys().next().value; if (first !== undefined) this.cells.delete(first); }
    this.cells.set(key, list);
    return list;
  }

  /** Props within r metres of x, z (excluding mined ones). */
  near(x: number, z: number, r: number, out: Prop[] = []): Prop[] {
    const c0x = Math.floor((x - r) / PROP_CELL), c1x = Math.floor((x + r) / PROP_CELL);
    const c0z = Math.floor((z - r) / PROP_CELL), c1z = Math.floor((z + r) / PROP_CELL);
    const r2 = r * r;
    for (let i = c0x; i <= c1x; i++) for (let j = c0z; j <= c1z; j++) {
      for (const p of this.cell(i, j)) {
        if (this.harvested.has(p.id)) continue;
        const dx = p.x - x, dz = p.z - z;
        if (dx * dx + dz * dz <= r2) out.push(p);
      }
    }
    return out;
  }

  private genCell(cx: number, cz: number): Prop[] {
    const w = this.w;
    const rng = new CellRng(cx, cz, this.salt);
    const out: Prop[] = [];
    const x0 = cx * PROP_CELL, z0 = cz * PROP_CELL;
    const mid = this.moisture(x0 + PROP_CELL / 2, z0 + PROP_CELL / 2);
    const lifeK = { none: 0, sparse: 0.35, moderate: 0.9, rich: 1.6 }[w.life];
    const tryPlace = (): [number, number, number, number] | null => {
      const x = x0 + rng.next() * PROP_CELL, z = z0 + rng.next() * PROP_CELL;
      const y = this.height(x, z);
      if (y < this.seaLevel + 0.4) return null;
      const s = this.slope(x, z, 1.5);
      return [x, y, z, s];
    };
    let i = 0;
    // Plants
    w.flora.forEach((sp: FloraSpecies, si: number) => {
      const band = 1 - Math.abs(sp.band - mid);
      const lam = lifeK * sp.weight * (0.35 + band) * (sp.solid ? 1.4 : 2.2) * smooth(0.1, 0.5, mid + 0.15);
      let n = Math.floor(lam + rng.next());
      while (n-- > 0) {
        const p = tryPlace();
        if (!p || p[3] > (sp.solid ? 0.3 : 0.45)) continue;
        if (w.terrain.snowLine < p[1] && sp.kind !== 'crystal') continue;
        const sc = 0.65 + rng.next() * 0.7;
        const h = sp.height * sc;
        out.push({ id: `${cx},${cz},${i++}`, type: 'flora', index: si, x: p[0], y: p[1], z: p[2], scale: sc, rot: rng.next() * 6.283, amount: Math.round((sp.solid ? 30 : 10) * sc), radius: sp.solid ? Math.max(0.5, h * 0.06) : h * 0.4 + 0.3, height: h });
      }
    });
    // Mineral deposits
    const totalW = w.deposits.reduce((a, d) => a + d.weight, 0);
    let nd = Math.floor(0.9 + rng.next() * 1.2);
    while (nd-- > 0) {
      const p = tryPlace();
      if (!p) continue;
      let r = rng.next() * totalW, di = 0;
      for (; di < w.deposits.length - 1; di++) { r -= w.deposits[di].weight; if (r <= 0) break; }
      const d: DepositInfo = w.deposits[di];
      const big = rng.next() < 0.12;
      const sc = (big ? 2.2 : 0.7) + rng.next() * 0.8;
      const base = d.kind === 'boulder' ? 1.3 : d.kind === 'regolith' ? 1.6 : d.kind === 'salt' ? 1.2 : 0.9;
      out.push({ id: `${cx},${cz},${i++}`, type: 'deposit', index: di, x: p[0], y: p[1], z: p[2], scale: sc * base, rot: rng.next() * 6.283, amount: Math.round((big ? 90 : 22) * sc), radius: sc * base * 0.9, height: sc * base * 1.2 });
    }
    // Ground cover: decorative clumps on living worlds.
    if (w.life === 'rich' || w.life === 'moderate') {
      let ng = Math.floor((w.life === 'rich' ? 26 : 10) * smooth(0.2, 0.6, mid));
      while (ng-- > 0) {
        const x = x0 + rng.next() * PROP_CELL, z = z0 + rng.next() * PROP_CELL;
        const y = this.height(x, z);
        if (y < this.seaLevel + 0.3 || y > w.terrain.snowLine) continue;
        out.push({ id: `${cx},${cz},${i++}`, type: 'grass', index: 0, x, y, z, scale: 0.6 + rng.next() * 0.8, rot: rng.next() * 6.283, amount: 2, radius: 0.4, height: 0.5 });
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- points of interest
  poi(cx: number, cz: number): Poi | null {
    const h = cellHash(cx, cz, this.salt + 77);
    if (h > 0.34) return null;
    const rng = new CellRng(cx, cz, this.salt + 78);
    const kinds: [Poi['kind'], number][] = [['cache', 3], ['beacon', 2], ['probe', 2.2], ['shelter', 1.6], ['pillar', 0.6]];
    const tot = kinds.reduce((a, k) => a + k[1], 0);
    let r = rng.next() * tot, kind: PoiKind = 'cache';
    for (const [k, wgt] of kinds) { r -= wgt; if (r <= 0) { kind = k; break; } }
    for (let tries = 0; tries < 6; tries++) {
      const x = (cx + 0.15 + rng.next() * 0.7) * POI_CELL, z = (cz + 0.15 + rng.next() * 0.7) * POI_CELL;
      const y = this.height(x, z);
      if (y < this.seaLevel + 1 || this.slope(x, z, 3) > 0.3) continue;
      return { id: `${this.w.id}@${cx},${cz}`, kind, x, y, z, rot: rng.next() * 6.283, seed: Math.floor(rng.next() * 1e9) };
    }
    return null;
  }

  poisNear(x: number, z: number, r: number): Poi[] {
    const out: Poi[] = [];
    const c0x = Math.floor((x - r) / POI_CELL), c1x = Math.floor((x + r) / POI_CELL);
    const c0z = Math.floor((z - r) / POI_CELL), c1z = Math.floor((z + r) / POI_CELL);
    for (let i = c0x; i <= c1x; i++) for (let j = c0z; j <= c1z; j++) {
      const p = this.poi(i, j);
      if (p && Math.hypot(p.x - x, p.z - z) <= r) out.push(p);
    }
    return out;
  }

  // ---------------------------------------------------------------- animals
  herd(cx: number, cz: number): Herd | null {
    const w = this.w;
    if (!w.fauna.length) return null;
    const p = { none: 0, sparse: 0.12, moderate: 0.35, rich: 0.6 }[w.life];
    if (cellHash(cx, cz, this.salt + 91) > p) return null;
    const rng = new CellRng(cx, cz, this.salt + 92);
    const si = Math.floor(rng.next() * w.fauna.length);
    const sp: FaunaSpecies = w.fauna[si];
    const x = (cx + 0.2 + rng.next() * 0.6) * HERD_CELL, z = (cz + 0.2 + rng.next() * 0.6) * HERD_CELL;
    if (sp.kind !== 'glider' && sp.kind !== 'drifter' && this.height(x, z) < this.seaLevel) return null;
    return { id: `${cx},${cz}`, species: si, x, z, count: rng.int(sp.herd[0], sp.herd[1]), seed: Math.floor(rng.next() * 1e9) };
  }

  /** Search outward for dry, gentle land (for the starting site). */
  findLand(x: number, z: number, maxR = 20000): [number, number] {
    for (let i = 0; i < 1500; i++) {
      const a = i * 2.39996, r = 250 * Math.sqrt(i);
      if (r > maxR) break;
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      const h = this.height(px, pz);
      if (h < this.seaLevel + 4 || this.slope(px, pz, 4) > 0.08) continue;
      if (this.w.life !== 'none' && this.moisture(px, pz) < 0.45) continue;
      if (this.w.life !== 'none' && this.near(px, pz, 60).filter((p) => p.type === 'flora').length < 3) continue;
      return this.findFlat(px, pz, 80);
    }
    return this.findFlat(x, z, 600);
  }

  /** Find dry, gentle ground near x, z (for landing and spawning). */
  findFlat(x: number, z: number, radius = 400): [number, number] {
    let best: [number, number] = [x, z], bs = Infinity;
    for (let i = 0; i < 40; i++) {
      const a = i * 2.39996, r = radius * Math.sqrt(i / 40);
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      const h = this.height(px, pz);
      if (h < this.seaLevel + 1) continue;
      const s = this.slope(px, pz, 4) + r / radius * 0.05;
      if (s < bs) { bs = s; best = [px, pz]; }
      if (s < 0.03) break;
    }
    return best;
  }
}

function mixc(a: RGB, b: RGB, t: number): RGB {
  t = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

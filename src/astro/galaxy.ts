/**
 * The procedural galaxy. Space is divided into cubic cells; each cell's
 * stars are generated from a hash of (seed, cell), so any region can be
 * produced on demand and identically for every player. Stellar number
 * density follows the local thin-disk value with an exponential vertical
 * profile; masses follow the Kroupa IMF and ages are drawn uniformly over the
 * disk's history, so the census of red dwarfs, white dwarfs, giants and
 * remnants emerges from the physics rather than from a lookup table.
 */
import { RNG, hash } from '../core/rng';
import { AU, G, LY, M_SUN, R_SUN, YEAR } from '../core/units';
import { V3, dist, sub, len, norm } from '../core/vec';
import { ANCHORS, ANCHOR_BY_ID, Anchor, CHOIR, NEBULAE, Nebula, StationInfo } from './anchors';
import { Body, allBodies, generateBodies } from './planets';
import { Star, accretionEfficiency, evolveStar, iscoRadius, mainSequence, pulsarDerived, sampleIMF, schwarzschildRadius } from './stellar';

export const CELL_LY = 10;
/** Stars per cubic light-year in the solar neighbourhood (~0.14 pc^-3). */
export const LOCAL_DENSITY = 0.0048;
export const SCALE_HEIGHT_LY = 1000;
/** Height of the Kepler Reach frame origin above the galactic mid-plane (ly). */
export const ORIGIN_HEIGHT = 40;

export interface StarSummary {
  id: string;
  name: string;
  pos: V3;
  mass: number;
  kind: Star['kind'];
  spectral: string;
  temperature: number;
  luminosity: number;
  absMag: number;
  color: [number, number, number];
  multiplicity: number;
  anchor?: string;
  station?: string;
  special?: string;
}

export interface StationPlacement extends StationInfo {
  bodyId: string;
  altitude: number; // m above body surface
}

export interface StarSystem {
  id: string;
  name: string;
  pos: V3;
  stars: Star[];
  bodies: Body[];
  station?: StationPlacement;
  anchor?: Anchor;
  nebula?: Nebula;
  /** Minimum distance (m) from the primary at which the metric drive can engage. */
  jumpThreshold: number;
  special?: string;
  lore?: string;
  /** Peculiar velocity (km/s) relative to the local standard of rest. */
  velocity: V3;
}

const SYL_A = ['Ar', 'Bel', 'Cor', 'Dra', 'El', 'Fen', 'Gal', 'Hes', 'Ir', 'Jun', 'Kal', 'Lys', 'Mor', 'Nai', 'Or', 'Pel', 'Quin', 'Ry', 'Sel', 'Tor', 'Ul', 'Vey', 'Wren', 'Xan', 'Yr', 'Zel'];
const SYL_B = ['a', 'e', 'i', 'o', 'u', 'ae', 'ei', 'ia', 'or', 'an', 'en', 'is'];
const SYL_C = ['ris', 'n', 'th', 'dor', 'lis', 'mar', 'nox', 'ra', 'sk', 'tes', 'vel', 'wyn', 'x', 'ion', 'ara'];

function properName(rng: RNG): string {
  return rng.pick(SYL_A) + rng.pick(SYL_B) + rng.pick(SYL_C);
}

function catalogName(cx: number, cy: number, cz: number, i: number): string {
  const h = hash('cat', cx, cy, cz, i).toString(36).toUpperCase().padStart(6, '0');
  return `KRS ${h.slice(0, 3)}-${h.slice(3, 6)}`;
}

export class Galaxy {
  readonly seed: number;
  private cells = new Map<string, StarSummary[]>();
  private systems = new Map<string, StarSystem>();
  readonly anchors = ANCHORS;
  readonly nebulae = NEBULAE;

  constructor(seed: number) {
    this.seed = seed >>> 0;
  }

  /** Expected stars per cubic ly at height y (ly) in the Kepler Reach frame. */
  density(y: number): number {
    return LOCAL_DENSITY * Math.exp(-Math.abs(y + ORIGIN_HEIGHT) / SCALE_HEIGHT_LY);
  }

  cell(cx: number, cy: number, cz: number): StarSummary[] {
    const key = `${cx},${cy},${cz}`;
    const cached = this.cells.get(key);
    if (cached) return cached;
    const rng = new RNG(hash(this.seed, 'cell', cx, cy, cz));
    const mean = this.density((cy + 0.5) * CELL_LY) * CELL_LY ** 3;
    // Poisson count
    let n = 0;
    {
      const L = Math.exp(-mean);
      let p = 1;
      do {
        n++;
        p *= rng.next();
      } while (p > L && n < 60);
      n -= 1;
    }
    const out: StarSummary[] = [];
    for (let i = 0; i < n; i++) {
      const pos: V3 = [(cx + rng.next()) * CELL_LY, (cy + rng.next()) * CELL_LY, (cz + rng.next()) * CELL_LY];
      // Keep procedural stars away from story anchors.
      if (ANCHORS.some((a) => dist(a.pos, pos) < 2.5)) continue;
      const id = `${cx},${cy},${cz}:${i}`;
      const srng = new RNG(hash(this.seed, 'star', id));
      const m = sampleIMF(srng);
      const age = srng.float(0.05, 10);
      const binary = srng.chance(m < 0.1 ? 0.2 : m < 0.5 ? 0.3 : m < 1.3 ? 0.45 : 0.6);
      const st = evolveStar(id, '', m, age, srng);
      const bright = st.luminosity > 2 || st.kind === 'giant' || st.kind === 'supergiant';
      const name = bright || srng.chance(0.12) ? properName(srng) : catalogName(cx, cy, cz, i);
      out.push({
        id,
        name,
        pos,
        mass: st.mass,
        kind: st.kind,
        spectral: st.spectral,
        temperature: st.temperature,
        luminosity: st.luminosity,
        absMag: st.absMag,
        color: st.color,
        multiplicity: binary ? 2 : 1,
      });
    }
    // Rare rogue planets drift between the stars.
    if (rng.chance(0.06)) {
      const pos: V3 = [(cx + rng.next()) * CELL_LY, (cy + rng.next()) * CELL_LY, (cz + rng.next()) * CELL_LY];
      if (!ANCHORS.some((a) => dist(a.pos, pos) < 2.5))
        out.push({
          id: `${cx},${cy},${cz}:rogue`, name: `${catalogName(cx, cy, cz, 99)} (rogue)`, pos, mass: 0, kind: 'brownDwarf',
          spectral: 'rogue planet', temperature: 60, luminosity: 0, absMag: 99, color: [0.3, 0.2, 0.2], multiplicity: 1, special: 'rogue',
        });
    }
    if (this.cells.size > 30000) this.cells.clear();
    this.cells.set(key, out);
    return out;
  }

  anchorSummary(a: Anchor): StarSummary {
    const sys = this.getSystem(`anchor:${a.id}`);
    const p = sys.stars[0];
    return {
      id: sys.id,
      name: a.special === 'choir' ? a.name : sys.name,
      pos: a.pos,
      mass: p?.mass ?? 0,
      kind: p?.kind ?? 'blackHole',
      spectral: p?.spectral ?? '—',
      temperature: p?.temperature ?? 0,
      luminosity: p?.luminosity ?? 0,
      absMag: p?.absMag ?? 99,
      color: p?.color ?? [0, 0, 0],
      multiplicity: sys.stars.length,
      anchor: a.id,
      station: sys.station?.name,
      special: a.special,
    };
  }

  /** All stars (procedural + anchors) within radius (ly) of pos. */
  starsNear(pos: V3, radius: number): StarSummary[] {
    const out: StarSummary[] = [];
    const r = Math.ceil(radius / CELL_LY);
    const c0 = pos.map((v) => Math.floor(v / CELL_LY));
    const r2 = radius * radius;
    for (let dx = -r; dx <= r; dx++)
      for (let dy = -r; dy <= r; dy++)
        for (let dz = -r; dz <= r; dz++) {
          for (const s of this.cell(c0[0] + dx, c0[1] + dy, c0[2] + dz)) {
            const d = sub(s.pos, pos);
            if (d[0] * d[0] + d[1] * d[1] + d[2] * d[2] <= r2) out.push(s);
          }
        }
    for (const a of ANCHORS) if (dist(a.pos, pos) <= radius) out.push(this.anchorSummary(a));
    return out;
  }

  summaryById(id: string): StarSummary | undefined {
    if (id.startsWith('anchor:')) {
      const a = ANCHOR_BY_ID.get(id.slice(7));
      return a ? this.anchorSummary(a) : undefined;
    }
    const [cellKey] = id.split(':');
    const [cx, cy, cz] = cellKey.split(',').map(Number);
    return this.cell(cx, cy, cz).find((s) => s.id === id);
  }

  /** Full system generation (cached). */
  getSystem(id: string): StarSystem {
    const cached = this.systems.get(id);
    if (cached) return cached;
    const sys = id.startsWith('anchor:') ? this.buildAnchor(ANCHOR_BY_ID.get(id.slice(7))!) : this.buildProcedural(id);
    if (this.systems.size > 400) this.systems.clear();
    this.systems.set(id, sys);
    return sys;
  }

  private buildProcedural(id: string): StarSystem {
    const s = this.summaryById(id);
    if (!s) throw new Error(`Unknown system ${id}`);
    const srng = new RNG(hash(this.seed, 'star', id));
    if (s.special === 'rogue') return this.buildRogue(id, s.name, s.pos, srng);
    const m = sampleIMF(srng);
    const age = srng.float(0.05, 10);
    const binary = srng.chance(m < 0.1 ? 0.2 : m < 0.5 ? 0.3 : m < 1.3 ? 0.45 : 0.6);
    const primary = evolveStar(id + '/A', s.name, m, age, srng);
    const stars = [primary];
    if (binary) stars.push(this.makeCompanion(primary, srng.float(0.08, 1) * m, srng.logUniform(0.05, 800), srng));
    if (stars.length > 1) primary.name = `${s.name} A`;
    return this.finishSystem(id, s.name, s.pos, stars, srng);
  }

  private makeCompanion(primary: Star, mass: number, aAU: number, rng: RNG): Star {
    const c = evolveStar(primary.id.replace('/A', '/B'), primary.name.replace(/ A$/, '') + ' B', Math.max(0.013, mass), primary.age, rng);
    const a = aAU * AU;
    const mu = G * (primary.mass + c.mass) * M_SUN;
    c.companionOrbit = {
      a,
      e: Math.min(0.8, Math.abs(rng.gauss(0, 0.3))),
      period: 2 * Math.PI * Math.sqrt((a * a * a) / mu),
      inclination: rng.gauss(0, 0.2),
      phase: rng.float(0, Math.PI * 2),
    };
    return c;
  }

  private finishSystem(id: string, name: string, pos: V3, stars: Star[], rng: RNG, anchor?: Anchor, minPlanets = 0, needLandable = false): StarSystem {
    if (stars.length > 1 && !stars[0].name.endsWith(' A')) stars[0].name = `${name} A`;
    let bodies: Body[] = [];
    for (let attempt = 0; attempt < 40; attempt++) {
      const brng = new RNG(hash(this.seed, 'bodies', id, attempt));
      bodies = generateBodies({ systemId: id, systemName: name, stars, rng: brng });
      const landable = allBodies(bodies).some((b) => b.landable);
      if (bodies.filter((b) => b.kind === 'planet').length >= minPlanets && (!needLandable || landable)) break;
    }
    const primary = stars[0];
    const nebula = NEBULAE.find((n) => dist(n.pos, pos) < Math.max(n.radius, 0.7) && (n.kind !== 'planetary' || primary.planetaryNebula || anchor?.special === 'pn'));
    const sys: StarSystem = {
      id,
      name,
      pos,
      stars,
      bodies,
      anchor,
      nebula,
      jumpThreshold: 0.25 * AU * Math.cbrt(Math.max(primary.mass, 0.01)),
      special: anchor?.special,
      lore: anchor?.lore,
      velocity: anchor?.velocity ?? [rng.gauss(0, 20), rng.gauss(0, 12), rng.gauss(0, 20)],
    };
    if (anchor?.station) sys.station = this.placeStation(anchor.station, bodies, rng);
    // Pulsar dispersion measure from distance to Halcyon (n_e ≈ 0.03 cm^-3).
    for (const st of stars) if (st.pulsar) st.pulsar.dm = 0.03 * (len(pos) / 3.2616);
    return sys;
  }

  private placeStation(info: StationInfo, bodies: Body[], rng: RNG): StationPlacement {
    const all = allBodies(bodies).filter((b) => b.kind !== 'belt');
    let candidates = all;
    if (info.bodyHint === 'rocky') candidates = all.filter((b) => b.kind === 'planet' && (b.type === 'rocky' || b.type === 'superEarth' || b.type === 'oceanWorld' || b.type === 'iceWorld'));
    if (info.bodyHint === 'giant') candidates = all.filter((b) => b.type === 'gasGiant' || b.type === 'iceGiant');
    if (info.bodyHint === 'moon') candidates = all.filter((b) => b.kind === 'moon');
    if (!candidates.length) candidates = all;
    // Prefer landable bodies for hubs, giants for depots.
    candidates.sort((a, b) => Number(b.landable) - Number(a.landable) || a.orbit.a - b.orbit.a);
    const body = candidates[0];
    return { ...info, bodyId: body?.id ?? '', altitude: body ? Math.max(400e3, body.radius * 0.15) : 0 };
  }

  private buildRogue(id: string, name: string, pos: V3, rng: RNG): StarSystem {
    const sys: StarSystem = {
      id, name, pos, stars: [], bodies: [], jumpThreshold: 0.01 * AU, special: 'rogue', velocity: [rng.gauss(0, 25), rng.gauss(0, 15), rng.gauss(0, 25)],
      lore: 'A planet ejected from its birth system, drifting in the dark.',
    };
    const fake: Star = evolveStar(id + '/none', 'none', 0.0001, 5, rng);
    fake.luminosity = 0;
    const bodies = generateBodies({ systemId: id, systemName: name, stars: [{ ...fake, kind: 'main', mass: 0.6, luminosity: 0.0, radius: 0.5 } as Star], rng });
    const planet = bodies.find((b) => b.type === 'superEarth' || b.type === 'rocky' || b.type === 'iceWorld') ?? bodies[0];
    if (planet) {
      planet.parentId = 'none';
      planet.name = name.replace(' (rogue)', '');
      planet.tEq = 35;
      planet.tSurface = 35 + (planet.atmosphere?.greenhouse ?? 0) * 0.3 + planet.geology.activity * 40;
      planet.orbit = { ...planet.orbit, a: 1, e: 0, mu: 1e-9 };
      planet.landable = planet.type !== 'gasGiant' && (planet.atmosphere?.pressure ?? 0) < 90;
      sys.bodies = [planet];
    }
    return sys;
  }

  private buildAnchor(a: Anchor): StarSystem {
    const id = `anchor:${a.id}`;
    const rng = new RNG(hash(this.seed, 'anchor', a.id));
    if (a.special === 'choir') return this.buildChoir(id, a);
    if (a.special === 'rogue') {
      const s = this.buildRogue(id, a.name, a.pos, rng);
      s.anchor = a;
      s.lore = a.lore;
      s.special = 'rogue';
      return s;
    }
    let age = a.age;
    if (a.special === 'pn') age = 1.12 * mainSequence(a.mass).lifetime + 1.5e-5;
    const primary = evolveStar(id + '/A', a.name, a.mass, age, rng);
    if (a.pulsar && primary.kind === 'neutronStar' && primary.pulsar) {
      const d = pulsarDerived(a.pulsar.period, a.pulsar.pdot);
      primary.pulsar = {
        ...primary.pulsar,
        period: a.pulsar.period,
        pdot: a.pulsar.pdot,
        B: d.B,
        charAge: d.charAge,
        edot: d.edot,
        active: true,
        glitchy: !!a.pulsar.glitchy,
        magnetar: !!a.pulsar.magnetar,
      };
      primary.magneticField = d.B;
      primary.rotationPeriod = a.pulsar.period / 86400;
    }
    const stars = [primary];
    if (a.companion) {
      const c = this.makeCompanion(primary, a.companion.mass, a.companion.aAU, rng);
      stars.push(c);
    }
    if (a.special === 'xrb' && primary.blackHole) {
      // Roche-lobe overflow from the companion feeds a bright disk.
      primary.blackHole.accretionRate = 1e-8;
      const eta = accretionEfficiency(primary.blackHole.rs, primary.blackHole.spin);
      primary.blackHole.accretionLum = (eta * 1e-8 * M_SUN * 299792458 ** 2) / YEAR;
    }
    const minPlanets = a.pulsar || a.special === 'xrb' || a.special === 'pn' ? 0 : a.minPlanets ?? 0;
    return this.finishSystem(id, a.name, a.pos, stars, rng, a, minPlanets, !!a.needLandable);
  }

  private buildChoir(id: string, a: Anchor): StarSystem {
    const mk = (suffix: string, name: string, m: number, spin: number): Star => {
      const rs = schwarzschildRadius(m);
      return {
        id: id + suffix, name, kind: 'blackHole', mass: m, initialMass: m, radius: rs / R_SUN, luminosity: 0, temperature: 0, age: 10,
        metallicity: -0.6, spectral: 'SMBH', color: [0, 0, 0], absMag: 99, rotationPeriod: 0, flareActivity: 0, magneticField: 0,
        blackHole: { spin, rs, accretionRate: 2e-5, accretionLum: 0, diskInner: iscoRadius(rs, spin), diskOuter: rs * 400 },
      };
    };
    const s1 = mk('/A', 'Choir A', CHOIR.m1, 0.7);
    const s2 = mk('/B', 'Choir B', CHOIR.m2, 0.4);
    const aBin = 23 * AU;
    const mu = G * (CHOIR.m1 + CHOIR.m2) * M_SUN;
    s2.companionOrbit = { a: aBin, e: CHOIR.eccentricity, period: 2 * Math.PI * Math.sqrt(aBin ** 3 / mu), inclination: 0.3, phase: 0 };
    for (const s of [s1, s2]) {
      const eta = accretionEfficiency(s.blackHole!.rs, s.blackHole!.spin);
      s.blackHole!.accretionLum = (eta * s.blackHole!.accretionRate * M_SUN * 299792458 ** 2) / YEAR * 0.001; // radiatively inefficient
    }
    return {
      id, name: a.name, pos: a.pos, stars: [s1, s2], bodies: [], anchor: a, nebula: NEBULAE[0],
      jumpThreshold: 0.25 * AU * Math.cbrt(CHOIR.m1 + CHOIR.m2), special: 'choir', lore: a.lore, velocity: [0, 0, 0],
    };
  }

  /** Catalogue query used by the science console and scripts. */
  find(kind: string, center: V3, radius: number): StarSummary[] {
    const list = this.starsNear(center, radius);
    const k = kind.toLowerCase();
    return list
      .filter((s) => {
        if (k === 'any' || k === 'star') return k === 'any' || (s.kind !== 'neutronStar' && s.kind !== 'blackHole' && s.special !== 'rogue');
        if (k === 'pulsar') return s.kind === 'neutronStar';
        if (k === 'blackhole' || k === 'black hole') return s.kind === 'blackHole';
        if (k === 'whitedwarf' || k === 'white dwarf') return s.kind === 'whiteDwarf';
        if (k === 'browndwarf' || k === 'brown dwarf') return s.kind === 'brownDwarf' && s.special !== 'rogue';
        if (k === 'giant') return s.kind === 'giant' || s.kind === 'supergiant';
        if (k === 'station' || k === 'observatory') return !!s.station;
        if (k === 'rogue') return s.special === 'rogue';
        return s.spectral.toLowerCase().startsWith(k);
      })
      .sort((a, b) => dist(a.pos, center) - dist(b.pos, center));
  }

  /** Visual extinction (magnitudes) along the line from a to b through dark clouds. */
  extinction(a: V3, b: V3): number {
    let A = 0;
    const d = sub(b, a);
    const L = len(d);
    if (L === 0) return 0;
    const u = norm(d);
    for (const n of NEBULAE) {
      if (n.kind !== 'dark' && n.kind !== 'reflection') continue;
      // closest approach of the segment to the cloud centre
      const w = sub(n.pos, a);
      const t = Math.max(0, Math.min(L, w[0] * u[0] + w[1] * u[1] + w[2] * u[2]));
      const p: V3 = [a[0] + u[0] * t, a[1] + u[1] * t, a[2] + u[2] * t];
      const r = dist(p, n.pos);
      if (r < n.radius) {
        // chord fraction through a uniform sphere, scaled to the centre extinction
        const chord = 2 * Math.sqrt(n.radius * n.radius - r * r);
        A += n.extinction * (chord / (2 * n.radius));
      }
    }
    return A;
  }
}

/** Light-year distance helper (m). */
export function lyToM(ly: number): number {
  return ly * LY;
}

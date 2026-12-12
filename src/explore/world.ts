/**
 * What a world is like to stand on. A WorldProfile turns a generated Body
 * (temperature, pressure, gravity, composition, radiation) into everything
 * free play needs: whether you can land, which hazards drain your suit,
 * whether anything lives there and what (procedural plant and animal species
 * with names), which mineral deposits the ground holds, the colours of the
 * ground, plants and sky, and how the terrain is shaped.
 *
 * It also lays a star system out for flying: the real system is millions of
 * kilometres across, so free play squeezes distances and sizes onto a scale
 * where a planet is tens of kilometres wide and the next one is a minute away.
 */
import type { Body } from '../astro/planets';
import { allBodies } from '../astro/planets';
import type { StarSystem } from '../astro/galaxy';
import { RNG, hash } from '../core/rng';
import { AU, R_EARTH, R_SUN } from '../core/units';
import type { ResId } from './data';

export type Life = 'none' | 'sparse' | 'moderate' | 'rich';
export type FloraKind = 'tree' | 'conifer' | 'parasol' | 'spiral' | 'shrub' | 'fungus' | 'crystal' | 'tube' | 'reed';
export type FaunaKind = 'grazer' | 'strider' | 'hopper' | 'crawler' | 'glider' | 'drifter';
export type Temperament = 'timid' | 'calm' | 'curious' | 'territorial' | 'predator';
export type DepositKind = 'boulder' | 'copper' | 'titanium' | 'rare' | 'uranium' | 'hydrate' | 'heavyice' | 'salt' | 'sulfur' | 'regolith';
export type RGB = [number, number, number];

export interface FloraSpecies {
  id: string;
  name: string;
  latin: string;
  kind: FloraKind;
  height: number;
  crown: RGB;
  trunk: RGB;
  glow: RGB | null;
  yield: ResId;
  /** Relative abundance. */
  weight: number;
  /** Preferred elevation band: 0 shore, 1 highland. */
  band: number;
  seed: number;
  /** Trees and tall plants block walking. */
  solid: boolean;
}

export interface FaunaSpecies {
  id: string;
  name: string;
  latin: string;
  kind: FaunaKind;
  size: number;
  color: RGB;
  color2: RGB;
  temperament: Temperament;
  speed: number;
  herd: [number, number];
  legs: number;
  seed: number;
  active: 'day' | 'night' | 'always';
  diet: string;
}

export interface DepositInfo {
  kind: DepositKind;
  name: string;
  yields: [ResId, number][];
  color: RGB;
  weight: number;
}

export interface Hazard { cold: number; heat: number; rad: number; corrosive: number }

export interface WorldProfile {
  id: string;
  name: string;
  body: Body;
  landable: boolean;
  why: string;
  /** Radius on the free-play scale (m). */
  radius: number;
  gravity: number;
  /** Surface temperature range (K). */
  tDay: number;
  tNight: number;
  pressure: number;
  breathable: boolean;
  hazard: Hazard;
  hazardLabel: string;
  life: Life;
  flora: FloraSpecies[];
  fauna: FaunaSpecies[];
  deposits: DepositInfo[];
  /** Ground colours: shore/low, high, rock, snow. */
  ground: { low: RGB; high: RGB; rock: RGB; snow: RGB; grass: RGB; sand: RGB };
  sky: RGB;
  water: RGB | null;
  /** Liquid surface: 'water', 'methane' or none. */
  sea: 'water' | 'methane' | null;
  terrain: { amp: number; mountains: number; craters: number; mesas: number; dunes: number; sea: number; snowLine: number; rough: number };
  storms: number;
  dust: number;
  /** Real seconds per local day; Infinity for a tidally locked world. */
  dayLength: number;
  locked: boolean;
  starColor: RGB;
  starFlux: number;
  seed: number;
}

const GENUS_A = ['Ar', 'Bry', 'Cal', 'Cor', 'Dra', 'Ech', 'Fil', 'Gly', 'Hel', 'Ixo', 'Kry', 'Lum', 'Myc', 'Nyx', 'Ophi', 'Pyr', 'Rhi', 'Sci', 'Thal', 'Vel', 'Xer', 'Zyg', 'Aul', 'Plex', 'Stro'];
const GENUS_B = ['a', 'o', 'i', 'e', 'y', 'au', 'eo'];
const GENUS_C = ['phyton', 'dendron', 'cyst', 'ella', 'odon', 'aria', 'opsis', 'ax', 'ium', 'ura', 'ops', 'thera', 'mys', 'lith', 'ospora'];
const EPITHET = ['rubra', 'pallida', 'gigas', 'minor', 'spiralis', 'lucens', 'nocturna', 'umbrosa', 'velox', 'tarda', 'ferrea', 'vitrea', 'aurata', 'obscura', 'cornuta', 'stellata', 'hollisi', 'vargae', 'okonkwoi', 'abarae', 'asterionis', 'longipes', 'saltator', 'errans'];
const ADJ = ['Rust', 'Ash', 'Ember', 'Pale', 'Violet', 'Copper', 'Glass', 'Frost', 'Ink', 'Amber', 'Moss', 'Bone', 'Dusk', 'Lantern', 'Spiral', 'Hollow', 'Velvet', 'Thorn', 'Salt', 'Cinder', 'Tide', 'Silver', 'Ochre', 'Storm'];
const FLORA_NOUN: Record<FloraKind, string[]> = {
  tree: ['crownwood', 'bloomtree', 'canopy', 'broadleaf'], conifer: ['spire', 'needletree', 'steeple'], parasol: ['parasol', 'sunshade', 'umbrel'],
  spiral: ['corkscrew', 'twistwood', 'helix'], shrub: ['brush', 'scrub', 'tussock'], fungus: ['cap', 'puffstalk', 'moldcap', 'bellcap'],
  crystal: ['glasswort', 'prismweed', 'shardbloom'], tube: ['pipeweed', 'organcoral', 'chimney'], reed: ['reed', 'whip', 'quill'],
};
const FAUNA_NOUN: Record<FaunaKind, string[]> = {
  grazer: ['grazer', 'browser', 'shuffler', 'trundler'], strider: ['stilt', 'strider', 'longshank'], hopper: ['hopper', 'skipper', 'bounder'],
  crawler: ['crawler', 'skitter', 'scuttler'], glider: ['glider', 'wingfin', 'sailback'], drifter: ['drifter', 'floatbell', 'lanternbell'],
};

function latin(rng: RNG): string {
  return rng.pick(GENUS_A) + rng.pick(GENUS_B) + rng.pick(GENUS_C) + ' ' + rng.pick(EPITHET);
}

function hsl(h: number, s: number, l: number): RGB {
  h = ((h % 1) + 1) % 1;
  const f = (n: number) => { const k = (n + h * 12) % 12; const a = s * Math.min(l, 1 - l); return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return [f(0), f(8), f(4)];
}

function mix(a: RGB, b: RGB, t: number): RGB { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }

const SOLID = new Set(['rocky', 'superEarth', 'oceanWorld', 'iceWorld', 'dwarf', 'lavaWorld']);

export const DEPOSITS: Record<DepositKind, Omit<DepositInfo, 'weight'>> = {
  boulder: { kind: 'boulder', name: 'Ferrous boulder', yields: [['iron', 1], ['silicate', 0.6]], color: [0.42, 0.36, 0.32] },
  copper: { kind: 'copper', name: 'Copper vein', yields: [['copper', 1], ['silicate', 0.3]], color: [0.25, 0.62, 0.5] },
  titanium: { kind: 'titanium', name: 'Titanium ore', yields: [['titanium', 1], ['iron', 0.4]], color: [0.78, 0.82, 0.88] },
  rare: { kind: 'rare', name: 'Rare-earth nodule', yields: [['rare', 1]], color: [0.62, 0.42, 0.95] },
  uranium: { kind: 'uranium', name: 'Uraninite seam', yields: [['uranium', 1]], color: [0.45, 0.95, 0.35] },
  hydrate: { kind: 'hydrate', name: 'Hydrated crystals', yields: [['water', 1]], color: [0.72, 0.9, 1.0] },
  heavyice: { kind: 'heavyice', name: 'Deuterated ice', yields: [['water', 1], ['deuterium', 0.25]], color: [0.55, 0.7, 1.0] },
  salt: { kind: 'salt', name: 'Lithium salt crust', yields: [['lithium', 1]], color: [0.95, 0.95, 0.98] },
  sulfur: { kind: 'sulfur', name: 'Sulfur vent', yields: [['sulfur', 1]], color: [0.95, 0.85, 0.25] },
  regolith: { kind: 'regolith', name: 'Implanted regolith', yields: [['helium3', 0.5], ['silicate', 0.5]], color: [0.6, 0.58, 0.55] },
};

/** How much life a world can hold, from temperature and pressure alone. */
export function lifeFor(T: number, P: number): Life {
  if (P < 0.01) return 'none';
  if (T >= 245 && T <= 325 && P >= 0.2 && P <= 15) return 'rich';
  if (T >= 220 && T <= 360 && P >= 0.05) return 'moderate';
  if ((T >= 150 && T <= 450) || (T >= 80 && T < 150 && P > 0.3)) return 'sparse';
  return 'none';
}

export function landability(b: Body): { ok: boolean; why: string } {
  if (!SOLID.has(b.type)) return { ok: false, why: b.kind === 'belt' ? 'An asteroid belt: nothing to land on.' : 'A giant: no surface, only deeper and hotter gas.' };
  const P = b.atmosphere?.pressure ?? 0;
  if (b.tSurface > 900) return { ok: false, why: `The surface is ${Math.round(b.tSurface - 273)} °C. The Wren would melt.` };
  if (P > 120) return { ok: false, why: `${Math.round(P)} bar at the surface. It would crush the Wren.` };
  return { ok: true, why: '' };
}

/** Real seconds in a local day on the free-play clock. */
function dayLength(b: Body): number {
  if (b.tidallyLocked) return Infinity;
  const h = Math.abs(b.rotationPeriod) / 3600 || 24;
  return Math.min(1800, Math.max(360, h * 40));
}

/** Free-play radius: big enough to feel like a world, small enough to fly around. */
export function gameRadius(b: Body): number {
  return Math.max(3000, 16000 * Math.pow(b.radius / R_EARTH, 0.6));
}

/** Plants and animals take their tint from the starlight they grow under. */
function bioHue(starT: number, rng: RNG): number {
  if (starT < 3500) return rng.pick([0.95, 0.83, 0.02, 0.75]); // red dwarfs: crimson, violet, black-purple
  if (starT < 5000) return rng.pick([0.08, 0.12, 0.28, 0.06]); // orange: rust, amber, olive
  if (starT < 6200) return rng.pick([0.28, 0.33, 0.22, 0.45]); // sun-like: greens, teal
  return rng.pick([0.5, 0.58, 0.62]); // hot stars: blue-green, cyan
}

export function buildProfile(b: Body, sys: StarSystem): WorldProfile {
  const rng = new RNG(hash('world', b.seed, b.id));
  const atm = b.atmosphere;
  const P = atm?.pressure ?? 0;
  const T = b.tSurface;
  const land = landability(b);
  const star = sys.stars.find((s) => s.kind !== 'blackHole') ?? sys.stars[0];
  const starT = star?.temperature ?? 5000;
  const swing = Math.min(120, b.tSwing ?? 20);
  const tDay = T + swing * 0.5, tNight = T - swing * 0.5;
  const o2 = atm?.composition.O2 ?? 0;
  const co2 = atm?.composition.CO2 ?? 0;
  const breathable = P * o2 > 0.14 && P * o2 < 0.6 && P * co2 < 0.01;
  // Hazards: 0..1 severity
  const cold = Math.max(0, Math.min(1, (255 - T) / 150));
  const heat = Math.max(0, Math.min(1, (T - 315) / 260));
  const rad = Math.max(0, Math.min(1, Math.log10(Math.max(1, b.radiation) / 400) / 3.2));
  const corrosive = Math.max(0, Math.min(1, ((atm?.composition.SO2 ?? 0) * 200 + (atm?.composition.NH3 ?? 0) * 20) * Math.min(1, P / 2)));
  const hazard: Hazard = { cold, heat, rad, corrosive };
  const worst = Object.entries(hazard).sort((a, b2) => b2[1] - a[1])[0];
  const sev = worst[1];
  const kindWord: Record<string, string> = { cold: sev > 0.66 ? 'Deep-frozen' : sev > 0.3 ? 'Freezing' : 'Cold', heat: sev > 0.66 ? 'Scorched' : sev > 0.3 ? 'Searing' : 'Hot', rad: sev > 0.66 ? 'Irradiated' : 'Radioactive', corrosive: 'Corrosive' };
  const hazardLabel = sev < 0.08 ? 'Mild' : kindWord[worst[0]];
  const life = land.ok ? lifeFor(T, P) : 'none';
  const hue = bioHue(starT, rng);
  // Ground colours from the generated palette.
  const pal = b.palette.map((c) => [...c] as RGB);
  while (pal.length < 4) pal.push(pal[pal.length - 1] ?? [0.5, 0.5, 0.5]);
  const icy = b.type === 'iceWorld' || b.iceFraction > 0.6 || T < 150;
  const grass = hsl(hue + rng.float(-0.03, 0.03), rng.float(0.35, 0.6), rng.float(0.22, 0.32));
  const low = life === 'rich' ? mix(pal[1], grass, 0.75) : life === 'moderate' ? mix(pal[1], grass, 0.35) : pal[1];
  const high = icy ? mix(pal[2], [0.85, 0.88, 0.94], 0.5) : pal[2];
  const rock = mix(pal[3] ?? pal[2], [0.3, 0.3, 0.3], 0.35);
  const sand = mix(pal[2], [0.85, 0.78, 0.6], 0.5);
  const sky: RGB = atm && P > 0.005 ? [...atm.scatterColor] as RGB : [0, 0, 0];
  const liquidWater = b.oceanFraction > 0.05 && T > 260 && T < 370 && P > 0.05;
  const methane = T < 120 && T > 85 && P > 0.5;
  const sea: WorldProfile['sea'] = liquidWater ? 'water' : methane ? 'methane' : null;
  const water: RGB | null = sea === 'water' ? mix(pal[0], [0.05, 0.2, 0.35], 0.4) : sea === 'methane' ? [0.12, 0.09, 0.05] : null;
  const g = Math.max(0.35, Math.min(25, b.gravity));
  const amp = 110 * Math.max(0.6, Math.min(2.2, Math.pow(9.8 / g, 0.4))) * (b.type === 'oceanWorld' ? 0.6 : 1);
  const terrain = {
    amp,
    mountains: 0.35 + b.geology.activity * 0.9 + (b.geology.tectonics === 'plate' ? 0.3 : 0),
    craters: P < 0.02 ? 1 : P < 0.3 ? 0.4 : 0,
    mesas: (b.weather.dust > 0.3 && !liquidWater && P > 0.005) || rng.chance(0.15) ? 1 : 0,
    dunes: b.weather.dust > 0.4 ? 1 : 0,
    sea: sea ? (liquidWater ? Math.min(0.7, b.oceanFraction) : 0.25) : 0,
    snowLine: T < 200 ? -1e9 : T < 260 ? amp * 0.4 : T < 285 ? amp * 1.3 : 1e9,
    rough: b.geology.volcanism === 'extreme' || b.geology.volcanism === 'active' ? 1.3 : 1,
  };
  // Species
  const flora: FloraSpecies[] = [];
  const fauna: FaunaSpecies[] = [];
  const nFlora = { none: icy || P < 0.01 ? 0 : 0, sparse: 2, moderate: 4, rich: 6 }[life] + (life !== 'none' ? rng.int(0, 1) : 0);
  const nFauna = { none: 0, sparse: rng.chance(0.4) ? 1 : 0, moderate: 2 + rng.int(0, 1), rich: 4 + rng.int(0, 1) }[life];
  const floraKinds: FloraKind[] = life === 'sparse'
    ? (T < 200 ? ['crystal', 'fungus', 'tube'] : T > 330 ? ['tube', 'crystal', 'reed'] : ['shrub', 'fungus', 'crystal', 'reed'])
    : ['tree', 'conifer', 'parasol', 'spiral', 'shrub', 'fungus', 'tube', 'reed', 'crystal'];
  const used = new Set<string>();
  for (let i = 0; i < nFlora; i++) {
    let kind = rng.pick(floraKinds);
    if (i === 0 && life === 'rich') kind = rng.pick(['tree', 'conifer', 'parasol'] as FloraKind[]);
    if (i === 1 && life !== 'sparse') kind = 'shrub';
    const fr = new RNG(hash(b.seed, 'flora', i));
    let name = '';
    for (let k = 0; k < 6 && (!name || used.has(name)); k++) { const n = fr.pick(FLORA_NOUN[kind]); name = `${fr.pick(ADJ)} ${n}`; }
    used.add(name);
    const tall = kind === 'tree' || kind === 'conifer' || kind === 'parasol' || kind === 'spiral';
    const h = tall ? fr.float(5, 16) * Math.min(1.6, Math.pow(9.8 / g, 0.25)) : kind === 'shrub' ? fr.float(0.6, 1.8) : kind === 'reed' ? fr.float(1.2, 3.5) : fr.float(0.8, 4);
    const crown = hsl(hue + fr.float(-0.12, 0.12), fr.float(0.35, 0.75), fr.float(0.25, 0.5));
    const trunk = hsl(fr.float(0.02, 0.12), fr.float(0.15, 0.4), fr.float(0.12, 0.28));
    const glow = fr.chance(kind === 'fungus' || kind === 'crystal' ? 0.6 : 0.2) ? hsl(fr.float(0, 1), 0.9, 0.6) : null;
    flora.push({
      id: `${b.id}#f${i}`, name: name.charAt(0).toUpperCase() + name.slice(1), latin: latin(fr), kind, height: h, crown, trunk, glow,
      yield: kind === 'crystal' ? 'silicate' : fr.chance(0.35) || (i === 1 && life !== 'sparse') ? 'oxygen' : 'carbon',
      weight: kind === 'shrub' || kind === 'reed' ? 3 : tall ? 1.6 : 1, band: fr.next(), seed: fr.int(1, 1e9), solid: tall,
    });
  }
  const faunaKinds: FaunaKind[] = P > 3 ? ['drifter', 'grazer', 'crawler', 'glider', 'hopper'] : P > 0.3 ? ['grazer', 'strider', 'hopper', 'crawler', 'glider', 'drifter'] : ['crawler', 'hopper', 'grazer'];
  for (let i = 0; i < nFauna; i++) {
    const fr = new RNG(hash(b.seed, 'fauna', i));
    const kind = i === 0 ? 'grazer' : fr.pick(faunaKinds);
    const temperament: Temperament = i === 0 ? 'calm' : fr.weighted([['timid', 3], ['calm', 3], ['curious', 2], ['territorial', 1.2], ['predator', life === 'rich' ? 1.2 : 0.4]]);
    const size = (kind === 'strider' ? fr.float(2.5, 5) : kind === 'drifter' ? fr.float(1.5, 6) : kind === 'glider' ? fr.float(0.8, 3) : kind === 'crawler' ? fr.float(0.4, 1.6) : fr.float(0.8, 3.5)) * Math.min(1.5, Math.pow(9.8 / g, 0.2));
    let name = '';
    for (let k = 0; k < 6 && (!name || used.has(name)); k++) name = `${fr.pick(ADJ)} ${fr.pick(FAUNA_NOUN[kind])}`;
    used.add(name);
    fauna.push({
      id: `${b.id}#a${i}`, name, latin: latin(fr), kind, size,
      color: hsl(hue + fr.float(-0.25, 0.25), fr.float(0.2, 0.6), fr.float(0.3, 0.55)),
      color2: hsl(fr.float(0, 1), fr.float(0.3, 0.8), fr.float(0.4, 0.7)),
      temperament, speed: fr.float(3, 8) * (kind === 'crawler' ? 0.6 : kind === 'drifter' ? 0.3 : 1),
      herd: kind === 'grazer' ? [3, 7] : kind === 'drifter' ? [2, 5] : kind === 'glider' ? [2, 6] : temperament === 'predator' ? [1, 2] : [1, 4],
      legs: kind === 'crawler' ? fr.pick([6, 8]) : kind === 'strider' ? 2 : kind === 'hopper' ? 2 : kind === 'grazer' ? fr.pick([4, 4, 6]) : 0,
      seed: fr.int(1, 1e9), active: fr.weighted([['always', 4], ['day', 1.5], ['night', 1]]),
      diet: temperament === 'predator' ? 'Hunts smaller animals' : kind === 'drifter' ? 'Filters spores from the air' : kind === 'crawler' ? 'Scavenges' : 'Grazes',
    });
  }
  // Mineral deposits: the common ones everywhere, the rest from the world's chemistry.
  const deposits: DepositInfo[] = [];
  const add = (k: DepositKind, w: number) => { if (w > 0) deposits.push({ ...DEPOSITS[k], weight: w }); };
  add('boulder', 5);
  add('copper', b.type === 'iceWorld' ? 0.5 : 1.6);
  add('titanium', b.geology.activity > 0.3 || b.type === 'dwarf' ? 1.1 : 0.6);
  add('rare', 0.25 + (b.geology.volcanism === 'extreme' ? 0.3 : 0));
  add('uranium', rad > 0.25 ? 0.8 : 0.08);
  add('hydrate', T < 250 ? 1.2 : 1.6);
  add('heavyice', T < 180 ? 2 : T < 240 ? 0.6 : 0);
  add('salt', hazardLabel === 'Mild' ? 0.7 : 1.6);
  add('sulfur', b.geology.volcanism === 'active' || b.geology.volcanism === 'extreme' ? 1.4 : b.geology.volcanism === 'dormant' ? 0.3 : 0);
  add('regolith', P < 0.02 ? 2.2 : 0);
  const flux = star ? star.luminosity / Math.pow(Math.max(b.orbit.a, 1e9) / AU, 2) : 1;
  return {
    id: b.id, name: b.name, body: b, landable: land.ok, why: land.why,
    radius: gameRadius(b), gravity: g, tDay, tNight, pressure: P, breathable, hazard, hazardLabel, life,
    flora, fauna, deposits,
    ground: { low, high, rock, snow: [0.9, 0.92, 0.96], grass, sand },
    sky, water, sea, terrain,
    storms: P > 0.05 ? Math.min(1, b.weather.storms) : 0, dust: b.weather.dust,
    dayLength: dayLength(b), locked: b.tidallyLocked,
    starColor: (star?.color ?? [1, 1, 1]) as RGB, starFlux: flux,
    seed: b.seed % 1000003,
  };
}

/** Temperature (K) at a site given the local sun elevation (sine). */
export function siteTemperature(w: WorldProfile, sunUp: number): number {
  const day = Math.max(0, Math.min(1, sunUp * 1.6 + 0.35));
  return w.tNight + (w.tDay - w.tNight) * day;
}

/**
 * Direction to the sun in the local frame of a surface point (x east, y up,
 * -z north). The region coordinates map onto latitude and longitude on the
 * free-play globe, and longitude zero faces the star at t = 0.
 */
export function sunAt(w: WorldProfile, x: number, z: number, time: number): [number, number, number] {
  const lat = Math.max(-1.55, Math.min(1.55, -z / w.radius));
  const spin = Number.isFinite(w.dayLength) ? (2 * Math.PI * time) / w.dayLength * Math.sign(w.body.rotationPeriod || 1) : 0;
  const lam = x / w.radius + spin;
  return [-Math.sin(lam), Math.cos(lat) * Math.cos(lam), Math.sin(lat) * Math.cos(lam)];
}

export function planetSpin(w: WorldProfile, time: number): number {
  return Number.isFinite(w.dayLength) ? (2 * Math.PI * time) / w.dayLength * Math.sign(w.body.rotationPeriod || 1) : 0;
}

// ---------------------------------------------------------------- system layout

export interface SpaceBody {
  id: string;
  name: string;
  body: Body;
  pos: [number, number, number];
  radius: number;
  parentId?: string;
  giant: boolean;
  landable: boolean;
  /** Basis of the body's frame: x toward the star. */
  frameX: [number, number, number];
  ring?: { inner: number; outer: number; color: RGB; opacity: number };
}

export interface SpaceLayout {
  systemId: string;
  starRadius: number;
  starColor: RGB;
  bodies: SpaceBody[];
  belts: { radius: number; width: number }[];
  station: { pos: [number, number, number]; name: string; bodyId: string; real: boolean };
  asterion: [number, number, number];
  arrivalBody: string;
  /** Asteroids near the Asterion's parking spot that the Wren can mine. */
  asteroids: { pos: [number, number, number]; r: number; kind: 'iron' | 'ice' | 'rich' }[];
}

const GIANTS = new Set(['gasGiant', 'iceGiant', 'subNeptune']);

/** How good a world is to arrive above: landable, alive, mild. */
export function worldScore(b: Body): number {
  const l = landability(b);
  if (!l.ok) return -1;
  const P = b.atmosphere?.pressure ?? 0;
  const life = lifeFor(b.tSurface, P);
  return { none: 1, sparse: 2, moderate: 3, rich: 5 }[life] - Math.abs(b.tSurface - 290) / 200 - Math.max(0, b.gravity - 15) / 10;
}

export function layoutSystem(sys: StarSystem): SpaceLayout {
  const rng = new RNG(hash('layout', sys.id));
  const star = sys.stars[0];
  const starRadius = star ? Math.max(6000, Math.min(60000, 22000 * Math.pow(Math.max(0.01, star.radius * R_SUN / R_SUN), 0.45))) : 10000;
  const bodies: SpaceBody[] = [];
  const belts: SpaceLayout['belts'] = [];
  let lastD = starRadius * 4;
  for (const b of sys.bodies) {
    const aAU = b.orbit.a / AU;
    let d = Math.max(lastD + 90000, 260000 + 1300000 * Math.pow(Math.max(aAU, 0.001), 0.45));
    if (b.kind === 'belt') { belts.push({ radius: d, width: 40000 }); lastD = d + 20000; continue; }
    const R = gameRadius(b);
    const giant = GIANTS.has(b.type);
    const ang = (hash(b.id, 'ang') % 10000) / 10000 * Math.PI * 2;
    const y = ((hash(b.id, 'y') % 1000) / 1000 - 0.5) * d * 0.04;
    const pos: [number, number, number] = [Math.cos(ang) * d, y, Math.sin(ang) * d];
    const fx = norm3([-pos[0], 0, -pos[2]]);
    const sb: SpaceBody = { id: b.id, name: b.name, body: b, pos, radius: R, giant, landable: landability(b).ok, frameX: fx };
    if (b.rings) sb.ring = { inner: R * 1.4, outer: R * 2.3, color: b.rings.color as RGB, opacity: Math.min(0.8, b.rings.opacity) };
    bodies.push(sb);
    // Moons around the planet, spaced outward.
    let md = R * (sb.ring ? 2.6 : 2.2);
    b.moons.forEach((m, i) => {
      const mR = gameRadius(m);
      md += mR + 9000 + i * 2500;
      const ma = (hash(m.id, 'ang') % 10000) / 10000 * Math.PI * 2;
      const mp: [number, number, number] = [pos[0] + Math.cos(ma) * md, pos[1] + Math.sin(ma * 3) * md * 0.05, pos[2] + Math.sin(ma) * md];
      bodies.push({ id: m.id, name: m.name, body: m, pos: mp, radius: mR, parentId: b.id, giant: false, landable: landability(m).ok, frameX: norm3([-mp[0], 0, -mp[2]]) });
      md += mR;
    });
    lastD = d + md;
  }
  // Where the Asterion parks: above the best world to arrive at.
  const best = [...bodies].sort((a, b) => worldScore(b.body) - worldScore(a.body))[0];
  const arrival = best ?? bodies[0];
  const asterion: [number, number, number] = arrival
    ? add3(arrival.pos, scale3(norm3(add3(arrival.frameX, [0.4, 0.25, 0.6])), arrival.radius + 22000))
    : [starRadius * 20, 0, 0];
  // Station: the real one if this system has it, otherwise a small waystation.
  let station: SpaceLayout['station'];
  const realBody = sys.station ? bodies.find((b) => b.id === sys.station!.bodyId) : undefined;
  const host = realBody ?? [...bodies].filter((b) => !b.parentId).sort((a, b) => hash(sys.id, a.id) - hash(sys.id, b.id))[0] ?? arrival;
  if (host) {
    const dir = norm3(add3(scale3(host.frameX, -0.3), [0.7, 0.2, -0.65]));
    station = { pos: add3(host.pos, scale3(dir, host.radius + 30000)), name: sys.station?.name ?? `${sys.name} Waystation`, bodyId: host.id, real: !!realBody };
  } else station = { pos: [starRadius * 30, 0, 0], name: `${sys.name} Waystation`, bodyId: '', real: false };
  const asteroids: SpaceLayout['asteroids'] = [];
  for (let i = 0; i < 46; i++) {
    const p = add3(asterion, [rng.float(-9000, 9000), rng.float(-2500, 2500), rng.float(-9000, 9000)]);
    if (dist3(p, asterion) < 2500) continue;
    asteroids.push({ pos: p, r: rng.float(25, 140), kind: rng.weighted([['iron', 6], ['ice', 3], ['rich', 1]]) });
  }
  return { systemId: sys.id, starRadius, starColor: (star?.color ?? [1, 1, 1]) as RGB, bodies, belts, station, asterion, arrivalBody: arrival?.id ?? '', asteroids };
}

/** Every body in a system that free play knows about (planets and moons). */
export function worldsOf(sys: StarSystem): Body[] { return allBodies(sys.bodies).filter((b) => b.kind !== 'belt'); }

export function norm3(a: [number, number, number]): [number, number, number] { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
export function add3(a: readonly number[], b: readonly number[]): [number, number, number] { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
export function sub3(a: readonly number[], b: readonly number[]): [number, number, number] { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
export function scale3(a: readonly number[], s: number): [number, number, number] { return [a[0] * s, a[1] * s, a[2] * s]; }
export function dot3(a: readonly number[], b: readonly number[]): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
export function cross3(a: readonly number[], b: readonly number[]): [number, number, number] { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
export function len3(a: readonly number[]): number { return Math.hypot(a[0], a[1], a[2]); }
export function dist3(a: readonly number[], b: readonly number[]): number { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }

/** The frame of a body in space: x toward the star, y up, z = x × y; rotated by the body's spin. */
export function bodyFrame(sb: SpaceBody, spin: number): { x: [number, number, number]; y: [number, number, number]; z: [number, number, number] } {
  const X = sb.frameX, Y: [number, number, number] = [0, 1, 0];
  const Z = cross3(X, Y);
  // Rotating the frame by +spin about Y: longitude 0 moves to inertial longitude spin.
  const c = Math.cos(spin), s = Math.sin(spin);
  const x = add3(scale3(X, c), scale3(Z, s));
  const z = add3(scale3(X, -s), scale3(Z, c));
  return { x, y: Y, z };
}

/** Surface region point (x east, z south) → unit vector in system space. */
export function regionToDir(sb: SpaceBody, w: WorldProfile, x: number, z: number, time: number): [number, number, number] {
  const lat = Math.max(-1.55, Math.min(1.55, -z / w.radius));
  const lon = x / w.radius;
  const f = bodyFrame(sb, planetSpin(w, time));
  return add3(add3(scale3(f.x, Math.cos(lat) * Math.cos(lon)), scale3(f.y, Math.sin(lat))), scale3(f.z, Math.cos(lat) * Math.sin(lon)));
}

/** Unit vector from a body's centre → surface region point and local east/north/up. */
export function dirToRegion(sb: SpaceBody, w: WorldProfile, n: [number, number, number], time: number) {
  const f = bodyFrame(sb, planetSpin(w, time));
  const lx = dot3(n, f.x), ly = dot3(n, f.y), lz = dot3(n, f.z);
  const lat = Math.asin(Math.max(-1, Math.min(1, ly)));
  const lon = Math.atan2(lz, lx);
  const east = norm3(add3(scale3(f.x, -Math.sin(lon)), scale3(f.z, Math.cos(lon))));
  const north = norm3(add3(add3(scale3(f.x, -Math.sin(lat) * Math.cos(lon)), scale3(f.y, Math.cos(lat))), scale3(f.z, -Math.sin(lat) * Math.sin(lon))));
  return { x: lon * w.radius, z: -lat * w.radius, east, north, up: n };
}

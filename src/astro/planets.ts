/**
 * Planetary system generation. Planets, moons and belts are placed using
 * disk physics heuristics (frost line, spacing ratios, Hill stability) and
 * given physically consistent bulk properties: mass–radius relations,
 * density, gravity, equilibrium and greenhouse temperatures, atmospheric
 * retention, magnetic dynamos, radiation environment, geology and weather.
 */
import { RNG } from '../core/rng';
import { AMU, AU, DAY, G, HOUR, K_B, L_SUN, M_EARTH, M_JUP, M_SUN, R_EARTH, R_SUN, YEAR, clamp } from '../core/units';
import { Orbit, hillRadius, orbitalPeriod, rocheLimit, tidalLockTime } from './orbits';
import { Star, frostLine } from './stellar';

export type BodyType =
  | 'rocky'
  | 'superEarth'
  | 'oceanWorld'
  | 'lavaWorld'
  | 'iceWorld'
  | 'dwarf'
  | 'subNeptune'
  | 'iceGiant'
  | 'gasGiant'
  | 'belt';

export const GAS_MOLAR: Record<string, number> = {
  H2: 2, He: 4, CH4: 16, NH3: 17, H2O: 18, N2: 28, CO: 28, O2: 32, Ar: 40, CO2: 44, SO2: 64, Na: 23,
};

export interface Atmosphere {
  pressure: number; // bar at surface (or 1-bar reference level for giants)
  composition: Record<string, number>; // mole fractions
  meanMolar: number; // g/mol
  scaleHeight: number; // m
  greenhouse: number; // K of warming
  cloudCover: number; // 0..1
  cloudType: string;
  windSpeed: number; // m/s typical
  scatterColor: [number, number, number]; // sky color for rendering
  haze: number; // 0..1 aerosol haze
}

export interface Geology {
  activity: number; // 0..1 internal + tidal heat
  tidalHeating: number; // W/m^2
  tectonics: 'plate' | 'stagnant-lid' | 'none';
  volcanism: 'none' | 'dormant' | 'active' | 'extreme';
  surface: string;
  features: string[];
  coreFraction: number; // core radius / planet radius
  coreState: 'molten' | 'partially molten' | 'solid' | 'none';
  ironFraction: number; // bulk mass fraction
  quakeRate: number; // detectable quakes per day
  composition: Record<string, number>; // surface sample mineralogy fractions
}

export interface Body {
  id: string;
  name: string;
  systemId: string;
  parentId: string; // star id or body id
  kind: 'planet' | 'moon' | 'belt';
  type: BodyType;
  seed: number;
  mass: number; // kg
  radius: number; // m (belt: width)
  density: number; // kg/m^3
  gravity: number; // m/s^2
  escapeVelocity: number; // m/s
  orbit: Orbit;
  rotationPeriod: number; // s (negative = retrograde)
  axialTilt: number; // rad
  tidallyLocked: boolean;
  albedo: number;
  tEq: number; // K
  tSurface: number; // K mean
  tSwing: number; // K day-night amplitude
  atmosphere?: Atmosphere;
  magneticField: number; // surface equatorial µT
  radiation: number; // surface dose mSv/yr
  orbitRadiation: number; // dose in low orbit, mSv/yr
  geology: Geology;
  oceanFraction: number;
  iceFraction: number;
  weather: { precipitation: string; storms: number; dust: number };
  rings?: { inner: number; outer: number; opacity: number; color: [number, number, number] };
  moons: Body[];
  landable: boolean;
  landingNote: string;
  biosignature: boolean;
  palette: [number, number, number][];
  beltMass?: number;
}

const GREEK = ['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm'];
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV'];

export function thermalVelocity(T: number, molar: number): number {
  return Math.sqrt((2 * K_B * T) / (molar * AMU));
}

/** Equilibrium temperature (K) for total stellar flux S (W/m^2) and Bond albedo A. */
export function equilibriumTemp(fluxWm2: number, albedo: number): number {
  return Math.pow((fluxWm2 * (1 - albedo)) / (4 * 5.670374e-8), 0.25);
}

/** Radiative greenhouse warming from a grey optical depth fit (calibrated to Earth, Venus, Mars). */
export function greenhouseWarming(tEq: number, P: number, comp: Record<string, number>): number {
  const co2 = comp.CO2 ?? 0;
  const ch4 = comp.CH4 ?? 0;
  const h2o = comp.H2O ?? 0;
  const tau = 0.84 * Math.pow(P, 0.85) * Math.pow((co2 + 0.0004 + 4 * ch4 + 0.02 * h2o) / 0.0004, 0.2);
  return tEq * (Math.pow(1 + 0.75 * tau, 0.25) - 1);
}

function meanMolar(comp: Record<string, number>): number {
  let m = 0;
  let tot = 0;
  for (const [g, f] of Object.entries(comp)) {
    m += (GAS_MOLAR[g] ?? 30) * f;
    tot += f;
  }
  return tot > 0 ? m / tot : 29;
}

function normalize(comp: Record<string, number>): Record<string, number> {
  const tot = Object.values(comp).reduce((a, b) => a + b, 0) || 1;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(comp)) if (v / tot > 1e-6) out[k] = v / tot;
  return out;
}

/** Sky colour from composition and pressure: Rayleigh blue, CO2/dust/haze yellow-orange. */
function skyColor(comp: Record<string, number>, P: number, haze: number, dust: number): [number, number, number] {
  let c: [number, number, number] = [0.33, 0.55, 1.0]; // Rayleigh
  const co2 = comp.CO2 ?? 0;
  if (co2 > 0.5 && P > 10) c = [0.95, 0.75, 0.4];
  if (haze > 0.4) c = [0.95, 0.6, 0.25];
  if (dust > 0.5) c = [0.85, 0.62, 0.45];
  if ((comp.H2 ?? 0) > 0.5) c = [0.6, 0.75, 0.95];
  return c;
}

export interface SystemContext {
  systemId: string;
  systemName: string;
  stars: Star[];
  rng: RNG;
}

/** Combined luminosity (W) of the system's stars (companions counted at the primary). */
function totalLuminosity(stars: Star[]): number {
  return stars.reduce((s, st) => s + st.luminosity, 0) * L_SUN;
}

export function generateBodies(ctx: SystemContext): Body[] {
  const { stars, rng } = ctx;
  const primary = stars[0];
  const companion = stars[1];
  const Ltot = totalLuminosity(stars) / L_SUN;
  const Mtot = stars.reduce((s, st) => s + st.mass, 0);

  // Planet-bearing likelihood and count.
  let mean = 0;
  switch (primary.kind) {
    case 'main':
    case 'subgiant':
      mean = clamp(3.5 + 4 * primary.metallicity + (primary.mass > 0.5 ? 1.5 : 0.5), 0.5, 9);
      break;
    case 'giant':
    case 'supergiant':
      mean = 2;
      break;
    case 'whiteDwarf':
      mean = rng.chance(0.35) ? 2 : 0;
      break;
    case 'neutronStar':
      mean = rng.chance(0.05) ? 2 : 0;
      break;
    case 'blackHole':
      mean = 0;
      break;
    case 'brownDwarf':
      mean = rng.chance(0.4) ? 2 : 0;
      break;
  }
  let n = 0;
  if (mean > 0) {
    // Poisson sample
    const L = Math.exp(-mean);
    let p = 1;
    do {
      n++;
      p *= rng.next();
    } while (p > L && n < 14);
    n -= 1;
  }

  const Mstar = primary.kind === 'main' || primary.kind === 'brownDwarf' ? primary.mass : primary.mass;
  const muCentral = G * (companion && companion.companionOrbit && companion.companionOrbit.a < 1.5 * AU ? Mtot : primary.mass) * M_SUN;
  let aIn = Math.max(0.025 * AU * Math.cbrt(Mstar), 3 * primary.radius * R_SUN);
  if (primary.kind === 'giant' || primary.kind === 'supergiant') aIn = Math.max(aIn, 2.5 * primary.radius * R_SUN);
  if (primary.kind === 'whiteDwarf') aIn = Math.max(aIn, 1.2 * AU); // inner planets engulfed during the giant phase
  let aOut = 60 * AU * Math.sqrt(Math.max(Mstar, 0.08));
  // Binary stability limits
  if (companion?.companionOrbit) {
    const ac = companion.companionOrbit.a;
    if (ac < 1.5 * AU) aIn = Math.max(aIn, 3 * ac);
    else aOut = Math.min(aOut, ac / 3.5);
  }

  const frost = frostLine(Ltot) * AU;
  const bodies: Body[] = [];
  let a = aIn * rng.float(1, 2.2);
  let idx = 0;
  let beltPlaced = false;
  for (let k = 0; k < n && a < aOut; k++) {
    const id = `${ctx.systemId}/${GREEK[idx] ?? `p${idx}`}`;
    const name = `${ctx.systemName} ${GREEK[idx] ?? idx}`;
    const prev = bodies[bodies.length - 1];
    // Asteroid belt inside the first giant beyond the frost line.
    if (!beltPlaced && a > frost * 0.7 && prev && prev.type !== 'gasGiant' && rng.chance(0.55)) {
      bodies.push(makeBelt(ctx, `${ctx.systemId}/belt`, `${ctx.systemName} Belt`, a * 0.8, muCentral, primary.id, a < frost));
      beltPlaced = true;
    }
    const p = makePlanet(ctx, id, name, a, muCentral, Ltot, frost, primary);
    bodies.push(p);
    idx++;
    a *= rng.float(1.45, 2.3) * (p.type === 'gasGiant' ? 1.15 : 1);
  }
  return bodies;
}

function makeBelt(ctx: SystemContext, id: string, name: string, a: number, mu: number, parentId: string, inner: boolean): Body {
  const rng = ctx.rng;
  return {
    id,
    name,
    systemId: ctx.systemId,
    parentId,
    kind: 'belt',
    type: 'belt',
    seed: rng.int(0, 1e9),
    mass: rng.logUniform(1e19, 5e21),
    beltMass: 0,
    radius: a * 0.25,
    density: inner ? 2700 : 1800,
    gravity: 0,
    escapeVelocity: 0,
    orbit: { a, e: 0.05, i: 0.05, lan: 0, argp: 0, m0: 0, mu },
    rotationPeriod: 0,
    axialTilt: 0,
    tidallyLocked: false,
    albedo: inner ? 0.12 : 0.3,
    tEq: 0,
    tSurface: 0,
    tSwing: 0,
    magneticField: 0,
    radiation: 600,
    orbitRadiation: 600,
    geology: {
      activity: 0,
      tidalHeating: 0,
      tectonics: 'none',
      volcanism: 'none',
      surface: inner ? 'silicate and nickel-iron rubble' : 'carbonaceous and icy rubble',
      features: ['collisional families', 'Kirkwood-like resonance gaps'],
      coreFraction: 0,
      coreState: 'none',
      ironFraction: inner ? 0.25 : 0.1,
      quakeRate: 0,
      composition: inner ? { olivine: 0.4, pyroxene: 0.3, 'nickel-iron': 0.2, sulfides: 0.1 } : { 'water ice': 0.35, 'carbonaceous chondrite': 0.45, olivine: 0.2 },
    },
    oceanFraction: 0,
    iceFraction: inner ? 0 : 0.4,
    weather: { precipitation: 'none', storms: 0, dust: 0 },
    moons: [],
    landable: false,
    landingNote: 'Belt: dock with individual asteroids for mining.',
    biosignature: false,
    palette: [[0.4, 0.37, 0.33]],
  };
}

function makePlanet(ctx: SystemContext, id: string, name: string, a: number, mu: number, Lsun: number, frost: number, primary: Star): Body {
  const rng = ctx.rng.fork(id);
  const inside = a < frost;
  const metal = primary.metallicity;
  let type: BodyType;
  if (inside) {
    type = rng.weighted<BodyType>([
      ['rocky', 0.5],
      ['superEarth', 0.25],
      ['subNeptune', 0.17],
      ['gasGiant', a < 0.12 * AU ? 0.04 + 0.08 * Math.max(0, metal) : 0.01],
    ]);
  } else {
    type = rng.weighted<BodyType>([
      ['gasGiant', 0.28 + 0.25 * Math.max(0, metal)],
      ['iceGiant', 0.27],
      ['iceWorld', 0.25],
      ['dwarf', 0.2],
    ]);
  }
  let mE: number; // Earth masses
  switch (type) {
    case 'rocky': mE = rng.logUniform(0.04, 2); break;
    case 'superEarth': mE = rng.logUniform(2, 9); break;
    case 'subNeptune': mE = rng.logUniform(4, 16); break;
    case 'iceGiant': mE = rng.logUniform(9, 35); break;
    case 'gasGiant': mE = rng.logUniform(40, 3500); break;
    case 'iceWorld': mE = rng.logUniform(0.01, 1.2); break;
    default: mE = rng.logUniform(0.0005, 0.02);
  }
  const ecc = clamp(Math.abs(rng.gauss(0, type === 'gasGiant' ? 0.08 : 0.05)), 0, 0.5);
  const orbit: Orbit = {
    a,
    e: ecc,
    i: Math.abs(rng.gauss(0, 0.03)),
    lan: rng.float(0, Math.PI * 2),
    argp: rng.float(0, Math.PI * 2),
    m0: rng.float(0, Math.PI * 2),
    mu,
  };
  const flux = (Lsun * L_SUN) / (4 * Math.PI * a * a);
  const body = buildBody(rng, {
    id, name, systemId: ctx.systemId, parentId: primary.id, kind: 'planet', type, mE, orbit, flux, starAge: primary.age,
    stellarActivity: primary.flareActivity, primaryMass: mu / G, parentRadius: primary.radius * R_SUN, parentDensity: 1400,
  });
  // Moons
  const nMoons = type === 'gasGiant' ? rng.int(2, 9) : type === 'iceGiant' ? rng.int(1, 6) : type === 'subNeptune' ? rng.int(0, 2) : rng.chance(0.35) ? rng.int(1, 2) : 0;
  const rHill = hillRadius(a, ecc, body.mass, mu / G);
  let am = Math.max(rocheLimit(body.radius, body.density, 2000) * 1.3, body.radius * 3) * rng.float(1, 1.6);
  for (let m = 0; m < nMoons && am < 0.4 * rHill; m++) {
    const moonId = `${id}/${ROMAN[m].toLowerCase()}`;
    const moonName = `${name} ${ROMAN[m]}`;
    const mrng = rng.fork(moonId);
    const big = type === 'gasGiant' || type === 'iceGiant';
    const mMoon = big ? mrng.logUniform(1e-6, 2.5e-4) * mE : mrng.logUniform(1e-4, 0.012) * mE;
    const moonType: BodyType = flux < 150 ? (mMoon > 0.02 ? 'iceWorld' : 'dwarf') : mMoon > 0.05 ? 'rocky' : 'dwarf';
    const morbit: Orbit = {
      a: am,
      e: clamp(Math.abs(mrng.gauss(0, 0.01)), 0, 0.15),
      i: Math.abs(mrng.gauss(0, 0.02)),
      lan: mrng.float(0, Math.PI * 2),
      argp: mrng.float(0, Math.PI * 2),
      m0: mrng.float(0, Math.PI * 2),
      mu: G * body.mass,
    };
    const moon = buildBody(mrng, {
      id: moonId, name: moonName, systemId: ctx.systemId, parentId: id, kind: 'moon', type: moonType, mE: mMoon, orbit: morbit, flux,
      starAge: primary.age, stellarActivity: primary.flareActivity, primaryMass: body.mass, parentRadius: body.radius,
      parentDensity: body.density, parentField: body.magneticField,
    });
    body.moons.push(moon);
    am *= mrng.float(1.4, 2.2);
  }
  // Rings
  if ((type === 'gasGiant' || type === 'iceGiant') && rng.chance(0.35)) {
    const icy = flux < 100;
    body.rings = {
      inner: body.radius * rng.float(1.2, 1.5),
      outer: body.radius * rng.float(1.8, 2.4),
      opacity: rng.float(0.3, 0.9),
      color: icy ? [0.85, 0.82, 0.75] : [0.55, 0.48, 0.42],
    };
  }
  return body;
}

interface BodyParams {
  id: string;
  name: string;
  systemId: string;
  parentId: string;
  kind: 'planet' | 'moon';
  type: BodyType;
  mE: number;
  orbit: Orbit;
  flux: number;
  starAge: number;
  stellarActivity: number;
  primaryMass: number;
  parentRadius: number;
  parentDensity: number;
  parentField?: number;
}

function buildBody(rng: RNG, p: BodyParams): Body {
  let { type } = p;
  const mass = p.mE * M_EARTH;
  // Bulk composition
  const ironFraction = clamp(rng.gauss(0.32, 0.08), 0.1, 0.7);
  let rE: number;
  if (type === 'gasGiant') {
    const mJ = mass / M_JUP;
    rE = 11.2 * Math.pow(mJ, -0.04) * (mJ < 0.3 ? 0.75 + 0.8 * mJ : 1);
  } else if (type === 'iceGiant' || type === 'subNeptune') {
    rE = 0.9 * Math.pow(p.mE, 0.55);
  } else if (type === 'iceWorld' || type === 'dwarf') {
    rE = 1.12 * Math.pow(p.mE, 0.29) * (type === 'dwarf' ? 1.1 : 1);
  } else {
    rE = Math.pow(p.mE, 0.27) * (1 - 0.25 * (ironFraction - 0.32));
  }
  let albedo = type === 'gasGiant' ? rng.float(0.3, 0.52) : type === 'iceGiant' ? rng.float(0.28, 0.4) : type === 'iceWorld' || type === 'dwarf' ? rng.float(0.35, 0.75) : rng.float(0.1, 0.32);
  let tEq = equilibriumTemp(p.flux, albedo);
  if (type === 'gasGiant' && tEq > 1000) rE *= 1 + 0.35 * clamp((tEq - 1000) / 1000, 0, 1); // inflated hot Jupiter
  const radius = rE * R_EARTH;
  const volume = (4 / 3) * Math.PI * radius ** 3;
  const density = mass / volume;
  const gravity = (G * mass) / (radius * radius);
  const vEsc = Math.sqrt((2 * G * mass) / radius);
  const P = orbitalPeriod(p.orbit);

  // Rotation and tidal locking
  const lockT = tidalLockTime(p.orbit.a, mass, radius, p.primaryMass);
  const tidallyLocked = lockT < p.starAge * 1e9 * YEAR || p.kind === 'moon';
  let rotationPeriod = tidallyLocked
    ? P
    : type === 'gasGiant' || type === 'iceGiant'
      ? rng.float(9, 18) * HOUR
      : rng.logUniform(8, 120) * HOUR;
  if (!tidallyLocked && rng.chance(0.08)) rotationPeriod = -rotationPeriod;
  const axialTilt = tidallyLocked ? Math.abs(rng.gauss(0, 0.02)) : Math.min(Math.PI * 0.6, Math.abs(rng.gauss(0, 0.4)));

  // Hot rocky planets become lava worlds; temperate wet super-Earths may be ocean worlds.
  if ((type === 'rocky' || type === 'superEarth') && tEq > 1100) type = 'lavaWorld';
  if ((type === 'rocky' || type === 'superEarth') && tEq > 230 && tEq < 330 && rng.chance(0.18)) type = 'oceanWorld';

  // Tidal heating (moons of giants, eccentric close-in planets)
  const tidalHeating =
    p.kind === 'moon'
      ? clamp(((21 / 2) * 0.015 * G * p.primaryMass ** 2 * radius ** 5 * ((2 * Math.PI) / P) * p.orbit.e ** 2) / p.orbit.a ** 6 / (4 * Math.PI * radius * radius), 0, 5)
      : 0;
  const radiogenic = clamp(Math.pow(p.mE, 0.4) * Math.exp(-p.starAge / 6), 0, 1.5);
  const activity = clamp(0.55 * radiogenic + 0.6 * Math.min(tidalHeating, 2), 0, 1);

  // Magnetic dynamo
  let magneticField: number;
  if (type === 'gasGiant') magneticField = rng.logUniform(150, 1500);
  else if (type === 'iceGiant' || type === 'subNeptune') magneticField = rng.logUniform(10, 120);
  else {
    const rot = clamp(Math.sqrt((24 * HOUR) / Math.abs(rotationPeriod)), 0.05, 3);
    const dynamo = p.mE > 0.3 && activity > 0.25 && rng.chance(0.85);
    magneticField = dynamo ? 45 * Math.sqrt(p.mE) * rot * (0.4 + ironFraction) * rng.float(0.5, 1.6) : rng.logUniform(0.005, 0.5);
  }

  // Atmosphere
  let atmosphere: Atmosphere | undefined;
  const tExo = Math.max(tEq * 2.5, 300) * (1 + 1.5 * p.stellarActivity);
  const retain = (molar: number) => vEsc / thermalVelocity(tExo, molar);
  const stripping = magneticField < 5 ? 1 + 3 * p.stellarActivity + (p.mE < 0.3 ? 2 : 0) : 1;
  let dust = 0;
  if (type === 'gasGiant' || type === 'iceGiant' || type === 'subNeptune') {
    const comp: Record<string, number> = type === 'gasGiant' ? { H2: 0.86, He: 0.135, CH4: 0.003, NH3: 0.001 } : { H2: 0.8, He: 0.15, CH4: 0.03 + rng.float(0, 0.02), H2O: 0.01 };
    const mm = meanMolar(comp);
    atmosphere = {
      pressure: 1,
      composition: normalize(comp),
      meanMolar: mm,
      scaleHeight: (K_B * tEq) / ((mm * AMU) * gravity),
      greenhouse: 0,
      cloudCover: 1,
      cloudType: tEq > 1200 ? 'silicate and iron clouds' : tEq > 500 ? 'alkali and sulfide hazes' : tEq > 150 ? 'ammonia and water clouds' : 'methane ice clouds',
      windSpeed: rng.float(80, 500),
      scatterColor: type === 'gasGiant' ? [0.7, 0.75, 0.9] : [0.45, 0.75, 1.0],
      haze: rng.float(0, 0.4),
    };
  } else if (retain(28) > 6 / stripping && p.mE > 0.015) {
    const volatile = type === 'oceanWorld' ? 3 : type === 'lavaWorld' ? 0.1 : 1;
    let pressure = Math.pow(10, rng.gauss(0, 0.7)) * Math.pow(p.mE, 1.4) * volatile / stripping;
    if (type === 'iceWorld' || type === 'dwarf') pressure *= 0.08;
    let comp: Record<string, number>;
    if (type === 'lavaWorld') comp = { Na: 0.4, SO2: 0.3, O2: 0.15, CO2: 0.15 };
    else if (tEq > 330) {
      comp = { CO2: rng.float(0.8, 0.97), N2: rng.float(0.02, 0.15), SO2: rng.float(0, 0.002), H2O: rng.float(0, 0.001) };
      pressure *= rng.float(5, 60); // runaway greenhouse outgassing
    } else if (tEq > 200) {
      comp = { N2: rng.float(0.6, 0.95), CO2: rng.logUniform(2e-4, 0.2), Ar: rng.float(0.005, 0.02), H2O: rng.float(0.001, 0.02) };
    } else if (tEq > 70) {
      comp = rng.chance(0.5) ? { CO2: 0.95, N2: 0.03, Ar: 0.02 } : { N2: 0.95, CH4: rng.float(0.01, 0.06), H2: 0.001 };
      if ((comp.CO2 ?? 0) > 0.5) pressure *= 0.05;
    } else {
      comp = { N2: 0.97, CH4: 0.02, CO: 0.01 };
    }
    const mm = meanMolar(comp);
    // Retain each species individually
    for (const g of Object.keys(comp)) if (retain(GAS_MOLAR[g] ?? 30) < 6 / stripping) delete comp[g];
    comp = normalize(Object.keys(comp).length ? comp : { CO2: 1 });
    const greenhouse = greenhouseWarming(tEq, pressure, comp);
    const haze = (comp.CH4 ?? 0) > 0.01 ? clamp(pressure, 0, 1) : 0;
    dust = pressure < 0.05 && pressure > 0.001 ? rng.float(0.3, 0.9) : 0;
    const tS = tEq + greenhouse;
    const water = (comp.H2O ?? 0) > 0 || type === 'oceanWorld';
    atmosphere = {
      pressure,
      composition: comp,
      meanMolar: mm,
      scaleHeight: (K_B * tS) / (meanMolar(comp) * AMU * gravity),
      greenhouse,
      cloudCover: clamp((water ? 0.35 + 0.5 * rng.next() : 0.1 * rng.next()) + ((comp.CO2 ?? 0) > 0.8 && pressure > 20 ? 0.9 : 0), 0, 1),
      cloudType: (comp.CO2 ?? 0) > 0.8 && pressure > 20 ? 'sulfuric acid' : (comp.CH4 ?? 0) > 0.01 ? 'methane and tholin haze' : water ? 'water' : 'thin carbon dioxide ice',
      windSpeed: clamp(5 + 30 * Math.sqrt(pressure) * (tidallyLocked ? 2.5 : 1) * rng.float(0.5, 1.5), 1, 200),
      scatterColor: skyColor(comp, pressure, haze, dust),
      haze,
    };
  }
  if (atmosphere && atmosphere.pressure < 1e-4 && type !== 'gasGiant') atmosphere = undefined;

  const greenhouse = atmosphere?.greenhouse ?? 0;
  const tSurface = tEq + greenhouse + (type === 'lavaWorld' ? 150 : 0) + tidalHeating * 3;
  const thermalInertia = atmosphere ? 1 + 5 * Math.sqrt(atmosphere.pressure) : 0.4;
  const tSwing = (tidallyLocked && p.kind === 'planet' ? tSurface * 0.8 : tSurface * 0.35) / thermalInertia;

  // Hydrosphere
  const Pbar = atmosphere?.pressure ?? 0;
  const tBoil = Pbar > 0.006 ? 373 * Math.pow(Pbar, 0.045) : 273;
  let oceanFraction = 0;
  let iceFraction = 0;
  const wet = type === 'oceanWorld' || ((atmosphere?.composition.H2O ?? 0) > 0) || type === 'iceWorld';
  if (wet && Pbar > 0.006 && tSurface > 273 && tSurface < tBoil) oceanFraction = type === 'oceanWorld' ? rng.float(0.92, 1) : rng.float(0.1, 0.8);
  if (wet && tSurface < 290) iceFraction = clamp((290 - tSurface) / 80, 0.05, 1);
  if (type === 'iceWorld' || type === 'dwarf') iceFraction = Math.max(iceFraction, tSurface < 180 ? rng.float(0.6, 1) : 0.1);

  // Radiation environment (mSv/yr)
  const column = Pbar > 0 ? (Pbar * 1e5) / gravity / 10 : 0; // g/cm^2
  const gcr = 660;
  const magShield = 1 / (1 + magneticField / 30);
  const stellarParticles = 400 * (1 + 8 * p.stellarActivity) * (p.flux / 1361);
  const beltDose = p.kind === 'moon' && p.parentField && p.parentField > 100 ? 2e6 * (p.parentField / 420) * Math.pow((p.parentRadius * 6) / p.orbit.a, 3) : 0;
  const radiation =
    0.5 * gcr * Math.exp(-column / 150) + stellarParticles * magShield * Math.exp(-column / 20) + beltDose * Math.exp(-column / 50);
  const orbitRadiation = gcr + stellarParticles * 0.5 + beltDose + (p.kind === 'planet' && magneticField > 100 ? 5e4 * (magneticField / 420) : 0);

  // Geology
  const surfaceMat =
    type === 'lavaWorld' ? 'molten basalt' :
      type === 'iceWorld' ? (tSurface < 60 ? 'nitrogen and methane ice' : 'water ice') :
        type === 'dwarf' ? (iceFraction > 0.5 ? 'dirty water ice' : 'regolith') :
          type === 'oceanWorld' ? 'basaltic seafloor under global ocean' :
            type === 'gasGiant' || type === 'iceGiant' || type === 'subNeptune' ? 'no solid surface' :
              ironFraction > 0.45 ? 'iron-rich basalt' : rng.pick(['basaltic', 'granitic', 'regolith', 'carbon-rich silicate']);
  const tectonics: Geology['tectonics'] =
    p.mE > 0.4 && p.mE < 6 && activity > 0.45 && (oceanFraction > 0.1 || iceFraction > 0) ? 'plate' : activity > 0.15 ? 'stagnant-lid' : 'none';
  const volcanism: Geology['volcanism'] = activity > 0.85 || tidalHeating > 1 ? 'extreme' : activity > 0.55 ? 'active' : activity > 0.25 ? 'dormant' : 'none';
  const features: string[] = [];
  const pool: string[] = [];
  if (!atmosphere || Pbar < 0.05) pool.push('heavily cratered highlands', 'multi-ring impact basin', 'ray craters');
  if (volcanism !== 'none') pool.push('shield volcanoes', 'lava plains', 'volcanic calderas');
  if (volcanism === 'extreme') pool.push('active lava lakes', 'sulfur plumes');
  if (tectonics === 'plate') pool.push('mid-ocean ridges', 'folded mountain belts', 'subduction trenches');
  if (tectonics === 'stagnant-lid') pool.push('rift valleys', 'wrinkle ridges', 'coronae');
  if (iceFraction > 0.3) pool.push('cryovolcanic fissures', 'chaos terrain', 'polar ice caps', 'glacial flow lines');
  if (dust > 0.3) pool.push('dune fields', 'dust devil tracks', 'yardangs');
  if (oceanFraction > 0.2) pool.push('continental shelves', 'archipelagos');
  if (tidallyLocked && p.kind === 'planet') pool.push('terminator band', 'permanent night-side ice');
  if (type === 'gasGiant' || type === 'iceGiant' || type === 'subNeptune') pool.push('banded zonal jets', 'long-lived anticyclone', 'polar hexagonal jet');
  while (features.length < 3 && pool.length) {
    const f = pool.splice(rng.int(0, pool.length - 1), 1)[0];
    features.push(f);
  }
  const coreFraction = type === 'gasGiant' ? rng.float(0.1, 0.2) : clamp(Math.cbrt(ironFraction) * 0.8 + rng.gauss(0, 0.03), 0.2, 0.85);
  const coreState: Geology['coreState'] = magneticField > 5 && type !== 'gasGiant' ? 'molten' : activity > 0.2 ? 'partially molten' : type === 'gasGiant' ? 'none' : 'solid';
  const composition: Record<string, number> =
    type === 'iceWorld' || type === 'dwarf'
      ? { 'water ice': 0.55, 'ammonia hydrates': 0.1, 'silicate dust': 0.25, tholins: 0.1 }
      : type === 'lavaWorld'
        ? { basalt: 0.5, 'iron oxides': 0.2, 'sodium silicates': 0.2, sulfur: 0.1 }
        : normalize({
          plagioclase: rng.float(0.2, 0.5),
          pyroxene: rng.float(0.15, 0.35),
          olivine: rng.float(0.05, 0.25),
          'iron oxides': ironFraction * rng.float(0.2, 0.5),
          clays: oceanFraction > 0 || iceFraction > 0 ? rng.float(0.02, 0.15) : 0,
          sulfates: rng.float(0, 0.08),
          carbonates: (atmosphere?.composition.CO2 ?? 0) > 0.1 && oceanFraction > 0 ? rng.float(0.02, 0.1) : 0,
        });

  // Weather
  const precipitation =
    !atmosphere ? 'none' :
      type === 'gasGiant' || type === 'iceGiant' ? 'deep convective storms' :
        (atmosphere.composition.CH4 ?? 0) > 0.01 ? 'methane rain' :
          atmosphere.cloudType === 'sulfuric acid' ? 'sulfuric acid virga' :
            oceanFraction > 0 ? (tSurface < 273 ? 'snow' : 'rain') :
              dust > 0.3 ? 'dust storms' : 'frost deposition';

  // Landing feasibility
  let landable = true;
  let landingNote = 'Suitable for landing.';
  if (type === 'gasGiant' || type === 'iceGiant' || type === 'subNeptune') { landable = false; landingNote = 'No solid surface.'; }
  else if (Pbar > 90) { landable = false; landingNote = `Surface pressure ${Pbar.toFixed(0)} bar exceeds lander rating (90 bar).`; }
  else if (tSurface > 750) { landable = false; landingNote = `Surface temperature ${Math.round(tSurface)} K exceeds lander rating (750 K).`; }
  else if (gravity > 25) { landable = false; landingNote = 'Surface gravity exceeds lander thrust-to-weight.'; }
  else if (oceanFraction > 0.95) { landable = false; landingNote = 'Global liquid ocean: no landing site.'; }

  const biosignature = oceanFraction > 0.2 && tSurface > 260 && tSurface < 330 && Pbar > 0.3 && rng.chance(0.12);
  if (biosignature && atmosphere) {
    atmosphere.composition = normalize({ ...atmosphere.composition, O2: rng.float(0.05, 0.22), CH4: 1.5e-6 });
  }

  return {
    id: p.id,
    name: p.name,
    systemId: p.systemId,
    parentId: p.parentId,
    kind: p.kind,
    type,
    seed: rng.int(0, 2 ** 31 - 1),
    mass,
    radius,
    density,
    gravity,
    escapeVelocity: vEsc,
    orbit: p.orbit,
    rotationPeriod,
    axialTilt,
    tidallyLocked,
    albedo,
    tEq,
    tSurface,
    tSwing,
    atmosphere,
    magneticField,
    radiation,
    orbitRadiation,
    geology: {
      activity,
      tidalHeating,
      tectonics,
      volcanism,
      surface: surfaceMat,
      features,
      coreFraction,
      coreState,
      ironFraction,
      quakeRate: activity * 8 + tidalHeating * 20,
      composition,
    },
    oceanFraction,
    iceFraction,
    weather: { precipitation, storms: atmosphere ? clamp(atmosphere.windSpeed / 150, 0, 1) : 0, dust },
    moons: [],
    landable,
    landingNote,
    biosignature,
    palette: bodyPalette(type, tSurface, ironFraction, iceFraction, oceanFraction, rng),
  };
}

function bodyPalette(type: BodyType, T: number, iron: number, ice: number, ocean: number, rng: RNG): [number, number, number][] {
  const jitter = (c: [number, number, number]): [number, number, number] =>
    [clamp(c[0] + rng.gauss(0, 0.04), 0, 1), clamp(c[1] + rng.gauss(0, 0.04), 0, 1), clamp(c[2] + rng.gauss(0, 0.04), 0, 1)];
  switch (type) {
    case 'gasGiant':
      if (T > 1100) return [jitter([0.25, 0.18, 0.15]), jitter([0.45, 0.3, 0.2]), jitter([0.7, 0.35, 0.2])];
      if (T > 300) return [jitter([0.6, 0.55, 0.65]), jitter([0.75, 0.7, 0.62]), jitter([0.5, 0.45, 0.4])];
      return [jitter([0.8, 0.7, 0.55]), jitter([0.65, 0.48, 0.32]), jitter([0.9, 0.86, 0.78])];
    case 'iceGiant':
    case 'subNeptune':
      return [jitter([0.45, 0.7, 0.85]), jitter([0.35, 0.55, 0.8]), jitter([0.7, 0.85, 0.9])];
    case 'lavaWorld':
      return [jitter([0.12, 0.1, 0.1]), jitter([0.25, 0.15, 0.1]), [1.0, 0.45, 0.1]];
    case 'iceWorld':
    case 'dwarf':
      return ice > 0.5 ? [jitter([0.85, 0.85, 0.88]), jitter([0.7, 0.62, 0.55]), jitter([0.55, 0.45, 0.4])] : [jitter([0.45, 0.42, 0.4]), jitter([0.6, 0.58, 0.55]), jitter([0.3, 0.28, 0.27])];
    case 'oceanWorld':
      return [jitter([0.05, 0.15, 0.35]), jitter([0.35, 0.4, 0.3]), jitter([0.9, 0.92, 0.95])];
    default: {
      const base: [number, number, number] = iron > 0.42 ? [0.55, 0.3, 0.2] : rng.pick([[0.5, 0.45, 0.4], [0.55, 0.42, 0.3], [0.42, 0.4, 0.38], [0.6, 0.5, 0.35]] as [number, number, number][]);
      return [jitter(base), jitter([base[0] * 0.7, base[1] * 0.7, base[2] * 0.7]), ocean > 0 ? [0.06, 0.18, 0.38] : jitter([0.8, 0.78, 0.74])];
    }
  }
}

/** Flatten planets + moons. */
export function allBodies(bodies: Body[]): Body[] {
  const out: Body[] = [];
  for (const b of bodies) {
    out.push(b);
    for (const m of b.moons) out.push(m);
  }
  return out;
}

export function describeBody(b: Body): string {
  const t: Record<BodyType, string> = {
    rocky: 'rocky planet', superEarth: 'super-Earth', oceanWorld: 'ocean world', lavaWorld: 'lava world', iceWorld: 'icy world',
    dwarf: 'dwarf body', subNeptune: 'sub-Neptune', iceGiant: 'ice giant', gasGiant: 'gas giant', belt: 'asteroid belt',
  };
  return b.kind === 'moon' ? `${t[b.type]} (moon)` : t[b.type];
}

export const MSUN_KG = M_SUN;
export const DAY_S = DAY;

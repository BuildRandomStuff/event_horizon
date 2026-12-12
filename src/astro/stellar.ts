/**
 * Stellar astrophysics: initial mass function, main-sequence relations, simple
 * post-main-sequence evolution and compact remnants (white dwarfs, neutron
 * stars, black holes) plus brown dwarf cooling. The relations are standard
 * textbook fits, so every star in the game has mutually consistent mass,
 * radius, luminosity, temperature, age and spectral classification.
 */
import { RNG } from '../core/rng';
import { C, G, L_SUN, M_SUN, R_SUN, SIGMA_SB, T_SUN, YEAR, clamp, lerp } from '../core/units';

export type StarKind =
  | 'main'
  | 'subgiant'
  | 'giant'
  | 'supergiant'
  | 'whiteDwarf'
  | 'neutronStar'
  | 'blackHole'
  | 'brownDwarf';

export interface PulsarProps {
  period: number; // s
  pdot: number; // s/s
  B: number; // surface dipole field, gauss
  dm: number; // dispersion measure pc cm^-3 (filled in by galaxy from distance)
  charAge: number; // yr
  edot: number; // spin-down luminosity, W
  active: boolean; // above the death line
  glitchy: boolean; // intrinsically glitching (young pulsars, magnetars)
  magnetar: boolean;
}

export interface BlackHoleProps {
  spin: number; // dimensionless a*
  rs: number; // Schwarzschild radius, m
  accretionRate: number; // Msun / yr
  accretionLum: number; // W
  diskInner: number; // m (ISCO)
  diskOuter: number; // m
}

export interface Star {
  id: string;
  name: string;
  kind: StarKind;
  mass: number; // Msun (current)
  initialMass: number; // Msun
  radius: number; // Rsun
  luminosity: number; // Lsun (bolometric)
  temperature: number; // K effective
  age: number; // Gyr
  metallicity: number; // [Fe/H]
  spectral: string;
  color: [number, number, number];
  absMag: number; // bolometric absolute magnitude
  rotationPeriod: number; // days
  flareActivity: number; // 0..1
  magneticField: number; // surface field, gauss
  remnantAge?: number; // Gyr since remnant formation
  planetaryNebula?: boolean;
  pulsar?: PulsarProps;
  blackHole?: BlackHoleProps;
  /** Orbit of a companion around the primary (binary systems). */
  companionOrbit?: { a: number; e: number; period: number; inclination: number; phase: number };
}

/** Kroupa (2001) broken power-law IMF sampled by inverse transform per segment. */
export function sampleIMF(rng: RNG): number {
  // segments: [m0, m1, alpha, relative weight]. Weights integrate the IMF over each segment.
  const segs: [number, number, number, number][] = [
    [0.012, 0.08, 0.3, 0.31],
    [0.08, 0.5, 1.3, 0.48],
    [0.5, 1.0, 2.3, 0.12],
    [1.0, 8.0, 2.3, 0.084],
    [8.0, 60.0, 2.3, 0.006],
  ];
  let r = rng.next() * segs.reduce((s, x) => s + x[3], 0);
  let seg = segs[segs.length - 1];
  for (const s of segs) {
    r -= s[3];
    if (r <= 0) {
      seg = s;
      break;
    }
  }
  const [m0, m1, a] = seg;
  const k = 1 - a;
  const u = rng.next();
  return Math.pow(Math.pow(m0, k) + u * (Math.pow(m1, k) - Math.pow(m0, k)), 1 / k);
}

/** Zero-age-ish main-sequence relations (solar units) and lifetime in Gyr. */
export function mainSequence(M: number): { L: number; R: number; T: number; lifetime: number } {
  let L: number;
  if (M < 0.43) L = 0.23 * Math.pow(M, 2.3);
  else if (M < 2) L = Math.pow(M, 4);
  else if (M < 55) L = 1.4 * Math.pow(M, 3.5);
  else L = 32000 * M;
  const R = M < 1 ? Math.pow(M, 0.8) : Math.pow(M, 0.57);
  const T = T_SUN * Math.pow(L / (R * R), 0.25);
  const lifetime = Math.max(0.003, (10 * M) / L);
  return { L, R, T, lifetime };
}

/** Radius (Rsun) from luminosity (Lsun) and temperature (K) via Stefan–Boltzmann. */
export function radiusFromLT(L: number, T: number): number {
  return Math.sqrt(L) * Math.pow(T_SUN / T, 2);
}

/** Temperature (K) from luminosity (Lsun) and radius (Rsun). */
export function tempFromLR(L: number, R: number): number {
  return T_SUN * Math.pow(L / (R * R), 0.25);
}

/** White dwarf radius from Nauenberg's mass–radius relation (Rsun). */
export function whiteDwarfRadius(M: number): number {
  const m = Math.min(M, 1.42);
  return 0.0127 * Math.pow(m, -1 / 3) * Math.sqrt(Math.max(0.02, 1 - Math.pow(m / 1.44, 4 / 3)));
}

/** Initial–final mass relation for white dwarfs (Cummings et al.-like linear fit). */
export function whiteDwarfMass(Minit: number): number {
  return clamp(0.109 * Minit + 0.394, 0.5, 1.38);
}

export function schwarzschildRadius(massSun: number): number {
  return (2 * G * massSun * M_SUN) / (C * C);
}

/** Pulsar spin evolution with magnetic dipole braking (braking index 3). */
export function pulsarSpin(P0: number, Bgauss: number, ageYr: number): { P: number; Pdot: number } {
  const k = Math.pow(Bgauss / 3.2e19, 2); // P*Pdot = (B/3.2e19)^2
  const P = Math.sqrt(P0 * P0 + 2 * k * ageYr * YEAR);
  return { P, Pdot: k / P };
}

export function pulsarDerived(P: number, Pdot: number) {
  const I = 1e38; // kg m^2, canonical NS moment of inertia
  const edot = (4 * Math.PI * Math.PI * I * Pdot) / (P * P * P);
  const charAge = P / (2 * Pdot) / YEAR;
  const B = 3.2e19 * Math.sqrt(P * Pdot);
  // Death line (Chen & Ruderman style): B/P^2 > 0.17e12 G s^-2
  const active = B / (P * P) > 0.17e12;
  return { edot, charAge, B, active };
}

export function spectralClass(T: number, kind: StarKind): string {
  if (kind === 'whiteDwarf') return `DA${clamp(50400 / T, 0.5, 9.5).toFixed(1)}`;
  if (kind === 'neutronStar') return 'NS';
  if (kind === 'blackHole') return 'BH';
  const bins: [string, number, number][] = [
    ['O', 30000, 52000],
    ['B', 10000, 30000],
    ['A', 7500, 10000],
    ['F', 6000, 7500],
    ['G', 5200, 6000],
    ['K', 3700, 5200],
    ['M', 2400, 3700],
    ['L', 1300, 2400],
    ['T', 550, 1300],
    ['Y', 200, 550],
  ];
  let letter = 'Y';
  let sub = 9;
  for (const [l, lo, hi] of bins) {
    if (T >= lo) {
      letter = l;
      sub = clamp(Math.floor((10 * (hi - T)) / (hi - lo)), 0, 9);
      break;
    }
  }
  const lum =
    kind === 'main' ? 'V' : kind === 'subgiant' ? 'IV' : kind === 'giant' ? 'III' : kind === 'supergiant' ? 'Ib' : '';
  return `${letter}${sub}${lum}`;
}

/** Approximate sRGB color of a blackbody (Tanner Helland fit), components 0..1. */
export function blackbodyColor(T: number): [number, number, number] {
  const t = clamp(T, 1000, 40000) / 100;
  let r: number, g: number, b: number;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }
  // Very cool objects (brown dwarfs) glow deep red/magenta.
  if (T < 1000) {
    const k = clamp(T / 1000, 0.2, 1);
    return [0.55 * k, 0.12 * k, 0.12 * k];
  }
  return [clamp(r, 0, 255) / 255, clamp(g, 0, 255) / 255, clamp(b, 0, 255) / 255];
}

/** Bolometric absolute magnitude. */
export function absoluteMagnitude(Lsun: number): number {
  return 4.74 - 2.5 * Math.log10(Math.max(Lsun, 1e-12));
}

/** Apparent magnitude at distance d (light-years). */
export function apparentMagnitude(absMag: number, dLy: number): number {
  const pc = Math.max(dLy, 1e-6) / 3.2616;
  return absMag + 5 * Math.log10(pc / 10);
}

/** Wien peak wavelength in nm. */
export function wienPeakNm(T: number): number {
  return (2.897771955e-3 / T) * 1e9;
}

/**
 * Build a physically consistent star from an initial mass and an age.
 * Deterministic for a given RNG state.
 */
export function evolveStar(id: string, name: string, Minit: number, ageGyr: number, rng: RNG): Star {
  const metallicity = clamp(rng.gauss(-0.05 - 0.04 * ageGyr, 0.22), -1.5, 0.5);
  const base: Omit<Star, 'kind' | 'mass' | 'radius' | 'luminosity' | 'temperature' | 'spectral' | 'color' | 'absMag'> = {
    id,
    name,
    initialMass: Minit,
    age: ageGyr,
    metallicity,
    rotationPeriod: 25,
    flareActivity: 0,
    magneticField: 1,
  };

  let kind: StarKind;
  let mass = Minit;
  let L: number;
  let R: number;
  let T: number;
  const extra: Partial<Star> = {};

  if (Minit < 0.075) {
    // Brown dwarf: cools forever.
    kind = 'brownDwarf';
    R = 0.1 * (1 + 0.15 * rng.gauss()) * Math.pow(Math.max(ageGyr, 0.05), -0.08);
    L = 1e-4 * Math.pow(Minit / 0.05, 2.6) * Math.pow(Math.max(ageGyr, 0.01), -1.3);
    T = tempFromLR(L, R);
    extra.rotationPeriod = rng.float(0.1, 0.5);
    extra.magneticField = rng.logUniform(100, 3000);
  } else {
    const ms = mainSequence(Minit);
    const f = ageGyr / ms.lifetime;
    if (f < 1) {
      kind = 'main';
      L = ms.L * (0.75 + 0.55 * f);
      R = ms.R * (0.9 + 0.25 * f);
      T = tempFromLR(L, R);
      // Young and low-mass stars spin faster and flare more (gyrochronology-like).
      extra.rotationPeriod = clamp(
        (Minit < 0.5 ? 10 : 25) * Math.sqrt(Math.max(ageGyr, 0.01) / 4.6) * Math.pow(Minit, -0.5),
        0.3,
        150,
      );
      extra.flareActivity = clamp((Minit < 0.5 ? 0.8 : 0.25) * Math.exp(-ageGyr / (Minit < 0.5 ? 8 : 1.5)), 0, 1);
      extra.magneticField = Minit < 0.5 ? rng.logUniform(300, 4000) : rng.logUniform(0.5, 20);
    } else if (f < 1.12) {
      const g = (f - 1) / 0.12;
      if (Minit < 8) {
        kind = g < 0.12 ? 'subgiant' : 'giant';
        const Lg = 30 * Minit * Minit * (1 + 30 * g * g);
        const Tg = 4800 - 1300 * g + 200 * Math.log10(Minit);
        if (g < 0.12) {
          const s = g / 0.12;
          L = lerp(ms.L * 1.3, Lg, s);
          T = lerp(ms.T * 0.95, Tg, s);
        } else {
          L = Lg;
          T = Tg;
        }
        R = radiusFromLT(L, T);
        mass = Minit * (1 - 0.15 * g); // red giant branch mass loss
        extra.rotationPeriod = 100 + 400 * g;
      } else {
        kind = 'supergiant';
        L = Math.max(1e4, ms.L * 1.5);
        T = g < 0.3 ? lerp(ms.T, 12000, g / 0.3) : lerp(12000, 3600, Math.min(1, (g - 0.3) / 0.3));
        R = radiusFromLT(L, T);
        mass = Minit * (1 - 0.3 * g);
        extra.rotationPeriod = 300 + 2000 * g;
      }
    } else {
      // Compact remnant.
      const remnantAge = Math.max(1e-6, ageGyr - 1.12 * ms.lifetime);
      extra.remnantAge = remnantAge;
      if (Minit < 8) {
        kind = 'whiteDwarf';
        mass = whiteDwarfMass(Minit);
        R = whiteDwarfRadius(mass);
        L = Math.min(100, 3e-4 * (mass / 0.6) * Math.pow(remnantAge, -1.4));
        T = tempFromLR(L, R);
        extra.planetaryNebula = remnantAge < 3e-5;
        extra.rotationPeriod = rng.logUniform(0.01, 3);
        extra.magneticField = rng.chance(0.15) ? rng.logUniform(1e6, 1e9) : rng.logUniform(1, 1e4);
      } else if (Minit < 22) {
        kind = 'neutronStar';
        mass = clamp(rng.gauss(1.4, 0.15), 1.17, 2.1);
        R = (rng.float(11, 13) * 1000) / R_SUN;
        const ageYr = remnantAge * 1e9;
        const T6 = ageYr < 1e6 ? 1.0 * Math.pow(Math.max(ageYr, 100) / 1e5, -0.1) : 1.0 * Math.pow(1e6 / 1e5, -0.1) * Math.pow(ageYr / 1e6, -0.8);
        T = clamp(T6 * 1e6, 5e3, 3e6);
        L = (4 * Math.PI * Math.pow(R * R_SUN, 2) * SIGMA_SB * Math.pow(T, 4)) / L_SUN;
        const P0 = rng.logUniform(0.02, 0.4);
        const B0 = Math.pow(10, rng.gauss(12.3, 0.45));
        const { P, Pdot } = pulsarSpin(P0, B0, ageYr);
        const d = pulsarDerived(P, Pdot);
        extra.pulsar = {
          period: P,
          pdot: Pdot,
          B: d.B,
          dm: 0,
          charAge: d.charAge,
          edot: d.edot,
          active: d.active,
          glitchy: d.charAge < 1e5,
          magnetar: false,
        };
        extra.rotationPeriod = P / 86400;
        extra.magneticField = d.B;
      } else {
        kind = 'blackHole';
        mass = clamp(Minit * rng.float(0.22, 0.45), 3.5, 40);
        R = schwarzschildRadius(mass) / R_SUN;
        L = 0;
        T = 0;
        const rs = schwarzschildRadius(mass);
        const spin = rng.float(0, 0.95);
        extra.blackHole = {
          spin,
          rs,
          accretionRate: 0,
          accretionLum: 0,
          diskInner: iscoRadius(rs, spin),
          diskOuter: rs * 60,
        };
      }
    }
  }

  const color = kind === 'blackHole' ? ([0, 0, 0] as [number, number, number]) : blackbodyColor(T);
  return {
    ...base,
    ...extra,
    kind,
    mass,
    radius: R,
    luminosity: L,
    temperature: T,
    spectral: spectralClass(T, kind),
    color,
    absMag: absoluteMagnitude(L || 1e-12),
  } as Star;
}

/** Innermost stable circular orbit for a Kerr black hole (prograde), meters. */
export function iscoRadius(rs: number, a: number): number {
  const z1 = 1 + Math.cbrt(1 - a * a) * (Math.cbrt(1 + a) + Math.cbrt(1 - a));
  const z2 = Math.sqrt(3 * a * a + z1 * z1);
  const rg = rs / 2;
  return rg * (3 + z2 - Math.sqrt((3 - z1) * (3 + z1 + 2 * z2)));
}

/** Radiative efficiency of a thin disk around a Kerr black hole. */
export function accretionEfficiency(rs: number, a: number): number {
  const r = iscoRadius(rs, a) / (rs / 2);
  return 1 - Math.sqrt(1 - 2 / (3 * r));
}

/** Habitable zone boundaries (AU), Kopparapu-style conservative scaling. */
export function habitableZone(Lsun: number): { inner: number; outer: number } {
  return { inner: Math.sqrt(Lsun / 1.1), outer: Math.sqrt(Lsun / 0.53) };
}

/** Frost line (AU). */
export function frostLine(Lsun: number): number {
  return 2.7 * Math.sqrt(Math.max(Lsun, 1e-5));
}

/** Physical summary strings used by the science UI and ELIAS. */
export function describeStar(s: Star): string {
  switch (s.kind) {
    case 'main':
      return `${s.spectral} main-sequence star`;
    case 'subgiant':
      return `${s.spectral} subgiant leaving the main sequence`;
    case 'giant':
      return `${s.spectral} red giant`;
    case 'supergiant':
      return `${s.spectral} supergiant`;
    case 'whiteDwarf':
      return `${s.spectral} white dwarf${s.planetaryNebula ? ' inside a young planetary nebula' : ''}`;
    case 'neutronStar':
      return s.pulsar?.magnetar ? 'magnetar' : s.pulsar?.active ? 'radio pulsar' : 'radio-quiet neutron star';
    case 'blackHole':
      return s.blackHole && s.blackHole.accretionRate > 0 ? 'accreting stellar-mass black hole' : 'quiescent black hole';
    case 'brownDwarf':
      return `${s.spectral} brown dwarf`;
  }
}

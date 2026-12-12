/**
 * Story anchors: hand-placed systems injected into the procedural galaxy.
 * Their stars still obey the same stellar physics; only their initial mass,
 * age and position are fixed so the campaign geography is stable.
 * Coordinates are light-years in the Kepler Reach frame (Halcyon at origin,
 * galactic plane = x–z, +y = galactic north).
 */
import type { V3 } from '../core/vec';

export interface StationInfo {
  name: string;
  kind: 'hub' | 'observatory' | 'depot' | 'waystation' | 'array';
  services: ('dock' | 'refuel' | 'repair' | 'market' | 'shipyard' | 'archive')[];
  description: string;
  monitors?: string[]; // pulsar anchor ids in the observatory timing programme
  bodyHint?: 'rocky' | 'giant' | 'moon' | 'any';
}

export interface Anchor {
  id: string;
  name: string;
  pos: V3;
  /** Initial mass (Msun) and age (Gyr) of the primary; evolution decides the rest. */
  mass: number;
  age: number;
  companion?: { mass: number; aAU: number };
  station?: StationInfo;
  special?: 'choir' | 'xrb' | 'hvs' | 'magnetar' | 'pn' | 'rogue' | 'ob';
  pulsar?: { period: number; pdot: number; magnetar?: boolean; glitchy?: boolean };
  minPlanets?: number;
  needLandable?: boolean;
  lore: string;
  velocity?: V3; // km/s, for kinematic clues
}

export const ANCHORS: Anchor[] = [
  {
    id: 'halcyon', name: 'Tamsin', pos: [0, 0, 0], mass: 0.78, age: 4.1, minPlanets: 4, needLandable: true,
    station: {
      name: 'Halcyon Station', kind: 'hub', services: ['dock', 'refuel', 'repair', 'market', 'shipyard', 'archive'],
      description: 'Headquarters of the Kepler Reach Survey Authority. Sixty thousand people, three agricultural rings, and a timing programme that has been quietly reporting nonsense for a year.',
      monitors: ['psr-k0731'], bodyHint: 'rocky',
    },
    lore: 'Settled 2361. Tamsin is an old, quiet orange dwarf; the reason the Survey Authority chose it.',
  },
  {
    id: 'ilmari', name: 'Ilmari', pos: [18, 3, -14], mass: 0.92, age: 6.5, minPlanets: 3,
    station: {
      name: 'Varga Deep Field Observatory', kind: 'observatory', services: ['dock', 'refuel', 'archive'],
      description: 'A 40-metre segmented optical telescope and a 300-metre radio dish in a halo orbit. Director: Dr. Aino Varga.',
      monitors: ['psr-k0731', 'psr-k1104'], bodyHint: 'giant',
    },
    lore: 'First observatory to file a formal anomaly report (2478-11-02).',
  },
  {
    id: 'pells-rest', name: "Pell's Rest", pos: [-22, -4, -30], mass: 0.5, age: 8.0, minPlanets: 3,
    station: {
      name: 'Okonkwo Radio Array', kind: 'array', services: ['dock', 'refuel', 'archive'],
      description: 'Two hundred dishes spread across the far side of a tidally locked moon, shielded from the red dwarf’s flares. Chief engineer: Chidi Okonkwo.',
      monitors: ['psr-k1104', 'psr-k0219', 'psr-k0731', 'sgr-k1'], bodyHint: 'moon',
    },
    lore: 'Flare-prone M dwarf. The array sits in permanent shadow.',
  },
  {
    id: 'corvane', name: 'Corvane', pos: [35, 6, -48], mass: 1.35, age: 2.2, companion: { mass: 0.7, aAU: 38 }, minPlanets: 3,
    station: {
      name: 'Lindqvist Station', kind: 'hub', services: ['dock', 'refuel', 'repair', 'market', 'shipyard', 'archive'],
      description: 'Commercial shipyard and the Reach’s second-largest settlement. Builds most of the frontier’s survey hulls.',
      monitors: ['psr-k1622', 'psr-k0731', 'psr-k0908'], bodyHint: 'any',
    },
    lore: 'Wide binary: an F-type primary and an orange companion 38 AU out.',
  },
  {
    id: 'mirren', name: 'Mirren', pos: [-10, 10, -75], mass: 0.68, age: 5.0, minPlanets: 3,
    station: {
      name: 'Saldanha Observatory', kind: 'observatory', services: ['dock', 'refuel', 'archive'],
      description: 'Interferometric radio observatory run by a staff of nine. Director: Dr. Inês Saldanha.',
      monitors: ['psr-k0219', 'psr-k0908'], bodyHint: 'rocky',
    },
    lore: 'Its archive goes back to 2402 and nobody has ever deleted anything.',
  },
  {
    id: 'ostrava', name: 'Ostrava Reach', pos: [60, -8, -110], mass: 1.0, age: 3.8, minPlanets: 4, needLandable: true,
    station: {
      name: 'Meridian Pulsar Timing Facility', kind: 'observatory', services: ['dock', 'refuel', 'repair', 'archive'],
      description: 'The most precise timing array in human space: hydrogen-maser and optical-lattice clocks, three dishes, one stubborn director (Dr. Tomasz Weller).',
      monitors: ['psr-k0908', 'psr-k1450', 'psr-k1622'], bodyHint: 'rocky',
    },
    lore: 'Closest established facility to the region later called the Veil.',
  },
  {
    id: 'brightwater', name: 'Brightwater', pos: [20, 0, -160], mass: 2.1, age: 0.4, minPlanets: 2,
    station: {
      name: 'Kirchhoff Relay', kind: 'depot', services: ['dock', 'refuel', 'repair', 'market', 'archive'],
      description: 'Automated fuel depot and comm relay. Population: four maintenance technicians and a cat. Its navigation receiver has logged pulsar arrival times for eleven years.',
      monitors: ['psr-k0908', 'psr-k2011'], bodyHint: 'giant',
    },
    lore: 'Young A-type star. Deuterium is skimmed from an inner gas giant.',
  },
  {
    id: 'ashfall', name: 'Ashfall', pos: [5, 4, -210], mass: 0.3, age: 9.0, minPlanets: 2,
    station: {
      name: 'Thorne Waystation', kind: 'waystation', services: ['dock', 'refuel', 'repair', 'archive'],
      description: 'The last crewed outpost before the Veil. Built in 2440 for a survey that was cancelled; nobody ever switched off its automated timing programme.',
      monitors: ['psr-k2011', 'psr-k1450'], bodyHint: 'any',
    },
    lore: 'Beyond Ashfall the charts are seventy years old.',
  },
  {
    id: 'veil-core', name: 'The Choir', pos: [0, 2, -280], mass: 0, age: 10, special: 'choir',
    lore: 'Centre of the Veil molecular cloud. Nothing here appears in any optical catalogue.',
  },
  {
    id: 'corwin-x1', name: 'Corwin X-1', pos: [-60, 8, -100], mass: 30, age: 0.009, companion: { mass: 12, aAU: 0.15 }, special: 'xrb',
    lore: 'Bright X-ray binary: a stellar-mass black hole stripping a blue companion.',
  },
  {
    id: 'lantern', name: 'The Lantern', pos: [50, 15, -60], mass: 2.4, age: 0.0, special: 'pn',
    lore: 'A young planetary nebula around a hot white dwarf.',
  },
  {
    id: 'kestrel', name: 'Kestrel', pos: [30, 10, -200], mass: 1.05, age: 3.0, special: 'hvs', velocity: [3110, 830, 8280],
    lore: 'A sun-like star moving at nearly 9,000 km/s. Catalogued in 2391 as a probable measurement error.',
  },
  {
    id: 'cindral', name: 'Cindral', pos: [-80, 20, -200], mass: 28, age: 0.0012, special: 'ob',
    lore: 'An O-type star ionising the Cindral emission nebula.',
  },
  {
    id: 'wanderer', name: 'Wanderer', pos: [-15, -6, -45], mass: 0, age: 4.5, special: 'rogue',
    lore: 'A free-floating planet with no star, warmed only by its own interior.',
  },
  {
    id: 'ember', name: 'Ember', pos: [12, -3, -35], mass: 0.055, age: 1.2, minPlanets: 1,
    lore: 'A nearby T-type brown dwarf with a small retinue of moons.',
  },
  // Pulsars (neutron stars). Periods/derivatives are typical of their classes.
  { id: 'psr-k0731', name: 'PSR K0731−12', pos: [40, -20, 25], mass: 12, age: 1.0, pulsar: { period: 0.0053, pdot: 2.1e-20 }, lore: 'Recycled millisecond pulsar. A superb clock.' },
  { id: 'psr-k1104', name: 'PSR K1104+03', pos: [-55, 5, 10], mass: 14, age: 0.03, pulsar: { period: 0.714, pdot: 3.2e-15 }, lore: 'Ordinary middle-aged pulsar.' },
  { id: 'psr-k0219', name: 'PSR K0219+44', pos: [-30, 40, -60], mass: 11, age: 1.2, pulsar: { period: 0.0031, pdot: 9.0e-21 }, lore: 'Millisecond pulsar in a wide orbit with a white dwarf.' },
  { id: 'psr-k1622', name: 'PSR K1622−07', pos: [70, -5, -40], mass: 15, age: 0.02, pulsar: { period: 1.24, pdot: 4.4e-15 }, lore: 'Slow pulsar with a broad double-peaked profile.' },
  { id: 'psr-k0908', name: 'PSR K0908+21', pos: [15, 22, -130], mass: 12, age: 1.4, pulsar: { period: 0.0089, pdot: 3.0e-20 }, lore: 'Millisecond pulsar; Meridian’s reference clock.' },
  { id: 'psr-k1450', name: 'PSR K1450−33', pos: [-45, -15, -150], mass: 13, age: 0.05, pulsar: { period: 0.35, pdot: 1.1e-15 }, lore: 'Young pulsar inside an old supernova remnant shell.' },
  { id: 'psr-k2011', name: 'PSR K2011+15', pos: [40, 0, -240], mass: 12, age: 1.1, pulsar: { period: 0.0042, pdot: 1.5e-20 }, lore: 'The pulsar closest to the Veil.' },
  { id: 'sgr-k1', name: 'SGR K−1', pos: [-35, 0, -20], mass: 18, age: 0.012, pulsar: { period: 7.6, pdot: 1.1e-11, magnetar: true, glitchy: true }, special: 'magnetar', lore: 'A magnetar. It glitches, it flares, and it is not the answer.' },
];

export const ANCHOR_BY_ID = new Map(ANCHORS.map((a) => [a.id, a]));

/** Large nebulae and molecular clouds. */
export interface Nebula {
  id: string;
  name: string;
  kind: 'dark' | 'emission' | 'planetary' | 'reflection';
  pos: V3;
  radius: number; // ly
  density: number; // particles per cm^3 (H2 or H)
  temperature: number; // K
  extinction: number; // visual magnitudes through the centre
  color: [number, number, number];
  composition: Record<string, number>;
}

export const NEBULAE: Nebula[] = [
  {
    id: 'veil', name: 'The Veil', kind: 'dark', pos: [0, 2, -280], radius: 9, density: 4000, temperature: 14, extinction: 28,
    color: [0.08, 0.05, 0.04], composition: { H2: 0.71, He: 0.27, CO: 1e-4, dust: 0.01 },
  },
  {
    id: 'cindral-neb', name: 'Cindral Nebula', kind: 'emission', pos: [-80, 20, -200], radius: 6, density: 300, temperature: 9000, extinction: 1.5,
    color: [0.95, 0.3, 0.35], composition: { 'H II': 0.9, He: 0.09, 'O III': 3e-4, 'N II': 1e-4 },
  },
  {
    id: 'lantern-neb', name: 'Lantern Nebula', kind: 'planetary', pos: [50, 15, -60], radius: 0.6, density: 1500, temperature: 11000, extinction: 0.2,
    color: [0.3, 0.9, 0.8], composition: { 'H II': 0.85, He: 0.13, 'O III': 8e-4, 'N II': 3e-4 },
  },
  {
    id: 'hollow', name: 'Hollow Cloud', kind: 'dark', pos: [-40, -12, -120], radius: 4, density: 900, temperature: 18, extinction: 7,
    color: [0.07, 0.06, 0.05], composition: { H2: 0.72, He: 0.27, CO: 8e-5, dust: 0.01 },
  },
  {
    id: 'meridian-ref', name: 'Meridian Reflection Nebula', kind: 'reflection', pos: [70, 0, -95], radius: 2.5, density: 200, temperature: 40, extinction: 0.8,
    color: [0.35, 0.5, 1.0], composition: { H2: 0.7, He: 0.28, dust: 0.02 },
  },
];

/** The supermassive binary at the heart of the Veil. Masses in Msun. */
export const CHOIR = {
  pos: [0, 2, -280] as V3,
  m1: 1.1e6,
  m2: 0.7e6,
  /** Source-frame orbital period of the binary when Halcyon sees it (days). */
  burstPeriodAtTau0: 30,
  /** Reference time-to-merger (years) at which burstPeriodAtTau0 applies. */
  tau0: 300,
  /** Years before merger at which a third body pumped the binary to high eccentricity. */
  tauMax: 2900,
  eccentricity: 0.9,
};

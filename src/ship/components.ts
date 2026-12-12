/**
 * Spacecraft component catalogue. Every part has mass, power, waste heat,
 * reliability and a grid footprint; specialised fields describe propulsion,
 * storage, shielding, computation and instrumentation. All derived ship
 * performance (delta-v, power balance, thermal balance, structural margin,
 * radiation dose, jump range) is computed from these numbers.
 */

export type Category =
  | 'habitat'
  | 'propulsion'
  | 'drive'
  | 'tank'
  | 'power'
  | 'storage'
  | 'thermal'
  | 'structure'
  | 'science'
  | 'computing'
  | 'comms'
  | 'utility';

export type Propellant = 'methalox' | 'xenon' | 'argon' | 'fusion' | 'water';
export type Material = 'alloy' | 'polymer' | 'electronics' | 'ceramics' | 'spares' | 'regolith' | 'ice' | 'rare-earths';
export type RoomType =
  | 'bridge' | 'lab' | 'observatory' | 'engineering' | 'habitat' | 'core' | 'fab' | 'airlock' | 'hangar' | 'corridor' | 'shelter';
export type InstrumentType =
  | 'spectrometer' | 'magnetometer' | 'radiation' | 'radio' | 'gravimeter' | 'atmosphere' | 'seismic' | 'imaging' | 'xray' | 'photometer';
export type Exterior = 'module' | 'engine' | 'tank' | 'sphereTank' | 'radiator' | 'panel' | 'dish' | 'telescope' | 'truss' | 'reactor' | 'drive' | 'boom' | 'box' | 'antenna' | 'lander';

export interface ComponentDef {
  id: string;
  name: string;
  category: Category;
  w: number;
  h: number;
  mass: number; // kg dry
  power: number; // W: + generated, − consumed when enabled
  heat: number; // W of waste heat when enabled (radiators: negative = rejection capacity)
  mtbf: number; // hours mean time between failures at nominal stress
  strength: number; // N of load it can transmit
  priority: number; // load-shedding priority (lower sheds first)
  cost: Partial<Record<Material, number>>;
  exterior: Exterior;
  description: string;
  room?: RoomType;
  crew?: number;
  thrust?: number; // N
  isp?: number; // s
  propellant?: Propellant;
  tank?: { type: Propellant; capacity: number };
  battery?: number; // J
  solarArea?: number; // m^2 at 32% efficiency
  shielding?: number; // g/cm^2 areal density added to adjacent pressurized rooms
  compute?: number; // TOPS
  dataRate?: number; // bit/s at 1 AU
  instruments?: InstrumentType[];
  aperture?: number; // m (telescopes)
  quality?: number; // 0..1 instrument precision factor
  drive?: { chargeEnergy: number; chargePower: number; rangeLy: number; refMass: number; heatPerJump: number };
  lander?: { dv: number; maxGravity: number; heatShield: boolean };
  heatSink?: number; // J of buffered heat capacity
  fuelBurn?: number; // kg/s of fusion fuel when enabled (reactors)
  cryocooler?: boolean;
  navigation?: number; // jump precision factor
  probes?: number; // probe magazine capacity
  needsExposure?: boolean;
}

const D = (d: ComponentDef) => d;

export const COMPONENTS: ComponentDef[] = [
  // ----- Pressurised modules (the walkable interior) -----
  D({ id: 'bridge', name: 'Command Deck', category: 'habitat', w: 2, h: 1, mass: 7200, power: -3e3, heat: 3e3, mtbf: 60000, strength: 4e6, priority: 9, cost: { alloy: 40, electronics: 30, polymer: 10 }, exterior: 'module', room: 'bridge', crew: 2, navigation: 0.5, description: 'Helm, navigation and communications stations. Every ship needs exactly one.' }),
  D({ id: 'lab', name: 'Science Laboratory', category: 'habitat', w: 2, h: 1, mass: 8400, power: -8e3, heat: 8e3, mtbf: 40000, strength: 3e6, priority: 5, cost: { alloy: 35, electronics: 40, polymer: 15 }, exterior: 'module', room: 'lab', description: 'Sample analysis, mass spectrometry, microscopy and the main science console.' }),
  D({ id: 'observatory', name: 'Observation Deck', category: 'habitat', w: 1, h: 1, mass: 4200, power: -2e3, heat: 2e3, mtbf: 50000, strength: 2.5e6, priority: 4, cost: { alloy: 20, ceramics: 15, electronics: 10 }, exterior: 'module', room: 'observatory', description: 'Fused-silica viewport and telescope control station.' }),
  D({ id: 'engineering', name: 'Engineering Bay', category: 'habitat', w: 2, h: 1, mass: 7600, power: -4e3, heat: 4e3, mtbf: 50000, strength: 4e6, priority: 8, cost: { alloy: 40, electronics: 25 }, exterior: 'module', room: 'engineering', description: 'Power and thermal control, damage control and maintenance access panels.' }),
  D({ id: 'habitat', name: 'Habitation Module', category: 'habitat', w: 2, h: 1, mass: 9800, power: -12e3, heat: 12e3, mtbf: 40000, strength: 3e6, priority: 10, cost: { alloy: 40, polymer: 40 }, exterior: 'module', room: 'habitat', crew: 4, description: 'Bunks, galley, hygiene and the life-support plant (oxygen generation, CO₂ scrubbing).' }),
  D({ id: 'core', name: 'Computer Core', category: 'computing', w: 1, h: 1, mass: 3800, power: -45e3, heat: 45e3, mtbf: 30000, strength: 2e6, priority: 9, cost: { alloy: 15, electronics: 60, 'rare-earths': 10 }, exterior: 'module', room: 'core', compute: 400, description: 'Radiation-hardened compute racks, programming terminal and ELIAS’ maintenance alcove.' }),
  D({ id: 'fab', name: 'Fabrication Shop', category: 'utility', w: 1, h: 1, mass: 5200, power: -20e3, heat: 20e3, mtbf: 25000, strength: 2e6, priority: 3, cost: { alloy: 30, electronics: 25 }, exterior: 'module', room: 'fab', description: 'Metal and polymer additive manufacturing. Builds parts, probes and installation kits from raw materials.' }),
  D({ id: 'airlock', name: 'Airlock & Suitport', category: 'habitat', w: 1, h: 1, mass: 3100, power: -1e3, heat: 1e3, mtbf: 60000, strength: 2.5e6, priority: 6, cost: { alloy: 25, polymer: 5 }, exterior: 'module', room: 'airlock', description: 'EVA access, suit storage and the decontamination cycle.' }),
  D({ id: 'hangar', name: 'Lander Bay', category: 'habitat', w: 2, h: 1, mass: 14000, power: -2e3, heat: 2e3, mtbf: 40000, strength: 3e6, priority: 4, cost: { alloy: 60, ceramics: 20, electronics: 15 }, exterior: 'lander', room: 'hangar', lander: { dv: 6800, maxGravity: 22, heatShield: true }, description: 'Houses the surface lander and a six-wheeled rover. Lander Δv 6.8 km/s with a reusable heat shield.' }),
  D({ id: 'corridor', name: 'Pressurised Truss', category: 'structure', w: 1, h: 1, mass: 1500, power: -200, heat: 200, mtbf: 100000, strength: 3e6, priority: 7, cost: { alloy: 12 }, exterior: 'module', room: 'corridor', description: 'Pressurised connecting tunnel.' }),
  D({ id: 'shelter', name: 'Storm Shelter', category: 'habitat', w: 1, h: 1, mass: 9000, power: -500, heat: 500, mtbf: 100000, strength: 3e6, priority: 7, cost: { alloy: 20, polymer: 60 }, exterior: 'module', room: 'shelter', shielding: 40, description: 'Polyethylene-and-water-lined refuge for solar particle events. 40 g/cm² shielding.' }),

  // ----- Propulsion -----
  D({ id: 'eng-chem', name: 'RS-40 Methalox Engine', category: 'propulsion', w: 1, h: 1, mass: 1800, power: -500, heat: 0, mtbf: 8000, strength: 4e5, priority: 2, cost: { alloy: 20, ceramics: 10 }, exterior: 'engine', thrust: 4.0e5, isp: 375, propellant: 'methalox', description: 'High thrust, low efficiency. For landings, launches and emergency manoeuvres.' }),
  D({ id: 'eng-ion', name: 'HX-9 Ion Thruster Cluster', category: 'propulsion', w: 1, h: 1, mass: 950, power: -180e3, heat: 40e3, mtbf: 30000, strength: 1e5, priority: 2, cost: { alloy: 8, electronics: 20, 'rare-earths': 5 }, exterior: 'engine', thrust: 6, isp: 4200, propellant: 'xenon', description: 'Gridded ion engines: 4,200 s specific impulse at a whisper of thrust.' }),
  D({ id: 'eng-mpd', name: 'MPD-2 Magnetoplasma Engine', category: 'propulsion', w: 1, h: 1, mass: 9000, power: -2.4e6, heat: 6e5, mtbf: 15000, strength: 3e5, priority: 2, cost: { alloy: 40, electronics: 30, 'rare-earths': 15 }, exterior: 'engine', thrust: 80, isp: 12000, propellant: 'argon', description: 'Electromagnetic plasma acceleration. Needs megawatts of electrical power.' }),
  D({ id: 'eng-fusion', name: 'Daedalus-K Fusion Torch', category: 'propulsion', w: 1, h: 1, mass: 26000, power: -1.5e5, heat: 1.2e7, mtbf: 12000, strength: 8e5, priority: 2, cost: { alloy: 120, ceramics: 60, electronics: 40, 'rare-earths': 30 }, exterior: 'engine', thrust: 2.5e5, isp: 300000, propellant: 'fusion', description: 'D–³He direct-fusion torch with a magnetic nozzle: 300,000 s Isp and 250 kN (≈0.05 g on the Asterion). The plasma carries away almost all of its terawatt jet power; 12 MW of coil and neutron heating must be radiated.' }),

  // ----- Interstellar drive -----
  D({ id: 'mdd-2', name: 'Metric Displacement Drive Mk II', category: 'drive', w: 2, h: 3, mass: 38000, power: -8e6, heat: 2.2e6, mtbf: 9000, strength: 6e6, priority: 1, cost: { alloy: 150, electronics: 80, 'rare-earths': 60, ceramics: 40 }, exterior: 'drive', drive: { chargeEnergy: 1.5e11, chargePower: 8e6, rangeLy: 18, refMass: 260000, heatPerJump: 4e10 }, description: 'Charges a metric-field capacitor and displaces the ship across up to 18 ly. Only engages outside a star’s tidal threshold.' }),
  D({ id: 'mdd-3', name: 'Metric Displacement Drive Mk III', category: 'drive', w: 2, h: 3, mass: 52000, power: -1.2e7, heat: 3e6, mtbf: 8000, strength: 7e6, priority: 1, cost: { alloy: 220, electronics: 140, 'rare-earths': 110, ceramics: 60 }, exterior: 'drive', drive: { chargeEnergy: 2.4e11, chargePower: 1.2e7, rangeLy: 30, refMass: 300000, heatPerJump: 6e10 }, description: 'Lindqvist-built upgrade: 30 ly reference range.' }),

  // ----- Power -----
  D({ id: 'reactor-fission', name: 'Kilopower-X Fission Reactor', category: 'power', w: 1, h: 1, mass: 9500, power: 1.2e6, heat: 3.0e6, mtbf: 40000, strength: 2e6, priority: 10, cost: { alloy: 60, ceramics: 30, 'rare-earths': 20 }, exterior: 'reactor', description: 'Uranium-nitride core with Stirling converters. 1.2 MWe, 3 MW of waste heat.' }),
  D({ id: 'reactor-fusion', name: 'Polaris D–³He Reactor', category: 'power', w: 2, h: 1, mass: 52000, power: 1.4e7, heat: 9e6, mtbf: 20000, strength: 4e6, priority: 10, cost: { alloy: 200, ceramics: 80, electronics: 60, 'rare-earths': 60 }, exterior: 'reactor', fuelBurn: 1.2e-7, description: 'Compact field-reversed configuration reactor. 14 MWe; burns fusion propellant slowly.' }),
  D({ id: 'rtg', name: 'RTG Pack', category: 'power', w: 1, h: 1, mass: 450, power: 2.2e3, heat: 3.0e4, mtbf: 200000, strength: 5e5, priority: 10, cost: { alloy: 5, 'rare-earths': 8 }, exterior: 'box', description: 'Americium-241 radioisotope generator. Feeble but practically immortal.' }),
  D({ id: 'solar', name: 'Solar Array Wing', category: 'power', w: 1, h: 2, mass: 1300, power: 0, heat: 0, mtbf: 60000, strength: 2e5, priority: 10, cost: { polymer: 15, electronics: 10 }, exterior: 'panel', solarArea: 420, needsExposure: true, description: '420 m² of triple-junction cells. 180 kW at 1 AU; output falls with the inverse square of stellar distance.' }),
  D({ id: 'battery', name: 'Solid-State Battery Bank', category: 'storage', w: 1, h: 1, mass: 2200, power: 0, heat: 0, mtbf: 50000, strength: 1.5e6, priority: 10, cost: { alloy: 10, electronics: 15, 'rare-earths': 10 }, exterior: 'box', battery: 3.2e9, description: '890 kWh buffer.' }),

  // ----- Thermal -----
  D({ id: 'rad-low', name: 'Radiator Panel (300 K)', category: 'thermal', w: 1, h: 2, mass: 1900, power: -2e3, heat: -4.5e5, mtbf: 50000, strength: 2e5, priority: 9, cost: { alloy: 15, ceramics: 5 }, exterior: 'radiator', needsExposure: true, description: 'Ammonia-loop radiator for habitat and electronics heat. Rejects 450 kW.' }),
  D({ id: 'rad-high', name: 'High-Temperature Radiator (1200 K)', category: 'thermal', w: 1, h: 3, mass: 6400, power: -2e4, heat: -7e6, mtbf: 30000, strength: 3e5, priority: 9, cost: { alloy: 30, ceramics: 40 }, exterior: 'radiator', needsExposure: true, description: 'Liquid-lithium heat-pipe radiator for reactor and torch heat. Rejects 7 MW.' }),
  D({ id: 'heatsink', name: 'Phase-Change Heat Sink', category: 'thermal', w: 1, h: 1, mass: 8000, power: 0, heat: 0, mtbf: 100000, strength: 1.5e6, priority: 9, cost: { alloy: 20 }, exterior: 'tank', heatSink: 6e10, description: 'Molten-salt thermal buffer that soaks up jump discharges and peak loads.' }),

  // ----- Tanks -----
  D({ id: 'tank-methalox', name: 'Methalox Tank', category: 'tank', w: 1, h: 1, mass: 2600, power: 0, heat: 0, mtbf: 100000, strength: 1e6, priority: 10, cost: { alloy: 18 }, exterior: 'tank', tank: { type: 'methalox', capacity: 40000 }, description: '40 t of liquid methane and oxygen.' }),
  D({ id: 'tank-xenon', name: 'Xenon Tank', category: 'tank', w: 1, h: 1, mass: 900, power: 0, heat: 0, mtbf: 150000, strength: 1e6, priority: 10, cost: { alloy: 10 }, exterior: 'sphereTank', tank: { type: 'xenon', capacity: 8000 }, description: '8 t of supercritical xenon.' }),
  D({ id: 'tank-argon', name: 'Argon Tank', category: 'tank', w: 1, h: 1, mass: 1500, power: 0, heat: 0, mtbf: 150000, strength: 1e6, priority: 10, cost: { alloy: 12 }, exterior: 'tank', tank: { type: 'argon', capacity: 20000 }, description: '20 t of liquid argon.' }),
  D({ id: 'tank-fusion', name: 'Cryogenic Fusion Propellant Tank', category: 'tank', w: 1, h: 2, mass: 7000, power: -5e3, heat: 5e3, mtbf: 60000, strength: 1.2e6, priority: 6, cost: { alloy: 40, ceramics: 10 }, exterior: 'tank', tank: { type: 'fusion', capacity: 60000 }, cryocooler: true, description: '60 t of deuterium, helium-3 and hydrogen reaction mass, actively cooled.' }),
  D({ id: 'tank-water', name: 'Water Wall Tank', category: 'tank', w: 1, h: 1, mass: 1200, power: 0, heat: 0, mtbf: 150000, strength: 1e6, priority: 10, cost: { alloy: 10 }, exterior: 'tank', tank: { type: 'water', capacity: 18000 }, shielding: 10, description: '18 t of water. Mounted beside pressurised modules it adds 10 g/cm² of radiation shielding.' }),
  D({ id: 'cargo', name: 'Cargo Hold', category: 'utility', w: 1, h: 1, mass: 1800, power: -200, heat: 200, mtbf: 100000, strength: 1e6, priority: 1, cost: { alloy: 15 }, exterior: 'box', description: 'Unpressurised storage for materials, samples and installation kits.' }),

  // ----- Structure -----
  D({ id: 'truss', name: 'Structural Truss', category: 'structure', w: 1, h: 1, mass: 700, power: 0, heat: 0, mtbf: 200000, strength: 8e6, priority: 10, cost: { alloy: 8 }, exterior: 'truss', description: 'Carbon–titanium lattice truss. Carries thrust loads between modules.' }),
  D({ id: 'shield-plate', name: 'Polyethylene Shield Plate', category: 'structure', w: 1, h: 1, mass: 2500, power: 0, heat: 0, mtbf: 200000, strength: 1e6, priority: 10, cost: { polymer: 30 }, exterior: 'box', shielding: 12, description: 'Hydrogen-rich shielding. Adds 12 g/cm² to adjacent pressurised modules.' }),

  // ----- Science -----
  D({ id: 'scope-optical', name: 'Optical/IR Telescope (2.4 m)', category: 'science', w: 1, h: 2, mass: 3600, power: -1.5e4, heat: 1.5e4, mtbf: 30000, strength: 5e5, priority: 4, cost: { alloy: 20, ceramics: 25, electronics: 20 }, exterior: 'telescope', needsExposure: true, instruments: ['imaging', 'photometer', 'spectrometer'], aperture: 2.4, quality: 0.6, description: 'Imaging, photometry and an echelle spectrograph (R = 100,000). Radial velocities to ~1 m/s.' }),
  D({ id: 'scope-radio', name: 'Deployable Radio Dish (30 m)', category: 'science', w: 2, h: 2, mass: 4200, power: -2.5e4, heat: 2.5e4, mtbf: 25000, strength: 3e5, priority: 4, cost: { alloy: 25, polymer: 10, electronics: 25 }, exterior: 'dish', needsExposure: true, instruments: ['radio'], aperture: 30, quality: 0.55, description: 'Pulsar timing with a hydrogen-maser reference, dual-band receivers (400 MHz / 1.4 GHz) for dispersion and chromaticity tests.' }),
  D({ id: 'scope-xray', name: 'Grazing-Incidence X-ray Telescope', category: 'science', w: 1, h: 1, mass: 2100, power: -8e3, heat: 8e3, mtbf: 25000, strength: 4e5, priority: 3, cost: { alloy: 10, ceramics: 15, electronics: 25 }, exterior: 'telescope', needsExposure: true, instruments: ['xray'], aperture: 0.6, quality: 0.5, description: 'Wolter-I optics with a microcalorimeter array. Accretion spectra and flare timing.' }),
  D({ id: 'magnetometer', name: 'Fluxgate Magnetometer Boom', category: 'science', w: 1, h: 1, mass: 120, power: -200, heat: 200, mtbf: 80000, strength: 1e5, priority: 3, cost: { alloy: 3, electronics: 5 }, exterior: 'boom', needsExposure: true, instruments: ['magnetometer'], quality: 0.6, description: 'Triaxial fluxgate on a 12 m boom, clear of the ship’s own fields.' }),
  D({ id: 'raddetector', name: 'Radiation Detector Suite', category: 'science', w: 1, h: 1, mass: 90, power: -300, heat: 300, mtbf: 80000, strength: 2e5, priority: 3, cost: { electronics: 6 }, exterior: 'box', instruments: ['radiation'], quality: 0.6, description: 'Particle telescope and dosimeters: protons, heavy ions, neutrons and gamma rays.' }),
  D({ id: 'gravimeter', name: 'Atom-Interferometer Gravimeter', category: 'science', w: 1, h: 1, mass: 900, power: -5e3, heat: 5e3, mtbf: 30000, strength: 3e5, priority: 3, cost: { alloy: 5, electronics: 25, 'rare-earths': 5 }, exterior: 'box', instruments: ['gravimeter'], quality: 0.6, description: 'Cold-atom gravity gradiometer. Combined with orbit tracking it weighs planets to parts per million.' }),
  D({ id: 'atmoanalyzer', name: 'Atmospheric Analyzer', category: 'science', w: 1, h: 1, mass: 700, power: -3e3, heat: 3e3, mtbf: 30000, strength: 2e5, priority: 3, cost: { electronics: 18, ceramics: 4 }, exterior: 'box', instruments: ['atmosphere'], quality: 0.6, description: 'Differential-absorption LIDAR from orbit; mass spectrometer and nephelometer on the surface.' }),
  D({ id: 'imager', name: 'High-Resolution Imaging System', category: 'science', w: 1, h: 1, mass: 600, power: -2e3, heat: 2e3, mtbf: 40000, strength: 2e5, priority: 3, cost: { electronics: 15, ceramics: 8 }, exterior: 'telescope', needsExposure: true, instruments: ['imaging'], quality: 0.7, description: 'Multispectral mapping camera, 0.3 m/pixel from low orbit.' }),
  D({ id: 'seismic', name: 'Seismic Sensor Kit Store', category: 'science', w: 1, h: 1, mass: 400, power: -100, heat: 100, mtbf: 80000, strength: 3e5, priority: 2, cost: { alloy: 5, electronics: 10 }, exterior: 'box', instruments: ['seismic'], quality: 0.6, description: 'Stores deployable seismometer stations. Deployed on the surface from the lander.' }),
  D({ id: 'probe-launcher', name: 'Probe Launcher', category: 'science', w: 1, h: 1, mass: 1600, power: -1e3, heat: 1e3, mtbf: 40000, strength: 5e5, priority: 2, cost: { alloy: 20, electronics: 15 }, exterior: 'box', probes: 4, description: 'Magazine of four programmable survey probes (5 km/s Δv each).' }),

  // ----- Computing / comms -----
  D({ id: 'navcomp', name: 'Navigation Computer', category: 'computing', w: 1, h: 1, mass: 300, power: -6e3, heat: 6e3, mtbf: 40000, strength: 3e5, priority: 8, cost: { electronics: 25 }, exterior: 'box', compute: 40, navigation: 1, description: 'Pulsar-referenced inertial navigation. Required for metric jumps.' }),
  D({ id: 'compute-rack', name: 'Compute Rack', category: 'computing', w: 1, h: 1, mass: 500, power: -2.5e4, heat: 2.5e4, mtbf: 30000, strength: 3e5, priority: 3, cost: { electronics: 40, 'rare-earths': 5 }, exterior: 'box', compute: 250, description: 'Additional processing for automated procedures.' }),
  D({ id: 'antenna-hga', name: 'High-Gain Antenna', category: 'comms', w: 1, h: 1, mass: 350, power: -4e3, heat: 4e3, mtbf: 50000, strength: 1e5, priority: 6, cost: { alloy: 5, electronics: 12 }, exterior: 'antenna', needsExposure: true, dataRate: 2e8, description: '4 m Ka-band dish.' }),
  D({ id: 'laser-comm', name: 'Laser Comm Terminal', category: 'comms', w: 1, h: 1, mass: 200, power: -2e3, heat: 2e3, mtbf: 40000, strength: 1e5, priority: 6, cost: { electronics: 20, ceramics: 5 }, exterior: 'telescope', needsExposure: true, dataRate: 5e9, description: 'Optical link for high-volume data to relays and installations.' }),
];

export const COMPONENT_BY_ID = new Map(COMPONENTS.map((c) => [c.id, c]));

export function def(id: string): ComponentDef {
  const d = COMPONENT_BY_ID.get(id);
  if (!d) throw new Error(`Unknown component ${id}`);
  return d;
}

export const PROPELLANT_INFO: Record<Propellant, { name: string; boiloffPerDay: number }> = {
  methalox: { name: 'Methalox', boiloffPerDay: 0.0005 },
  xenon: { name: 'Xenon', boiloffPerDay: 0 },
  argon: { name: 'Argon', boiloffPerDay: 0.0002 },
  fusion: { name: 'Fusion propellant', boiloffPerDay: 0.004 },
  water: { name: 'Water', boiloffPerDay: 0 },
};

export const MATERIAL_NAMES: Record<Material, string> = {
  alloy: 'Structural alloy',
  polymer: 'Polymers',
  electronics: 'Electronics',
  ceramics: 'Ceramics',
  spares: 'Spare parts',
  regolith: 'Regolith',
  ice: 'Volatile ice',
  'rare-earths': 'Rare-earth elements',
};

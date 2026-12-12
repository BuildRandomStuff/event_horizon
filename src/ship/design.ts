/**
 * Ship designs on a side-view grid (x = bow→stern, y = −3..3, spine at y = 0).
 * Validation enforces physical constraints (connectivity, exhaust clearance,
 * exposure for radiators/arrays/telescopes, a contiguous pressurised spine),
 * and `analyzeDesign` computes everything the player cares about.
 */
import { AU, G0, L_SUN } from '../core/units';
import { uid } from '../core/rng';
import { COMPONENT_BY_ID, ComponentDef, InstrumentType, Propellant, RoomType, def } from './components';

export const GRID_W = 20;
export const GRID_Y0 = -3;
export const GRID_Y1 = 3;

export interface PlacedPart {
  uid: string;
  defId: string;
  x: number;
  y: number;
}

export interface ShipDesign {
  name: string;
  parts: PlacedPart[];
}

export interface DesignIssue {
  severity: 'error' | 'warning';
  text: string;
  partUid?: string;
}

export interface DesignStats {
  dryMass: number;
  propellantCapacity: Record<Propellant, number>;
  thrustByProp: Partial<Record<Propellant, { thrust: number; isp: number; power: number; heat: number; parts: string[] }>>;
  generation: number; // W excluding solar
  solarArea: number;
  consumptionIdle: number; // W of always-on loads
  consumptionAll: number; // W with everything enabled except drive charge and engines
  heatRejection: number; // W
  heatIdle: number; // W
  batteryCapacity: number;
  heatSink: number;
  compute: number;
  navigation: number;
  dataRate: number;
  crew: number;
  rooms: { uid: string; room: RoomType; x: number; w: number; shielding: number }[];
  instruments: Map<InstrumentType, { quality: number; aperture: number; partUid: string }>;
  drive?: ComponentDef['drive'] & { uid: string };
  lander?: ComponentDef['lander'];
  probes: number;
  hasNav: boolean;
  hasLab: boolean;
  hasFab: boolean;
  hasCore: boolean;
  hasRover: boolean;
  fuelBurn: number;
}

export function partAt(design: ShipDesign, x: number, y: number): PlacedPart | undefined {
  for (const p of design.parts) {
    const d = def(p.defId);
    if (x >= p.x && x < p.x + d.w && y >= p.y && y < p.y + d.h) return p;
  }
  return undefined;
}

function cells(p: PlacedPart): [number, number][] {
  const d = def(p.defId);
  const out: [number, number][] = [];
  for (let i = 0; i < d.w; i++) for (let j = 0; j < d.h; j++) out.push([p.x + i, p.y + j]);
  return out;
}

export function neighbors(design: ShipDesign, p: PlacedPart): PlacedPart[] {
  const set = new Set<PlacedPart>();
  for (const [x, y] of cells(p)) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const q = partAt(design, x + dx, y + dy);
      if (q && q !== p) set.add(q);
    }
  }
  return [...set];
}

/** Can this part be placed at (x, y) without overlapping others / leaving the grid? */
export function canPlace(design: ShipDesign, defId: string, x: number, y: number, ignoreUid?: string): boolean {
  const d = def(defId);
  if (x < 0 || x + d.w > GRID_W || y < GRID_Y0 || y + d.h - 1 > GRID_Y1) return false;
  if (d.room && (y !== 0 || d.h !== 1)) return false;
  for (let i = 0; i < d.w; i++)
    for (let j = 0; j < d.h; j++) {
      const q = partAt(design, x + i, y + j);
      if (q && q.uid !== ignoreUid) return false;
    }
  return true;
}

export function placePart(design: ShipDesign, defId: string, x: number, y: number): PlacedPart | null {
  if (!canPlace(design, defId, x, y)) return null;
  const p = { uid: uid('p'), defId, x, y };
  design.parts.push(p);
  return p;
}

export function validateDesign(design: ShipDesign): DesignIssue[] {
  const issues: DesignIssue[] = [];
  const bridges = design.parts.filter((p) => p.defId === 'bridge');
  if (bridges.length !== 1) issues.push({ severity: 'error', text: `A ship needs exactly one Command Deck (found ${bridges.length}).` });
  // Overlaps
  const occ = new Map<string, string>();
  for (const p of design.parts) {
    for (const [x, y] of cells(p)) {
      const k = `${x},${y}`;
      if (occ.has(k)) issues.push({ severity: 'error', text: `Overlapping parts at (${x}, ${y}).`, partUid: p.uid });
      occ.set(k, p.uid);
      if (x < 0 || x >= GRID_W || y < GRID_Y0 || y > GRID_Y1) issues.push({ severity: 'error', text: `${def(p.defId).name} is outside the build grid.`, partUid: p.uid });
    }
  }
  // Connectivity from the bridge
  if (bridges.length) {
    const seen = new Set<string>([bridges[0].uid]);
    const queue = [bridges[0]];
    while (queue.length) {
      const p = queue.shift()!;
      for (const q of neighbors(design, p)) if (!seen.has(q.uid)) { seen.add(q.uid); queue.push(q); }
    }
    for (const p of design.parts) if (!seen.has(p.uid)) issues.push({ severity: 'error', text: `${def(p.defId).name} is not structurally connected to the ship.`, partUid: p.uid });
  }
  // Contiguous pressurised spine
  const rooms = design.parts.filter((p) => def(p.defId).room).sort((a, b) => a.x - b.x);
  for (let i = 1; i < rooms.length; i++) {
    const prev = rooms[i - 1];
    if (prev.x + def(prev.defId).w !== rooms[i].x) {
      issues.push({ severity: 'error', text: `Pressurised modules must form one continuous spine (gap before ${def(rooms[i].defId).name}).`, partUid: rooms[i].uid });
    }
  }
  // Exhaust clearance & exposure
  for (const p of design.parts) {
    const d = def(p.defId);
    if (d.category === 'propulsion') {
      for (let j = 0; j < d.h; j++)
        for (let x = p.x + d.w; x < GRID_W; x++)
          if (partAt(design, x, p.y + j)) {
            issues.push({ severity: 'error', text: `${d.name} exhaust is blocked by ${def(partAt(design, x, p.y + j)!.defId).name}.`, partUid: p.uid });
            x = GRID_W;
          }
    }
    if (d.needsExposure && !isExposed(design, p)) issues.push({ severity: 'error', text: `${d.name} needs a clear view of space on at least one side.`, partUid: p.uid });
  }
  const st = analyzeDesign(design);
  if (!st.hasNav) issues.push({ severity: 'warning', text: 'No Navigation Computer: metric jumps impossible.' });
  if (!st.drive) issues.push({ severity: 'warning', text: 'No Metric Displacement Drive: the ship cannot leave this system.' });
  if (!st.hasCore) issues.push({ severity: 'warning', text: 'No Computer Core: ELIAS and automated procedures need one.' });
  if (st.generation + st.solarArea * 1361 * 0.32 * 0.3 < st.consumptionIdle) issues.push({ severity: 'warning', text: 'Generation cannot cover idle loads far from a star.' });
  if (st.heatRejection < st.heatIdle + 0.5 * (st.thrustByProp.fusion?.heat ?? 0)) issues.push({ severity: 'warning', text: 'Radiator capacity is below the expected thermal load.' });
  if (Object.keys(st.thrustByProp).length === 0) issues.push({ severity: 'warning', text: 'No engines: the ship cannot manoeuvre.' });
  for (const [prop, t] of Object.entries(st.thrustByProp)) if (t && st.propellantCapacity[prop as Propellant] === 0) issues.push({ severity: 'warning', text: `Engines use ${prop} but there is no ${prop} tank.` });
  return issues;
}

export function isExposed(design: ShipDesign, p: PlacedPart): boolean {
  const d = def(p.defId);
  // Any edge cell adjacent to empty space or the grid boundary in y counts.
  for (let i = 0; i < d.w; i++) {
    const x = p.x + i;
    const above = p.y + d.h;
    const below = p.y - 1;
    if (above > GRID_Y1 || !partAt(design, x, above)) return true;
    if (below < GRID_Y0 || !partAt(design, x, below)) return true;
  }
  for (let j = 0; j < d.h; j++) {
    const y = p.y + j;
    if (p.x - 1 < 0 || !partAt(design, p.x - 1, y)) return true;
    if (p.x + d.w >= GRID_W || !partAt(design, p.x + d.w, y)) return true;
  }
  return false;
}

export function analyzeDesign(design: ShipDesign): DesignStats {
  const st: DesignStats = {
    dryMass: 0,
    propellantCapacity: { methalox: 0, xenon: 0, argon: 0, fusion: 0, water: 0 },
    thrustByProp: {},
    generation: 0,
    solarArea: 0,
    consumptionIdle: 0,
    consumptionAll: 0,
    heatRejection: 0,
    heatIdle: 0,
    batteryCapacity: 0,
    heatSink: 0,
    compute: 0,
    navigation: 0,
    dataRate: 0,
    crew: 0,
    rooms: [],
    instruments: new Map(),
    probes: 0,
    hasNav: false,
    hasLab: false,
    hasFab: false,
    hasCore: false,
    hasRover: false,
    fuelBurn: 0,
  };
  for (const p of design.parts) {
    const d = def(p.defId);
    st.dryMass += d.mass;
    if (d.tank) st.propellantCapacity[d.tank.type] += d.tank.capacity;
    if (d.thrust && d.propellant) {
      const t = (st.thrustByProp[d.propellant] ??= { thrust: 0, isp: d.isp!, power: 0, heat: 0, parts: [] });
      t.thrust += d.thrust;
      t.power += -d.power;
      t.heat += d.heat;
      t.parts.push(p.uid);
    }
    if (d.power > 0) st.generation += d.power;
    if (d.solarArea) st.solarArea += d.solarArea;
    if (d.heat < 0) st.heatRejection += -d.heat;
    if (d.battery) st.batteryCapacity += d.battery;
    if (d.heatSink) st.heatSink += d.heatSink;
    if (d.compute) st.compute += d.compute;
    if (d.navigation) st.navigation += d.navigation;
    if (d.id === 'navcomp') st.hasNav = true;
    if (d.dataRate) st.dataRate += d.dataRate;
    if (d.crew) st.crew += d.crew;
    if (d.probes) st.probes += d.probes;
    if (d.fuelBurn) st.fuelBurn += d.fuelBurn;
    if (d.room === 'lab') st.hasLab = true;
    if (d.room === 'fab') st.hasFab = true;
    if (d.room === 'core') st.hasCore = true;
    if (d.lander) { st.lander = d.lander; st.hasRover = true; }
    if (d.drive) st.drive = { ...d.drive, uid: p.uid };
    const isLoad = d.power < 0 && d.category !== 'propulsion' && d.category !== 'drive';
    const alwaysOn = isLoad && (d.category === 'habitat' || d.category === 'computing' || d.category === 'thermal' || d.category === 'comms' || d.cryocooler);
    if (alwaysOn) st.consumptionIdle += -d.power;
    if (isLoad) st.consumptionAll += -d.power;
    if (d.heat > 0 && d.category !== 'propulsion' && d.category !== 'drive') {
      if (alwaysOn) st.heatIdle += d.heat;
    }
    if (d.power > 0) st.heatIdle += d.heat; // reactors run continuously
    if (d.instruments)
      for (const ins of d.instruments) {
        const prev = st.instruments.get(ins);
        if (!prev || (d.quality ?? 0.5) > prev.quality) st.instruments.set(ins, { quality: d.quality ?? 0.5, aperture: d.aperture ?? 0, partUid: p.uid });
      }
  }
  // Rooms & shielding
  for (const p of design.parts) {
    const d = def(p.defId);
    if (!d.room) continue;
    let shield = 6 + (d.shielding ?? 0); // hull wall
    for (const q of neighbors(design, p)) shield += def(q.defId).shielding ?? 0;
    st.rooms.push({ uid: p.uid, room: d.room, x: p.x, w: d.w, shielding: shield });
  }
  st.rooms.sort((a, b) => a.x - b.x);
  return st;
}

/** Ideal delta-v (m/s) for engines of one propellant type, given current propellant loads. */
export function deltaV(isp: number, dryMass: number, propellantMass: Record<string, number>, prop: Propellant): number {
  const wet = dryMass + Object.values(propellantMass).reduce((a, b) => a + b, 0);
  const after = wet - (propellantMass[prop] ?? 0);
  return isp * G0 * Math.log(wet / Math.max(after, 1));
}

/** Solar power (W) for an array area at distance r (m) from a star of luminosity L (Lsun). */
export function solarPower(area: number, Lsun: number, r: number, efficiency = 0.32): number {
  const flux = (Lsun * L_SUN) / (4 * Math.PI * r * r);
  return area * flux * efficiency;
}

/**
 * Structural margin: thrust loads propagate from the engines through the
 * adjacency graph. Each part must carry the inertial load of everything
 * further from the engines. Returns the minimum strength/load ratio.
 */
export function structuralMargin(design: ShipDesign, totalMass: number, thrust: number, health: (uid: string) => number = () => 1, propFraction = 1): { margin: number; weakest?: string } {
  if (thrust <= 0) return { margin: Infinity };
  const acc = thrust / totalMass;
  const engines = design.parts.filter((p) => def(p.defId).category === 'propulsion');
  if (!engines.length) return { margin: Infinity };
  const distMap = new Map<string, number>();
  const queue: PlacedPart[] = [];
  for (const e of engines) { distMap.set(e.uid, 0); queue.push(e); }
  while (queue.length) {
    const p = queue.shift()!;
    const dp = distMap.get(p.uid)!;
    for (const q of neighbors(design, p)) if (!distMap.has(q.uid)) { distMap.set(q.uid, dp + 1); queue.push(q); }
  }
  // Subtree masses: process parts in decreasing distance.
  const sorted = [...design.parts].filter((p) => distMap.has(p.uid)).sort((a, b) => distMap.get(b.uid)! - distMap.get(a.uid)!);
  const load = new Map<string, number>();
  for (const p of sorted) {
    const d = def(p.defId);
    const own = d.mass + (d.tank ? d.tank.capacity * propFraction : 0);
    load.set(p.uid, (load.get(p.uid) ?? 0) + own);
    const dp = distMap.get(p.uid)!;
    if (dp === 0) continue;
    const parents = neighbors(design, p).filter((q) => distMap.get(q.uid) === dp - 1);
    for (const q of parents) load.set(q.uid, (load.get(q.uid) ?? 0) + load.get(p.uid)! / parents.length);
  }
  let margin = Infinity;
  let weakest: string | undefined;
  for (const p of sorted) {
    const d = def(p.defId);
    if (d.category === 'propulsion') continue;
    const m = (d.strength * health(p.uid)) / (load.get(p.uid)! * acc);
    if (m < margin) { margin = m; weakest = p.uid; }
  }
  return { margin, weakest };
}

const P = (defId: string, x: number, y: number): PlacedPart => ({ uid: `${defId}@${x},${y}`, defId, x, y });

/** The Asterion as delivered by the Survey Authority. */
export function defaultAsterion(): ShipDesign {
  return {
    name: 'Asterion',
    parts: [
      // Spine (bow → stern)
      P('observatory', 0, 0),
      P('bridge', 1, 0),
      P('lab', 3, 0),
      P('core', 5, 0),
      P('habitat', 6, 0),
      P('fab', 8, 0),
      P('airlock', 9, 0),
      P('hangar', 10, 0),
      P('engineering', 12, 0),
      P('mdd-2', 14, -1),
      P('reactor-fission', 16, 0),
      P('tank-fusion', 17, 0),
      P('tank-fusion', 17, -2),
      P('truss', 18, 0),
      P('eng-fusion', 19, 0),
      P('eng-chem', 19, 1),
      P('eng-chem', 19, -1),
      // Dorsal instruments
      P('scope-optical', 0, 1),
      P('antenna-hga', 1, 1),
      P('magnetometer', 2, 1),
      P('scope-radio', 3, 1),
      P('scope-xray', 5, 1),
      P('tank-water', 6, 1),
      P('tank-water', 7, 1),
      P('battery', 8, 1),
      P('solar', 9, 1),
      P('tank-methalox', 10, 1),
      P('cargo', 11, 1),
      P('rad-low', 12, 1),
      P('rad-low', 13, 1),
      P('rad-high', 16, 1),
      P('heatsink', 18, 1),
      // Ventral
      P('imager', 0, -1),
      P('raddetector', 1, -1),
      P('gravimeter', 2, -1),
      P('atmoanalyzer', 3, -1),
      P('seismic', 4, -1),
      P('navcomp', 5, -1),
      P('tank-water', 6, -1),
      P('tank-water', 7, -1),
      P('probe-launcher', 8, -1),
      P('solar', 9, -2),
      P('tank-methalox', 10, -1),
      P('compute-rack', 11, -1),
      P('rad-low', 12, -2),
      P('rad-low', 13, -2),
      P('rad-high', 16, -3),
    ],
  };
}

export function cloneDesign(d: ShipDesign): ShipDesign {
  return { name: d.name, parts: d.parts.map((p) => ({ ...p })) };
}

/** Materials needed to change from one design to another (only additions cost). */
export function refitCost(from: ShipDesign, to: ShipDesign): Record<string, number> {
  const count = (d: ShipDesign) => {
    const m = new Map<string, number>();
    for (const p of d.parts) m.set(p.defId, (m.get(p.defId) ?? 0) + 1);
    return m;
  };
  const a = count(from);
  const b = count(to);
  const cost: Record<string, number> = {};
  for (const [id, n] of b) {
    const extra = n - (a.get(id) ?? 0);
    if (extra > 0) for (const [mat, q] of Object.entries(COMPONENT_BY_ID.get(id)!.cost)) cost[mat] = (cost[mat] ?? 0) + (q ?? 0) * extra;
  }
  // Removed parts are recycled at 50%.
  for (const [id, n] of a) {
    const removed = n - (b.get(id) ?? 0);
    if (removed > 0) for (const [mat, q] of Object.entries(COMPONENT_BY_ID.get(id)!.cost)) cost[mat] = (cost[mat] ?? 0) - Math.floor((q ?? 0) * removed * 0.5);
  }
  return cost;
}

export const AU_M = AU;

/**
 * Runtime ship simulation: electrical power flow with load shedding,
 * battery storage, thermal balance against radiator capacity, component wear
 * and random failures, propellant boil-off, life support and crew radiation
 * dose. Designed to remain stable for large time-warp steps by sub-stepping.
 */
import { DAY, HOUR } from '../core/units';
import { Propellant, def } from './components';
import { DesignStats, ShipDesign, analyzeDesign, defaultAsterion, solarPower } from './design';

export interface PartState {
  health: number; // 0..1
  enabled: boolean;
  failure?: 'degraded' | 'offline';
  wear: number; // operating hours / mtbf
  shed?: boolean; // temporarily unpowered by load shedding
}

export interface ShipLogEntry {
  t: number;
  text: string;
  kind: 'info' | 'warning' | 'failure' | 'repair';
}

export interface ShipState {
  design: ShipDesign;
  parts: Record<string, PartState>;
  propellant: Record<Propellant, number>;
  battery: number;
  driveCharge: number;
  charging: boolean;
  heatExcess: number; // J above nominal stored in structure + sinks
  o2: number; // kg reserve
  co2: number; // ppm cabin
  crewDose: number; // Sv accumulated by the player
  doseRate: number; // Sv/h at the player's position
  spares: number;
  burn: { prop: Propellant; until: number; throttle: number } | null;
  busy: Record<string, number>; // part uid -> game time until which it is drawing power (instruments, fab)
  log: ShipLogEntry[];
  lastPower: { gen: number; load: number; solar: number; net: number };
  lastHeat: { produced: number; rejected: number; temperature: number };
}

export interface ShipEnvironment {
  starLuminosity: number; // Lsun of the nearest star(s)
  starDistance: number; // m
  radiation: number; // mSv/yr ambient
  docked: boolean;
  playerRoomUid?: string;
  time: number;
}

export interface SimEvents {
  failed: (uid: string, defId: string, severity: 'degraded' | 'offline') => void;
  warning: (code: string, text: string) => void;
}

export const NOMINAL_T = 293;
const THERMAL_MASS = 3e8; // J/K of structure + coolant
/** MTBFs are for continuous stress testing; in service, preventive maintenance stretches them. */
const FAILURE_SCALE = 0.35;

export function newShipState(design: ShipDesign = defaultAsterion()): ShipState {
  const st = analyzeDesign(design);
  const parts: Record<string, PartState> = {};
  for (const p of design.parts) parts[p.uid] = { health: 1, enabled: true, wear: 0 };
  return {
    design,
    parts,
    propellant: { ...st.propellantCapacity, fusion: st.propellantCapacity.fusion * 0.85, methalox: st.propellantCapacity.methalox },
    battery: st.batteryCapacity,
    driveCharge: 0,
    charging: false,
    heatExcess: 0,
    o2: 600,
    co2: 420,
    crewDose: 0,
    doseRate: 0,
    spares: 24,
    burn: null,
    busy: {},
    log: [],
    lastPower: { gen: 0, load: 0, solar: 0, net: 0 },
    lastHeat: { produced: 0, rejected: 0, temperature: NOMINAL_T },
  };
}

/** Re-sync part states after a design change (new parts start healthy). */
export function syncParts(state: ShipState): void {
  const next: Record<string, PartState> = {};
  for (const p of state.design.parts) next[p.uid] = state.parts[p.uid] ?? { health: 1, enabled: true, wear: 0 };
  state.parts = next;
  const st = analyzeDesign(state.design);
  for (const k of Object.keys(state.propellant) as Propellant[]) state.propellant[k] = Math.min(state.propellant[k], st.propellantCapacity[k]);
  state.battery = Math.min(state.battery, st.batteryCapacity);
}

export function temperature(state: ShipState, stats: DesignStats): number {
  return NOMINAL_T + Math.max(0, state.heatExcess - stats.heatSink) / THERMAL_MASS;
}

export function totalMass(state: ShipState, stats: DesignStats): number {
  return stats.dryMass + Object.values(state.propellant).reduce((a, b) => a + b, 0);
}

/** Effective jump range (ly) given current mass and drive health. */
export function jumpRange(state: ShipState, stats: DesignStats): number {
  if (!stats.drive) return 0;
  const h = state.parts[stats.drive.uid]?.health ?? 0;
  if (h <= 0) return 0;
  const m = totalMass(state, stats);
  return stats.drive.rangeLy * Math.sqrt(stats.drive.refMass / m) * (0.5 + 0.5 * h);
}

export function chargeNeeded(stats: DesignStats, distanceLy: number, state: ShipState): number {
  if (!stats.drive) return Infinity;
  const r = jumpRange(state, stats);
  return stats.drive.chargeEnergy * Math.min(1, distanceLy / Math.max(r, 1e-6)) ** 1.5 * 1.0;
}

function partActive(state: ShipState, uid: string, t: number): boolean {
  const ps = state.parts[uid];
  return !!ps && ps.enabled && ps.health > 0 && !ps.shed;
}

export function logShip(state: ShipState, t: number, text: string, kind: ShipLogEntry['kind'] = 'info') {
  state.log.push({ t, text, kind });
  if (state.log.length > 300) state.log.splice(0, state.log.length - 300);
}

/** Advance the ship by dt seconds of game time. */
export function stepShip(state: ShipState, env: ShipEnvironment, dt: number, ev: SimEvents, rand: () => number = Math.random): void {
  const stats = analyzeDesign(state.design);
  const steps = Math.min(400, Math.max(1, Math.ceil(dt / 120)));
  const h = dt / steps;
  for (let s = 0; s < steps; s++) stepOnce(state, stats, { ...env, time: env.time + s * h }, h, ev, rand);
}

function stepOnce(state: ShipState, stats: DesignStats, env: ShipEnvironment, dt: number, ev: SimEvents, rand: () => number) {
  const t = env.time;
  const temp = temperature(state, stats);
  // ---------------- Power ----------------
  let gen = 0;
  let solar = 0;
  let heatIn = 0;
  const loads: { uid: string; w: number; priority: number; heat: number }[] = [];
  for (const p of state.design.parts) {
    const d = def(p.defId);
    const ps = state.parts[p.uid];
    if (!ps) continue;
    const ok = ps.enabled && ps.health > 0;
    if (d.power > 0 && ok) {
      if (d.fuelBurn) {
        if (state.propellant.fusion <= 0) continue;
        state.propellant.fusion = Math.max(0, state.propellant.fusion - d.fuelBurn * dt);
      }
      gen += d.power * ps.health;
      heatIn += d.heat * (0.5 + 0.5 * ps.health);
    }
    if (d.solarArea && ok) {
      const w = solarPower(d.solarArea, env.starLuminosity, Math.max(env.starDistance, 1e9)) * ps.health;
      gen += w;
      solar += w;
    }
    if (d.power < 0 && ps.enabled && ps.health > 0) {
      let active = true;
      if (d.category === 'propulsion') active = !!state.burn && state.burn.prop === d.propellant && t < state.burn.until;
      else if (d.category === 'drive') active = state.charging;
      else if (d.category === 'science' || d.id === 'fab' || d.id === 'compute-rack') active = (state.busy[p.uid] ?? 0) > t || d.id === 'compute-rack';
      if (!active) continue;
      let w = -d.power;
      let heat = Math.max(0, d.heat);
      if (d.category === 'propulsion' && state.burn) { w *= state.burn.throttle; heat *= state.burn.throttle; }
      if (d.category === 'drive' && stats.drive) {
        // charge with whatever surplus exists, computed after other loads
        continue;
      }
      loads.push({ uid: p.uid, w, priority: d.priority, heat });
    }
  }
  if (env.docked) gen += 5e7; // shore power
  // Load shedding when generation + battery cannot cover demand
  let demand = loads.reduce((a, l) => a + l.w, 0);
  for (const l of loads) state.parts[l.uid].shed = false;
  const available = gen + (state.battery > 0 ? Math.min(state.battery / dt, 5e7) : 0);
  if (demand > available) {
    const sorted = [...loads].sort((a, b) => a.priority - b.priority);
    for (const l of sorted) {
      if (demand <= available) break;
      state.parts[l.uid].shed = true;
      demand -= l.w;
      if (rand() < 0.02) ev.warning('load-shed', `Load shedding: ${def(state.design.parts.find((p) => p.uid === l.uid)!.defId).name} unpowered.`);
    }
  }
  for (const l of loads) if (!state.parts[l.uid].shed) heatIn += l.heat;

  // Drive charging takes the remaining surplus
  let surplus = gen - demand;
  if (state.charging && stats.drive) {
    const dps = state.parts[stats.drive.uid];
    const maxCharge = stats.drive.chargePower * (dps?.health ?? 0);
    const rate = Math.max(0, Math.min(maxCharge, surplus + (state.battery > stats.batteryCapacity * 0.5 ? 2e6 : 0)));
    state.driveCharge = Math.min(stats.drive.chargeEnergy, state.driveCharge + rate * dt * 0.92);
    demand += rate;
    surplus -= rate;
    heatIn += rate * 0.275;
    if (state.driveCharge >= stats.drive.chargeEnergy) state.charging = false;
  }
  const net = gen - demand;
  state.battery = Math.max(0, Math.min(stats.batteryCapacity, state.battery + net * dt));
  state.lastPower = { gen, load: demand, solar, net };

  // ---------------- Heat ----------------
  let rejection = 0;
  for (const p of state.design.parts) {
    const d = def(p.defId);
    if (d.heat < 0 && partActive(state, p.uid, t)) rejection += -d.heat * state.parts[p.uid].health;
  }
  // Absorbed starlight on the hull (≈ 600 m² projected, α ≈ 0.25)
  const flux = (env.starLuminosity * 3.828e26) / (4 * Math.PI * Math.max(env.starDistance, 1e9) ** 2);
  heatIn += flux * 600 * 0.25;
  // Radiators shed heat as T⁴: a hotter coolant loop rejects more, so the ship settles at a
  // (possibly damaging) equilibrium instead of heating without limit. The bare hull also radiates.
  const radiate = Math.min(16, Math.pow(temp / NOMINAL_T, 4));
  const capacity = rejection * radiate + 600 * 0.8 * 5.670374e-8 * temp ** 4;
  const out = state.heatExcess > 0 || heatIn > capacity ? capacity : heatIn;
  state.heatExcess = Math.max(0, state.heatExcess + (heatIn - out) * dt);
  const T = temperature(state, stats);
  state.lastHeat = { produced: heatIn, rejected: out, temperature: T };
  if (T > 360) {
    // Thermal protection: stop drive charging, burns, fabrication.
    if (state.charging || state.burn) ev.warning('overheat', 'Thermal limit exceeded: drive charging and engines suspended.');
    state.charging = false;
    state.burn = null;
  } else if (T > 330 && rand() < dt / 3600) ev.warning('hot', `Coolant loop at ${Math.round(T)} K. Reduce load or add radiators.`);

  // ---------------- Reliability ----------------
  const hours = dt / HOUR;
  const radStress = env.radiation > 2000 ? Math.log10(env.radiation / 2000) + 1 : 1;
  const heatStress = 1 + Math.max(0, temp - 310) / 10;
  for (const p of state.design.parts) {
    const d = def(p.defId);
    const ps = state.parts[p.uid];
    if (!ps || ps.health <= 0 || !ps.enabled) continue;
    const working = d.power !== 0 || d.category === 'propulsion' ? 1 : 0.3;
    ps.wear += (hours * working) / d.mtbf;
    const electronics = d.category === 'computing' || d.category === 'science' || d.category === 'comms' ? radStress : 1;
    const hazard = FAILURE_SCALE * (hours / d.mtbf) * heatStress * electronics * (1 + 2 * ps.wear * ps.wear) * working;
    if (rand() < hazard) {
      const severity = ps.failure === 'degraded' || rand() < 0.3 ? 'offline' : 'degraded';
      ps.failure = severity;
      ps.health = severity === 'offline' ? 0 : 0.5;
      logShip(state, t, `${d.name} ${severity === 'offline' ? 'FAILED' : 'degraded'}.`, 'failure');
      ev.failed(p.uid, d.id, severity);
    }
  }

  // ---------------- Consumables ----------------
  const days = dt / DAY;
  const tanks: Partial<Record<Propellant, { n: number; warm: number }>> = {};
  for (const p of state.design.parts) {
    const d = def(p.defId);
    if (!d.tank) continue;
    const e = (tanks[d.tank.type] ??= { n: 0, warm: 0 });
    e.n++;
    if (!(d.cryocooler && partActive(state, p.uid, t))) e.warm++;
  }
  for (const [type, e] of Object.entries(tanks) as [Propellant, { n: number; warm: number }][]) {
    const rate = type === 'fusion' ? 0.004 : type === 'methalox' ? 0.0005 : 0;
    if (rate && e.warm) state.propellant[type] = Math.max(0, state.propellant[type] * (1 - rate * days * (e.warm / e.n)));
  }
  const lifeSupport = state.design.parts.find((p) => p.defId === 'habitat');
  const lsOk = lifeSupport && partActive(state, lifeSupport.uid, t);
  if (lsOk) {
    state.o2 = Math.min(600, state.o2 + 0.5 * days);
    state.co2 = Math.max(420, state.co2 - 2000 * days);
  } else {
    state.o2 = Math.max(0, state.o2 - 0.84 * days);
    state.co2 = Math.min(60000, state.co2 + 3000 * days);
    if (rand() < dt / 1800) ev.warning('life-support', 'Life support offline. CO₂ is rising.');
  }
  // Radiation dose at the player's location
  const room = stats.rooms.find((r) => r.uid === env.playerRoomUid) ?? stats.rooms[0];
  const shield = env.docked ? 60 : room?.shielding ?? 6;
  state.doseRate = (env.radiation / 1000 / 8766) * Math.exp(-shield / 30);
  state.crewDose += state.doseRate * hours;
}

export function repairCost(defId: string): number {
  const d = def(defId);
  const c = Object.values(d.cost).reduce((a, b) => a + (b ?? 0), 0);
  return Math.max(1, Math.round(c / 30));
}

export function repairPart(state: ShipState, uid: string, t: number): { ok: boolean; reason?: string } {
  const ps = state.parts[uid];
  const p = state.design.parts.find((q) => q.uid === uid);
  if (!ps || !p) return { ok: false, reason: 'No such part.' };
  const cost = repairCost(p.defId);
  if (ps.health >= 1 && ps.wear < 0.2) return { ok: false, reason: 'Nothing to repair.' };
  if (state.spares < cost) return { ok: false, reason: `Needs ${cost} spare parts (have ${state.spares}).` };
  state.spares -= cost;
  ps.health = 1;
  ps.failure = undefined;
  ps.wear *= 0.3;
  logShip(state, t, `${def(p.defId).name} repaired (${cost} spares).`, 'repair');
  return { ok: true };
}

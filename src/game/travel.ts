/**
 * Navigation: body positions at a given time, in-system transfers planned
 * from the ship's actual engines and propellant, metric-drive jump planning
 * and multi-hop routes through the star field.
 */
import { AU, DAY, G, LY, M_SUN } from '../core/units';
import { V3, add, dist, len } from '../core/vec';
import { Galaxy, StarSummary, StarSystem } from '../astro/galaxy';
import { brachistochrone, hohmann, orbitPosition } from '../astro/orbits';
import { Body, allBodies } from '../astro/planets';
import { Propellant } from '../ship/components';
import { DesignStats } from '../ship/design';
import { ShipState, jumpRange, totalMass } from '../ship/sim';

/** Position (m) of a body relative to the system barycentre at time t. */
export function bodyPosition(sys: StarSystem, bodyId: string, t: number): V3 {
  for (const p of sys.bodies) {
    if (p.id === bodyId) return orbitPosition(p.orbit, t);
    for (const m of p.moons) if (m.id === bodyId) return add(orbitPosition(p.orbit, t), orbitPosition(m.orbit, t));
  }
  return [0, 0, 0];
}

export function findBody(sys: StarSystem, id: string | undefined): Body | undefined {
  if (!id) return undefined;
  return allBodies(sys.bodies).find((b) => b.id === id);
}

/** Position (m) of a star of the system (companions orbit the primary). */
export function starPosition(sys: StarSystem, index: number, t: number): V3 {
  const s = sys.stars[index];
  if (!s || index === 0 || !s.companionOrbit) return [0, 0, 0];
  const o = s.companionOrbit;
  const ang = o.phase + (2 * Math.PI * t) / o.period;
  return [o.a * Math.cos(ang), o.a * Math.sin(ang) * Math.sin(o.inclination), o.a * Math.sin(ang) * Math.cos(o.inclination)];
}

export function systemMass(sys: StarSystem): number {
  return sys.stars.reduce((a, s) => a + s.mass, 0) * M_SUN;
}

export interface TransferPlan {
  ok: boolean;
  reason?: string;
  kind: 'brachistochrone' | 'hohmann' | 'local';
  prop?: Propellant;
  dv: number;
  propellant: number; // kg
  time: number; // s
  distance: number; // m
}

/** Best available propulsion for a transfer: torch drive for long hops, chemical for short ones. */
export function planTransfer(sys: StarSystem, stats: DesignStats, ship: ShipState, fromPos: V3, toPos: V3, fromR: number, toR: number): TransferPlan {
  const d = dist(fromPos, toPos);
  if (d < 2e8) return { ok: true, kind: 'local', dv: 50, propellant: 0, time: 3600 + d / 2000, distance: d };
  const m0 = totalMass(ship, stats);
  const options: TransferPlan[] = [];
  for (const [prop, eng] of Object.entries(stats.thrustByProp) as [Propellant, NonNullable<DesignStats['thrustByProp'][Propellant]>][]) {
    if (!eng || eng.thrust <= 0) continue;
    const ve = eng.isp * 9.80665;
    const avail = ship.propellant[prop] ?? 0;
    const muStar = G * systemMass(sys);
    if (eng.isp > 3000) {
      // Low-thrust/high-Isp torch: flip-and-burn at constant acceleration with ~20 % coast to save propellant
      // Torch drive: burn–coast–burn. Spend at most a quarter of the remaining propellant per transfer;
      // if a full flip-and-burn would cost more, cruise at the speed that budget allows.
      const acc = eng.thrust / m0;
      const b = brachistochrone(d, acc);
      const budget = ve * Math.log(m0 / Math.max(1, m0 - 0.25 * avail));
      let dv = b.dv, time = b.time;
      if (dv > budget) {
        const vc = Math.max(budget / 2, 1);
        dv = 2 * vc;
        time = d / vc + vc / acc;
      }
      const mp = m0 * (1 - Math.exp(-dv / ve));
      const tooSlow = time > 400 * DAY;
      options.push({ ok: mp <= avail && !tooSlow, reason: tooSlow ? `Transfer would take ${(time / DAY).toFixed(0)} days on the remaining ${prop}` : mp > avail ? `Not enough ${prop} (${mp.toFixed(0)} kg needed)` : undefined, kind: 'brachistochrone', prop, dv, propellant: mp, time, distance: d });
    } else {
      const h = hohmann(muStar, Math.max(fromR, 1e9), Math.max(toR, 1e9));
      const dv = h.dv + 1500;
      const mp = m0 * (1 - Math.exp(-dv / ve));
      options.push({ ok: mp <= avail, reason: mp > avail ? `Not enough ${prop} (${mp.toFixed(0)} kg needed)` : undefined, kind: 'hohmann', prop, dv, propellant: mp, time: h.time, distance: d });
    }
  }
  if (!options.length) return { ok: false, reason: 'No working engines.', kind: 'hohmann', dv: 0, propellant: 0, time: 0, distance: d };
  const ok = options.filter((o) => o.ok).sort((a, b) => a.time - b.time);
  return ok[0] ?? options.sort((a, b) => a.propellant - b.propellant)[0];
}

/** Jump transit time: the metric field takes ~0.2 days per light-year to relax. */
export const JUMP_DAYS_PER_LY = 0.2;

export function jumpTime(distanceLy: number): number {
  return (2 + distanceLy * JUMP_DAYS_PER_LY * 24) * 3600;
}

export interface RouteHop {
  id: string;
  name: string;
  pos: V3;
  distance: number;
}

/**
 * Plan a multi-hop route between two systems, each hop within `range` ly.
 * A* over stars near the straight line (a corridor), preferring fewer hops.
 */
export function planRoute(galaxy: Galaxy, from: StarSummary, to: StarSummary, range: number, maxNodes = 6000): RouteHop[] | null {
  if (range <= 0) return null;
  const direct = dist(from.pos, to.pos);
  if (direct <= range) return [{ id: to.id, name: to.name, pos: to.pos, distance: direct }];
  // Gather candidate stars along the corridor
  const corridor = Math.max(range * 1.5, 12);
  const steps = Math.ceil(direct / (corridor * 0.8));
  const nodes = new Map<string, StarSummary>();
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const c: V3 = [from.pos[0] + (to.pos[0] - from.pos[0]) * f, from.pos[1] + (to.pos[1] - from.pos[1]) * f, from.pos[2] + (to.pos[2] - from.pos[2]) * f];
    for (const s of galaxy.starsNear(c, corridor)) { nodes.set(s.id, s); if (nodes.size > maxNodes) break; }
  }
  nodes.set(from.id, from);
  nodes.set(to.id, to);
  const list = [...nodes.values()];
  const g = new Map<string, number>([[from.id, 0]]);
  const prev = new Map<string, string>();
  const open = new Set<string>([from.id]);
  const hops = (d: number) => Math.ceil(d / range);
  const f = (id: string) => (g.get(id) ?? Infinity) + hops(dist(nodes.get(id)!.pos, to.pos)) * range * 1.05;
  const closed = new Set<string>();
  while (open.size) {
    let cur = '';
    let best = Infinity;
    for (const id of open) { const v = f(id); if (v < best) { best = v; cur = id; } }
    if (cur === to.id) break;
    open.delete(cur);
    closed.add(cur);
    const cs = nodes.get(cur)!;
    for (const n of list) {
      if (closed.has(n.id) || n.id === cur) continue;
      const d = dist(cs.pos, n.pos);
      if (d > range) continue;
      // Cost: distance plus a per-hop penalty (charging time dominates)
      const cost = (g.get(cur) ?? 0) + d + range * 0.6;
      if (cost < (g.get(n.id) ?? Infinity)) { g.set(n.id, cost); prev.set(n.id, cur); open.add(n.id); }
    }
  }
  if (!prev.has(to.id)) return null;
  const path: RouteHop[] = [];
  let c = to.id;
  while (c !== from.id) {
    const p = prev.get(c)!;
    const s = nodes.get(c)!;
    path.unshift({ id: s.id, name: s.name, pos: s.pos, distance: dist(nodes.get(p)!.pos, s.pos) });
    c = p;
  }
  return path;
}

export function effectiveRange(ship: ShipState, stats: DesignStats): number {
  return jumpRange(ship, stats);
}

export { AU, DAY, LY, len };

import { describe, expect, it } from 'vitest';
import { Game } from '../src/game/game';
import { deserialize, newGameState, serialize } from '../src/game/state';
import { Explorer, GUIDE, NO_INPUT, START_BODY, type ExInput } from '../src/explore/sim';
import { buildProfile, layoutSystem, lifeFor, regionToDir, dirToRegion, sunAt } from '../src/explore/world';
import { TerrainField } from '../src/explore/terrain';
import { RECIPES, RESOURCES, UPGRADES } from '../src/explore/data';
import { allBodies } from '../src/astro/planets';

function freshExplorer() {
  const g = new Game(newGameState('Tester', 2479, 'freeplay'), true);
  return { g, x: new Explorer(g) };
}

const input = (o: Partial<ExInput>): ExInput => ({ ...NO_INPUT, ...o });

/** Turn the walker to face a point. */
function face(x: Explorer, tx: number, ty: number, tz: number) {
  const e = x.eye();
  const dx = tx - e.pos[0], dy = ty - e.pos[1], dz = tz - e.pos[2];
  x.s.player.yaw = Math.atan2(-dx, -dz);
  x.s.player.pitch = Math.atan2(dy, Math.hypot(dx, dz));
}

describe('free play worlds', () => {
  it('starts on a living world beside the Wren, with the Asterion overhead', () => {
    const { g, x } = freshExplorer();
    expect(g.s.mode).toBe('freeplay');
    expect(x.s.mode).toBe('surface');
    expect(x.s.bodyId).toBe(START_BODY);
    const w = x.world!;
    expect(w.landable).toBe(true);
    expect(w.life).toBe('rich');
    expect(w.flora.length).toBeGreaterThanOrEqual(5);
    expect(w.fauna.length).toBeGreaterThanOrEqual(3);
    expect(Math.hypot(x.s.player.x - x.s.ship.x, x.s.player.z - x.s.ship.z)).toBeLessThan(20);
    expect(x.s.asterion.some((v) => v !== 0)).toBe(true);
    // The sun is up at the starting site.
    x.update(0.05, NO_INPUT);
    expect(x.sun[1]).toBeGreaterThan(0.2);
  });

  it('classifies worlds sensibly', () => {
    expect(lifeFor(290, 1)).toBe('rich');
    expect(lifeFor(290, 0)).toBe('none');
    expect(lifeFor(60, 0.001)).toBe('none');
    const { g } = freshExplorer();
    const sys = g.galaxy.getSystem('anchor:halcyon');
    for (const b of allBodies(sys.bodies).filter((b) => b.kind !== 'belt')) {
      const p = buildProfile(b, sys);
      if (b.type === 'gasGiant' || b.type === 'subNeptune') expect(p.landable).toBe(false);
      if (p.landable) expect(p.deposits.length).toBeGreaterThan(3);
    }
  });

  it('generates deterministic terrain with plants and deposits', () => {
    const { x } = freshExplorer();
    const f1 = new TerrainField(x.world!), f2 = new TerrainField(x.world!);
    for (let i = 0; i < 50; i++) {
      const px = i * 137.1 - 3000, pz = i * -91.7 + 400;
      const h = f1.height(px, pz);
      expect(Number.isFinite(h)).toBe(true);
      expect(h).toBe(f2.height(px, pz));
    }
    const props = f1.near(x.s.player.x, x.s.player.z, 300);
    expect(props.some((p) => p.type === 'flora')).toBe(true);
    expect(props.some((p) => p.type === 'deposit')).toBe(true);
  });

  it('maps surface points to space and back', () => {
    const { x } = freshExplorer();
    const sb = x.body!, w = x.world!;
    for (const [px, pz] of [[0, 0], [5000, -2000], [-12000, 3000]]) {
      const n = regionToDir(sb, w, px, pz, 123);
      const r = dirToRegion(sb, w, n, 123);
      expect(r.x).toBeCloseTo(px, 3);
      expect(r.z).toBeCloseTo(pz, 3);
    }
    // Noon on a locked world is under the star.
    const s = sunAt(w, 0, 0, 0);
    expect(s[1]).toBeCloseTo(1, 5);
  });

  it('lays out every system with reachable worlds and somewhere to dock', () => {
    const { g } = freshExplorer();
    for (const id of ['anchor:halcyon', 'anchor:ilmari', '0,-2,-1:6']) {
      const L = layoutSystem(g.galaxy.getSystem(id));
      expect(L.bodies.length).toBeGreaterThan(0);
      expect(L.station.name.length).toBeGreaterThan(0);
      expect(L.arrivalBody).not.toBe('');
      for (const b of L.bodies) expect(Math.hypot(...b.pos)).toBeGreaterThan(L.starRadius * 3);
    }
  });
});

describe('on foot', () => {
  it('walks, jumps and uses the jetpack in the world’s gravity', () => {
    const { x } = freshExplorer();
    const p0 = { ...x.s.player };
    for (let i = 0; i < 60; i++) x.update(1 / 30, input({ mz: 1 }));
    expect(Math.hypot(x.s.player.x - p0.x, x.s.player.z - p0.z)).toBeGreaterThan(3);
    x.update(1 / 30, input({ jump: true }));
    let peak = x.s.player.y;
    for (let i = 0; i < 40; i++) { x.update(1 / 30, input({ jump: true })); peak = Math.max(peak, x.s.player.y); }
    expect(peak - x.field!.height(x.s.player.x, x.s.player.z)).toBeGreaterThan(2);
    expect(x.s.suit.jet).toBeLessThan(100);
  });

  it('mines a deposit, catalogues it and recharges from the pack', () => {
    const { x } = freshExplorer();
    x.update(0.05, NO_INPUT);
    const dep = x.field!.near(x.s.player.x, x.s.player.z, 400).filter((p) => p.type === 'deposit').sort((a, b) => Math.hypot(a.x - x.s.player.x, a.z - x.s.player.z) - Math.hypot(b.x - x.s.player.x, b.z - x.s.player.z))[0];
    expect(dep).toBeTruthy();
    // Stand next to it and look at it.
    x.s.player.x = dep.x + 4; x.s.player.z = dep.z; x.s.player.y = x.field!.height(dep.x + 4, dep.z);
    face(x, dep.x, dep.y + dep.height * 0.4, dep.z);
    x.update(0.05, NO_INPUT);
    expect(x.target?.kind).toBe('deposit');
    const before = Object.values(x.s.inv).reduce((a, b) => a + (b ?? 0), 0);
    for (let i = 0; i < 40; i++) { face(x, dep.x, dep.y + dep.height * 0.4, dep.z); x.update(0.05, input({ primary: true })); }
    const after = Object.values(x.s.inv).reduce((a, b) => a + (b ?? 0), 0);
    expect(after).toBeGreaterThan(before);
    expect(x.s.tool.charge).toBeLessThan(100);
    const credits = x.s.credits;
    for (let i = 0; i < 40 && x.target; i++) { face(x, dep.x, dep.y + dep.height * 0.4, dep.z); x.update(0.05, input({ secondary: true })); }
    expect(x.s.known.minerals.length).toBe(1);
    expect(x.s.credits).toBeGreaterThan(credits);
    x.s.suit.o2 = 40;
    x.recharge();
    expect(x.s.suit.o2).toBeGreaterThan(90);
  });

  it('drains life support and hazard protection on a frozen moon', () => {
    const { x } = freshExplorer();
    const cold = x.layout.bodies.find((b) => b.landable && x.profile(b.id).tDay < 150)!;
    expect(cold).toBeTruthy();
    // Drop in from space and land.
    x.s.mode = 'space';
    x.s.space.pos = [cold.pos[0], cold.pos[1] + cold.radius + 3000, cold.pos[2]];
    x.update(0.05, NO_INPUT);
    expect(x.s.mode).toBe('surface');
    expect(x.s.bodyId).toBe(cold.id);
    x.interact(); // too high
    for (let i = 0; i < 600 && !x.s.ship.landed; i++) { if (x.shipAlt() < 450 && !x.landing) x.interact(); x.update(0.1, input({ mz: x.shipAlt() > 450 ? 0 : -1, dy: x.shipAlt() > 450 ? 0.02 : 0 })); }
    expect(x.s.ship.landed).toBe(true);
    x.exitShip();
    expect(x.s.onFoot).toBe(true);
    for (let i = 0; i < 100; i++) x.update(0.1, NO_INPUT);
    expect(x.s.suit.hazard).toBeLessThan(95);
    expect(x.s.suit.o2).toBeLessThan(100);
    expect(x.s.known.worlds).toContain(cold.id);
  });
});

describe('the Wren and the Asterion', () => {
  it('flies from the ground to space, docks, crafts a jump cell and jumps', () => {
    const { g, x } = freshExplorer();
    x.board();
    expect(x.s.onFoot).toBe(false);
    x.update(0.1, input({ mz: 1 }));
    expect(x.s.ship.landed).toBe(false);
    // Climb steeply until the sky gives way to space.
    for (let i = 0; i < 1200 && x.s.mode === 'surface'; i++) x.update(0.1, input({ mz: 1, boost: true, dy: x.s.ship.pitch < 1.1 ? -0.05 : 0 }));
    expect(x.s.mode).toBe('space');
    // Point at the Asterion and fly there.
    for (let i = 0; i < 4000 && !x.dockable(); i++) {
      if (x.s.mode === 'surface') { x.update(0.1, input({ mz: 1, boost: true, dy: x.s.ship.pitch < 1.1 ? -0.05 : 0 })); continue; }
      const to = x.s.asterion.map((v, k) => v - x.s.space.pos[k]);
      const L = Math.hypot(...to);
      const fwd = x.forward();
      const want = to.map((v) => v / L);
      // Steer by rotating the quaternion directly toward the target.
      const q = x.quat.clone();
      const from = fwd.clone();
      const toV = from.clone().set(want[0], want[1], want[2]);
      const rot = q.clone().setFromUnitVectors(from, toV);
      x.quat.premultiply(rot);
      x.update(0.1, input({ mz: 1, boost: L > 20000 }));
    }
    expect(x.dockable()).toBe('asterion');
    x.interact();
    expect(x.s.mode).toBe('docked');
    expect(x.s.wren.fuel).toBe(100);
    // Craft a jump cell from gathered materials and jump.
    x.s.inv.helium3 = 25; x.s.inv.deuterium = 12;
    expect(x.refine('jumpcell').ok).toBe(true);
    expect(x.s.inv.jumpcell).toBe(1);
    const star = x.starsInRange()[0];
    expect(star).toBeTruthy();
    expect(x.jump(star.id).ok).toBe(true);
    for (let i = 0; i < 80; i++) x.update(0.1, NO_INPUT);
    expect(x.s.systemId).toBe(star.id);
    expect(g.s.loc.systemId).toBe(star.id);
    expect(x.s.mode).toBe('space');
    expect(x.s.stats.jumps).toBe(1);
    expect(['boarded', 'space', 'docked'].every((f) => x.flag(f))).toBe(true);
  });

  it('refuses hostile worlds and jumps without a cell', () => {
    const { x } = freshExplorer();
    x.s.mode = 'space';
    expect(x.jump(x.starsInRange()[0].id).ok).toBe(false);
    const hot = x.layout.bodies.find((b) => !b.landable && !b.giant);
    if (hot) {
      x.s.space.pos = [hot.pos[0], hot.pos[1] + hot.radius + 2000, hot.pos[2]];
      x.update(0.1, NO_INPUT);
      expect(x.s.mode).toBe('space');
      expect(Math.hypot(...x.s.space.pos.map((v, k) => v - hot.pos[k]))).toBeGreaterThan(hot.radius + 3500);
    }
  });

  it('trades and upgrades', () => {
    const { x } = freshExplorer();
    x.s.mode = 'space';
    x.dock('station');
    x.s.inv.copper = 100;
    const c0 = x.s.credits;
    expect(x.sell('copper', 50).ok).toBe(true);
    expect(x.s.credits).toBe(c0 + 50 * 18);
    x.s.inv.iron = 100; x.s.inv.silicate = 100;
    expect(x.upgrade('o2').ok).toBe(true);
    expect(x.lvl('o2')).toBe(1);
    expect(x.upgrade('range').ok).toBe(false); // only at the Asterion
  });

  it('needs no materials for refining or upgrades in free play', () => {
    const { x } = freshExplorer();
    for (const k of Object.keys(x.s.inv)) delete x.s.inv[k as keyof typeof x.s.inv];
    expect(x.refine('jumpcell').ok).toBe(true);
    expect(x.s.inv.jumpcell).toBe(1);
    expect(x.has('helium3')).toBe(0);
    x.s.credits = 1e6;
    expect(x.upgrade('o2').ok).toBe(true);
    expect(x.lvl('o2')).toBe(1);
    x.s.inv.jumpcell = x.cap('jumpcell');
    expect(x.refine('jumpcell').ok).toBe(false); // the pack is full
    x.freeMaterials = false;
    x.s.inv.jumpcell = 0;
    expect(x.refine('jumpcell').ok).toBe(false);
  });
});

describe('saving', () => {
  it('round-trips free play through a save', () => {
    const { g, x } = freshExplorer();
    for (let i = 0; i < 20; i++) x.update(0.1, input({ mz: 1 }));
    x.s.inv.copper = 7;
    const json = serialize(g.s);
    const g2 = new Game(deserialize(json));
    const x2 = new Explorer(g2);
    expect(x2.s.inv.copper).toBe(7);
    expect(x2.s.player.x).toBeCloseTo(x.s.player.x, 6);
    expect(x2.world?.id).toBe(x.world?.id);
  });

  it('has consistent tables', () => {
    const ids = new Set(RESOURCES.map((r) => r.id));
    for (const r of RECIPES) for (const k of [...Object.keys(r.in), ...Object.keys(r.out)]) expect(ids.has(k as never)).toBe(true);
    for (const u of UPGRADES) for (const l of u.levels) for (const k of Object.keys(l.cost)) expect(ids.has(k as never)).toBe(true);
    expect(GUIDE.length).toBeGreaterThan(5);
  });
});

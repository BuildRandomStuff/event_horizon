/**
 * Headless playthrough of the whole campaign through the public Game API:
 * every chapter is completed by actually measuring, analysing and arguing,
 * then the merger, ELIAS' death, the ringdown and the ending.
 */
import { describe, expect, it } from 'vitest';
import { DAY, HOUR } from '../src/core/units';
import { ANCHOR_BY_ID } from '../src/astro/anchors';
import { Game } from '../src/game/game';
import { deserialize, newGameState, serialize } from '../src/game/state';
import type { InstrumentType } from '../src/ship/components';
import type { TargetRef } from '../src/science/instruments';
import { dist } from '../src/core/vec';

function advance(g: Game, seconds: number) {
  g.waitTo(g.t + seconds);
  for (let i = 0; i < 20000 && g.waitUntil !== null; i++) { g.update(0.25); if (g.inSequence) g.flushSequences(); }
}

function goTo(g: Game, systemId: string) {
  g.s.loc = { systemId: g.s.loc.systemId, mode: 'space', r: g.system.jumpThreshold * 1.2 };
  g.s.ship.driveCharge = 1e13;
  const r = g.jump(systemId, true);
  expect(r.ok, r.reason).toBe(true);
  advance(g, g.s.loc.jump!.arrive - g.t + 60);
  expect(g.s.loc.systemId).toBe(systemId);
}

function dockHere(g: Game) {
  const st = g.system.station!;
  g.s.loc = { systemId: g.system.id, mode: 'orbit', bodyId: st.bodyId, orbitAlt: st.altitude };
  const r = g.dock();
  expect(r.ok, r.reason).toBe(true);
}

function obs(g: Game, ins: InstrumentType, ref: TargetRef, integration?: number) {
  const r = g.startObservation(ins, ref, integration);
  expect(r.ok, r.reason).toBe(true);
  g.hurryObservation();
  for (let i = 0; i < 5000 && g.s.pendingObs; i++) g.update(0.25);
  expect(g.s.pendingObs).toBeUndefined();
}

function analyze(g: Game, id: string, input: any) {
  const r = g.analyze(id, input);
  if ('error' in r) throw new Error(`${id}: ${r.error}`);
  return r;
}

function observatory(g: Game, anchorId: string) {
  const sys = g.galaxy.getSystem(`anchor:${anchorId}`);
  const key = (psr: string) => `anchor:${psr}|${sys.pos.map((v) => Math.round(v * 2)).join(',')}`;
  const ids = ANCHOR_BY_ID.get(anchorId)!.station!.monitors!.map((p) => analyze(g, 'timing', { targetId: key(p) }).id);
  return ids.length >= 2 ? analyze(g, 'coincidence', { inputs: ids }) : undefined;
}

function chapter(g: Game) {
  g.checkStory();
  return g.s.story.chapter;
}

describe('full campaign playthrough', () => {
  const g = new Game();
  const chirps: string[] = [];

  it('starts docked at Halcyon with a message and ELIAS greeting', () => {
    expect(g.s.loc.mode).toBe('docked');
    expect(g.system.station?.name).toBe('Halcyon Station');
    expect(g.s.messages[0].subject).toMatch(/Welcome/);
    expect(g.speech[0].who).toBe('Director Mireille Abara');
    expect(g.speech.some((s) => s.who === 'ELIAS')).toBe(true);
  });

  it('Act I: commissioning, Halcyon archive, Ilmari coincidence', () => {
    g.s.story.flags.satBridge = true;
    expect(g.calibrateInstrument('spectrometer').ok).toBe(true);
    advance(g, 2 * HOUR);
    const tamsin: TargetRef = { kind: 'star', id: g.system.stars[0].id };
    obs(g, 'spectrometer', tamsin);
    obs(g, 'photometer', tamsin);
    const r = analyze(g, 'stellar-radius', { targetId: tamsin.id });
    expect(r.results.radius.value).toBeGreaterThan(0.5);
    expect(r.results.radius.value).toBeLessThan(1.1);
    expect(chapter(g)).toBe('nonsense');

    expect(g.downloadArchive().ok).toBe(true);
    analyze(g, 'timing', { targetId: 'anchor:psr-k0731|0,0,0' });
    g.propose('intrinsic', 'anchor:psr-k0731', 'PSR K0731');
    expect(chapter(g)).toBe('second-opinion');

    goTo(g, 'anchor:ilmari');
    dockHere(g);
    expect(g.downloadArchive().ok).toBe(true);
    const c = observatory(g, 'ilmari')!;
    expect(c.flags).toContain('simultaneous');
    expect(g.s.db.hypotheses.find((h) => h.templateId === 'intrinsic')!.status).toBe('refuted');
    expect(chapter(g)).toBe('shape');
  });

  it('Act II: quadrupole, achromatic, Meridian clock fault, the chirp', () => {
    goTo(g, 'anchor:pells-rest');
    dockHere(g);
    g.downloadArchive();
    const c = observatory(g, 'pells-rest')!;
    expect(c.flags).toContain('quadrupolar');
    const pells = g.system.pos.map((v) => Math.round(v * 2)).join(',');
    const ch = analyze(g, 'chromatic', { targetId: `anchor:psr-k0731|${pells}` });
    expect(ch.flags).toContain('achromatic');
    g.propose('plasma', 'anchor:psr-k0731', 'PSR K0731');
    expect(chapter(g)).toBe('meridian');

    goTo(g, 'anchor:ostrava');
    dockHere(g);
    g.downloadArchive();
    const co = observatory(g, 'ostrava')!;
    const cc = analyze(g, 'clockcheck', { inputs: [co.id] });
    expect(cc.flags).toContain('clock-jump');
    expect(cc.flags).toContain('events-persist');
    g.propose('clock', co.data.observerName, co.data.observerName);
    g.propose('gw', 'global', 'the anomaly');
    expect(chapter(g)).toBe('rising');

    for (const c2 of g.s.db.derived.filter((d) => d.analysis === 'coincidence' && /Varga|Okonkwo|Meridian/.test(d.data?.observerName ?? ''))) {
      const fit = analyze(g, 'chirp', { inputs: [c2.id] });
      if (fit.flags?.includes('chirping')) chirps.push(fit.id);
    }
    expect(chirps.length).toBeGreaterThanOrEqual(3);
    // ELIAS has been logging lattice faults all along; give the log a few months of travel
    advance(g, 120 * DAY);
    expect(g.s.elias.syncLog.length).toBeGreaterThan(3);
    obs(g, 'spectrometer', { kind: 'elias', id: 'elias' }, 60);
    const log = g.s.db.measurements.filter((m) => m.tags?.includes('elias-sync')).at(-1)!;
    const pg = analyze(g, 'periodogram', { targetId: log.id });
    expect(pg.flags).toContain('periodic');
    g.propose('elias-detector', 'global', 'ELIAS');
    expect(chapter(g)).toBe('triangulation');
  });

  it('Act III: localisation into the Veil, a hidden SMBH, the runaway star', () => {
    for (const id of ['mirren', 'ashfall']) {
      goTo(g, `anchor:${id}`);
      dockHere(g);
      g.downloadArchive();
      const c = observatory(g, id)!;
      const fit = analyze(g, 'chirp', { inputs: [c.id] });
      expect(fit.flags).toContain('chirping');
      chirps.push(fit.id);
    }
    const loc = analyze(g, 'localize', { inputs: chirps });
    expect(loc.flags).toContain('veil');
    g.propose('source-corwin', 'global', 'Corwin X-1');
    g.propose('source-veil', 'global', 'the Veil');
    expect(chapter(g)).toBe('dark');

    // Radial velocities around the localised position, plus distant controls
    const centre = loc.data.pos;
    const inner = g.galaxy.starsNear(centre, 38).filter((s) => !s.anchor && dist(s.pos, centre) > 12).slice(0, 14);
    const outer = g.galaxy.starsNear(g.shipLy(), 40).filter((s) => !s.anchor && dist(s.pos, centre) > 75).slice(0, 5);
    let ok = 0;
    for (const s of [...inner, ...outer]) {
      const r = g.startObservation('spectrometer', { kind: 'remote', id: s.id }, 1800);
      if (!r.ok) continue;
      ok++;
      g.hurryObservation();
      while (g.s.pendingObs) g.update(0.25);
    }
    expect(ok).toBeGreaterThan(8);
    const kin = analyze(g, 'kinematic', {});
    expect(kin.results.mass.value).toBeGreaterThan(5e5);
    g.propose('smbh', 'global', 'the Veil');
    expect(chapter(g)).toBe('kestrel');

    obs(g, 'spectrometer', { kind: 'remote', id: 'anchor:kestrel' }, 1800);
    const tb = analyze(g, 'traceback', { targetId: 'anchor:kestrel' });
    expect(tb.flags).toContain('ejected');
    g.propose('third-body', 'global', 'the Choir');
    expect(chapter(g)).toBe('two-voices');
  });

  it('Act IV: the Choir, the binary, and the merger', () => {
    goTo(g, 'anchor:veil-core');
    const until = g.mergerIn();
    expect(until).toBeGreaterThan(25 * DAY);
    expect(until).toBeLessThan(125 * DAY);
    obs(g, 'xray', { kind: 'star', id: g.system.stars[0].id });
    const fl = g.s.db.measurements.filter((m) => m.tags?.includes('xray-flares')).at(-1)!;
    analyze(g, 'periodogram', { targetId: fl.id });
    g.propose('binary', 'global', 'the Choir');
    expect(chapter(g)).toBe('instrument');
    expect(g.s.elias.alive).toBe(true);
    advance(g, until + DAY);
    g.flushSequences();
    expect(g.s.story.flags.mergerSeen).toBe(true);
    expect(g.s.elias.alive).toBe(false);
    expect(g.s.elias.finalMessage).toMatch(/I was the instrument/);
    expect(g.s.db.measurements.some((m) => m.tags?.includes('merger-strain'))).toBe(true);
    advance(g, 2 * DAY);
    expect(chapter(g)).toBe('ringdown');
  });

  it('Act V: ringdown, the report, and an open universe', () => {
    g.readEliasArchive();
    const rd = analyze(g, 'ringdown', {});
    expect(rd.results.remnantMass.value).toBeGreaterThan(1.6e6);
    expect(rd.results.remnantMass.value).toBeLessThan(1.8e6);
    expect(rd.results.spin.value).toBeGreaterThan(0.6);
    // Death is permanent
    expect(g.restoreElias()).toMatch(/remembered accurately/);
    expect(g.s.elias.alive).toBe(false);
    goTo(g, 'anchor:halcyon');
    dockHere(g);
    expect(g.fileReport().ok).toBe(true);
    g.checkStory();
    expect(g.s.story.ended).toBe(true);
    expect(g.s.messages.at(-1)!.subject).toBe('Report accepted');
    // The sandbox continues
    goTo(g, 'anchor:corvane');
    expect(g.s.loc.systemId).toBe('anchor:corvane');
  });

  it('save games round-trip', () => {
    const json = serialize(g.s);
    const g2 = new Game(deserialize(json));
    expect(g2.s.db.measurements.length).toBe(g.s.db.measurements.length);
    expect(g2.s.elias.alive).toBe(false);
    expect(g2.system.id).toBe(g.system.id);
  });
});

describe('ship operations', () => {
  it('plans in-system transfers, charges the drive and jumps along a route', () => {
    const g = new Game();
    const sys = g.system;
    const target = sys.bodies.find((b) => b.id !== g.s.loc.bodyId && b.kind === 'planet' && b.tEq < 330)!;
    const plan = g.planTo({ bodyId: target.id });
    expect(plan.ok, plan.reason).toBe(true);
    expect(g.travelTo({ bodyId: target.id }).ok).toBe(true);
    advance(g, g.s.loc.transfer!.arrive - g.t + 10);
    expect(g.s.loc.mode).toBe('orbit');
    expect(g.s.loc.bodyId).toBe(target.id);
    expect(g.travelTo({ jumpPoint: true }).ok).toBe(true);
    advance(g, g.s.loc.transfer!.arrive - g.t + 10);
    expect(g.canJumpFromHere().ok).toBe(true);
    const route = g.planRouteTo('anchor:ilmari');
    expect(route).not.toBeNull();
    expect(route!.length).toBeGreaterThanOrEqual(2);
    const hop = route![0];
    const info = g.jumpInfo(hop.id);
    expect(info.distance).toBeLessThanOrEqual(info.range);
    g.startCharging();
    advance(g, 10 * DAY);
    expect(g.s.ship.driveCharge).toBeGreaterThanOrEqual(info.need);
    expect(g.jump(hop.id).ok).toBe(true);
    advance(g, info.transit + 60);
    expect(g.s.loc.systemId).toBe(hop.id);
    expect(g.s.route?.hops.length).toBe(route!.length - 1);
  });

  it('lands, samples, deploys installations and runs programs on them', () => {
    const g = new Game();
    const land = g.system.bodies.flatMap((b) => [b, ...b.moons]).find((b) => b.landable)!;
    g.s.loc = { systemId: g.system.id, mode: 'orbit', bodyId: land.id, orbitAlt: 300e3 };
    const probe = g.deploy('probe');
    expect(probe.ok, probe.reason).toBe(true);
    const r = g.land();
    expect(r.ok, r.reason).toBe(true);
    const smp = g.collectSample('rock');
    expect(smp.ok).toBe(true);
    expect(g.analyzeSample((smp as any).sample.id).ok).toBe(true);
    const st = g.deploy('weather-station');
    expect(st.ok, st.reason).toBe(true);
    g.saveProgram({ id: 'wx', name: 'weather', deviceId: st.inst!.id, source: 'for i in range(4) {\n  let a = observe("atmosphere", nil, 900)\n  wait(hours(6))\n}\nreport("done")' });
    g.runProgram('wx');
    advance(g, 2 * DAY);
    expect(g.runner.runs.get('wx')!.status).toBe('done');
    expect(g.s.db.measurements.filter((m) => m.source === 'program').length).toBeGreaterThanOrEqual(4);
    expect(g.s.db.notes.some((n) => /done/.test(n.text))).toBe(true);
  });

  it('ELIAS talks about context and repairs failures', () => {
    const g = new Game();
    const topics = g.topics().map((t) => t.id);
    expect(topics).toContain('here');
    expect(g.talk('here').text).toMatch(/Tamsin|Halcyon/);
    expect(g.talk('explain', 'chirp').text).toMatch(/3\/8/);
    const part = g.s.ship.design.parts.find((p) => p.defId === 'magnetometer')!;
    g.s.ship.parts[part.uid].health = 0;
    g.s.ship.parts[part.uid].failure = 'offline';
    g.askEliasRepair(part.uid);
    advance(g, 12 * HOUR);
    expect(g.s.ship.parts[part.uid].health).toBe(1);
  });
});

describe('named new game', () => {
  it('runs new-game setup for a fresh named state (intro message, docked start)', () => {
    const g = new Game(newGameState('Vega'), true);
    expect(g.s.playerName).toBe('Vega');
    expect(g.s.messages.length).toBeGreaterThan(0);
    expect(g.s.loc.mode).toBe('docked');
    expect(g.s.loc.bodyId).toBeTruthy();
  });
  it('does not re-run setup for a loaded save', () => {
    const g = new Game();
    const n = g.s.messages.length;
    const g2 = new Game(deserialize(serialize(g.s)));
    expect(g2.s.messages.length).toBe(n);
  });
});

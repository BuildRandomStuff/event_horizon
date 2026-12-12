/**
 * The campaign director. The campaign is guided: at every moment there is one
 * next thing to do, and the player does it with one button. The director looks
 * at the current objective and the real state of the world (what has been
 * measured, analysed, proposed, where the ship is) and offers the next step:
 * jump somewhere, dock, take a spectrum, run an analysis, propose a
 * hypothesis. Each step calls the same Game actions the free-play tools use,
 * so the science is still done for real; the director only decides the order.
 */
import type { Game } from '../game/game';
import { ANCHOR_BY_ID } from '../astro/anchors';
import { dist, type V3 } from '../core/vec';
import { DAY } from '../core/units';
import type { Derived } from '../science/types';
import type { InstrumentType } from '../ship/components';
import type { TargetRef } from '../science/instruments';
import { currentChapter, nextObjective } from './campaign';

type Result = { ok: boolean; reason?: string };

export interface Step {
  /** What pressing the action button will do. */
  label: string;
  /** Shown while the step plays out (a jump, a long wait). */
  busy?: string;
  /** Exterior camera target while the step runs (a star or body id, or 'ship'). */
  focus?: string;
  /** Camera view to switch to. */
  view?: 'exterior' | 'interior';
  run: () => Result | void;
}

/** Observatories with pulsar timing programmes, in the order the story visits them. */
const OBSERVATORIES = ['ilmari', 'pells-rest', 'ostrava', 'mirren', 'ashfall', 'brightwater', 'corvane'];

const asResult = (r: Derived | { error: string }): Result => ('error' in r ? { ok: false, reason: r.error } : { ok: true });
const near = (a?: V3, b?: V3) => !!a && !!b && dist(a, b) < 0.6;
const short = (id: string) => id.replace(/^anchor:/, '');

export class Director {
  /** What the last step is doing while the game catches up (jumping, waiting). */
  busyLabel = '';
  private tried = new Set<string>();
  private wasIdle = true;

  constructor(private g: Game) {}

  /** The game has finished whatever the last step started. */
  idle(): boolean {
    const g = this.g;
    const m = g.s.loc.mode;
    return g.waitUntil === null && !g.s.pendingObs && !g.inSequence && m !== 'jump' && m !== 'transit';
  }

  /** Called every frame: keeps journeys moving, since the campaign has no time-warp controls. */
  tick() {
    const g = this.g;
    if (!g.campaign || g.waitUntil !== null || g.inSequence) return;
    const loc = g.s.loc;
    if (loc.mode === 'jump' && loc.jump) g.waitTo(loc.jump.arrive + 1);
    else if (loc.mode === 'transit' && loc.transfer) g.waitTo(loc.transfer.arrive + 1);
    else if (g.s.pendingObs) g.hurryObservation();
    const idle = this.idle();
    if (idle && !this.wasIdle) { this.busyLabel = ''; g.checkStory(); } // tick the checklist the moment a step finishes
    this.wasIdle = idle;
  }

  /** The next step, or null while the game is busy, a choice is open, or the campaign is over. */
  next(): Step | null {
    const g = this.g;
    if (!g.campaign || g.s.story.ended || g.prompt || !this.idle()) return null;
    if (g.s.loc.mode === 'landed') return { label: 'Launch back to orbit', focus: 'ship', run: () => g.launch() };
    const ch = currentChapter(g.s.story);
    const obj = nextObjective(g.s.story);
    if (!ch || !obj) return null;
    return this.stepFor(`${ch.id}:${obj.id}`, ch.location) ?? { label: obj.text, run: () => ({ ok: false, reason: obj.hint ?? 'Nothing to do automatically here.' }) };
  }

  run(step: Step): Result {
    const r = step.run() ?? { ok: true };
    this.busyLabel = step.busy ?? '';
    this.g.checkStory();
    return r;
  }

  // ---------------------------------------------------------------- per objective
  private stepFor(key: string, location?: string): Step | null {
    const g = this.g;
    const star = () => g.system.stars[0];
    switch (key) {
      // Act I
      case 'commission:bridge': return { label: 'Take the command chair', view: 'interior', run: () => { g.s.story.flags.satBridge = true; } };
      case 'commission:cal': return { label: 'Calibrate the spectrometer', busy: 'Calibrating…', run: () => g.calibrateInstrument('spectrometer') };
      case 'commission:spec': return this.observe('spectrometer', { kind: 'star', id: star().id }, `Take a spectrum of ${star().name}`);
      case 'commission:phot': return this.observe('photometer', { kind: 'star', id: star().id }, `Measure how bright ${star().name} is`);
      case 'commission:radius': return { label: `Work out ${star().name}’s size`, run: () => asResult(g.analyze('stellar-radius', { targetId: star().id })) };
      case 'nonsense:dock': return this.dock();
      case 'nonsense:archive': return this.archive('anchor:halcyon');
      case 'nonsense:timing': return this.archive('anchor:halcyon') ?? { label: 'Look for glitches in pulsar K0731', run: () => asResult(g.analyze('timing', { targetId: this.key('anchor:psr-k0731', 'anchor:halcyon') })) };
      case 'nonsense:hyp': return this.propose('intrinsic', 'anchor:psr-k0731', 'PSR K0731', 'Suggest the glitches come from the pulsar itself');
      case 'second-opinion:travel': return this.travel('anchor:ilmari');
      case 'second-opinion:timing2': return this.timing('anchor:ilmari');
      case 'second-opinion:coinc': return this.coincidence('anchor:ilmari');
      case 'second-opinion:refute': {
        const h = g.s.db.hypotheses.find((x) => x.templateId === 'intrinsic' && x.subjectId === 'anchor:psr-k1104');
        return this.coincidence('anchor:ilmari') ?? (h ? null : this.propose('intrinsic', 'anchor:psr-k1104', 'PSR K1104', 'Test the glitch idea against K1104 too'));
      }
      // Act II
      case 'shape:travel': return this.travel('anchor:pells-rest');
      case 'shape:quad': return this.coincidence('anchor:pells-rest');
      case 'shape:chroma': return this.archive('anchor:pells-rest') ?? { label: 'Compare the events at two radio frequencies', run: () => asResult(g.analyze('chromatic', { targetId: this.key('anchor:psr-k0731', 'anchor:pells-rest') })) };
      case 'shape:plasma': return this.propose('plasma', 'anchor:psr-k0731', 'PSR K0731', 'Test whether interstellar plasma explains it');
      case 'meridian:travel': return this.travel('anchor:ostrava');
      case 'meridian:clockjump': {
        const co = this.coincAt('anchor:ostrava');
        return this.coincidence('anchor:ostrava') ?? { label: 'Check the events against Meridian’s clock log', run: () => asResult(g.analyze('clockcheck', { inputs: [co!.id] })) };
      }
      case 'meridian:refute': {
        const co = this.coincAt('anchor:ostrava');
        return this.coincidence('anchor:ostrava') ?? this.propose('clock', co!.data.observerName, co!.data.observerName, 'Test whether bad clocks explain it');
      }
      case 'meridian:gw': return this.propose('gw', 'global', 'the anomaly', 'Propose that the events are gravitational waves');
      case 'rising:chirp': return this.chirps(3);
      case 'rising:elias': return this.eliasDiagnostics(false);
      // Act III
      case 'triangulation:chirps': return this.chirps(4);
      case 'triangulation:localize': return this.localize();
      case 'triangulation:corwin': return this.propose('source-corwin', 'global', 'Corwin X-1', 'Test whether Corwin X-1 is the source');
      case 'triangulation:veil': return this.propose('source-veil', 'global', 'the Veil', 'Propose that the source is inside the Veil');
      case 'dark:travel': return this.travel('anchor:ashfall');
      case 'dark:rv': return this.starSpeeds();
      case 'dark:smbh': return this.propose('smbh', 'global', 'the Veil', 'Propose a hidden supermassive black hole');
      case 'kestrel:rv': return this.observe('spectrometer', { kind: 'remote', id: 'anchor:kestrel' }, 'Measure how fast Kestrel is moving', 1800);
      case 'kestrel:trace': return { label: 'Trace Kestrel’s path back in time', run: () => asResult(g.analyze('traceback', { targetId: 'anchor:kestrel' })) };
      case 'kestrel:third': return this.propose('third-body', 'global', 'the Choir', 'Explain how Kestrel was thrown out');
      // Act IV
      case 'two-voices:enter': return this.travel('anchor:veil-core');
      case 'two-voices:flares': return this.observe('xray', { kind: 'star', id: star().id }, 'Record the X-ray flares');
      case 'two-voices:binary': {
        const fl = g.s.db.measurements.filter((m) => m.tags?.includes('xray-flares')).at(-1);
        const pg = fl && g.s.db.derived.some((d) => d.analysis === 'periodogram' && d.inputs.includes(fl.id));
        if (fl && !pg) return { label: 'Time the flares', run: () => asResult(g.analyze('periodogram', { targetId: fl.id })) };
        return this.propose('binary', 'global', 'the Choir', 'Propose two black holes spiralling together');
      }
      case 'instrument:detector': return this.eliasDiagnostics(true);
      case 'instrument:wait': return { label: 'Hold position and wait for the merger', busy: 'Waiting for the wavefront…', focus: 'ship', run: () => g.waitTo(g.t + Math.max(60, g.mergerIn() + 600)) };
      // Act V
      case 'ringdown:archive': return { label: 'Open ELIAS’ archive', run: () => {
        const a = g.readEliasArchive();
        for (const e of a.archive.slice(-2)) g.speak('ELIAS (archive)', `${e.title}. ${e.text}`);
      } };
      case 'ringdown:ringdown': return { label: 'Measure the new black hole from the ringdown', run: () => asResult(g.analyze('ringdown', {})) };
      case 'ringdown:home': return this.travel('anchor:halcyon') ?? this.dock() ?? { label: 'File the report with Director Abara', run: () => g.fileReport() };
    }
    // Generic objectives shared by many chapters.
    const obj = key.split(':')[1];
    if (obj === 'archive' && location) return this.archive(location);
    if (obj === 'travel' && location) return this.travel(location);
    return null;
  }

  // ---------------------------------------------------------------- building blocks
  private name(sysId: string): string {
    const a = ANCHOR_BY_ID.get(short(sysId));
    if (a?.special === 'choir') return 'the Choir';
    return a?.station ? `${a.name} (${a.station.name})` : (this.g.galaxy.summaryById(sysId)?.name ?? short(sysId));
  }

  private pos(sysId: string): V3 { return this.g.galaxy.summaryById(sysId)!.pos; }

  /** Timing series key for a pulsar seen from a system. */
  private key(psrId: string, sysId: string): string { return `${psrId}|${this.pos(sysId).map((v) => Math.round(v * 2)).join(',')}`; }

  private derived(a: string): Derived[] { return this.g.s.db.derived.filter((d) => d.analysis === a); }
  private coincAt(sysId: string): Derived | undefined { return this.derived('coincidence').filter((d) => near(d.data?.observer, this.pos(sysId))).at(-1); }

  private travel(sysId: string): Step | null {
    const g = this.g;
    if (g.s.loc.systemId === sysId && g.s.loc.mode !== 'jump') return null;
    const name = this.name(sysId);
    const d = dist(this.pos(sysId), g.shipLy());
    return { label: `Jump to ${name} · ${d.toFixed(0)} light-years`, busy: `Jumping to ${name}…`, focus: 'ship', view: 'exterior', run: () => g.cinematicJump(sysId) };
  }

  private dock(): Step | null {
    const g = this.g;
    const st = g.system.station;
    if (!st || g.s.loc.mode === 'docked') return null;
    return { label: `Dock at ${st.name}`, focus: 'ship', run: () => g.cinematicDock() };
  }

  private archive(sysId: string): Step | null {
    const g = this.g;
    if (g.s.archives.includes(sysId)) return null;
    return this.travel(sysId) ?? this.dock() ?? { label: `Download the ${g.system.station?.name ?? 'station'} timing archive`, run: () => g.downloadArchive() };
  }

  private observe(ins: InstrumentType, ref: TargetRef, label: string, integration?: number): Step {
    const g = this.g;
    return {
      label, busy: 'Observing…', focus: ref.kind === 'star' || ref.kind === 'body' ? ref.id : undefined,
      run: () => { const r = g.startObservation(ins, ref, integration); if (r.ok) g.hurryObservation(); return r; },
    };
  }

  private propose(templateId: string, subjectId: string, subjectName: string, label: string): Step {
    const g = this.g;
    return { label, run: () => { g.propose(templateId, subjectId, subjectName); } };
  }

  /** Timing analyses for every pulsar an observatory monitors. */
  private timing(sysId: string): Step | null {
    const a = this.archive(sysId);
    if (a) return a;
    const g = this.g;
    const done = new Set(this.derived('timing').filter((d) => near(d.data?.observer, this.pos(sysId))).map((d) => d.data?.psrId));
    const todo = (ANCHOR_BY_ID.get(short(sysId))?.station?.monitors ?? []).map((p) => `anchor:${p}`).filter((p) => !done.has(p) && !this.tried.has(`timing:${p}:${sysId}`));
    if (!todo.length) return null;
    return {
      label: `Look for glitches in ${todo.length} pulsar${todo.length > 1 ? 's' : ''}`,
      run: () => {
        let ok = 0, reason = '';
        for (const p of todo) {
          this.tried.add(`timing:${p}:${sysId}`);
          const r = g.analyze('timing', { targetId: this.key(p, sysId) });
          if ('error' in r) reason = r.error; else ok++;
        }
        return ok ? { ok: true } : { ok: false, reason };
      },
    };
  }

  private coincidence(sysId: string): Step | null {
    if (this.coincAt(sysId)) return null;
    const t = this.timing(sysId);
    if (t) return t;
    const g = this.g;
    const latest = new Map<string, string>();
    for (const d of this.derived('timing')) if (near(d.data?.observer, this.pos(sysId))) latest.set(d.data.psrId, d.id);
    return { label: 'Check whether the pulsars glitch at the same moments', run: () => asResult(g.analyze('coincidence', { inputs: [...latest.values()] })) };
  }

  private chirpIds(): string[] {
    const by = new Map<string, string>();
    for (const d of this.derived('chirp')) if (d.flags?.includes('chirping')) by.set(d.data?.observerName, d.id);
    return [...by.values()];
  }

  /** Chirp fits from `need` different observatories: refit what we have, then visit more. */
  private chirps(need: number): Step | null {
    const g = this.g;
    const have = new Set(this.derived('chirp').filter((d) => d.flags?.includes('chirping')).map((d) => d.data?.observerName));
    if (have.size >= need) return null;
    const epoch = g.s.pacing.shifted;
    const refit = this.derived('coincidence').filter((c) => !have.has(c.data?.observerName) && !this.tried.has(`chirp:${c.id}:${epoch}`));
    if (refit.length) return {
      label: refit.length > 1 ? 'Measure how fast the bursts are speeding up' : `Measure the burst chirp at ${refit[0].data?.observerName}`,
      run: () => {
        for (const c of refit) { this.tried.add(`chirp:${c.id}:${epoch}`); g.analyze('chirp', { inputs: [c.id] }); }
      },
    };
    for (const id of OBSERVATORIES) {
      const sysId = `anchor:${id}`;
      if ((ANCHOR_BY_ID.get(id)?.station?.monitors?.length ?? 0) < 2 || this.coincAt(sysId)) continue;
      return this.coincidence(sysId);
    }
    return null;
  }

  private localize(): Step | null {
    if (this.derived('localize').some((d) => d.flags?.includes('localized'))) return null;
    const c = this.chirps(5);
    if (c) return c;
    const g = this.g;
    return { label: 'Triangulate where the waves come from', run: () => asResult(g.analyze('localize', { inputs: this.chirpIds() })) };
  }

  /** Radial velocities of stars around the localised source, then the kinematic mass. */
  private starSpeeds(): Step | null {
    const g = this.g;
    const loc = this.derived('localize').filter((d) => d.flags?.includes('localized')).at(-1);
    if (!loc) return this.localize();
    const measured = new Set(g.s.db.measurements.filter((m) => m.quantity === 'radial velocity').map((m) => m.targetId));
    if (measured.size >= 12 || this.tried.has('rv-survey')) return { label: 'Work out what those stars are orbiting', run: () => asResult(g.analyze('kinematic', {})) };
    return {
      label: 'Measure the speeds of stars around the Veil', busy: 'Taking spectra…',
      run: () => {
        this.tried.add('rv-survey');
        const centre: V3 = loc.data.pos;
        const inner = g.galaxy.starsNear(centre, 38).filter((s) => !s.anchor && dist(s.pos, centre) > 12).slice(0, 14);
        const outer = g.galaxy.starsNear(g.shipLy(), 40).filter((s) => !s.anchor && dist(s.pos, centre) > 75).slice(0, 5);
        let n = 0;
        for (const s of [...inner, ...outer]) {
          if (g.startObservation('spectrometer', { kind: 'remote', id: s.id }, 1800).ok) { g.finishObservationNow(); n++; }
        }
        return n ? { ok: true } : { ok: false, reason: 'No stars could be observed from here.' };
      },
    };
  }

  /** ELIAS' lattice fault log: diagnostics, a periodogram, and (when asked) the detector hypothesis. */
  private eliasDiagnostics(propose: boolean): Step | null {
    const g = this.g;
    const pgs = this.derived('periodogram').filter((d) => d.data?.source === 'elias-sync');
    const periodic = pgs.some((d) => d.flags?.includes('periodic'));
    if (propose && periodic) return this.propose('elias-detector', 'global', 'ELIAS', 'Propose that ELIAS’ faults are caused by the waves');
    if (g.s.elias.syncLog.length < 6) return { label: 'Keep listening while ELIAS logs more faults', busy: 'Listening…', run: () => g.waitTo(g.t + 30 * DAY) };
    return {
      label: 'Run diagnostics on ELIAS’ lattice',
      run: () => {
        const r = g.startObservation('spectrometer', { kind: 'elias', id: 'elias' }, 60);
        if (!r.ok) return r;
        g.finishObservationNow();
        const log = g.s.db.measurements.filter((m) => m.tags?.includes('elias-sync')).at(-1);
        if (!log) return { ok: false, reason: 'No fault log yet.' };
        return asResult(g.analyze('periodogram', { targetId: log.id }));
      },
    };
  }
}

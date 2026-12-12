/**
 * The Game: owns the persistent state and advances every simulation in
 * lock-step — ship systems, travel, ELIAS, programs on all devices,
 * installations, the anomaly and the campaign. UI, renderer, audio and the
 * network client only call actions on this class and listen to its event bus.
 */
import { EventBus, EV } from '../core/events';
import { RNG, hash, uid } from '../core/rng';
import { AU, C, DAY, G, HOUR, LY, M_SUN, YEAR, clamp, fmtDate, fmtDuration } from '../core/units';
import { V3, add, dist, len, scale, sub } from '../core/vec';
import { ANCHORS, CHOIR, NEBULAE } from '../astro/anchors';
import { sourceDistanceLy, tauObs, burstPeriodDays, mergerStrain } from '../astro/anomaly';
import { Galaxy, StarSystem, StarSummary } from '../astro/galaxy';
import { Body, allBodies, describeBody } from '../astro/planets';
import { describeStar } from '../astro/stellar';
import { EliasEvent, EliasContext, availableTopics, converse, react } from '../elias/dialogue';
import { advanceTask, assign, attemptRestore, eliasDies, remember, tickElias, writeArchive } from '../elias/elias';
import { AstraHost, AstraMeasurement, AstraTarget, DeviceHandle, ProgramRecord, ScriptRunner } from '../programming/api';
import { ANALYSES, AnalysisInput, runAnalysis } from '../science/analysis';
import { TEMPLATE_BY_ID, addMeasurements, evaluateAll, proposeHypothesis } from '../science/hypotheses';
import { DEFAULT_INTEGRATION, INSTRUMENT_NAMES, InstrumentInfo, ObsContext, ObserveRequest, TargetRef, archiveMeasurements, calibrate, calibrationBias, observe } from '../science/instruments';
import { Derived, Measurement } from '../science/types';
import { InstrumentType, Material, def } from '../ship/components';
import { DesignStats, ShipDesign, analyzeDesign, refitCost, validateDesign } from '../ship/design';
import { chargeNeeded, jumpRange, logShip, repairCost, repairPart, stepShip, syncParts, temperature, totalMass } from '../ship/sim';
import { CHAPTERS, CHAPTER_BY_ID, CONTRACT_KINDS, Contract, StoryView, contractDone, currentChapter, mergerPacing, nextObjective, updateStory } from '../story/campaign';
import { INSTALLATION_BY_KIND } from './installations';
import { GameMode, GameState, Installation, InstallationKind, Message, newGameState } from './state';
import { RouteHop, bodyPosition, findBody, jumpTime, planRoute, planTransfer, starPosition } from './travel';

/** Years of data in each station's timing archive. */
export const ARCHIVE_YEARS: Record<string, number> = {
  halcyon: 6, ilmari: 12, 'pells-rest': 20, corvane: 15, mirren: 40, ostrava: 25, brightwater: 11, ashfall: 30,
};

export const WARP_STEPS = [1, 10, 100, 1000, 1e4, 1e5, 1e6];

export interface Notice { id: string; t: number; text: string; kind: 'info' | 'good' | 'warn' | 'bad' | 'story'; real: number }
export interface Speech { t: number; who: string; text: string; id?: string }

export interface TargetOption {
  ref: TargetRef;
  name: string;
  group: string;
  info: string;
  distance?: string;
}

interface SeqStep { delay: number; run: () => void }

export class Game {
  s: GameState;
  galaxy: Galaxy;
  bus = new EventBus();
  runner: ScriptRunner;
  warpIndex = 0;
  paused = false;
  waitUntil: number | null = null;
  private waitRate = 1;
  playerRoomUid?: string;
  notices: Notice[] = [];
  speech: Speech[] = [];
  /** Choice prompt shown during scripted sequences. */
  prompt: { text: string; options: { label: string; run: () => void }[] } | null = null;
  private sysCache?: StarSystem;
  private statsCache?: { design: ShipDesign; stats: DesignStats; n: number };
  private storyTimer = 0;
  private realTime = 0;
  private lastEliasSpoke = -1e9;
  private seq: SeqStep[] = [];
  private seqTimer = 0;
  private rand: () => number;

  /** `fresh` marks a state from newGameState() that still needs new-game setup (it defaults to true when no state is given). */
  constructor(state?: GameState, fresh = !state) {
    this.s = state ?? newGameState();
    this.galaxy = new Galaxy(this.s.seed);
    const r = new RNG(hash('sim', this.s.seed, Math.floor(this.s.t)));
    this.rand = () => r.next();
    this.runner = new ScriptRunner(this.astraHost(), (id) => this.device(id));
    if (fresh) this.initNew();
    else for (const p of this.s.programs) if (p.autorun) this.runner.start(p, this.s.t);
  }

  private initNew() {
    const sys = this.system;
    if (sys.station) { this.s.loc.bodyId = sys.station.bodyId; this.s.loc.orbitAlt = sys.station.altitude; }
    remember(this.s.elias, this.s.t, 'arrival', `We left the yard at Halcyon together for the first time.`, { systemId: sys.id, systemName: sys.station?.name ?? sys.name, weight: 0.8, tags: ['halcyon', 'start'] });
    if (this.s.mode === 'freeplay') {
      this.unlockFreePlay();
      this.speak('ELIAS', `Free play, ${this.s.playerName}. Everything is unlocked: the whole Reach, every part in the shipyard, every instrument. Fuel, power and credits never run out.`);
      this.speak('ELIAS', 'Open the Free Play menu, the star button or the H key, to go anywhere instantly, land on a world, or open any of the ship’s tools.');
      return;
    }
    const ch = CHAPTERS[0];
    this.message(ch.intro.from, ch.intro.subject, this.fill(ch.intro.body), 'story');
    this.say('greeting');
  }

  /** True while the guided story is running. */
  get campaign(): boolean { return this.s.mode === 'campaign'; }

  // ------------------------------------------------------------------ free play
  /** Switch to free play: no objectives, everything unlocked, resources topped up. */
  unlockFreePlay() {
    const s = this.s;
    const was: GameMode = s.mode;
    s.mode = 'freeplay';
    s.story.ended = true;
    s.pacing.reachedChoir = true; // no more ephemeris revisions
    s.free ??= { infinite: true };
    s.db.credits = Math.max(s.db.credits, 1_000_000);
    for (const k of Object.keys(s.materials) as Material[]) s.materials[k] = Math.max(s.materials[k], 5000);
    s.ship.spares = Math.max(s.ship.spares, 200);
    this.refillAll();
    if (was !== 'freeplay') this.bus.emit(EV.MODE, { mode: 'freeplay' });
  }

  /** Fill every tank, the battery and the drive, and repair every part. */
  refillAll() {
    this.topUp();
    const sh = this.s.ship;
    for (const p of sh.design.parts) { const ps = sh.parts[p.uid]; if (ps) { ps.health = 1; ps.failure = undefined; ps.wear = 0; } }
    sh.heatExcess = 0;
    sh.crewDose = 0;
  }

  private topUp() {
    const st = this.stats, sh = this.s.ship;
    sh.propellant = { ...st.propellantCapacity };
    sh.battery = st.batteryCapacity;
    if (st.drive) sh.driveCharge = Math.max(sh.driveCharge, st.drive.chargeEnergy);
    sh.o2 = 600;
    sh.spares = Math.max(sh.spares, 50);
    this.s.db.credits = Math.max(this.s.db.credits, 100_000);
  }

  /** Arrive at a system instantly: in orbit by its station if it has one, otherwise at its jump point. */
  teleport(systemId: string): { ok: boolean; reason?: string } {
    if (!this.galaxy.summaryById(systemId)) return { ok: false, reason: 'Unknown system.' };
    const s = this.s;
    s.pendingObs = undefined;
    s.ship.burn = null;
    s.ship.charging = false;
    s.route = undefined;
    this.waitUntil = null;
    const first = !s.visited.includes(systemId);
    s.loc = { systemId, mode: 'space', r: 0 };
    this.sysCache = undefined;
    const sys = this.system;
    s.loc.r = sys.jumpThreshold * 1.2;
    if (sys.station) s.loc = { systemId, mode: 'orbit', bodyId: sys.station.bodyId, orbitAlt: sys.station.altitude };
    if (first) s.visited.push(systemId);
    this.say('arrive');
    this.bus.emit(EV.ARRIVED_SYSTEM, { systemId, first });
    return { ok: true };
  }

  /** Go straight into orbit of a body in this system. */
  orbitNow(bodyId: string): { ok: boolean; reason?: string } {
    const b = findBody(this.system, bodyId);
    if (!b) return { ok: false, reason: 'No such body here.' };
    this.s.pendingObs = undefined;
    this.s.loc = { systemId: this.s.loc.systemId, mode: 'orbit', bodyId, orbitAlt: Math.max(200e3, b.radius * 0.1) };
    this.bus.emit(EV.ARRIVED_BODY, { systemId: this.s.loc.systemId, bodyId });
    return { ok: true };
  }

  /** Orbit and land on a body in one go, ignoring the lander's limits (free play). */
  landNow(bodyId: string): { ok: boolean; reason?: string } {
    const r = this.orbitNow(bodyId);
    if (!r.ok) return r;
    return this.land(true);
  }

  /** The campaign's jump: straight to the jump point, drive charged, and away. */
  cinematicJump(targetId: string): { ok: boolean; reason?: string } {
    const s = this.s;
    if (s.loc.mode === 'landed') this.launch();
    if (s.loc.mode === 'jump') return { ok: false, reason: 'Already in transit.' };
    s.loc = { systemId: s.loc.systemId, mode: 'space', r: this.system.jumpThreshold * 1.2 };
    const target = this.galaxy.summaryById(targetId);
    if (!target) return { ok: false, reason: 'Unknown system.' };
    const need = chargeNeeded(this.stats, dist(target.pos, this.shipLy()), s.ship);
    s.ship.driveCharge = Math.max(s.ship.driveCharge, Number.isFinite(need) ? need : 0);
    const r = this.jump(targetId, true);
    if (r.ok && s.loc.jump) this.waitTo(s.loc.jump.arrive + 1);
    return r;
  }

  /** The campaign's docking: fly to the station and dock. */
  cinematicDock(): { ok: boolean; reason?: string } {
    const st = this.system.station;
    if (!st) return { ok: false, reason: 'There is no station here.' };
    if (this.s.loc.mode === 'landed') this.launch();
    this.s.loc = { systemId: this.s.loc.systemId, mode: 'orbit', bodyId: st.bodyId, orbitAlt: st.altitude };
    return this.dock();
  }

  /** Advance the simulation by `dt` game seconds at once, without real-time pacing. */
  fastForward(dt: number) {
    const end = this.s.t + dt;
    for (let i = 0; i < 100000 && this.s.t < end - 1e-3; i++) {
      this.step(Math.min(6 * HOUR, end - this.s.t));
      if (this.prompt || this.seq.length) break;
    }
    this.checkStory();
  }

  /** Complete the observation in progress at once. */
  finishObservationNow() {
    const p = this.s.pendingObs;
    if (p) this.fastForward(Math.max(1, p.until - this.s.t + 1));
  }

  // ------------------------------------------------------------------ accessors
  get t() { return this.s.t; }
  get system(): StarSystem {
    if (!this.sysCache || this.sysCache.id !== this.s.loc.systemId) this.sysCache = this.galaxy.getSystem(this.s.loc.systemId);
    return this.sysCache;
  }
  get stats(): DesignStats {
    const d = this.s.ship.design;
    if (!this.statsCache || this.statsCache.design !== d || this.statsCache.n !== d.parts.length) this.statsCache = { design: d, stats: analyzeDesign(d), n: d.parts.length };
    return this.statsCache.stats;
  }
  invalidateDesign() { this.statsCache = undefined; }
  get warp(): number { return WARP_STEPS[this.warpIndex]; }

  shipLy(): V3 {
    const j = this.s.loc.jump;
    if (this.s.loc.mode === 'jump' && j) {
      const a = this.galaxy.summaryById(j.from)?.pos ?? this.system.pos;
      const b = this.galaxy.summaryById(j.to)?.pos ?? this.system.pos;
      const f = clamp((this.s.t - j.depart) / (j.arrive - j.depart), 0, 1);
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
    }
    return this.system.pos;
  }

  /** Ship position (m) in the current system frame. */
  shipPos(t = this.s.t): V3 {
    const loc = this.s.loc;
    const sys = this.system;
    if ((loc.mode === 'orbit' || loc.mode === 'docked' || loc.mode === 'landed') && loc.bodyId) {
      const b = findBody(sys, loc.bodyId);
      const p = bodyPosition(sys, loc.bodyId, t);
      const r = (b?.radius ?? 0) + (loc.mode === 'landed' ? 0 : loc.orbitAlt ?? 0);
      return add(p, [r, 0, 0]);
    }
    if (loc.mode === 'transit' && loc.transfer) {
      const tr = loc.transfer;
      const to = tr.toBody ? bodyPosition(sys, tr.toBody, tr.arrive) : this.spacePoint(tr.toR ?? sys.jumpThreshold);
      const f = clamp((t - tr.depart) / (tr.arrive - tr.depart), 0, 1);
      const e = f * f * (3 - 2 * f);
      // Transfers sweep around the star (interpolate radius and angle), never through it.
      const r0 = Math.hypot(tr.fromPos[0], tr.fromPos[2]), r1 = Math.hypot(to[0], to[2]);
      const a0 = Math.atan2(tr.fromPos[2], tr.fromPos[0]);
      let da = Math.atan2(to[2], to[0]) - a0;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      const r = r0 + (r1 - r0) * e, a = a0 + da * e;
      return [r * Math.cos(a), tr.fromPos[1] + (to[1] - tr.fromPos[1]) * e, r * Math.sin(a)];
    }
    return this.spacePoint(loc.r ?? sys.jumpThreshold * 1.2);
  }

  /** The system's jump point lies along a fixed direction above the plane. */
  spacePoint(r: number): V3 {
    const a = (hash('jp', this.system.id) % 628) / 100;
    return [r * Math.cos(a) * 0.9, r * 0.3, r * Math.sin(a) * 0.9];
  }

  primaryDistance(): number { return Math.max(len(this.shipPos()), 1e7); }
  currentBody(): Body | undefined { return findBody(this.system, this.s.loc.bodyId); }

  // ------------------------------------------------------------------ main loop
  /** Advance by real seconds; returns game seconds simulated. */
  update(realDt: number): number {
    realDt = Math.min(realDt, 0.25);
    this.realTime += realDt;
    this.s.stats.playtime += realDt;
    this.runSequence(realDt);
    if (this.paused || this.prompt) return 0;
    let warp = this.warp;
    if (this.waitUntil !== null) {
      if (this.waitUntil - this.s.t <= 0) this.waitUntil = null;
      else warp = Math.max(warp, this.waitRate);
    }
    warp = Math.min(warp, this.maxWarp());
    let dt = realDt * warp;
    if (this.waitUntil !== null) dt = Math.min(dt, this.waitUntil - this.s.t);
    // Long waits (a jump, the weeks before the merger) may cover more ground per frame so slow machines aren't left watching the clock.
    dt = Math.min(dt, this.waitUntil !== null ? 8 * DAY : DAY);
    let done = 0;
    while (done < dt) {
      const h = Math.min(6 * HOUR, dt - done);
      this.step(h);
      done += h;
      if (this.prompt || this.seq.length) break;
    }
    this.storyTimer -= realDt;
    if (this.storyTimer <= 0) { this.storyTimer = 0.5; this.checkStory(); }
    return done;
  }

  /** Warp until game time t, completing in about 1.5 s of real time. */
  waitTo(t: number) {
    if (t <= this.s.t) return;
    this.waitUntil = t;
    this.waitRate = Math.max(1, (t - this.s.t) / 1.5);
  }

  /** Physical limits on time warp. */
  maxWarp(): number {
    if (this.s.ship.burn && this.s.loc.mode !== 'transit') return 1000;
    if (this.s.loc.mode === 'landed') return 1e5;
    return 2e6;
  }

  private step(dt: number) {
    const s = this.s;
    const t0 = s.t;
    if (s.mode === 'freeplay' && s.free?.infinite) this.topUp();
    const t1 = t0 + dt;
    // Ship systems
    const sys = this.system;
    const body = this.currentBody();
    const star = sys.stars[0];
    const r = this.primaryDistance();
    const lum = sys.stars.reduce((a, st) => a + st.luminosity, 0);
    let radiation = 660 + (star ? 400 * (1 + 8 * star.flareActivity) * (star.luminosity / Math.max((r / AU) ** 2, 1e-4)) : 0);
    if (body && s.loc.mode === 'landed') radiation = body.radiation;
    else if (body && (s.loc.mode === 'orbit' || s.loc.mode === 'docked')) radiation = Math.max(radiation, body.orbitRadiation);
    if (s.story.flags.flareUntil && t1 < s.story.flags.flareUntil) radiation *= 400;
    stepShip(s.ship, { starLuminosity: lum, starDistance: r, radiation, docked: s.loc.mode === 'docked', playerRoomUid: this.playerRoomUid, time: t0 }, dt, {
      failed: (uid2, defId, severity) => this.onFailure(uid2, defId, severity),
      warning: (code, text) => {
        this.notify(text, 'warn');
        if (code === 'overheat') this.say('overheat');
        if (code === 'load-shed') this.say('low-power');
      },
    }, this.rand);
    if (s.ship.doseRate > 5e-4) this.say('radiation');
    s.t = t1;

    // ELIAS
    const el = s.elias;
    const res = tickElias(el, s.clock, this.shipLy(), s.t, dt);
    for (const f of res.faults) {
      this.bus.emit(EV.BURST, { t: f.t, mag: f.mag });
      if (f.mag > 0.05) this.say('burst', f);
    }
    const done = advanceTask(el, s.t);
    if (done) this.completeEliasTask(done);

    // Pending observation
    if (s.pendingObs && s.t >= s.pendingObs.until) this.completeObservation();

    // Travel
    const loc = s.loc;
    if (loc.mode === 'transit' && loc.transfer && s.t >= loc.transfer.arrive) this.arriveTransfer();
    if (loc.mode === 'jump' && loc.jump && s.t >= loc.jump.arrive) this.arriveJump();
    if (s.ship.burn && s.t >= s.ship.burn.until) s.ship.burn = null;

    // Installations and programs
    this.tickInstallations(dt);
    this.runner.update(s.t);
    for (const run of this.runner.runs.values()) {
      if (run.status === 'done' && !(run as any).counted) { (run as any).counted = true; s.stats.programsCompleted++; }
    }

    // Anomaly pacing
    const tY = s.t / YEAR;
    const nm = mergerPacing(s.clock.mergerYear, tY, s.pacing.reachedChoir, false);
    if (nm !== s.clock.mergerYear) {
      s.clock.mergerYear = nm;
      s.pacing.shifted++;
      s.db.derived = s.db.derived.filter((d) => !['chirp', 'localize'].includes(d.analysis));
      this.message('Survey Ephemeris Service', 'Burst ephemeris revised', 'The reference ephemeris for the recurring timing events has been revised. Chirp fits and localisations made with the previous ephemeris have been withdrawn; please refit.', 'system');
    }

    // Merger
    if (s.elias.alive && s.story.chapter === 'instrument' && this.mergerIn() <= 0 && s.loc.systemId === 'anchor:veil-core' && !s.story.flags.mergerSeen) this.beginMerger();

    // Idle chatter
    if (this.realTime - this.lastEliasSpoke > 150 && s.t - el.lastIdle > 2 * DAY) { el.lastIdle = s.t; this.say('idle'); }
  }

  // ------------------------------------------------------------------ notifications & speech
  notify(text: string, kind: Notice['kind'] = 'info') {
    const n: Notice = { id: uid('n'), t: this.s.t, text, kind, real: this.realTime };
    this.notices.push(n);
    if (this.notices.length > 60) this.notices.shift();
    this.bus.emit(EV.NOTIFY, n);
  }

  /**
   * Deliver a message. In free play it lands in the comms log with a notice. In the campaign nothing pops up:
   * story and system messages are spoken line by line instead (or `spoken` lines, or nothing if `spoken` is false).
   */
  message(from: string, subject: string, body: string, kind: Message['kind'] = 'station', spoken?: string[] | false) {
    const campaign = this.campaign;
    const m: Message = { id: uid('msg'), t: this.s.t, from, subject, body, read: campaign, kind };
    this.s.messages.push(m);
    this.bus.emit(EV.MESSAGE, m);
    if (!campaign) { this.notify(`Message from ${from}: ${subject}`, kind === 'story' ? 'story' : 'info'); return; }
    if (spoken === false) return;
    const lines = spoken ?? (kind === 'story' || kind === 'system' ? letterLines(body) : []);
    const who = speakerName(from);
    for (const l of lines) this.speak(who, l);
  }

  private fill(text: string): string {
    return text.replace(/\{player\}/g, this.s.playerName).replace(/\{finalMessage\}/g, this.s.elias.finalMessage ?? '');
  }

  say(ev: EliasEvent, payload?: any): string | null {
    if (!this.s.elias.alive) return null;
    const r = react(this.s.elias, this.eliasContext(), ev, payload);
    if (!r) return null;
    // Under heavy warp, keep only important lines
    this.speak('ELIAS', r.text, r.id);
    return r.text;
  }

  speak(who: string, text: string, id?: string) {
    this.speech.push({ t: this.s.t, who, text, id });
    if (this.speech.length > 200) this.speech.shift();
    if (who === 'ELIAS') this.lastEliasSpoke = this.realTime;
    this.bus.emit(EV.ELIAS_SAY, { who, text, lineId: id, mood: this.s.elias.mood, glitch: this.s.elias.glitch });
  }

  eliasContext(): EliasContext {
    const s = this.s;
    const sys = this.system;
    const ch = currentChapter(s.story);
    const obj = nextObjective(s.story);
    const body = this.currentBody();
    const hyps: EliasContext['hyps'] = {};
    for (const h of s.db.hypotheses) {
      const prev = hyps[h.templateId];
      if (!prev || h.confidence > prev.confidence || h.status === 'refuted') hyps[h.templateId] = { status: h.status, confidence: h.confidence };
    }
    const tau = tauObs(s.clock, this.shipLy(), s.t);
    return {
      t: s.t,
      playerName: s.playerName,
      systemId: sys.id,
      systemName: sys.special === 'choir' ? 'the Choir' : sys.name,
      starText: sys.special === 'choir' ? 'no visible star — a dark, lensing centre' : sys.stars[0] ? describeStar(sys.stars[0]) : 'no star',
      special: sys.special ?? sys.anchor?.special,
      stationName: sys.station?.name,
      lore: sys.lore,
      location: s.loc.mode === 'jump' ? 'transit' : s.loc.mode,
      bodyName: body?.name,
      bodyText: body ? `${describeBody(body)}, ${Math.round(body.tSurface)} K${body.atmosphere ? `, ${body.atmosphere.pressure.toPrecision(2)} bar` : ', airless'}. ${body.landingNote}` : undefined,
      distanceToVeil: sourceDistanceLy(this.shipLy()),
      act: ch?.act ?? 5,
      chapterTitle: ch?.title ?? 'Open sky',
      objective: obj?.text,
      hint: obj?.hint,
      hyps,
      shipIssues: this.shipIssues(),
      shipSummary: this.shipSummary(),
      measurements: s.db.measurements.length,
      systemsVisited: s.visited.length,
      flags: s.story.flags,
      burstPeriodDays: s.db.derived.some((d) => d.analysis === 'chirp') ? burstPeriodDays(tau) : undefined,
      tauLocalYears: s.db.derived.some((d) => d.analysis === 'chirp') ? tau : undefined,
    };
  }

  shipIssues(): string[] {
    const s = this.s.ship;
    const out: string[] = [];
    for (const p of s.design.parts) {
      const ps = s.parts[p.uid];
      if (ps?.failure) out.push(`${def(p.defId).name} ${ps.failure}`);
    }
    if (s.lastPower.net < 0 && s.battery < this.stats.batteryCapacity * 0.3) out.push('battery below 30 % and draining');
    if (s.lastHeat.temperature > 330) out.push(`coolant at ${Math.round(s.lastHeat.temperature)} K`);
    if (s.spares < 4) out.push(`only ${s.spares} spare parts left`);
    if (s.propellant.fusion < 2000) out.push('fusion propellant low');
    return out;
  }

  shipSummary(): string {
    const s = this.s.ship;
    const st = this.stats;
    return `Power ${(s.lastPower.gen / 1e6).toFixed(2)} MW generated, ${(s.lastPower.load / 1e6).toFixed(2)} MW in use. Battery ${(100 * s.battery / Math.max(1, st.batteryCapacity)).toFixed(0)} %. Coolant ${Math.round(s.lastHeat.temperature)} K. Drive charge ${(100 * s.driveCharge / Math.max(1, st.drive?.chargeEnergy ?? 1)).toFixed(0)} %. Jump range ${jumpRange(s, st).toFixed(1)} ly.`;
  }

  // ------------------------------------------------------------------ ELIAS duties
  private onFailure(uid2: string, defId: string, severity: 'degraded' | 'offline') {
    const name = def(defId).name;
    this.notify(`${name} ${severity === 'offline' ? 'failed' : 'degraded'}`, 'bad');
    this.bus.emit(EV.PART_FAILED, { uid: uid2, defId, severity });
    this.say('failure', { defId, name, severity });
    const el = this.s.elias;
    if (el.alive && this.s.ship.spares >= repairCost(defId)) assign(el, this.s.t, 'repair', `Repairing ${name}`, 1.5 * HOUR * repairCost(defId), uid2);
    remember(el, this.s.t, 'fault', `The ${name} failed near ${this.system.name}.`, { weight: 0.25, systemId: this.system.id, systemName: this.system.name, tags: ['ship'] });
  }

  askEliasRepair(uid2: string): string {
    const p = this.s.ship.design.parts.find((q) => q.uid === uid2);
    if (!p || !this.s.elias.alive) return 'ELIAS is unavailable.';
    assign(this.s.elias, this.s.t, 'repair', `Repairing ${def(p.defId).name}`, 1.5 * HOUR * repairCost(p.defId), uid2);
    return `ELIAS: “On my way to the ${def(p.defId).name}.”`;
  }

  askEliasCalibrate(): string {
    if (!this.s.elias.alive) return 'ELIAS is unavailable.';
    for (const ins of this.stats.instruments.keys()) assign(this.s.elias, this.s.t, 'calibrate', `Calibrating ${INSTRUMENT_NAMES[ins]}`, 0.75 * HOUR, ins);
    return 'ELIAS: “I’ll work through the instruments one by one.”';
  }

  private completeEliasTask(task: { kind: string; target?: string; label: string }) {
    if (task.kind === 'repair' && task.target) {
      const r = repairPart(this.s.ship, task.target, this.s.t);
      const p = this.s.ship.design.parts.find((q) => q.uid === task.target);
      if (r.ok) { this.say('repaired', { name: p ? def(p.defId).name : 'Component' }); this.bus.emit(EV.PART_REPAIRED, { uid: task.target }); remember(this.s.elias, this.s.t, 'repair', `I repaired the ${p ? def(p.defId).name : 'part'} while you slept.`, { weight: 0.2, tags: ['ship'] }); }
      else this.speak('ELIAS', `I couldn’t finish the repair: ${r.reason}`);
    }
    if (task.kind === 'calibrate' && task.target) {
      calibrate(this.s.db, task.target, this.s.t);
      this.say('calibrated', { instrument: INSTRUMENT_NAMES[task.target as InstrumentType] });
    }
  }

  talk(topic: string, sub?: string) {
    const r = converse(this.s.elias, this.eliasContext(), topic, sub);
    this.speak('ELIAS', r.text);
    return r;
  }

  topics() { return availableTopics(this.s.elias, this.eliasContext()); }

  // ------------------------------------------------------------------ science
  instrumentMap(): Map<InstrumentType, InstrumentInfo> {
    const out = new Map<InstrumentType, InstrumentInfo>();
    for (const [k, v] of this.stats.instruments) {
      const ps = this.s.ship.parts[v.partUid];
      if (!ps || !ps.enabled || ps.health <= 0) continue;
      out.set(k, { ...v, quality: v.quality * (0.6 + 0.4 * ps.health) });
    }
    return out;
  }

  obsContext(source: Measurement['source'] = 'player', t = this.s.t): ObsContext {
    const loc = this.s.loc;
    return {
      t,
      galaxy: this.galaxy,
      clock: this.s.clock,
      system: this.system,
      shipLy: this.shipLy(),
      shipPos: this.shipPos(t),
      orbitingBodyId: loc.mode === 'orbit' || loc.mode === 'docked' ? loc.bodyId : undefined,
      altitude: loc.orbitAlt,
      landedBodyId: loc.mode === 'landed' ? loc.bodyId : undefined,
      bodyPos: (id) => bodyPosition(this.system, id, t),
      instruments: this.instrumentMap(),
      db: this.s.db,
      eliasSync: this.s.elias.syncLog,
      source,
    };
  }

  /** Every target the instruments can be pointed at from here. */
  targets(): TargetOption[] {
    const sys = this.system;
    const out: TargetOption[] = [];
    const here = this.shipPos();
    sys.stars.forEach((st, i) => out.push({ ref: { kind: 'star', id: st.id }, name: st.name, group: 'This system', info: describeStar(st), distance: `${(dist(here, starPosition(sys, i, this.s.t)) / AU).toFixed(2)} AU` }));
    for (const b of allBodies(sys.bodies)) out.push({ ref: { kind: 'body', id: b.id }, name: b.name, group: 'This system', info: describeBody(b), distance: `${(dist(here, bodyPosition(sys, b.id, this.s.t)) / AU).toFixed(3)} AU` });
    out.push({ ref: { kind: 'local', id: 'local' }, name: 'Local environment', group: 'In situ', info: 'fields and particles where the ship is' });
    if (this.s.elias.alive || this.s.elias.syncLog.length) out.push({ ref: { kind: 'elias', id: 'elias' }, name: 'ELIAS diagnostics', group: 'In situ', info: 'lattice synchronisation log' });
    const pos = this.shipLy();
    const remote = this.galaxy.starsNear(pos, 60).filter((s) => s.id !== sys.id).sort((a, b) => dist(a.pos, pos) - dist(b.pos, pos)).slice(0, 80);
    const anchors = this.galaxy.anchors.filter((a) => a.special !== undefined || a.pulsar || a.station).map((a) => this.galaxy.anchorSummary(a));
    const seen = new Set<string>();
    for (const s of [...anchors, ...remote]) {
      if (seen.has(s.id) || s.id === sys.id) continue;
      seen.add(s.id);
      const group = s.kind === 'neutronStar' ? 'Pulsars' : s.anchor ? 'Catalogued' : 'Nearby stars';
      out.push({ ref: { kind: 'remote', id: s.id }, name: s.special === 'choir' ? 'Veil core (Choir)' : s.name, group, info: `${s.spectral || s.kind}`, distance: `${dist(s.pos, pos).toFixed(1)} ly` });
    }
    for (const n of NEBULAE) out.push({ ref: { kind: 'nebula', id: n.id }, name: n.name, group: 'Nebulae', info: `${n.kind} nebula`, distance: `${dist(n.pos, pos).toFixed(0)} ly` });
    return out;
  }

  startObservation(instrument: InstrumentType, target: TargetRef, integration = DEFAULT_INTEGRATION[instrument], opts: { freqMHz?: number; dual?: boolean } = {}): { ok: boolean; reason?: string; duration?: number } {
    const s = this.s;
    if (s.pendingObs) return { ok: false, reason: `Busy: ${s.pendingObs.label}.` };
    if (s.loc.mode === 'jump') return { ok: false, reason: 'Instruments are stowed while the metric field is up.' };
    const req: ObserveRequest = { instrument, target, integration, ...opts };
    const res = observe(this.obsContext(), req);
    if (!res.ok) return { ok: false, reason: res.reason };
    const dur = Math.max(res.duration, integration);
    const info = this.stats.instruments.get(instrument);
    if (info) s.ship.busy[info.partUid] = s.t + dur;
    s.pendingObs = { until: s.t + dur, label: `${INSTRUMENT_NAMES[instrument]} → ${res.measurements[0]?.targetName ?? target.id}`, result: res };
    return { ok: true, duration: dur };
  }

  /** Finish the pending observation immediately by warping to its end. */
  hurryObservation() { if (this.s.pendingObs) this.waitTo(this.s.pendingObs.until); }

  private completeObservation() {
    const p = this.s.pendingObs!;
    this.s.pendingObs = undefined;
    const ms: Measurement[] = p.result.measurements;
    this.ingest(ms);
    this.notify(`${p.label}: ${p.result.summary}`, 'good');
    this.bus.emit('observation-done', { measurements: ms, summary: p.result.summary });
  }

  /** Add measurements to the database and react to them. */
  ingest(ms: Measurement[]) {
    if (!ms.length) return;
    addMeasurements(this.s.db, ms);
    for (const m of ms) {
      this.bus.emit(EV.MEASUREMENT, { measurement: m });
      this.maybeDiscover(m);
    }
    const first = ms[0];
    this.say('measurement', { instrument: first.instrument, bias: first.bias ?? calibrationBias(this.s.db, first.instrument, this.s.t) });
    this.reevaluate();
  }

  private maybeDiscover(m: Measurement) {
    const db = this.s.db;
    if (m.source === 'archive' || m.targetKind === 'environment' || m.targetKind === 'diagnostics') return;
    if (db.discoveries.some((d) => d.objectId === m.targetId)) return;
    const disc = { id: uid('disc'), objectId: m.targetId, name: m.targetName, kind: m.targetKind, t: this.s.t, by: this.s.playerName, note: `First characterised by the Asterion (${m.quantity}).` };
    db.discoveries.push(disc);
    db.credits += 8;
    this.bus.emit(EV.DISCOVERY, { discovery: disc });
    if (db.discoveries.length % 5 === 1) this.say('discovery', disc);
  }

  analyze(id: string, input: AnalysisInput): Derived | { error: string } {
    const r = runAnalysis({ db: this.s.db, galaxy: this.galaxy, clock: this.s.clock, t: this.s.t }, id, input);
    if ('error' in r) return r;
    this.s.db.derived.push(r);
    this.s.t += 600; // analysis takes ten minutes of crew time
    this.bus.emit(EV.ANALYSIS, { derived: r });
    this.say('analysis', r);
    if (r.flags?.includes('quadrupolar') || r.flags?.includes('chirping') || r.flags?.includes('veil') || r.flags?.includes('smbh') || r.flags?.includes('ejected'))
      remember(this.s.elias, this.s.t, 'discovery', `${r.title}: ${r.text.split('. ')[0]}.`, { weight: 0.9, systemId: this.system.id, systemName: this.system.name, tags: ['anomaly', r.analysis] });
    this.reevaluate();
    return r;
  }

  propose(templateId: string, subjectId: string, subjectName: string) {
    const h = proposeHypothesis(this.s.db, templateId, subjectId, subjectName, this.s.t);
    this.bus.emit(EV.HYPOTHESIS_CHANGED, { hypothesis: h, previous: null });
    this.reevaluate();
    return h;
  }

  private reevaluate() {
    for (const ch of evaluateAll(this.s.db, this.s.t)) {
      const tpl = TEMPLATE_BY_ID.get(ch.h.templateId);
      this.bus.emit(EV.HYPOTHESIS_CHANGED, { hypothesis: ch.h, previous: ch.prev });
      this.notify(`Hypothesis “${tpl?.title}” (${ch.h.subjectName}) → ${ch.h.status}`, ch.h.status === 'refuted' ? 'warn' : ch.h.status === 'confirmed' ? 'good' : 'info');
      this.say('hypothesis', { status: ch.h.status, title: tpl?.title, templateId: ch.h.templateId });
      if (ch.h.status === 'confirmed') { this.s.db.credits += 60; remember(this.s.elias, this.s.t, 'discovery', `We confirmed: ${ch.h.claim}`, { weight: 0.85, tags: ['anomaly', ch.h.templateId] }); }
    }
  }

  calibrateInstrument(ins: InstrumentType): { ok: boolean; reason?: string } {
    if (!this.stats.instruments.has(ins)) return { ok: false, reason: 'Instrument not fitted.' };
    if (this.s.pendingObs) return { ok: false, reason: 'Instruments busy.' };
    const info = this.stats.instruments.get(ins)!;
    this.s.ship.busy[info.partUid] = this.s.t + HOUR;
    this.s.pendingObs = { until: this.s.t + HOUR, label: `Calibrating ${INSTRUMENT_NAMES[ins]}`, result: { measurements: [], summary: 'Calibration complete; bias reset.' } };
    calibrate(this.s.db, ins, this.s.t + HOUR);
    this.waitTo(this.s.t + HOUR);
    return { ok: true };
  }

  // ------------------------------------------------------------------ station services
  station() {
    const sys = this.system;
    return this.s.loc.mode === 'docked' && sys.station ? sys.station : undefined;
  }

  downloadArchive(): { ok: boolean; reason?: string; count?: number } {
    const st = this.station();
    const sys = this.system;
    if (!st || !st.services.includes('archive')) return { ok: false, reason: 'Dock at a station with an archive.' };
    if (this.s.archives.includes(sys.id)) return { ok: false, reason: 'Archive already downloaded.' };
    const key = sys.anchor?.id ?? '';
    const years = ARCHIVE_YEARS[key] ?? 4;
    const ms = archiveMeasurements(this.galaxy, sys, st.monitors ?? [], this.s.t, years);
    this.s.archives.push(sys.id);
    this.s.t += 2 * HOUR;
    this.ingest(ms);
    this.notify(`Downloaded ${st.name} archive: ${ms.length} timing series, ${years} years.`, 'good');
    if (key === 'ashfall') {
      remember(this.s.elias, this.s.t, 'story', 'We downloaded my old programme’s archive at Ashfall. Thirty years of data nobody had read. You read it.', { weight: 1, systemId: sys.id, systemName: sys.name, tags: ['ashfall', 'personal'] });
      this.speak('ELIAS', 'Thirty years. It flagged every one of them, you know. Thirty-one anomalies, nobody reviewing. I am… glad it was us.');
      this.s.elias.rapport = Math.min(1, this.s.elias.rapport + 0.08);
    }
    return { ok: true, count: ms.length };
  }

  refuel(): { ok: boolean; reason?: string; cost?: number } {
    const st = this.station();
    if (!st?.services.includes('refuel')) return { ok: false, reason: 'No refuelling here.' };
    const cap = this.stats.propellantCapacity;
    let cost = 0;
    const price: Record<string, number> = { methalox: 0.002, xenon: 0.05, argon: 0.01, fusion: 0.02, water: 0.0005 };
    for (const k of Object.keys(cap) as (keyof typeof cap)[]) cost += Math.max(0, cap[k] - this.s.ship.propellant[k]) * price[k];
    cost = Math.ceil(cost);
    if (cost > this.s.db.credits) return { ok: false, reason: `Refuelling costs ${cost} cr; you have ${this.s.db.credits}.` };
    this.s.db.credits -= cost;
    for (const k of Object.keys(cap) as (keyof typeof cap)[]) this.s.ship.propellant[k] = cap[k];
    this.s.ship.o2 = 600;
    this.s.t += 3 * HOUR;
    return { ok: true, cost };
  }

  buySpares(n: number): { ok: boolean; reason?: string } {
    const st = this.station();
    if (!st?.services.includes('market') && !st?.services.includes('repair')) return { ok: false, reason: 'No market here.' };
    const cost = n * 6;
    if (cost > this.s.db.credits) return { ok: false, reason: 'Not enough credits.' };
    this.s.db.credits -= cost;
    this.s.ship.spares += n;
    return { ok: true };
  }

  buyMaterial(m: Material, n: number): { ok: boolean; reason?: string } {
    const st = this.station();
    if (!st?.services.includes('market')) return { ok: false, reason: 'No market here.' };
    const price: Record<Material, number> = { alloy: 1, polymer: 1, electronics: 3, ceramics: 2, spares: 6, regolith: 0.2, ice: 0.3, 'rare-earths': 5 };
    const cost = Math.ceil(price[m] * n);
    if (cost > this.s.db.credits) return { ok: false, reason: 'Not enough credits.' };
    this.s.db.credits -= cost;
    this.s.materials[m] += n;
    return { ok: true };
  }

  repairAllAtStation(): { ok: boolean; reason?: string; cost?: number } {
    const st = this.station();
    if (!st?.services.includes('repair')) return { ok: false, reason: 'No repair yard here.' };
    let cost = 0;
    for (const p of this.s.ship.design.parts) { const ps = this.s.ship.parts[p.uid]; if (ps.health < 1 || ps.wear > 0.2) cost += repairCost(p.defId) * 5; }
    if (cost > this.s.db.credits) return { ok: false, reason: `Yard repairs cost ${cost} cr.` };
    this.s.db.credits -= cost;
    for (const p of this.s.ship.design.parts) { const ps = this.s.ship.parts[p.uid]; ps.health = 1; ps.failure = undefined; ps.wear = 0; }
    this.s.t += 12 * HOUR;
    return { ok: true, cost };
  }

  /** Shipyard refit to a new design. */
  refit(design: ShipDesign): { ok: boolean; reason?: string } {
    const st = this.station();
    if (!st?.services.includes('shipyard')) return { ok: false, reason: 'Refits need a shipyard (Halcyon or Lindqvist).' };
    const errors = validateDesign(design).filter((i) => i.severity === 'error');
    if (errors.length) return { ok: false, reason: errors[0].text };
    const cost = refitCost(this.s.ship.design, design);
    let credits = 0;
    const mats = { ...this.s.materials };
    for (const [k, v] of Object.entries(cost) as [Material, number][]) {
      mats[k] = (mats[k] ?? 0) - v;
      if (mats[k] < 0) { credits += -mats[k] * 3; mats[k] = 0; }
    }
    if (credits > this.s.db.credits) return { ok: false, reason: `Missing materials would cost ${credits} cr.` };
    this.s.db.credits -= credits;
    this.s.materials = mats;
    this.s.ship.design = design;
    syncParts(this.s.ship);
    this.invalidateDesign();
    this.s.t += 2 * DAY;
    this.notify(`Refit complete: ${design.name}.`, 'good');
    return { ok: true };
  }

  fileReport(): { ok: boolean; reason?: string } {
    if (this.s.loc.systemId !== 'anchor:halcyon' || this.s.loc.mode !== 'docked') return { ok: false, reason: 'File the report at Halcyon Station.' };
    if (!this.s.db.derived.some((d) => d.analysis === 'ringdown')) return { ok: false, reason: 'The report needs the ringdown analysis.' };
    this.s.story.flags.reportFiled = true;
    return { ok: true };
  }

  readEliasArchive() {
    this.s.story.flags.readEliasArchive = true;
    return { archive: this.s.elias.archive, finalMessage: this.s.elias.finalMessage };
  }

  restoreElias(): string { return attemptRestore(this.s.elias); }

  // ------------------------------------------------------------------ travel
  /** Plan an in-system transfer to a body's orbit or to the jump point. */
  planTo(dest: { bodyId?: string; jumpPoint?: boolean }) {
    const sys = this.system;
    const from = this.shipPos();
    const fromR = len(from);
    let to: V3, toR: number;
    if (dest.bodyId) { to = bodyPosition(sys, dest.bodyId, this.s.t); toR = len(to); }
    else { toR = sys.jumpThreshold * 1.15; to = this.spacePoint(toR); }
    return planTransfer(sys, this.stats, this.s.ship, from, to, fromR, toR);
  }

  travelTo(dest: { bodyId?: string; jumpPoint?: boolean }): { ok: boolean; reason?: string } {
    const s = this.s;
    if (s.loc.mode === 'landed') return { ok: false, reason: 'Launch from the surface first.' };
    if (s.loc.mode === 'transit' || s.loc.mode === 'jump') return { ok: false, reason: 'Already under way.' };
    if (s.loc.mode === 'docked') this.undock();
    if (dest.bodyId && dest.bodyId === s.loc.bodyId && s.loc.mode === 'orbit') return { ok: false, reason: 'Already in orbit there.' };
    const plan = this.planTo(dest);
    if (!plan.ok) return { ok: false, reason: plan.reason };
    if (plan.prop) s.ship.propellant[plan.prop] -= plan.propellant;
    const fromPos = this.shipPos();
    const body = dest.bodyId ? findBody(this.system, dest.bodyId) : undefined;
    s.loc = { systemId: s.loc.systemId, mode: 'transit', transfer: { fromPos, toBody: dest.bodyId, toR: dest.jumpPoint ? this.system.jumpThreshold * 1.15 : undefined, depart: s.t, arrive: s.t + plan.time, kind: plan.kind }, orbitAlt: body ? Math.max(200e3, body.radius * 0.1) : undefined };
    if (plan.prop) s.ship.burn = { prop: plan.prop, until: plan.kind === 'brachistochrone' ? s.t + plan.time : s.t + 2 * HOUR, throttle: 1 };
    this.notify(`Transfer under way: ${fmtDuration(plan.time)}, Δv ${(plan.dv / 1000).toFixed(1)} km/s.`, 'info');
    return { ok: true };
  }

  private arriveTransfer() {
    const s = this.s;
    const tr = s.loc.transfer!;
    if (tr.toBody) {
      const b = findBody(this.system, tr.toBody);
      s.loc = { systemId: s.loc.systemId, mode: 'orbit', bodyId: tr.toBody, orbitAlt: s.loc.orbitAlt ?? 400e3 };
      this.notify(`In orbit of ${b?.name}.`, 'good');
      this.say('orbit');
      this.bus.emit(EV.ARRIVED_BODY, { systemId: s.loc.systemId, bodyId: tr.toBody });
    } else {
      s.loc = { systemId: s.loc.systemId, mode: 'space', r: tr.toR ?? this.system.jumpThreshold * 1.15 };
      this.notify('At the jump point. The metric drive can engage here.', 'good');
    }
  }

  setOrbitAltitude(alt: number) { if (this.s.loc.mode === 'orbit') this.s.loc.orbitAlt = Math.max(50e3, alt); }

  dock(): { ok: boolean; reason?: string } {
    const st = this.system.station;
    if (!st) return { ok: false, reason: 'No station in this system.' };
    if (this.s.loc.mode !== 'orbit' || this.s.loc.bodyId !== st.bodyId) return { ok: false, reason: `Travel to ${findBody(this.system, st.bodyId)?.name ?? 'the station'} orbit first.` };
    this.s.loc.mode = 'docked';
    this.s.loc.orbitAlt = st.altitude;
    this.say('dock');
    this.notify(`Docked at ${st.name}.`, 'good');
    this.offerContracts();
    return { ok: true };
  }

  undock() { if (this.s.loc.mode === 'docked') this.s.loc.mode = 'orbit'; }

  canJumpFromHere(): { ok: boolean; reason?: string } {
    const loc = this.s.loc;
    if (loc.mode === 'docked' || loc.mode === 'landed') return { ok: false, reason: 'Undock and travel to the jump point.' };
    if (loc.mode === 'transit' || loc.mode === 'jump') return { ok: false, reason: 'Under way.' };
    if (this.primaryDistance() < this.system.jumpThreshold) return { ok: false, reason: `Too deep in the gravity well: the drive engages beyond ${(this.system.jumpThreshold / AU).toFixed(2)} AU.` };
    return { ok: true };
  }

  jumpInfo(targetId: string) {
    const target = this.galaxy.summaryById(targetId);
    const d = target ? dist(target.pos, this.shipLy()) : Infinity;
    const range = jumpRange(this.s.ship, this.stats);
    const need = chargeNeeded(this.stats, d, this.s.ship);
    const here = this.canJumpFromHere();
    const reason = !target ? 'Unknown target.' : d > range ? `Out of range (${d.toFixed(1)} ly; range ${range.toFixed(1)} ly). Plot a route.` : !here.ok ? here.reason : this.s.ship.driveCharge < need ? `Drive charge ${(this.s.ship.driveCharge / 1e9).toFixed(0)} / ${(need / 1e9).toFixed(0)} GJ.` : undefined;
    return { target, distance: d, range, need, ok: !reason, reason, transit: jumpTime(d) };
  }

  startCharging() { if (this.stats.drive) this.s.ship.charging = true; }
  stopCharging() { this.s.ship.charging = false; }

  /** Time (s) until the drive holds `need` J at the current surplus. */
  chargeEta(need: number): number {
    const st = this.stats;
    if (!st.drive) return Infinity;
    const missing = Math.max(0, need - this.s.ship.driveCharge);
    const rate = Math.min(st.drive.chargePower, Math.max(1e4, this.s.ship.lastPower.gen - (this.s.ship.lastPower.load - (this.s.ship.charging ? 0 : 0)))) * 0.92;
    return missing / Math.max(rate, 1e4);
  }

  jump(targetId: string, force = false): { ok: boolean; reason?: string } {
    const info = this.jumpInfo(targetId);
    if (!info.ok && !force) return { ok: false, reason: info.reason };
    const s = this.s;
    const from = s.loc.systemId;
    s.ship.driveCharge = Math.max(0, s.ship.driveCharge - info.need);
    s.ship.charging = false;
    if (this.stats.drive) s.ship.heatExcess += this.stats.drive.heatPerJump;
    s.loc = { systemId: from, mode: 'jump', jump: { from, to: targetId, depart: s.t, arrive: s.t + info.transit, distanceLy: info.distance } };
    s.stats.jumps++;
    s.stats.distanceLy += info.distance;
    this.say('jump', { distanceLy: info.distance });
    this.bus.emit(EV.JUMP_START, { from, to: targetId, distanceLy: info.distance });
    return { ok: true };
  }

  private arriveJump() {
    const s = this.s;
    const j = s.loc.jump!;
    s.loc = { systemId: j.to, mode: 'space', r: 0 };
    this.sysCache = undefined;
    const sys = this.system;
    s.loc.r = sys.jumpThreshold * 1.2;
    const first = !s.visited.includes(sys.id);
    if (first) s.visited.push(sys.id);
    if (s.route && s.route.hops.length && s.route.hops[0].id === sys.id) s.route.hops.shift();
    if (s.route && !s.route.hops.length) s.route = undefined;
    if (first) {
      remember(s.elias, s.t, 'arrival', `We arrived at ${sys.special === 'choir' ? 'the Choir' : sys.name} for the first time. ${sys.stars[0] ? describeStar(sys.stars[0]) : ''}.`, { systemId: sys.id, systemName: sys.name, weight: sys.anchor ? 0.7 : 0.3, tags: [sys.anchor?.id ?? 'procedural'] });
      if (!sys.anchor) { s.db.credits += 15; s.db.discoveries.push({ id: uid('disc'), objectId: sys.id, name: sys.name, kind: 'star system', t: s.t, by: s.playerName, note: 'First survey visit.' }); }
    }
    if (sys.id === 'anchor:veil-core' && !s.pacing.reachedChoir) {
      s.pacing.reachedChoir = true;
      s.clock.mergerYear = mergerPacing(s.clock.mergerYear, s.t / YEAR, true, true);
    }
    this.notify(`Arrived at ${sys.special === 'choir' ? 'the Choir' : sys.name}.`, 'good');
    this.say('arrive');
    this.bus.emit(EV.ARRIVED_SYSTEM, { systemId: sys.id, first });
  }

  planRouteTo(targetId: string): RouteHop[] | null {
    const target = this.galaxy.summaryById(targetId);
    const here = this.galaxy.summaryById(this.system.id) ?? ({ id: this.system.id, name: this.system.name, pos: this.system.pos } as StarSummary);
    if (!target) return null;
    const range = jumpRange(this.s.ship, this.stats) * 0.97;
    const r = planRoute(this.galaxy, here, target, range);
    if (r) this.s.route = { hops: r.map((h) => ({ id: h.id, name: h.name, distance: h.distance })), target: targetId };
    return r;
  }

  // ------------------------------------------------------------------ surface
  /** Land from orbit. `force` skips the lander's limits (free play), but never lands on a world with no surface. */
  land(force = false): { ok: boolean; reason?: string } {
    const s = this.s;
    const b = this.currentBody();
    if (s.loc.mode !== 'orbit' || !b) return { ok: false, reason: 'Enter orbit of a body first.' };
    if (!b.landable) return { ok: false, reason: b.landingNote };
    if (!force) {
      const lander = this.stats.lander;
      if (!lander) return { ok: false, reason: 'No lander bay fitted.' };
      if (b.gravity > lander.maxGravity) return { ok: false, reason: `Surface gravity ${b.gravity.toFixed(1)} m/s² exceeds the lander’s limit.` };
      if (b.atmosphere && b.atmosphere.pressure > 0.05 && !lander.heatShield) return { ok: false, reason: 'Atmospheric entry needs a heat shield.' };
      const dvNeeded = 2 * Math.sqrt(G * b.mass / b.radius) * (b.atmosphere && b.atmosphere.pressure > 0.1 ? 0.6 : 1);
      if (dvNeeded > lander.dv) return { ok: false, reason: `Round trip needs ${(dvNeeded / 1000).toFixed(1)} km/s; the lander has ${(lander.dv / 1000).toFixed(1)}.` };
    }
    const rng = new RNG(hash('site', b.id, s.stats.landings));
    s.loc = { ...s.loc, mode: 'landed', site: [rng.float(-60, 60), rng.float(-180, 180)] };
    s.stats.landings++;
    s.t += 1.5 * HOUR;
    remember(s.elias, s.t, 'landing', `We landed on ${b.name}. ${describeBody(b)}, ${Math.round(b.tSurface)} K.`, { systemId: this.system.id, systemName: this.system.name, weight: 0.6, tags: ['landing'] });
    this.say('land');
    this.bus.emit(EV.LANDED, { bodyId: b.id });
    return { ok: true };
  }

  launch(): { ok: boolean; reason?: string } {
    if (this.s.loc.mode !== 'landed') return { ok: false, reason: 'Not on a surface.' };
    this.s.loc = { ...this.s.loc, mode: 'orbit', site: undefined };
    this.s.t += HOUR;
    this.say('launch');
    this.bus.emit(EV.LAUNCHED, { bodyId: this.s.loc.bodyId });
    return { ok: true };
  }

  collectSample(kind: 'rock' | 'regolith' | 'ice' | 'atmosphere' = 'rock') {
    const b = this.currentBody();
    if (this.s.loc.mode !== 'landed' || !b) return { ok: false, reason: 'Land first.' };
    const rng = new RNG(hash('sample', b.id, this.s.db.samples.length));
    const comp: Record<string, number> = {};
    const src = kind === 'atmosphere' ? b.atmosphere?.composition ?? {} : b.geology.composition;
    let tot = 0;
    for (const [k, v] of Object.entries(src)) { const x = Math.max(0, v * (1 + rng.gauss(0, 0.15))); comp[k] = x; tot += x; }
    for (const k of Object.keys(comp)) comp[k] /= tot || 1;
    const sample = { id: uid('s'), t: this.s.t, bodyId: b.id, bodyName: b.name, site: this.s.loc.site ?? [0, 0], composition: comp, analyzed: false, kind };
    this.s.db.samples.push(sample);
    this.s.stats.samples++;
    this.s.materials[kind === 'ice' ? 'ice' : 'regolith'] += 2;
    this.s.t += 20 * 60;
    this.bus.emit(EV.SAMPLE, { sample });
    return { ok: true, sample };
  }

  analyzeSample(id: string) {
    const smp = this.s.db.samples.find((x) => x.id === id);
    if (!smp) return { ok: false, reason: 'No such sample.' };
    if (!this.stats.hasLab) return { ok: false, reason: 'Needs a laboratory module.' };
    smp.analyzed = true;
    const text = Object.entries(smp.composition).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${(v * 100).toFixed(1)} %`).join(', ');
    const m: Measurement = { id: uid('m'), t: this.s.t + 2 * HOUR, targetId: smp.bodyId, targetName: smp.bodyName, targetKind: 'sample', quantity: 'sample composition', value: 0, sigma: 0, unit: '', instrument: 'lab', systemId: this.system.id, observerPos: this.shipLy(), source: 'player', text, tags: ['sample', smp.kind] };
    this.s.t += 2 * HOUR;
    this.ingest([m]);
    return { ok: true, text };
  }

  // ------------------------------------------------------------------ installations
  probesLeft(): number { return this.stats.probes - this.s.installations.filter((i) => i.kind === 'probe' && i.owner === 'player').length; }

  deploy(kind: InstallationKind): { ok: boolean; reason?: string; inst?: Installation } {
    const d = INSTALLATION_BY_KIND.get(kind)!;
    const loc = this.s.loc;
    const b = this.currentBody();
    if (d.placement === 'surface' && loc.mode !== 'landed') return { ok: false, reason: 'Must be deployed on a surface.' };
    if (d.placement === 'orbit' && loc.mode !== 'orbit' && loc.mode !== 'docked') return { ok: false, reason: 'Must be deployed from orbit.' };
    if (d.placement === 'space' && (loc.mode === 'landed' || loc.mode === 'transit' || loc.mode === 'jump')) return { ok: false, reason: 'Deploy in free space or orbit.' };
    if (d.usesProbe && this.probesLeft() <= 0) return { ok: false, reason: 'Probe magazine empty.' };
    for (const [m, n] of Object.entries(d.cost) as [Material, number][]) if ((this.s.materials[m] ?? 0) < n) return { ok: false, reason: `Needs ${n} ${m}.` };
    if (this.s.db.credits < d.credits) return { ok: false, reason: `Needs ${d.credits} cr.` };
    for (const [m, n] of Object.entries(d.cost) as [Material, number][]) this.s.materials[m] -= n;
    this.s.db.credits -= d.credits;
    const inst: Installation = {
      id: uid('i'), kind, name: `${d.name} ${this.s.installations.filter((i) => i.kind === kind).length + 1}`, systemId: this.system.id, bodyId: b?.id,
      site: loc.site, orbitAlt: d.placement === 'orbit' ? (loc.orbitAlt ?? 400e3) : undefined, built: this.s.t, health: 1, owner: 'player', buffer: 0, lastSync: this.s.t,
    };
    this.s.installations.push(inst);
    this.s.t += d.placement === 'surface' ? 6 * HOUR : HOUR;
    this.bus.emit(EV.INSTALLATION_BUILT, { installation: inst });
    this.notify(`${inst.name} deployed${b ? ` at ${b.name}` : ''}.`, 'good');
    return { ok: true, inst };
  }

  private tickInstallations(dt: number) {
    for (const i of this.s.installations) {
      i.health = Math.max(0, i.health - dt / (5 * YEAR));
      if (i.kind === 'strain-monitor' && i.systemId === this.s.loc.systemId) {
        // Strain monitors log every burst passing them; their log is available as a measurement on demand.
      }
    }
  }

  /** Whether data from an installation can reach the database right now. */
  linked(i: Installation): boolean {
    return i.systemId === this.s.loc.systemId || this.s.installations.some((r) => r.kind === 'relay' && r.systemId === i.systemId);
  }

  // ------------------------------------------------------------------ programs
  device(id: string): DeviceHandle | undefined {
    if (id === 'ship') return this.shipDevice();
    const inst = this.s.installations.find((i) => i.id === id);
    if (!inst) return undefined;
    return this.installationDevice(inst);
  }

  devices(): { id: string; name: string }[] {
    return [{ id: 'ship', name: 'Asterion' }, ...this.s.installations.filter((i) => INSTALLATION_BY_KIND.get(i.kind)!.instruments.length).map((i) => ({ id: i.id, name: `${i.name} (${this.galaxy.summaryById(i.systemId)?.name ?? i.systemId})` }))];
  }

  private resolveAstraTarget(t: AstraTarget): TargetRef {
    return { kind: t.kind, id: t.id };
  }

  private toAstraMeasurement(m: Measurement): AstraMeasurement {
    const res = m.tags?.includes('timing') ? m.value : undefined;
    return { id: m.id, quantity: m.quantity, value: m.value, sigma: m.sigma, unit: m.unit, target: m.targetName, t: m.t, residual: res, points: m.series?.t.length, text: m.text };
  }

  private shipDevice(): DeviceHandle {
    return {
      id: 'ship', name: 'Asterion', kind: 'ship',
      instruments: () => [...this.instrumentMap().keys()],
      slew: (tg) => (tg.kind === 'remote' || tg.kind === 'star' || tg.kind === 'body' ? 120 : 5),
      observe: (t, inst, tg, secs, opts) => {
        const ctx = this.obsContext('program', t);
        const ref = tg ? this.resolveAstraTarget(tg) : { kind: 'local' as const, id: 'local' };
        const integration = secs > 0 ? secs : DEFAULT_INTEGRATION[inst as InstrumentType];
        if (opts.radius && ctx.orbitingBodyId) { const b = findBody(this.system, ctx.orbitingBodyId); if (b) ctx.altitude = b.radius * (Number(opts.radius) - 1); }
        const r = observe(ctx, { instrument: inst as InstrumentType, target: ref, integration, freqMHz: opts.freqMHz });
        return { duration: Math.max(r.duration, integration), result: () => { if (!r.ok) return r.reason ?? 'observation failed'; this.ingest(r.measurements); return r.measurements.map((m) => this.toAstraMeasurement(m)); } };
      },
      status: () => ({ power: this.s.ship.lastPower.gen, battery: this.s.ship.battery, temperature: this.s.ship.lastHeat.temperature, charge: this.s.ship.driveCharge, system: this.system.name, mode: this.s.loc.mode }),
    };
  }

  private installationDevice(inst: Installation): DeviceHandle {
    const d = INSTALLATION_BY_KIND.get(inst.kind)!;
    const sys = () => this.galaxy.getSystem(inst.systemId);
    return {
      id: inst.id, name: inst.name, kind: inst.kind === 'probe' || inst.kind === 'rover' ? 'probe' : 'station',
      instruments: () => (inst.health > 0 ? [...d.instruments] : []),
      slew: () => 60,
      observe: (t, ins, tg, secs) => {
        const s2 = sys();
        const instruments = new Map<InstrumentType, InstrumentInfo>([[ins as InstrumentType, { quality: d.quality * inst.health, aperture: d.aperture, partUid: inst.id }]]);
        const ctx: ObsContext = {
          t, galaxy: this.galaxy, clock: this.s.clock, system: s2, shipLy: s2.pos,
          shipPos: inst.bodyId ? add(bodyPosition(s2, inst.bodyId, t), [(findBody(s2, inst.bodyId)?.radius ?? 0) + (inst.orbitAlt ?? 0), 0, 0]) : [s2.jumpThreshold, 0, 0],
          orbitingBodyId: inst.orbitAlt !== undefined ? inst.bodyId : undefined, altitude: inst.orbitAlt,
          landedBodyId: inst.orbitAlt === undefined ? inst.bodyId : undefined,
          bodyPos: (id) => bodyPosition(s2, id, t), instruments, db: this.s.db, source: 'program',
        };
        const ref = tg ? this.resolveAstraTarget(tg) : { kind: 'local' as const, id: 'local' };
        const integration = secs > 0 ? secs : DEFAULT_INTEGRATION[ins as InstrumentType];
        const r = observe(ctx, { instrument: ins as InstrumentType, target: ref, integration });
        return {
          duration: Math.max(r.duration, integration),
          result: () => {
            if (!r.ok) return r.reason ?? 'observation failed';
            if (this.linked(inst)) this.ingest(r.measurements);
            else { inst.buffer += r.measurements.length; (inst as any).pending = [...((inst as any).pending ?? []), ...r.measurements].slice(-2000); }
            return r.measurements.map((m) => this.toAstraMeasurement(m));
          },
        };
      },
      status: () => ({ health: inst.health, buffer: inst.buffer, linked: this.linked(inst) }),
    };
  }

  /** Flush buffered installation data when the ship visits or a relay exists. */
  syncInstallations() {
    for (const i of this.s.installations) {
      const pend = (i as any).pending as Measurement[] | undefined;
      if (pend?.length && this.linked(i)) { this.ingest(pend); (i as any).pending = []; i.buffer = 0; i.lastSync = this.s.t; }
    }
  }

  private astraHost(): AstraHost {
    const toTarget = (o: TargetOption): AstraTarget => ({ __target: true, id: o.ref.id, kind: o.ref.kind, name: o.name, type: o.info, distance: o.distance ? parseFloat(o.distance) : undefined });
    return {
      findTargets: (kind, radius, from) => {
        const pos = from.kind === 'ship' ? this.shipLy() : this.galaxy.summaryById(this.s.installations.find((i) => i.id === from.id)?.systemId ?? '')?.pos ?? this.shipLy();
        const stars = [...this.galaxy.starsNear(pos, Math.min(radius, 80)), ...this.galaxy.anchors.map((a) => this.galaxy.anchorSummary(a)).filter((s) => dist(s.pos, pos) <= radius)];
        const seen = new Set<string>();
        return stars.filter((s) => {
          if (seen.has(s.id)) return false;
          seen.add(s.id);
          if (kind === 'pulsar') return s.kind === 'neutronStar';
          if (kind === 'star') return true;
          return s.kind === kind || s.spectral.startsWith(kind);
        }).map((s) => ({ __target: true as const, id: s.id, kind: 'remote' as const, name: s.name, type: s.kind, distance: dist(s.pos, pos) }));
      },
      localTargets: () => this.targets().filter((o) => o.group === 'This system').map(toTarget),
      target: (name) => {
        const o = this.targets().find((x) => x.name.toLowerCase() === name.toLowerCase() || x.ref.id === name);
        if (o) return toTarget(o);
        const s = this.galaxy.summaryById(name);
        return s ? { __target: true, id: s.id, kind: 'remote', name: s.name, type: s.kind } : null;
      },
      analyze: (t, id, input) => {
        const r = this.analyze(id, input as AnalysisInput);
        return 'error' in r ? r.error : { title: r.title, text: r.text, flags: r.flags ?? [], ...Object.fromEntries(Object.entries(r.results).map(([k, v]) => [k, v.value])) };
      },
      query: (f) => this.s.db.measurements.filter((m) => (!f.target || m.targetId === f.target || m.targetName === f.target) && (!f.quantity || m.quantity === f.quantity) && (!f.instrument || m.instrument === f.instrument)).slice(-500).map((m) => this.toAstraMeasurement(m)),
      hypotheses: () => this.s.db.hypotheses.map((h) => ({ id: h.id, claim: h.claim, status: h.status, confidence: h.confidence })),
      report: (t, text, data, from) => {
        this.s.db.notes.push({ id: uid('note'), t, text: `[${from.name}] ${text}${data ? `\n${JSON.stringify(data).slice(0, 400)}` : ''}`, links: [], author: from.name });
        this.bus.emit(EV.PROGRAM_REPORT, { device: from.name, text });
        this.say('program-report', { device: from.name, text });
      },
      alert: (t, text, from) => this.notify(`${from.name}: ${text}`, 'warn'),
    };
  }

  saveProgram(rec: ProgramRecord) {
    const i = this.s.programs.findIndex((p) => p.id === rec.id);
    if (i >= 0) this.s.programs[i] = rec; else this.s.programs.push(rec);
  }

  runProgram(id: string) {
    const rec = this.s.programs.find((p) => p.id === id);
    if (!rec) return null;
    return this.runner.start(rec, this.s.t);
  }

  // ------------------------------------------------------------------ contracts
  private offerContracts() {
    if (this.campaign) return;
    const st = this.s.story;
    if (st.contracts.filter((c) => c.status === 'open').length >= 4) return;
    const rng = new RNG(hash('contract', this.system.id, Math.floor(this.s.t / (30 * DAY))));
    const near = this.galaxy.starsNear(this.system.pos, 25).filter((s) => !s.anchor && s.kind !== 'neutronStar');
    for (let k = 0; k < 2 && near.length; k++) {
      const s = rng.pick(near);
      const sys = this.galaxy.getSystem(s.id);
      const bodies = allBodies(sys.bodies).filter((b) => b.kind !== 'belt');
      let tpl = rng.pick(Object.keys(CONTRACT_KINDS));
      let subjectId: string, subjectName: string;
      if (tpl === 'white-dwarf') {
        if (sys.stars[0]?.kind !== 'whiteDwarf') tpl = 'tidally-locked';
      }
      if (tpl === 'white-dwarf') { subjectId = sys.stars[0].id; subjectName = sys.stars[0].name; }
      else { if (!bodies.length) continue; const b = rng.pick(bodies); subjectId = b.id; subjectName = b.name; }
      if (st.contracts.some((c) => c.subjectId === subjectId && c.templateId === tpl)) continue;
      const k2 = CONTRACT_KINDS[tpl];
      const c: Contract = { id: uid('c'), templateId: tpl, subjectId, subjectName, systemId: sys.id, reward: k2.reward, issued: this.s.t, status: 'open', text: `${k2.text(subjectName)} (${sys.name}, ${dist(sys.pos, this.system.pos).toFixed(1)} ly)` };
      st.contracts.push(c);
      this.message(`${this.system.station?.name ?? 'Survey Authority'} contracts office`, 'Survey contract offered', `${c.text}\nReward: ${c.reward} cr on a confirmed or refuted hypothesis.`, 'station');
    }
  }

  // ------------------------------------------------------------------ story
  storyView(): StoryView {
    const s = this.s;
    return {
      t: s.t, systemId: s.loc.systemId, location: s.loc.mode === 'jump' ? 'transit' : s.loc.mode,
      visited: s.visited, archives: s.archives, db: s.db, eliasAlive: s.elias.alive, eliasFaults: s.elias.syncLog.length,
      flags: s.story.flags, installations: s.installations.map((i) => ({ kind: i.kind, systemId: i.systemId })),
      distanceToChoirLy: sourceDistanceLy(this.shipLy()), samples: s.db.samples.length, landings: s.stats.landings,
      programsCompleted: s.stats.programsCompleted, mergerIn: this.mergerIn(),
    };
  }

  /** Seconds until the merger wavefront reaches the ship. */
  mergerIn(): number { return tauObs(this.s.clock, this.shipLy(), this.s.t) * YEAR; }

  checkStory() {
    const st = this.s.story;
    for (const c of st.contracts) if (c.status === 'open' && contractDone(c, this.s.db)) { c.status = 'done'; this.s.db.credits += c.reward; this.notify(`Contract fulfilled: ${c.subjectName} (+${c.reward} cr)`, 'good'); }
    const up = updateStory(st, this.storyView());
    for (const o of up.objectivesDone) { this.notify(`Objective complete: ${o.objective.text}`, 'story'); this.bus.emit(EV.OBJECTIVE_DONE, { chapterId: o.chapter.id, objectiveId: o.objective.id }); }
    if (up.chapterCompleted) {
      const c = up.chapterCompleted;
      this.s.db.credits += c.reward ?? 0;
      this.notify(`Chapter complete: ${c.title}${c.reward ? ` (+${c.reward} cr)` : ''}`, 'story');
      remember(this.s.elias, this.s.t, 'story', `We finished “${c.title}”.`, { weight: 0.7, tags: ['story', c.id] });
    }
    if (up.event) this.storyEvent(up.event);
    if (up.chapterStarted) {
      const c = up.chapterStarted;
      this.message(c.intro.from, c.intro.subject, this.fill(c.intro.body), 'story');
      this.bus.emit(EV.CHAPTER_START, { chapterId: c.id });
      this.say('chapter');
      // Objectives that are already satisfied complete at once
      this.checkStory();
    }
  }

  private storyEvent(id: string) {
    this.bus.emit(EV.STORY_EVENT, { id });
    const el = this.s.elias;
    if (id === 'act1-end') {
      this.speak('ELIAS', 'Two pulsars, glitching in the same hour. I keep coming back to it. If the cause isn’t in the pulsars, it’s between them and us — or it is us.');
      writeArchive(el, this.s.t, 'Act I note', 'Coincident timing events in K0731 and K1104. The intrinsic explanation fails. I have also logged seven of my own lattice faults since departure. I have not mentioned them. I should.');
    }
    if (id === 'act2-end') {
      this.speak('ELIAS', 'A chirp. Something is falling into something, and every observatory hears it at a different stage. That means we can find it. And it means it will end.');
      writeArchive(el, this.s.t, 'Act II note', 'The bursts are gravitational waves. My lattice faults are periodic with the same interval. I am, it seems, a detector. It is a strange thing to learn about oneself.');
    }
    if (id === 'act3-end') {
      this.speak('ELIAS', 'A binary of supermassive black holes, kicked onto a knife-edge orbit by a third body three thousand years ago. Kestrel is the debris. And we know when it ends. I would like to be there.');
      writeArchive(el, this.s.t, 'Act III note', 'I have begun preparing. If the merger strain is as large as my estimates, the metric drive will lose its grip on the local metric. A controller would need to hold the field manually, at lattice speed. I am the only one aboard who thinks at lattice speed.');
    }
    if (id === 'ending') this.ending();
  }

  // ------------------------------------------------------------------ the merger
  private beginMerger() {
    const s = this.s;
    s.story.flags.mergerSeen = true;
    const el = s.elias;
    const rng = new RNG(hash('merger', s.seed));
    const mF = (CHOIR.m1 + CHOIR.m2) * (1 - rng.float(0.045, 0.055));
    const spin = rng.float(0.66, 0.72);
    const F = 1.5251 - 1.1568 * Math.pow(1 - spin, 0.1292);
    const fRing = (F * C ** 3) / (2 * Math.PI * G * mF * M_SUN);
    const Q = 0.7 + 1.4187 * Math.pow(1 - spin, -0.499);
    const h = mergerStrain(Math.max(1e-3, sourceDistanceLy(this.shipLy())));
    const safe = this.galaxy.starsNear(this.shipLy(), Math.max(6, jumpRange(s.ship, this.stats) * 0.9)).filter((x) => x.id !== this.system.id && dist(x.pos, this.shipLy()) > 2).sort((a, b) => dist(a.pos, this.shipLy()) - dist(b.pos, this.shipLy()))[0];
    const stats = { systems: s.visited.length, measurements: s.db.measurements.length };
    this.waitUntil = null;
    this.warpIndex = 0;
    const say = (text: string) => this.speak('ELIAS', text);
    this.sequence([
      { delay: 0.5, run: () => { this.notify('STRAIN ALERT — lattice saturating', 'bad'); say('It’s starting. The bursts have merged into one continuous tone. Listen — the hull is ringing.'); el.glitch = 0.6; } },
      { delay: 6, run: () => { say(`Strain is ${h.toExponential(1)} and climbing. That is not a number anyone has stood inside before.`); el.glitch = 0.8; } },
      { delay: 6, run: () => {
        const drive = this.stats.drive;
        if (drive) { const ps = s.ship.parts[drive.uid]; ps.health = 0.35; ps.failure = 'degraded'; }
        s.story.flags.flareUntil = s.t + 6 * HOUR;
        this.notify('Metric drive field decoupling. Accretion flare detected.', 'bad');
        say('The drive has lost its grip on the metric — the strain is pulling the field apart. And the merger has lit the gas. There is an X-ray flare coming, about four minutes out. We cannot stay.');
      } },
      { delay: 7, run: () => {
        this.prompt = {
          text: 'ELIAS: “The field needs a controller that can correct at lattice speed through peak strain. That has to be me, at full load, at the drive. I won’t come back from it coherent. I’ve already checked the alternatives. Twice.”',
          options: [
            { label: '“There has to be another way.”', run: () => { this.prompt = null; say('There isn’t. I wish there were. You get the ship and the data. I get to have been here. That is a good trade.'); this.continueMerger(safe, fRing, Q, mF, spin, stats); } },
            { label: '“Do it. And — thank you, ELIAS.”', run: () => { this.prompt = null; el.rapport = Math.min(1, el.rapport + 0.05); say('Thank you for asking me along.'); this.continueMerger(safe, fRing, Q, mF, spin, stats); } },
            { label: '(Say nothing.)', run: () => { this.prompt = null; say('I know. It’s all right.'); this.continueMerger(safe, fRing, Q, mF, spin, stats); } },
          ],
        };
      } },
    ]);
  }

  private continueMerger(safe: StarSummary | undefined, fRing: number, Q: number, mF: number, spin: number, stats: { systems: number; measurements: number }) {
    const s = this.s;
    const el = s.elias;
    const say = (text: string) => this.speak('ELIAS', text);
    assign(el, s.t, 'jump-control', 'Holding the metric field', 3600, this.stats.drive?.uid);
    this.sequence([
      { delay: 3, run: () => { say('Taking the drive. Recording strain at full rate. Peak in three… two…'); el.glitch = 1; } },
      { delay: 5, run: () => {
        const strain: Measurement = {
          id: uid('m'), t: s.t, targetId: 'anchor:veil-core', targetName: 'The Choir (merger)', targetKind: 'blackHole', quantity: 'merger strain record', value: mergerStrain(1e-3), sigma: 0, unit: 'strain',
          instrument: 'ELIAS lattice', systemId: this.system.id, observerPos: this.shipLy(), source: 'elias', tags: ['merger-strain', 'elias'],
          text: 'Full-rate strain record from ELIAS’ lattice through inspiral, merger and ringdown.', extra: { fRing, Q, mFinal: mF, spin },
        };
        this.ingest([strain]);
        writeArchive(el, s.t, 'Merger strain record', `Recorded through peak. Dominant ringdown tone ${(fRing * 1e3).toPrecision(4)} mHz, quality factor ${Q.toFixed(2)}. Data checksummed. It sounded like a bell.`);
        this.notify('Peak strain. Ringdown recorded.', 'story');
      } },
      { delay: 4, run: () => {
        say('Field holding. Jumping now. Goodbye, ' + s.playerName + '.');
        if (safe) {
          s.loc = { systemId: s.loc.systemId, mode: 'space', r: this.system.jumpThreshold * 1.2 };
          s.ship.driveCharge = Math.max(s.ship.driveCharge, chargeNeeded(this.stats, dist(safe.pos, this.shipLy()), s.ship));
          this.jump(safe.id, true);
        }
        eliasDies(el, s.t, s.playerName, stats);
        this.bus.emit(EV.STORY_EVENT, { id: 'elias-death' });
        this.notify('ELIAS — lattice coherence lost.', 'story');
      } },
      { delay: 3, run: () => { this.checkStory(); } },
    ]);
  }

  private ending() {
    const s = this.s;
    s.story.ended = true;
    const r = [...s.db.derived].reverse().find((d) => d.analysis === 'ringdown');
    const body = [
      `Survey Report 2479-${String(s.stats.jumps).padStart(3, '0')}: “The Choir”`,
      '',
      `A supermassive black-hole binary inside the Veil molecular cloud, 280 light-years from Halcyon, merged on ${fmtDate(s.t - (s.t - (s.elias.deathT ?? s.t)), false)}.`,
      r ? `Remnant: ${r.results.remnantMass.value.toExponential(3)} M☉, spin a = ${r.results.spin.value.toFixed(2)}.` : '',
      '',
      'The gravitational waves of the merger are travelling outward at the speed of light. They will reach Ashfall in 70 years, Ostrava in about 190, and Halcyon in 280. This report travels faster. For the first time in history, humanity knows of a gravitational-wave event before it arrives — and knows its exact shape.',
      '',
      'The principal instrument of this study was ELIAS, science officer of the RV Asterion, whose lattice recorded the merger in full. He chose to remain at the drive controls through peak strain so that the record, and the crew, would survive.',
      '',
      'Halcyon timing programmes will continue to record the inspiral for 280 years. Every observatory in the Reach now knows what it is listening to.',
    ].filter(Boolean).join('\n');
    this.message('Survey Director Mireille Abara', 'Report accepted', body, 'story', [
      `Your report is accepted, Dr. ${s.playerName}. All of it.`,
      'The waves from the merger are still travelling. They reach Ashfall in seventy years, Ostrava in about a hundred and ninety, and Halcyon in two hundred and eighty. Your report travels faster.',
      'For the first time, people know about a gravitational-wave event before it arrives, and know its exact shape.',
      'ELIAS stayed at the drive through peak strain so that the record, and you, would come home. His name is on the report, first.',
      'The Reach is still full of things nobody understands. Go and look at them.',
    ]);
    this.bus.emit(EV.STORY_EVENT, { id: 'credits' });
    const wasCampaign = this.campaign;
    this.unlockFreePlay();
    if (!wasCampaign) this.notify('The main story is complete. The Reach is still open — keep exploring.', 'story');
  }

  // ------------------------------------------------------------------ scripted sequences
  sequence(steps: SeqStep[]) { this.seq.push(...steps); }
  private runSequence(realDt: number) {
    if (!this.seq.length || this.prompt) return;
    this.seqTimer += realDt;
    while (this.seq.length && this.seqTimer >= this.seq[0].delay && !this.prompt) {
      this.seqTimer -= this.seq[0].delay;
      this.seq.shift()!.run();
    }
  }
  get inSequence() { return this.seq.length > 0 || !!this.prompt; }

  /** Headless helper for tests and tools: run sequences to completion, picking the first prompt option. */
  flushSequences() {
    for (let i = 0; i < 100 && (this.seq.length || this.prompt); i++) {
      if (this.prompt) this.prompt.options[0].run();
      this.seqTimer = 1e9;
      this.runSequence(0);
    }
    this.seqTimer = 0;
  }

  analyses() { return ANALYSES; }
  chapters() { return CHAPTERS; }
  chapter() { return currentChapter(this.s.story); }
  chapterById(id: string) { return CHAPTER_BY_ID.get(id); }
  mass() { return totalMass(this.s.ship, this.stats); }
  temperature() { return temperature(this.s.ship, this.stats); }
  log(text: string) { logShip(this.s.ship, this.s.t, text); }
}

export { LY, sub, scale };

/** Who a message is from, as a short speaker name for the dialogue box. */
export function speakerName(from: string): string {
  if (/^ELIAS \(/.test(from)) return 'ELIAS (recording)';
  return from.split(',')[0].trim().replace(/^Survey Director /, 'Director ');
}

/** Break a letter into short spoken lines: paragraphs, then sentences, merged up to about 170 characters. Sign-offs are dropped. */
export function letterLines(body: string): string[] {
  const paras = body.split(/\n/).map((p) => p.trim()).filter((p) => p && !/^—\s/.test(p));
  const out: string[] = [];
  for (const p of paras) {
    let cur = '';
    for (const sentence of p.split(/(?<=[.!?…][”"’)]?)\s+(?=[A-Z“"(—])/)) {
      const t = sentence.trim();
      if (!t) continue;
      if (cur && cur.length + t.length + 1 > 170) { out.push(cur); cur = t; } else cur = cur ? `${cur} ${t}` : t;
    }
    if (cur) out.push(cur);
  }
  // Fold greetings ("Dr. Hollis,") and short status lines into their neighbours.
  for (let i = 0; i < out.length - 1; i++) {
    if ((out[i].length < 28 && /,$/.test(out[i])) || (out[i].length < 48 && out[i + 1].length < 48)) { out[i] = `${out[i]}${/,$/.test(out[i]) ? ' ' : ' · '}${out[i + 1]}`; out.splice(i + 1, 1); i--; }
  }
  return out;
}

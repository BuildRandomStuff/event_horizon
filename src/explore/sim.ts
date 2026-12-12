/**
 * Free play: the survival-exploration game. This class holds the rules and
 * runs headless (tests drive it without a browser): walking and jetpacking in
 * each world's gravity, suit life support and hazard protection, mining with
 * the Prospector, pulse scans, cataloguing plants, animals and minerals,
 * animal behaviour, points of interest, weather, the Wren's flight from the
 * ground to orbit and between worlds, docking with the Asterion and with
 * stations, trading, refining, upgrades, and jumps between stars.
 *
 * Positions on a world are metres in its surface region (x east, z south,
 * y up). Positions in space are metres on the squeezed free-play system
 * scale (see world.ts).
 */
import * as THREE from 'three';
import type { Game } from '../game/game';
import type { StarSystem, StarSummary } from '../astro/galaxy';
import { dist } from '../core/vec';
import {
  BASE_JUMP_LY, BASE_STACK, JUMP_LY_PER_LEVEL, RECHARGE, RECIPES, RES, REWARD, UPGRADE, type Inventory, type ResId, type UpgradeId,
} from './data';
import { ELIAS, LOGS, pick } from './lines';
import { type ExploreState, migrateExplore, newExploreState } from './state';
import { HERD_CELL, type Poi, type Prop, TerrainField } from './terrain';
import {
  type FaunaSpecies, type SpaceBody, type SpaceLayout, type WorldProfile,
  add3, buildProfile, dirToRegion, dist3, layoutSystem, len3, norm3, regionToDir, scale3, siteTemperature, sub3, sunAt,
} from './world';

export const START_SYSTEM = '0,-2,-1:6';
export const START_BODY = '0,-2,-1:6/d';

export interface ExInput {
  /** Strafe (-1 left .. 1 right) and forward (1) / back (-1). */
  mx: number;
  mz: number;
  run: boolean;
  jump: boolean;
  up: boolean;
  down: boolean;
  primary: boolean;
  secondary: boolean;
  /** Mouse look this frame (radians). */
  dx: number;
  dy: number;
  boost: boolean;
  rollL: boolean;
  rollR: boolean;
}

export const NO_INPUT: ExInput = { mx: 0, mz: 0, run: false, jump: false, up: false, down: false, primary: false, secondary: false, dx: 0, dy: 0, boost: false, rollL: false, rollR: false };

export interface Creature {
  id: string;
  herd: string;
  species: number;
  x: number; y: number; z: number;
  heading: number;
  speed: number;
  state: 'idle' | 'walk' | 'flee' | 'chase' | 'stunned' | 'sleep';
  timer: number;
  phase: number;
  tx: number; tz: number;
  hx: number; hz: number;
  alt: number;
  hitCd: number;
  angry: number;
}

export type TargetKind = 'flora' | 'deposit' | 'creature' | 'poi' | 'wren' | 'asteroid' | 'body' | 'asterion' | 'station';

export interface Target {
  kind: TargetKind;
  id: string;
  name: string;
  dist: number;
  prop?: Prop;
  creature?: Creature;
  poi?: Poi;
  known: boolean;
  /** What the left mouse button does to it, if anything. */
  mine?: boolean;
  analyse?: boolean;
  use?: string;
  pos: [number, number, number];
}

export interface Marker { id: string; kind: string; label: string; pos: [number, number, number]; until: number; color?: string }

export type ExEvent =
  | { type: 'say'; text: string; who?: string }
  | { type: 'gain'; res: ResId; n: number }
  | { type: 'discover'; kind: string; name: string; latin?: string; reward: number; lines: string[] }
  | { type: 'notice'; text: string; tone?: 'good' | 'warn' | 'bad' | 'info' }
  | { type: 'scan'; radius: number }
  | { type: 'warp'; to: string }
  | { type: 'arrive'; system: string }
  | { type: 'enter'; world: string }
  | { type: 'leave'; world: string }
  | { type: 'dock'; where: 'asterion' | 'station' }
  | { type: 'undock' }
  | { type: 'land' } | { type: 'takeoff' } | { type: 'board' } | { type: 'exit' }
  | { type: 'hurt'; amount: number }
  | { type: 'died' }
  | { type: 'guide'; step: number }
  | { type: 'sfx'; name: string };

export interface GuideStep { id: string; text: string; done: (x: Explorer) => boolean }

export const GUIDE: GuideStep[] = [
  { id: 'scan', text: 'Press C to pulse-scan the ground around you', done: (x) => x.flag('scanned') },
  { id: 'mine', text: 'Hold the left mouse button on a plant or rock to mine it', done: (x) => x.s.stats.mined >= 8 },
  { id: 'analyse', text: 'Hold the right mouse button on a plant, animal or rock to catalogue it', done: (x) => x.s.known.flora.length + x.s.known.fauna.length + x.s.known.minerals.length >= 1 },
  { id: 'poi', text: 'Follow a ◆ marker to something the scan found and press E there', done: (x) => x.s.known.pois.length >= 1 },
  { id: 'board', text: 'Walk back to the Wren (✈ marker) and press E to climb in', done: (x) => x.flag('boarded') },
  { id: 'space', text: 'Throttle up with W, pull the nose up with the mouse and climb into space', done: (x) => x.flag('space') },
  { id: 'dock', text: 'Fly to the Asterion (⬡ marker) and press E to dock', done: (x) => x.flag('docked') },
  { id: 'cell', text: 'Make a jump cell: Tab → Refine → Jump cell (free in free play)', done: (x) => (x.s.inv.jumpcell ?? 0) >= 1 || x.s.stats.jumps > 0 },
  { id: 'jump', text: 'Press M for the galaxy map, pick a star in range and jump', done: (x) => x.s.stats.jumps > 0 },
];

const tmpQ = new THREE.Quaternion();
const tmpV = new THREE.Vector3();

export class Explorer {
  game: Game;
  /** Free play: refining and upgrades cost no materials (credits still apply). */
  freeMaterials = true;
  s: ExploreState;
  layout!: SpaceLayout;
  system!: StarSystem;
  world?: WorldProfile;
  field?: TerrainField;
  body?: SpaceBody;
  creatures: Creature[] = [];
  markers: Marker[] = [];
  target: Target | null = null;
  analyse = 0;
  mining = false;
  overheated = false;
  scanCd = 0;
  /** Seconds left of the jump tunnel; target system id. */
  warp: { t: number; dur: number; to: string } | null = null;
  /** Fade / effect timer when crossing an atmosphere (s). */
  entryFx = 0;
  storm = { active: false, next: 200, left: 0, warned: false };
  cruise = false;
  cruiseSpool = 0;
  /** Ship vertical speed while hovering or landing (m/s). */
  shipVy = 0;
  landing = false;
  liftoff = 0;
  /** Player vertical velocity and contact. */
  vy = 0;
  onGround = true;
  swimming = false;
  private vel = new THREE.Vector2();
  private lastHurt = 99;
  private spoke = new Map<string, number>();
  private profiles = new Map<string, WorldProfile>();
  private fields = new Map<string, TerrainField>();
  private herdsLive = new Set<string>();
  private herdTimer = 0;
  private asteroidLeft = new Map<number, number>();
  private listeners: ((e: ExEvent) => void)[] = [];
  private yieldAcc = 0;
  private hazardSaid = '';
  private nightSaid = false;
  /** Seconds of play since the Explorer started (real time, for cooldowns). */
  clock = 0;
  quat = new THREE.Quaternion();
  /** Temperature at the player (K) and current hazard severity 0..1. */
  temp = 290;
  severity = 0;
  sun: [number, number, number] = [0, 1, 0];
  paused = false;

  constructor(game: Game) {
    this.game = game;
    const fresh = !game.s.ex;
    this.s = migrateExplore(game.s.ex ?? newExploreState(START_SYSTEM));
    game.s.ex = this.s;
    if (fresh) this.newStart();
    else this.enterSystem(this.s.systemId, false);
    this.quat.fromArray(this.s.space.quat);
    if (this.s.mode === 'surface' && this.s.bodyId) this.loadWorld(this.s.bodyId);
    if (fresh) {
      this.say('start', { name: game.s.playerName });
      this.say('startHint');
    }
  }

  // ---------------------------------------------------------------- events
  /** Events from before anyone listened (the opening lines), handed to the first listener. */
  private early: ExEvent[] | null = [];
  on(fn: (e: ExEvent) => void) {
    this.listeners.push(fn);
    const early = this.early;
    this.early = null;
    if (early) for (const e of early) fn(e);
  }
  emit(e: ExEvent) {
    if (!this.listeners.length) { if (this.early && this.early.length < 40) this.early.push(e); return; }
    for (const l of this.listeners) l(e);
  }
  flag(f: string): boolean { return this.s.flags.includes(f); }
  setFlag(f: string) { if (!this.flag(f)) this.s.flags.push(f); }

  /** ELIAS line by key, at most once every `cool` seconds for the same key. */
  say(key: string, vars: Record<string, string> = {}, cool = 0) {
    const last = this.spoke.get(key);
    if (cool && last !== undefined && this.clock - last < cool) return;
    this.spoke.set(key, this.clock);
    const lines = ELIAS[key];
    if (!lines) return;
    this.emit({ type: 'say', text: pick(lines, vars) });
  }
  sayOnce(key: string, vars: Record<string, string> = {}) {
    if (this.flag('said:' + key)) return;
    this.setFlag('said:' + key);
    this.say(key, vars);
  }
  notice(text: string, tone: 'good' | 'warn' | 'bad' | 'info' = 'info') { this.emit({ type: 'notice', text, tone }); }

  // ---------------------------------------------------------------- setup
  private newStart() {
    let sysId = START_SYSTEM, bodyId = START_BODY;
    let sys: StarSystem | undefined;
    try { sys = this.game.galaxy.getSystem(sysId); } catch { sys = undefined; }
    if (!sys || !sys.bodies.flatMap((b) => [b, ...b.moons]).some((b) => b.id === bodyId)) {
      sysId = 'anchor:halcyon';
      sys = this.game.galaxy.getSystem(sysId);
      bodyId = layoutSystem(sys).arrivalBody;
    }
    this.s.systemId = sysId;
    this.s.known.systems = [sysId];
    this.enterSystem(sysId, false);
    const sb = this.layout.bodies.find((b) => b.id === bodyId)!;
    const w = this.profile(sb.id);
    // A site in the late morning: on a locked world, longitude sets the sun for good.
    const lon = -0.7, lat = 0.16;
    const f = this.fieldFor(sb.id);
    const [x, z] = f.findLand(lon * w.radius, -lat * w.radius, 9000);
    this.s.mode = 'surface';
    this.s.bodyId = sb.id;
    this.s.onFoot = true;
    this.s.ship = { x, y: f.height(x, z), z, yaw: 0.4, pitch: 0, roll: 0, speed: 0, landed: true };
    this.s.player = { x: x + 10, y: f.height(x + 10, z + 12), z: z + 12, yaw: 0.1, pitch: -0.04 };
    this.s.known.worlds.push(sb.id);
    this.s.stats.landings = 1;
    if (!Number.isFinite(w.dayLength)) this.s.time = 0;
    else this.s.time = w.dayLength * 0.03 - (lon / (2 * Math.PI)) * w.dayLength;
  }

  /** Switch to a star system's layout (and keep the old game's location in step). */
  private enterSystem(id: string, arriving: boolean) {
    this.system = this.game.galaxy.getSystem(id);
    this.layout = layoutSystem(this.system);
    this.s.systemId = id;
    this.game.s.loc.systemId = id;
    this.asteroidLeft.clear();
    if (arriving || len3(this.s.asterion) === 0) this.s.asterion = [...this.layout.asterion];
  }

  profile(bodyId: string): WorldProfile {
    let p = this.profiles.get(bodyId);
    if (!p) {
      const sb = this.layout.bodies.find((b) => b.id === bodyId);
      if (!sb) throw new Error('Unknown world ' + bodyId);
      p = buildProfile(sb.body, this.system);
      if (this.s.names[bodyId]) p.name = this.s.names[bodyId];
      this.profiles.set(bodyId, p);
    }
    return p;
  }

  private fieldFor(bodyId: string): TerrainField {
    let f = this.fields.get(bodyId);
    if (!f) {
      f = new TerrainField(this.profile(bodyId));
      f.harvested = new Set(this.s.harvested[bodyId] ?? []);
      this.fields.set(bodyId, f);
    }
    return f;
  }

  private loadWorld(bodyId: string) {
    this.body = this.layout.bodies.find((b) => b.id === bodyId);
    this.world = this.profile(bodyId);
    this.field = this.fieldFor(bodyId);
    this.creatures = [];
    this.herdsLive.clear();
    this.markers = this.markers.filter((m) => m.kind === 'nothing');
    this.storm = { active: false, next: 90 + Math.random() * 200, left: 0, warned: false };
    this.hazardSaid = '';
  }

  // ---------------------------------------------------------------- derived values
  get jumpRange(): number { return BASE_JUMP_LY + JUMP_LY_PER_LEVEL * this.lvl('range'); }
  lvl(u: UpgradeId): number { return this.s.upgrades[u] ?? 0; }
  cap(r: ResId): number { return r === 'jumpcell' ? 10 : r === 'shard' ? 60 : BASE_STACK + 150 * this.lvl('pack'); }
  has(r: ResId): number { return this.s.inv[r] ?? 0; }
  get shipMaxHull(): number { return 100 * (1 + 0.5 * this.lvl('hull')); }
  get here(): StarSummary | undefined { return this.game.galaxy.summaryById(this.s.systemId); }
  get inShip(): boolean { return this.s.mode !== 'surface' || !this.s.onFoot; }
  get flying(): boolean { return this.s.mode === 'surface' && !this.s.onFoot && !this.s.ship.landed; }

  /** Altitude of the Wren above ground or sea (m). */
  shipAlt(): number {
    const f = this.field;
    if (!f) return 0;
    const sh = this.s.ship;
    return sh.y - Math.max(f.height(sh.x, sh.z), f.seaLevel);
  }

  give(r: ResId, n: number): number {
    const room = Math.max(0, this.cap(r) - this.has(r));
    const k = Math.min(room, n);
    if (k > 0) { this.s.inv[r] = this.has(r) + k; this.emit({ type: 'gain', res: r, n: k }); }
    if (k < n) this.say('full', { res: RES[r].name.toLowerCase() }, 20);
    return k;
  }
  take(cost: Inventory): boolean {
    for (const [r, n] of Object.entries(cost) as [ResId, number][]) if (this.has(r) < n) return false;
    for (const [r, n] of Object.entries(cost) as [ResId, number][]) this.s.inv[r] = this.has(r) - n;
    return true;
  }
  missing(cost: Inventory): string {
    return (Object.entries(cost) as [ResId, number][]).filter(([r, n]) => this.has(r) < n).map(([r, n]) => `${n - this.has(r)} ${RES[r].name.toLowerCase()}`).join(', ');
  }

  // ---------------------------------------------------------------- frame
  update(dt: number, inp: ExInput = NO_INPUT) {
    if (this.paused) return;
    dt = Math.min(dt, 0.1);
    this.clock += dt;
    this.s.time += dt;
    this.entryFx = Math.max(0, this.entryFx - dt);
    this.scanCd = Math.max(0, this.scanCd - dt);
    this.markers = this.markers.filter((m) => m.until > this.s.time);
    if (this.warp) { this.updateWarp(dt); return; }
    const s = this.s;
    if (s.mode === 'docked') { this.target = null; this.mining = false; return; }
    if (s.mode === 'space') this.updateSpace(dt, inp);
    else if (this.field) {
      this.updateEnvironment(dt);
      if (s.onFoot) this.updateFoot(dt, inp); else this.updateShip(dt, inp);
      this.updateCreatures(dt);
      if (s.onFoot) this.updateSuit(dt);
      else this.refillInShip(dt);
    }
    this.updateTool(dt, inp);
    this.checkGuide();
  }

  private checkGuide() {
    const s = this.s;
    while (s.guide < GUIDE.length && GUIDE[s.guide].done(this)) {
      s.guide++;
      s.credits += 250;
      this.emit({ type: 'guide', step: s.guide });
      if (s.guide === GUIDE.length) this.say('guideDone', { name: this.game.s.playerName });
    }
  }

  // ---------------------------------------------------------------- environment
  private updateEnvironment(dt: number) {
    const w = this.world!, s = this.s;
    const px = s.onFoot ? s.player.x : s.ship.x, pz = s.onFoot ? s.player.z : s.ship.z;
    this.sun = sunAt(w, px, pz, s.time);
    this.temp = siteTemperature(w, this.sun[1]);
    const cold = Math.max(0, Math.min(1, (255 - this.temp) / 150));
    const heat = Math.max(0, Math.min(1, (this.temp - 315) / 260));
    this.severity = Math.min(1.2, Math.max(cold, heat, w.hazard.rad, w.hazard.corrosive) + (this.storm.active ? 0.3 : 0));
    // Storms
    if (w.storms > 0.15) {
      const st = this.storm;
      if (st.active) {
        st.left -= dt;
        if (st.left <= 0) { st.active = false; st.next = (150 + Math.random() * 250) / w.storms; st.warned = false; if (s.onFoot) this.say('stormEnd'); }
      } else {
        st.next -= dt;
        if (st.next < 10 && !st.warned) { st.warned = true; if (s.onFoot) this.say('storm', {}, 120); }
        if (st.next <= 0) { st.active = true; st.left = 50 + Math.random() * 70; }
      }
    }
    const night = this.sun[1] < -0.05;
    if (night && !this.nightSaid && s.onFoot) { this.nightSaid = true; this.say('night', {}, 300); }
    if (!night) this.nightSaid = false;
  }

  tempLabel(k = this.temp): string { return `${Math.round(k - 273.15)} °C`; }

  private updateSuit(dt: number) {
    const s = this.s, w = this.world!, su = s.suit;
    const drainO2 = w.breathable && !this.swimming ? 0 : (100 / 300) / (1 + 0.5 * this.lvl('o2')) * (this.swimming ? 2 : 1);
    su.o2 = Math.max(0, su.o2 - drainO2 * dt);
    const sev = this.severity;
    if (sev > 0.06) su.hazard = Math.max(0, su.hazard - sev * 1.45 * (1 - 0.22 * this.lvl('shield')) * dt);
    else su.hazard = Math.min(100, su.hazard + 2 * dt);
    let dmg = 0;
    if (su.o2 <= 0) dmg += 5 * dt;
    if (su.hazard <= 0 && sev > 0.06) dmg += 4 * Math.min(1, sev + 0.2) * dt;
    if (dmg > 0) this.hurt(dmg, true);
    this.lastHurt += dt;
    if (this.lastHurt > 4) su.shield = Math.min(100, su.shield + 9 * dt);
    if (this.lastHurt > 8 && su.o2 > 0 && su.hazard > 0) su.health = Math.min(100, su.health + 1.5 * dt);
    if (su.o2 < 25 && su.o2 > 0) this.say('lowO2', { name: this.game.s.playerName }, 90);
    if (su.o2 <= 0) this.say('noO2', {}, 30);
    if (su.hazard < 25 && sev > 0.06) this.say('lowHazard', {}, 90);
    const label = this.severity > 0.08 ? w.hazardLabel : 'Mild';
    if (label !== this.hazardSaid) {
      this.hazardSaid = label;
      if (label === 'Mild') this.say('mild', { temp: this.tempLabel() }, 60);
      else this.say('hazardIntro', { label: w.hazardLabel, temp: this.tempLabel() }, 60);
      if (w.breathable) this.sayOnce('breathable');
    }
  }

  private refillInShip(dt: number) {
    const su = this.s.suit;
    su.o2 = Math.min(100, su.o2 + 12 * dt);
    su.hazard = Math.min(100, su.hazard + 12 * dt);
    su.shield = Math.min(100, su.shield + 12 * dt);
    su.jet = 100;
  }

  /** Damage: shields first, then health. */
  hurt(n: number, environmental = false) {
    const su = this.s.suit;
    if (!environmental) {
      const absorbed = Math.min(su.shield, n);
      su.shield -= absorbed;
      n -= absorbed;
    }
    su.health -= n;
    this.lastHurt = 0;
    if (n > 0.5 || !environmental) this.emit({ type: 'hurt', amount: n });
    if (su.health <= 0) this.die();
  }

  private die() {
    const s = this.s;
    this.emit({ type: 'died' });
    for (const k of Object.keys(s.inv) as ResId[]) if (k !== 'jumpcell' && k !== 'shard') s.inv[k] = Math.floor(this.has(k) * 0.75);
    s.suit = { o2: 100, hazard: 100, health: 100, shield: 100, jet: 100 };
    if (s.mode === 'surface' && this.field) {
      s.onFoot = true;
      s.player.x = s.ship.x + 5; s.player.z = s.ship.z + 5;
      s.player.y = this.field.height(s.player.x, s.player.z);
      this.vy = 0;
    }
    this.say('died');
  }

  // ---------------------------------------------------------------- on foot
  private updateFoot(dt: number, inp: ExInput) {
    const s = this.s, p = s.player, f = this.field!, w = this.world!;
    p.yaw -= inp.dx;
    p.pitch = Math.max(-1.45, Math.min(1.45, p.pitch - inp.dy));
    const gScale = Math.min(1.6, Math.max(0.75, Math.pow(9.8 / w.gravity, 0.2)));
    const speed = (inp.run ? 8.5 : 4.6) * gScale * (this.swimming ? 0.45 : 1);
    let mx = inp.mx, mz = inp.mz;
    const l = Math.hypot(mx, mz);
    if (l > 1) { mx /= l; mz /= l; }
    const sy = Math.sin(p.yaw), cy = Math.cos(p.yaw);
    // forward = (-sin yaw, -cos yaw); right = (cos yaw, -sin yaw)
    const tx = (-sy * mz + cy * mx) * speed, tz = (-cy * mz - sy * mx) * speed;
    const ctrl = this.onGround || this.swimming ? 12 : 2.5;
    this.vel.x += (tx - this.vel.x) * Math.min(1, ctrl * dt);
    this.vel.y += (tz - this.vel.y) * Math.min(1, ctrl * dt);
    const ox = p.x, oz = p.z;
    p.x += this.vel.x * dt;
    p.z += this.vel.y * dt;
    // Solid things: tree trunks, big rocks, the Wren, shelters.
    this.collide(p);
    s.stats.walked += Math.hypot(p.x - ox, p.z - oz);
    const ground = f.height(p.x, p.z);
    const sea = f.seaLevel;
    this.swimming = sea > -1e9 && ground < sea - 1.3 && p.y < sea - 1.0;
    const g = w.gravity;
    if (this.swimming) {
      const target = sea - 1.35;
      this.vy += (target - p.y) * 3 * dt - this.vy * 2 * dt;
      if (inp.jump) this.vy = Math.min(this.vy + 6 * dt, 2);
      p.y += this.vy * dt;
      if (p.y < ground) { p.y = ground; this.vy = 0; }
      this.onGround = false;
      this.sayOnce('water');
      return;
    }
    if (this.onGround) {
      if (inp.jump && !this.jumpHeld) {
        this.vy = Math.sqrt(2 * g * 1.15) * Math.min(1.7, Math.pow(9.8 / g, 0.15));
        this.onGround = false;
      } else if (p.y - ground > 0.6 && !inp.jump) this.onGround = false;
      else p.y = ground;
    }
    if (!this.onGround) {
      // Jetpack: hold jump in the air.
      const jet = s.suit.jet;
      if (inp.jump && this.jumpHeld && jet > 0 && this.vy < 9) {
        const thrust = g + 7 + 2.5 * this.lvl('jet');
        this.vy += thrust * dt;
        s.suit.jet = Math.max(0, jet - (34 / (1 + 0.45 * this.lvl('jet'))) * dt);
        this.jetting = true;
      } else this.jetting = false;
      this.vy -= g * dt;
      p.y += this.vy * dt;
      if (p.y <= ground) {
        const impact = -this.vy;
        p.y = ground;
        this.vy = 0;
        this.onGround = true;
        const safe = Math.sqrt(2 * g * 5.5) + 3;
        if (impact > safe) this.hurt((impact - safe) * 5);
      }
    } else {
      this.jetting = false;
      s.suit.jet = Math.min(100, s.suit.jet + 45 * dt);
    }
    this.jumpHeld = inp.jump;
  }
  jumpHeld = false;
  jetting = false;

  private collide(p: { x: number; z: number }) {
    const f = this.field!, w = this.world!;
    for (const pr of f.near(p.x, p.z, 6)) {
      const solid = pr.type === 'flora' ? w.flora[pr.index].solid : pr.type === 'deposit' && pr.radius > 1.2;
      if (!solid) continue;
      const r = (pr.type === 'flora' ? pr.radius : pr.radius * 0.8) + 0.35;
      const dx = p.x - pr.x, dz = p.z - pr.z, d = Math.hypot(dx, dz);
      if (d < r && d > 1e-4) { p.x = pr.x + (dx / d) * r; p.z = pr.z + (dz / d) * r; }
    }
    const sh = this.s.ship;
    if (sh.landed) {
      const dx = p.x - sh.x, dz = p.z - sh.z, d = Math.hypot(dx, dz);
      if (d < 4.2 && d > 1e-4) { p.x = sh.x + (dx / d) * 4.2; p.z = sh.z + (dz / d) * 4.2; }
    }
    for (const poi of f.poisNear(p.x, p.z, 40)) {
      const r = poi.kind === 'shelter' ? 4.6 : poi.kind === 'pillar' ? 2.2 : 0;
      if (!r) continue;
      const dx = p.x - poi.x, dz = p.z - poi.z, d = Math.hypot(dx, dz);
      if (d < r && d > 1e-4) { p.x = poi.x + (dx / d) * r; p.z = poi.z + (dz / d) * r; }
    }
  }

  /** Eye position and look direction on foot. */
  eye(): { pos: [number, number, number]; dir: [number, number, number] } {
    const p = this.s.player;
    const cp = Math.cos(p.pitch);
    return { pos: [p.x, p.y + 1.7, p.z], dir: [-Math.sin(p.yaw) * cp, Math.sin(p.pitch), -Math.cos(p.yaw) * cp] };
  }

  /** What the crosshair is on (on foot). */
  private pickFoot(): Target | null {
    const f = this.field!, w = this.world!, s = this.s;
    const { pos, dir } = this.eye();
    let best: Target | null = null, bt = Infinity;
    const ray = (cx: number, cy: number, cz: number, r: number, max: number): number => {
      const ox = cx - pos[0], oy = cy - pos[1], oz = cz - pos[2];
      const t = ox * dir[0] + oy * dir[1] + oz * dir[2];
      if (t < 0 || t > max) return Infinity;
      const d2 = ox * ox + oy * oy + oz * oz - t * t;
      return d2 <= r * r ? t : Infinity;
    };
    for (const pr of f.near(pos[0], pos[2], 30)) {
      if (pr.type === 'grass') continue;
      const tall = pr.height;
      const r = pr.type === 'flora' ? Math.max(pr.radius + 0.4, Math.min(tall * 0.35, 2.5)) : pr.radius + 0.2;
      // Test against a few spheres up the plant or rock.
      for (const k of pr.type === 'flora' && tall > 3 ? [0.15, 0.5, 0.85] : [0.4]) {
        const t = ray(pr.x, pr.y + tall * k, pr.z, r, 28);
        if (t < bt) {
          bt = t;
          if (pr.type === 'flora') {
            const sp = w.flora[pr.index];
            best = { kind: 'flora', id: sp.id, name: this.nameOf(sp.id, sp.name), dist: t, prop: pr, known: s.known.flora.includes(sp.id), mine: true, analyse: true, pos: [pr.x, pr.y + tall * k, pr.z] };
          } else {
            const d = w.deposits[pr.index];
            const mid = `${w.id}:${d.kind}`;
            best = { kind: 'deposit', id: mid, name: d.name, dist: t, prop: pr, known: s.known.minerals.includes(mid), mine: true, analyse: true, pos: [pr.x, pr.y + tall * k, pr.z] };
          }
        }
      }
    }
    for (const c of this.creatures) {
      const sp = w.fauna[c.species];
      const t = ray(c.x, c.y + sp.size * 0.5 + c.alt, c.z, sp.size * 0.6 + 0.3, 45);
      if (t < bt) { bt = t; best = { kind: 'creature', id: sp.id, name: this.nameOf(sp.id, sp.name), dist: t, creature: c, known: s.known.fauna.includes(sp.id), analyse: true, mine: true, pos: [c.x, c.y + sp.size * 0.5, c.z] }; }
    }
    for (const poi of f.poisNear(pos[0], pos[2], 30)) {
      const t = ray(poi.x, poi.y + 1.5, poi.z, poi.kind === 'shelter' ? 4 : 2, 12);
      if (t < bt) { bt = t; best = { kind: 'poi', id: poi.id, name: POI_NAMES[poi.kind], dist: t, poi, known: s.known.pois.includes(poi.id), use: poiVerb(poi.kind, s.known.pois.includes(poi.id)), pos: [poi.x, poi.y + 1.5, poi.z] }; }
    }
    if (s.ship.landed) {
      const t = ray(s.ship.x, s.ship.y + 2, s.ship.z, 4.5, 14);
      if (t < bt) { bt = t; best = { kind: 'wren', id: 'wren', name: 'The Wren', dist: t, known: true, use: 'Climb in', pos: [s.ship.x, s.ship.y + 2, s.ship.z] }; }
    }
    return best;
  }

  nameOf(id: string, fallback: string): string { return this.s.names[id] ?? fallback; }

  // ---------------------------------------------------------------- tool: mining and analysis
  private updateTool(dt: number, inp: ExInput) {
    const s = this.s;
    if (s.mode === 'surface' && s.onFoot) this.target = this.pickFoot();
    else if (s.mode === 'space') this.target = this.pickSpace();
    else this.target = null;
    const t = this.target;
    // Heat
    const tool = s.tool;
    if (this.overheated && tool.heat < 25) this.overheated = false;
    this.mining = false;
    const canMine = s.mode === 'surface' ? s.onFoot : s.mode === 'space';
    if (inp.primary && canMine && !this.overheated) {
      if (s.mode === 'space') this.mineSpace(dt);
      else if (t?.mine && tool.charge > 0) {
        this.mining = true;
        if (t.kind === 'creature' && t.creature) this.startle(t.creature, true);
        else if (t.prop) this.mineProp(t, dt);
        tool.charge = Math.max(0, tool.charge - 1.5 * dt);
        tool.heat = Math.min(100, tool.heat + 17 * (1 - 0.25 * this.lvl('cool')) * dt);
        if (tool.heat >= 100) { this.overheated = true; this.notice('Prospector overheated', 'warn'); }
        if (tool.charge <= 0) this.notice('Prospector is out of charge: press R to recharge with carbon', 'warn');
      }
    }
    if (!this.mining) tool.heat = Math.max(0, tool.heat - (this.overheated ? 30 : 22) * dt);
    // Analysis
    if (inp.secondary && t?.analyse) {
      if (t.known) this.analyse = 1;
      else {
        this.analyse += dt / (1.5 * (1 - 0.2 * this.lvl('scan')));
        if (this.analyse >= 1) this.discover(t);
      }
    } else this.analyse = 0;
  }

  private mineProp(t: Target, dt: number) {
    const pr = t.prop!, w = this.world!, f = this.field!;
    const rate = (t.kind === 'flora' ? 7 : 6) * (1 + 0.4 * this.lvl('beam')) * (pr.type === 'deposit' && pr.radius > 1.5 ? 1.4 : 1);
    this.yieldAcc += rate * dt;
    while (this.yieldAcc >= 1 && pr.amount > 0) {
      this.yieldAcc -= 1;
      pr.amount -= 1;
      if (pr.type === 'flora') {
        const sp = w.flora[pr.index];
        this.give(sp.yield, 1);
        if (sp.yield !== 'carbon' && Math.random() < 0.3) this.give('carbon', 1);
      } else {
        const d = w.deposits[pr.index];
        for (const [r, k] of d.yields) if (k >= 1 || Math.random() < k) this.give(r, 1);
      }
      this.s.stats.mined++;
      if (this.s.stats.mined === 1) this.sayOnce('firstMine');
    }
    if (pr.amount <= 0) {
      f.harvested.add(pr.id);
      const list = (this.s.harvested[w.id] ??= []);
      list.push(pr.id);
      if (list.length > 4000) list.splice(0, list.length - 4000);
      this.emit({ type: 'sfx', name: 'pop' });
    }
  }

  /** Catalogue what the crosshair is on. */
  private discover(t: Target) {
    const s = this.s, w = this.world;
    let reward = 0;
    const lines: string[] = [];
    let latin: string | undefined;
    if (t.kind === 'flora' && w) {
      const sp = w.flora.find((x) => x.id === t.id)!;
      if (!s.known.flora.includes(sp.id)) s.known.flora.push(sp.id);
      reward = Math.round(REWARD.flora * (sp.solid ? 1.2 : 1) * (sp.glow ? 1.3 : 1));
      latin = sp.latin;
      lines.push(`${cap1(sp.kind === 'tree' ? 'broadleaf tree' : sp.kind)} · ${sp.height.toFixed(1)} m`, `Yields ${RES[sp.yield].name.toLowerCase()}`, sp.glow ? 'Bioluminescent at night' : 'No light of its own');
    } else if (t.kind === 'creature' && w) {
      const sp = w.fauna.find((x) => x.id === t.id)!;
      if (!s.known.fauna.includes(sp.id)) s.known.fauna.push(sp.id);
      reward = Math.round(REWARD.fauna * (sp.temperament === 'predator' ? 1.6 : 1) * (sp.kind === 'drifter' || sp.kind === 'glider' ? 1.3 : 1));
      latin = sp.latin;
      lines.push(`${cap1(sp.kind)} · ${sp.size.toFixed(1)} m · ${sp.legs ? sp.legs + ' legs' : sp.kind === 'glider' ? 'winged' : 'floats'}`, `${cap1(sp.temperament)} · ${sp.diet}`, `Active ${sp.active === 'always' ? 'day and night' : sp.active === 'day' ? 'by day' : 'by night'}`);
    } else if (t.kind === 'deposit' && w) {
      if (!s.known.minerals.includes(t.id)) s.known.minerals.push(t.id);
      const d = w.deposits[t.prop!.index];
      reward = REWARD.mineral * (d.kind === 'rare' || d.kind === 'uranium' ? 3 : 1);
      lines.push(`Yields ${d.yields.map(([r]) => RES[r].name.toLowerCase()).join(' and ')}`, `About ${t.prop!.amount} units here`);
      if (d.kind === 'rare') this.say('rare', {}, 60);
    } else return;
    s.credits += reward;
    this.emit({ type: 'discover', kind: t.kind === 'creature' ? 'Fauna' : t.kind === 'flora' ? 'Flora' : 'Mineral', name: t.name, latin, reward, lines });
    if (s.known.flora.length + s.known.fauna.length === 1 && (t.kind === 'flora' || t.kind === 'creature')) this.sayOnce('firstDiscovery');
    else if (Math.random() < 0.3) this.say('discovery', {}, 20);
    if (w) this.checkComplete(w);
  }

  /** Every species and mineral on a world catalogued: a bonus. */
  private checkComplete(w: WorldProfile) {
    const p = this.progress(w);
    if (p.flora[0] === p.flora[1] && p.fauna[0] === p.fauna[1] && p.minerals[0] === p.minerals[1] && !this.flag('complete:' + w.id) && p.flora[1] + p.fauna[1] > 0) {
      this.setFlag('complete:' + w.id);
      this.s.credits += REWARD.complete;
      this.emit({ type: 'discover', kind: 'World survey complete', name: w.name, reward: REWARD.complete, lines: ['Every species and mineral catalogued'] });
    }
  }

  progress(w: WorldProfile) {
    const k = this.s.known;
    return {
      flora: [w.flora.filter((f) => k.flora.includes(f.id)).length, w.flora.length],
      fauna: [w.fauna.filter((f) => k.fauna.includes(f.id)).length, w.fauna.length],
      minerals: [w.deposits.filter((d) => k.minerals.includes(`${w.id}:${d.kind}`)).length, w.deposits.length],
    };
  }

  /** Pulse scan: mark deposits nearby and points of interest further out. */
  scan() {
    if (this.scanCd > 0) return;
    const s = this.s;
    if (s.mode !== 'surface' || !this.field) {
      if (s.mode === 'space') { this.scanCd = 3; this.emit({ type: 'scan', radius: 0 }); }
      return;
    }
    const f = this.field, w = this.world!;
    const k = 1 + 0.6 * this.lvl('scan');
    const air = !s.onFoot;
    const x = air ? s.ship.x : s.player.x, z = air ? s.ship.z : s.player.z;
    const R = (air ? 600 : 240) * k;
    this.scanCd = air ? 8 : 5;
    const found = f.near(x, z, R).filter((p) => p.type === 'deposit').sort((a, b) => b.amount - a.amount).slice(0, 50);
    for (const p of found) {
      const d = w.deposits[p.index];
      this.markers.push({ id: p.id, kind: 'deposit', label: d.yields.map(([r]) => RES[r].symbol).join(' '), pos: [p.x, p.y + p.height, p.z], until: s.time + 35, color: RES[d.yields[0][0]].color });
    }
    for (const poi of f.poisNear(x, z, (air ? 3000 : 1700) * k)) if (!s.known.seen.includes(poi.id)) s.known.seen.push(poi.id);
    this.setFlag('scanned');
    this.emit({ type: 'scan', radius: R });
    this.say('scan', {}, 60);
  }

  /** Points of interest the player knows about on this world. */
  knownPois(): Poi[] {
    const f = this.field;
    if (!f) return [];
    const s = this.s;
    const x = s.onFoot ? s.player.x : s.ship.x, z = s.onFoot ? s.player.z : s.ship.z;
    return f.poisNear(x, z, 6000).filter((p) => s.known.seen.includes(p.id));
  }

  // ---------------------------------------------------------------- recharge, refine, upgrade, trade
  /** Top up every meter that can be topped up from the pack. */
  recharge(): string {
    const s = this.s;
    const done: string[] = [];
    const lack = new Set<string>();
    const fill = (label: string, get: () => number, set: (v: number) => void, r: { res: ResId; per: number }, max = 100) => {
      const need = max - get();
      if (need < 1) return;
      const units = Math.ceil(need / r.per);
      const use = Math.min(units, this.has(r.res));
      if (use <= 0) { lack.add(RES[r.res].name.toLowerCase()); return; }
      s.inv[r.res] = this.has(r.res) - use;
      set(Math.min(max, get() + use * r.per));
      done.push(`${label} (−${use} ${RES[r.res].name.toLowerCase()})`);
    };
    fill('Life support', () => s.suit.o2, (v) => (s.suit.o2 = v), RECHARGE.o2);
    if (this.severity > 0.06 || s.suit.hazard < 60) fill('Hazard protection', () => s.suit.hazard, (v) => (s.suit.hazard = v), RECHARGE.hazard);
    fill('Prospector', () => s.tool.charge, (v) => (s.tool.charge = v), RECHARGE.tool);
    const nearShip = s.mode !== 'surface' || !s.onFoot || Math.hypot(s.player.x - s.ship.x, s.player.z - s.ship.z) < 20;
    if (nearShip) {
      fill('Wren fuel', () => s.wren.fuel, (v) => (s.wren.fuel = v), RECHARGE.fuel);
      fill('Wren hull', () => s.wren.hull, (v) => (s.wren.hull = v), RECHARGE.hull, this.shipMaxHull);
    }
    const msg = done.length ? `Recharged: ${done.join(', ')}` : lack.size ? `Nothing to recharge with: you need ${[...lack].join(', ')}` : 'Everything is already full';
    this.notice(msg, done.length ? 'good' : lack.size ? 'warn' : 'info');
    if (done.length) this.emit({ type: 'sfx', name: 'recharge' });
    return msg;
  }

  refine(id: string, times = 1): { ok: boolean; reason?: string } {
    const r = RECIPES.find((x) => x.id === id);
    if (!r) return { ok: false, reason: 'Unknown recipe' };
    let n = 0;
    for (let i = 0; i < times; i++) {
      const outs = Object.entries(r.out) as [ResId, number][];
      if (this.freeMaterials && outs.some(([res, k]) => this.cap(res) - this.has(res) < k)) break;
      if (!this.freeMaterials && !this.take(r.in)) break;
      for (const [res, k] of outs) this.give(res, k);
      n++;
    }
    if (!n) return { ok: false, reason: this.freeMaterials ? 'No room in the pack' : `Need ${this.missing(r.in)}` };
    this.emit({ type: 'sfx', name: 'craft' });
    return { ok: true };
  }

  canUpgrade(id: UpgradeId): { ok: boolean; reason?: string } {
    const u = UPGRADE[id];
    const l = this.lvl(id);
    if (l >= u.levels.length) return { ok: false, reason: 'Fully upgraded' };
    if (id === 'range' && !(this.s.mode === 'docked' && this.s.docked === 'asterion')) return { ok: false, reason: 'Only at the Asterion’s fabricator: dock first' };
    const c = u.levels[l];
    if (this.s.credits < c.credits) return { ok: false, reason: `Need ${(c.credits - this.s.credits).toLocaleString('en')} more credits` };
    const miss = this.freeMaterials ? '' : this.missing(c.cost);
    if (miss) return { ok: false, reason: `Need ${miss}` };
    return { ok: true };
  }

  upgrade(id: UpgradeId): { ok: boolean; reason?: string } {
    const ok = this.canUpgrade(id);
    if (!ok.ok) return ok;
    const c = UPGRADE[id].levels[this.lvl(id)];
    if (!this.freeMaterials) this.take(c.cost);
    this.s.credits -= c.credits;
    this.s.upgrades[id] = this.lvl(id) + 1;
    if (id === 'hull') this.s.wren.hull = Math.min(this.shipMaxHull, this.s.wren.hull + 50);
    this.say('upgrade', {}, 10);
    this.emit({ type: 'sfx', name: 'craft' });
    return { ok: true };
  }

  sell(r: ResId, n: number): { ok: boolean; reason?: string } {
    if (!(this.s.mode === 'docked' && this.s.docked === 'station')) return { ok: false, reason: 'Dock at a station to trade' };
    n = Math.min(n, this.has(r));
    if (n <= 0) return { ok: false, reason: 'Nothing to sell' };
    this.s.inv[r] = this.has(r) - n;
    this.s.credits += RES[r].price * n;
    this.emit({ type: 'sfx', name: 'coin' });
    return { ok: true };
  }

  buy(r: ResId, n: number): { ok: boolean; reason?: string } {
    if (!(this.s.mode === 'docked' && this.s.docked === 'station')) return { ok: false, reason: 'Dock at a station to trade' };
    const price = Math.ceil(RES[r].price * 1.5);
    n = Math.min(n, Math.floor(this.s.credits / price), this.cap(r) - this.has(r));
    if (n <= 0) return { ok: false, reason: this.has(r) >= this.cap(r) ? 'No room' : 'Not enough credits' };
    this.s.credits -= price * n;
    this.give(r, n);
    this.emit({ type: 'sfx', name: 'coin' });
    return { ok: true };
  }

  /** Station services: fuel and hull for credits. Free at the Asterion. */
  service(): { ok: boolean; reason?: string } {
    const s = this.s;
    if (s.mode !== 'docked') return { ok: false, reason: 'Dock first' };
    const need = (100 - s.wren.fuel) * 4 + (this.shipMaxHull - s.wren.hull) * 6;
    const cost = s.docked === 'asterion' ? 0 : Math.ceil(need);
    if (cost > s.credits) return { ok: false, reason: `Repairs and fuel cost ${cost} credits` };
    s.credits -= cost;
    s.wren.fuel = 100; s.wren.hull = this.shipMaxHull;
    s.suit.o2 = 100; s.suit.hazard = 100; s.suit.health = 100; s.suit.shield = 100;
    this.notice(cost ? `Refuelled and repaired for ${cost} credits` : 'Refuelled and repaired', 'good');
    return { ok: true };
  }

  rename(id: string, name: string) {
    name = name.trim().slice(0, 32);
    if (!name) delete this.s.names[id]; else this.s.names[id] = name;
    const p = this.profiles.get(id);
    if (p) p.name = name || p.body.name;
  }

  // ---------------------------------------------------------------- E: use
  interact(): string | null {
    const s = this.s;
    if (this.warp) return null;
    if (s.mode === 'docked') return null;
    if (s.mode === 'space') {
      const near = this.dockable();
      if (near) { this.dock(near); return near; }
      this.notice('Nothing to dock with here. Fly within 1.5 km of the Asterion or a station.', 'info');
      return null;
    }
    if (s.onFoot) {
      const t = this.target;
      if (t?.kind === 'poi' && t.poi && t.dist < 8) { this.usePoi(t.poi); return 'poi'; }
      const ds = Math.hypot(s.player.x - s.ship.x, s.player.z - s.ship.z);
      if (s.ship.landed && (ds < 9 || t?.kind === 'wren')) { this.board(); return 'board'; }
      return null;
    }
    if (s.ship.landed) { this.exitShip(); return 'exit'; }
    if (this.shipAlt() < 500) { this.landing = !this.landing; if (this.landing) this.notice('Landing…', 'info'); return 'land'; }
    this.notice('Too high to land: get below 500 m', 'info');
    return null;
  }

  board() {
    const s = this.s;
    s.onFoot = false;
    this.setFlag('boarded');
    this.emit({ type: 'board' });
    this.sayOnce('board');
  }

  exitShip() {
    const s = this.s, f = this.field!;
    if (!s.ship.landed) return;
    const a = s.ship.yaw + Math.PI / 2;
    s.player.x = s.ship.x - Math.sin(a) * 5.5;
    s.player.z = s.ship.z - Math.cos(a) * 5.5;
    s.player.y = f.height(s.player.x, s.player.z);
    s.player.yaw = s.ship.yaw;
    s.player.pitch = 0;
    s.onFoot = true;
    this.vy = 0; this.onGround = true;
    this.emit({ type: 'exit' });
  }

  takeoff(): { ok: boolean; reason?: string } {
    const s = this.s;
    if (!s.ship.landed || s.onFoot) return { ok: false };
    const cost = 6;
    if (s.wren.fuel < cost) { this.say('lowFuel', {}, 20); return { ok: false, reason: 'Not enough fuel to take off: recharge with hydrogen (R)' }; }
    s.wren.fuel -= cost;
    s.ship.landed = false;
    s.ship.speed = 0;
    s.ship.pitch = 0;
    this.liftoff = 1.8;
    this.shipVy = 14;
    this.landing = false;
    this.emit({ type: 'takeoff' });
    this.say('takeoff', {}, 30);
    return { ok: true };
  }

  private usePoi(p: Poi) {
    const s = this.s;
    const first = !s.known.pois.includes(p.id);
    if (first) { s.known.pois.push(p.id); s.credits += REWARD.poi; }
    if (!s.known.seen.includes(p.id)) s.known.seen.push(p.id);
    const log = LOGS[p.seed % LOGS.length];
    const tell = () => { this.setFlag('log:' + (p.seed % LOGS.length)); this.emit({ type: 'say', who: log.who, text: log.text }); };
    const rnd = (a: number, b: number) => a + ((p.seed >>> 3) % (b - a + 1));
    switch (p.kind) {
      case 'beacon': {
        const found = this.field!.poisNear(p.x, p.z, 4000).filter((q) => !s.known.seen.includes(q.id));
        for (const q of found) s.known.seen.push(q.id);
        this.notice(found.length ? `Beacon: ${found.length} more site${found.length > 1 ? 's' : ''} marked on your compass` : 'Beacon: no new sites nearby', 'good');
        if (first) tell();
        break;
      }
      case 'cache': {
        if (!first) { this.notice('Already emptied', 'info'); break; }
        const opts: ResId[] = ['iron', 'copper', 'lithium', 'oxygen', 'hydrogen', 'titanium', 'water'];
        for (let i = 0; i < 3; i++) this.give(opts[(p.seed >>> (i * 4)) % opts.length], rnd(12, 40));
        if (p.seed % 5 === 0) this.give('rare', 2);
        if (p.seed % 7 === 0) this.give('jumpcell', 1);
        break;
      }
      case 'probe': {
        if (!first) { this.notice('Nothing left to salvage', 'info'); break; }
        this.give('titanium', rnd(10, 25));
        this.give('rare', 2 + (p.seed % 4));
        const c = 300 + (p.seed % 600);
        s.credits += c;
        this.notice(`Salvaged the probe’s data core: ${c} credits`, 'good');
        tell();
        break;
      }
      case 'shelter': {
        s.suit.o2 = 100; s.suit.hazard = 100; s.suit.shield = 100; s.suit.health = 100;
        this.notice('Shelter: suit refilled', 'good');
        if (first) { this.give('lithium', 15); tell(); }
        break;
      }
      case 'pillar': {
        if (!first) { this.notice('The pillar is quiet now', 'info'); break; }
        this.give('shard', 1 + (p.seed % 2));
        this.say('pillar', { name: this.game.s.playerName });
        break;
      }
    }
    this.emit({ type: 'sfx', name: 'use' });
  }

  // ---------------------------------------------------------------- creatures
  private updateCreatures(dt: number) {
    const f = this.field!, w = this.world!, s = this.s;
    if (!w.fauna.length) return;
    const px = s.onFoot ? s.player.x : s.ship.x, pz = s.onFoot ? s.player.z : s.ship.z;
    this.herdTimer -= dt;
    if (this.herdTimer <= 0) {
      this.herdTimer = 0.7;
      const R = 330;
      const c0x = Math.floor((px - R) / HERD_CELL), c1x = Math.floor((px + R) / HERD_CELL);
      const c0z = Math.floor((pz - R) / HERD_CELL), c1z = Math.floor((pz + R) / HERD_CELL);
      const want = new Set<string>();
      for (let i = c0x; i <= c1x; i++) for (let j = c0z; j <= c1z; j++) {
        const h = f.herd(i, j);
        if (!h || Math.hypot(h.x - px, h.z - pz) > R) continue;
        want.add(h.id);
        if (this.herdsLive.has(h.id)) continue;
        this.herdsLive.add(h.id);
        const sp = w.fauna[h.species];
        const night = this.sun[1] < -0.05;
        const asleep = (sp.active === 'day' && night) || (sp.active === 'night' && !night);
        for (let k = 0; k < h.count; k++) {
          const a = (h.seed % 100) / 100 * 6.28 + k * 2.4, r = 4 + k * 3;
          const x = h.x + Math.cos(a) * r, z = h.z + Math.sin(a) * r;
          this.creatures.push({
            id: `${h.id}:${k}`, herd: h.id, species: h.species, x, z, y: f.height(x, z), heading: a, speed: 0,
            state: asleep ? 'sleep' : 'idle', timer: Math.random() * 3, phase: Math.random() * 6, tx: x, tz: z, hx: h.x, hz: h.z,
            alt: sp.kind === 'glider' ? 14 + (k % 3) * 5 : sp.kind === 'drifter' ? 4 + (k % 4) * 2 : 0, hitCd: 0, angry: 0,
          });
        }
      }
      for (const id of [...this.herdsLive]) if (!want.has(id)) this.herdsLive.delete(id);
      this.creatures = this.creatures.filter((c) => this.herdsLive.has(c.herd));
    }
    const onFoot = s.onFoot;
    for (const c of this.creatures) this.stepCreature(c, w.fauna[c.species], dt, px, pz, onFoot);
  }

  private stepCreature(c: Creature, sp: FaunaSpecies, dt: number, px: number, pz: number, onFoot: boolean) {
    const f = this.field!;
    const dx = px - c.x, dz = pz - c.z, d = Math.hypot(dx, dz);
    c.timer -= dt;
    c.hitCd = Math.max(0, c.hitCd - dt);
    c.angry = Math.max(0, c.angry - dt);
    const hostile = sp.temperament === 'predator' || (sp.temperament === 'territorial' && d < 11) || c.angry > 0;
    if (c.state === 'sleep') { if (d < 6 && onFoot) { c.state = 'flee'; c.timer = 4; } }
    else if (c.state === 'stunned') { if (c.timer <= 0) { c.state = 'flee'; c.timer = 8; c.angry = 0; } }
    else if (onFoot && hostile && d < (sp.temperament === 'predator' ? 32 : 11) && c.state !== 'flee') { c.state = 'chase'; }
    else if (onFoot && sp.temperament === 'timid' && d < (this.s.player && this.vel.length() > 6 ? 26 : 14) && c.state !== 'flee') { c.state = 'flee'; c.timer = 5; }
    else if (c.state === 'chase' && (d > 45 || !onFoot)) { c.state = 'idle'; c.timer = 2; }
    else if (c.timer <= 0) {
      if (c.state === 'flee' || c.state === 'walk') { c.state = 'idle'; c.timer = 1 + Math.random() * 4; }
      else {
        c.state = 'walk';
        c.timer = 3 + Math.random() * 6;
        const a = Math.random() * 6.28, r = Math.random() * 40;
        c.tx = c.hx + Math.cos(a) * r; c.tz = c.hz + Math.sin(a) * r;
        if (sp.temperament === 'curious' && onFoot && d < 40 && Math.random() < 0.5) { c.tx = px + dx / (d || 1) * -5; c.tz = pz + dz / (d || 1) * -5; }
      }
    }
    let want = 0, hx = 0, hz = 0;
    if (c.state === 'walk') { hx = c.tx - c.x; hz = c.tz - c.z; want = Math.hypot(hx, hz) > 1 ? sp.speed * 0.45 : 0; }
    else if (c.state === 'flee') { hx = -dx; hz = -dz; want = sp.speed * 1.5; }
    else if (c.state === 'chase') {
      hx = dx; hz = dz; want = d > 2.2 ? sp.speed * 1.35 : 0;
      if (d < 2.6 + sp.size * 0.4 && c.hitCd <= 0 && onFoot) { c.hitCd = 1.3; this.hurt(sp.temperament === 'predator' ? 14 : 7); this.say('predator', {}, 40); }
    }
    if (want > 0) {
      const th = Math.atan2(hx, hz);
      let da = th - c.heading;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      c.heading += da * Math.min(1, dt * 4);
    }
    c.speed += (want - c.speed) * Math.min(1, dt * 3);
    const nx = c.x + Math.sin(c.heading) * c.speed * dt, nz = c.z + Math.cos(c.heading) * c.speed * dt;
    const ny = f.height(nx, nz);
    const flyer = sp.kind === 'glider' || sp.kind === 'drifter';
    if (flyer || ny > f.seaLevel - 0.3) { c.x = nx; c.z = nz; c.y = flyer ? Math.max(ny, f.seaLevel) : ny; }
    else { c.heading += Math.PI * 0.5; c.speed = 0; }
    c.phase += dt * (1 + c.speed * 1.6 / Math.max(0.5, sp.size));
  }

  private startle(c: Creature, beam: boolean) {
    const sp = this.world!.fauna[c.species];
    if (sp.temperament === 'predator' || sp.temperament === 'territorial') {
      if (beam && c.state === 'chase') { c.state = 'stunned'; c.timer = 3; }
      else if (c.state !== 'stunned') { c.state = 'chase'; c.angry = 12; }
    } else if (c.state !== 'flee') { c.state = 'flee'; c.timer = 6; }
  }

  // ---------------------------------------------------------------- the Wren on a world
  private updateShip(dt: number, inp: ExInput) {
    const s = this.s, sh = s.ship, f = this.field!, w = this.world!;
    if (sh.landed) {
      sh.y = Math.max(f.height(sh.x, sh.z), f.seaLevel);
      if (inp.mz > 0.5 || inp.up) this.takeoff();
      return;
    }
    const boost = inp.boost && s.wren.fuel > 0;
    if (this.liftoff > 0) {
      this.liftoff -= dt;
      sh.y += this.shipVy * dt;
      sh.speed = Math.min(sh.speed + 15 * dt, 30);
    } else if (this.landing) {
      sh.speed *= Math.exp(-dt * 2);
      sh.pitch += (0 - sh.pitch) * Math.min(1, dt * 3);
      const alt = this.shipAlt();
      sh.y -= Math.max(7, alt * 1.4) * dt;
      if (alt < 0.8) {
        const ground = f.height(sh.x, sh.z);
        if (ground < f.seaLevel) { this.landing = false; this.notice('Can’t set down on water', 'warn'); sh.y = f.seaLevel + 8; }
        else this.touchdown();
        return;
      }
    } else {
      sh.yaw -= inp.dx * 0.9;
      sh.pitch = Math.max(-1.3, Math.min(1.35, sh.pitch - inp.dy * 0.9));
      if (inp.rollL) sh.yaw += 1.1 * dt;
      if (inp.rollR) sh.yaw -= 1.1 * dt;
      const maxSpeed = boost ? 520 : 230;
      if (inp.mz > 0.1) sh.speed = Math.min(maxSpeed, sh.speed + (boost ? 160 : 70) * dt);
      else if (inp.mz < -0.1) sh.speed = Math.max(0, sh.speed - 110 * dt);
      else if (sh.speed > maxSpeed) sh.speed = Math.max(maxSpeed, sh.speed - 120 * dt);
      if (boost) s.wren.fuel = Math.max(0, s.wren.fuel - 0.5 * dt);
      // Hovering: the Wren holds altitude and Space/Ctrl move it up and down.
      const hover = 1 - Math.min(1, sh.speed / 40);
      const vy = ((inp.up ? 18 : 0) - (inp.down ? 18 : 0)) * hover;
      sh.y += vy * dt;
      const targetRoll = Math.max(-0.7, Math.min(0.7, inp.dx * -25 + (inp.rollL ? 0.4 : 0) - (inp.rollR ? 0.4 : 0)));
      sh.roll += (targetRoll - sh.roll) * Math.min(1, dt * 3);
    }
    const cp = Math.cos(sh.pitch);
    const fx = -Math.sin(sh.yaw) * cp, fy = Math.sin(sh.pitch), fz = -Math.cos(sh.yaw) * cp;
    sh.x += fx * sh.speed * dt; sh.y += fy * sh.speed * dt; sh.z += fz * sh.speed * dt;
    s.stats.flown += sh.speed * dt;
    s.wren.fuel = Math.max(0, s.wren.fuel - 0.04 * dt);
    if (s.wren.fuel <= 10) this.say('lowFuel', {}, 120);
    // Ground and sea
    const floor = Math.max(f.height(sh.x, sh.z), f.seaLevel) + (this.landing ? 0 : 2.5);
    if (sh.y < floor) {
      const v = sh.speed * Math.max(0, -fy) + (this.landing ? 0 : 0);
      if (v > 25 && !this.landing && this.liftoff <= 0) { this.damageShip(v * 0.35); this.notice('Ground impact!', 'bad'); sh.pitch = Math.max(sh.pitch, 0.25); }
      sh.y = floor;
    }
    // Leaving the atmosphere.
    if (sh.y > f.ceiling) this.toSpace();
    void w;
  }

  private touchdown() {
    const s = this.s, sh = s.ship, f = this.field!, w = this.world!;
    sh.landed = true;
    sh.y = f.height(sh.x, sh.z);
    sh.speed = 0; sh.pitch = 0; sh.roll = 0;
    this.landing = false;
    s.stats.landings++;
    this.emit({ type: 'land' });
    if (!s.known.worlds.includes(w.id)) {
      s.known.worlds.push(w.id);
      s.credits += REWARD.world;
      this.emit({ type: 'discover', kind: 'World', name: w.name, reward: REWARD.world, lines: [`${w.hazardLabel} · ${this.tempLabel()} · ${(w.gravity / 9.81).toFixed(2)} g`, w.life === 'none' ? 'No life' : `${cap1(w.life)} life`, w.breathable ? 'Breathable air' : w.pressure > 0.01 ? `${w.pressure.toFixed(2)} bar, not breathable` : 'No air'] });
      this.say('newWorld', { world: w.name });
    } else this.say('landed', {}, 30);
  }

  damageShip(n: number) {
    const s = this.s;
    s.wren.hull = Math.max(0, s.wren.hull - n);
    this.emit({ type: 'hurt', amount: n });
    if (s.wren.hull < 25) this.say('hullLow', {}, 60);
    if (s.wren.hull <= 0) this.wrenLost();
  }

  private wrenLost() {
    const s = this.s;
    for (const k of Object.keys(s.inv) as ResId[]) if (k !== 'jumpcell' && k !== 'shard') s.inv[k] = Math.floor(this.has(k) * 0.75);
    s.wren.hull = this.shipMaxHull * 0.5;
    s.wren.fuel = Math.max(s.wren.fuel, 40);
    this.s.mode = 'docked';
    this.s.docked = 'asterion';
    this.cruise = false;
    this.s.space.pos = [...this.s.asterion];
    this.say('wrenLost');
    this.emit({ type: 'dock', where: 'asterion' });
  }

  // ---------------------------------------------------------------- crossing the atmosphere
  /** Climb out of a world's atmosphere into space above the same spot. */
  toSpace() {
    const s = this.s, sh = s.ship, w = this.world!, sb = this.body!;
    const up = regionToDir(sb, w, sh.x, sh.z, s.time);
    const loc = dirToRegion(sb, w, up, s.time);
    const cp = Math.cos(sh.pitch);
    const fx = -Math.sin(sh.yaw) * cp, fy = Math.sin(sh.pitch), fz = -Math.cos(sh.yaw) * cp;
    // Region (x east, y up, z south) → space.
    let fwd = add3(add3(scale3(loc.east, fx), scale3(loc.up, fy)), scale3(loc.north, -fz));
    fwd = norm3(add3(fwd, scale3(loc.up, 0.5)));
    s.space.pos = add3(sb.pos, scale3(up, sb.radius + 4600));
    lookQuat(this.quat, fwd, up);
    s.space.speed = 800;
    s.mode = 'space';
    s.onFoot = false;
    this.creatures = [];
    this.entryFx = 1.6;
    this.setFlag('space');
    this.emit({ type: 'leave', world: w.name });
    this.sayOnce('space');
  }

  /** Drop into a world's atmosphere from space. */
  private toSurface(sb: SpaceBody) {
    const s = this.s;
    this.loadWorld(sb.id);
    const w = this.world!, f = this.field!;
    const n = norm3(sub3(s.space.pos, sb.pos));
    const loc = dirToRegion(sb, w, n, s.time);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.quat);
    const fe = fwd.x * loc.east[0] + fwd.y * loc.east[1] + fwd.z * loc.east[2];
    const fn = fwd.x * loc.north[0] + fwd.y * loc.north[1] + fwd.z * loc.north[2];
    const sh = s.ship;
    sh.x = loc.x; sh.z = loc.z;
    sh.y = f.ceiling - 350;
    sh.yaw = Math.atan2(-fe, fn);
    sh.pitch = -0.35;
    sh.roll = 0;
    sh.speed = 200;
    sh.landed = false;
    this.landing = false;
    this.liftoff = 0;
    s.mode = 'surface';
    s.bodyId = sb.id;
    s.onFoot = false;
    this.cruise = false;
    this.entryFx = 2.2;
    this.emit({ type: 'enter', world: w.name });
    this.say('entry', { world: w.name }, 20);
  }

  // ---------------------------------------------------------------- space
  forward(): THREE.Vector3 { return new THREE.Vector3(0, 0, -1).applyQuaternion(this.quat); }

  /** Distance to the nearest surface and the body it belongs to. */
  nearest(): { sb: SpaceBody | null; d: number } {
    const p = this.s.space.pos;
    let best: SpaceBody | null = null, bd = Infinity;
    for (const b of this.layout.bodies) { const d = dist3(p, b.pos) - b.radius; if (d < bd) { bd = d; best = b; } }
    return { sb: best, d: bd };
  }

  dockable(): 'asterion' | 'station' | null {
    const p = this.s.space.pos;
    if (dist3(p, this.s.asterion) < 1500) return 'asterion';
    if (dist3(p, this.layout.station.pos) < 1500) return 'station';
    return null;
  }

  private updateSpace(dt: number, inp: ExInput) {
    const s = this.s, sp = s.space;
    // Steering: mouse pitches and yaws, A/D roll.
    const k = this.cruise ? 0.45 : 0.9;
    tmpQ.setFromAxisAngle(tmpV.set(0, 1, 0), -inp.dx * k); this.quat.multiply(tmpQ);
    tmpQ.setFromAxisAngle(tmpV.set(1, 0, 0), -inp.dy * k); this.quat.multiply(tmpQ);
    const roll = (inp.rollL ? 1 : 0) - (inp.rollR ? 1 : 0);
    if (roll) { tmpQ.setFromAxisAngle(tmpV.set(0, 0, 1), roll * 1.3 * dt); this.quat.multiply(tmpQ); }
    this.quat.normalize();
    const near = this.nearest();
    const nearDock = Math.min(dist3(sp.pos, s.asterion), dist3(sp.pos, this.layout.station.pos));
    const fuel = s.wren.fuel > 0;
    if (this.cruise) {
      if (!fuel) { this.cruise = false; this.notice('Cruise drive needs fuel', 'warn'); }
      this.cruiseSpool = Math.min(1, this.cruiseSpool + dt / 1.6);
      const vmax = 60000 * (1 + 0.5 * this.lvl('cruise'));
      const want = Math.max(3000, Math.min(vmax, 0.5 * Math.min(near.d, nearDock * 2)));
      sp.speed += (want * this.cruiseSpool - sp.speed) * Math.min(1, dt * 2.5);
      s.wren.fuel = Math.max(0, s.wren.fuel - 0.12 * dt);
      if ((near.d < 7000 || nearDock < 3000) && this.cruiseSpool >= 1) { this.cruise = false; sp.speed = Math.min(sp.speed, 900); this.notice('Cruise drive disengaged', 'info'); }
    } else {
      this.cruiseSpool = 0;
      const max = inp.boost && fuel ? 2600 : 900;
      if (inp.mz > 0.1) sp.speed = Math.min(max, sp.speed + (inp.boost ? 1500 : 400) * dt);
      else if (inp.mz < -0.1) sp.speed = Math.max(0, sp.speed - 600 * dt);
      else if (sp.speed > max) sp.speed = Math.max(max, sp.speed - 900 * dt);
      if (inp.boost && fuel && inp.mz > 0.1) s.wren.fuel = Math.max(0, s.wren.fuel - 0.3 * dt);
    }
    const f = this.forward();
    sp.pos = add3(sp.pos, [f.x * sp.speed * dt, f.y * sp.speed * dt, f.z * sp.speed * dt]);
    s.stats.flown += sp.speed * dt;
    // Atmospheres, giants, the star.
    if (near.sb) {
      const b = near.sb;
      const n = norm3(sub3(sp.pos, b.pos));
      if (b.landable && near.d < 3600) { this.toSurface(b); return; }
      if (b.giant) {
        if (near.d < 9000) this.sayOnce('giant');
        if (near.d < 1500) { sp.pos = add3(b.pos, scale3(n, b.radius + 1500)); this.damageShip(6 * dt); }
      } else if (!b.landable && near.d < 4000) {
        sp.pos = add3(b.pos, scale3(n, b.radius + 4000));
        this.damageShip(10 * dt);
        this.say('hostile', { why: this.profile(b.id).why }, 30);
      }
    }
    const ds = len3(sp.pos);
    if (ds < this.layout.starRadius * 2.4) {
      this.damageShip(18 * dt);
      sp.pos = scale3(norm3(sp.pos), this.layout.starRadius * 2.4);
      this.notice('Too close to the star!', 'bad');
    }
    s.space.quat = [this.quat.x, this.quat.y, this.quat.z, this.quat.w];
  }

  toggleCruise() {
    if (this.s.mode !== 'space') return;
    if (!this.cruise && this.s.wren.fuel <= 0) { this.notice('No fuel for the cruise drive', 'warn'); return; }
    this.cruise = !this.cruise;
    this.emit({ type: 'sfx', name: this.cruise ? 'cruise' : 'drop' });
  }

  /** What the nose points at in space. */
  private pickSpace(): Target | null {
    const s = this.s, p = s.space.pos;
    const f = this.forward();
    const dir: [number, number, number] = [f.x, f.y, f.z];
    let best: Target | null = null, bestAng = 0.06;
    const consider = (kind: TargetKind, id: string, name: string, pos: readonly number[], r: number) => {
      const d = sub3(pos, p);
      const L = len3(d);
      const c = (d[0] * dir[0] + d[1] * dir[1] + d[2] * dir[2]) / L;
      if (c <= 0) return;
      const ang = Math.acos(Math.min(1, c)) - Math.atan(r / L);
      if (ang < bestAng) { bestAng = ang; best = { kind, id, name, dist: Math.max(0, L - r), known: true, pos: [pos[0], pos[1], pos[2]], mine: kind === 'asteroid' || kind === 'body' }; }
    };
    for (const b of this.layout.bodies) consider('body', b.id, this.nameOf(b.id, b.name), b.pos, b.radius);
    consider('asterion', 'asterion', 'Asterion', s.asterion, 300);
    consider('station', 'station', this.layout.station.name, this.layout.station.pos, 400);
    this.layout.asteroids.forEach((a, i) => { if ((this.asteroidLeft.get(i) ?? 1) > 0 && dist3(a.pos, p) < 6000) consider('asteroid', 'ast' + i, a.kind === 'ice' ? 'Ice asteroid' : a.kind === 'rich' ? 'Metal-rich asteroid' : 'Rocky asteroid', a.pos, a.r); });
    return best;
  }

  asteroidAlive(i: number): boolean { return (this.asteroidLeft.get(i) ?? 1) > 0; }

  private mineSpace(dt: number) {
    const t = this.target, s = this.s;
    const rate = 6 * (1 + 0.5 * this.lvl('laser'));
    // Skimming a giant's upper atmosphere.
    const near = this.nearest();
    if (near.sb?.giant && near.d < 9000) {
      this.mining = true;
      this.yieldAcc += rate * dt;
      while (this.yieldAcc >= 1) { this.yieldAcc -= 1; this.give('hydrogen', 1); if (Math.random() < 0.3) this.give('helium3', 1); }
      return;
    }
    if (t?.kind !== 'asteroid' || t.dist > 1500) return;
    const i = Number(t.id.slice(3));
    const a = this.layout.asteroids[i];
    let left = this.asteroidLeft.get(i) ?? Math.round(a.r * 1.5);
    this.mining = true;
    this.yieldAcc += rate * dt;
    while (this.yieldAcc >= 1 && left > 0) {
      this.yieldAcc -= 1; left--;
      if (a.kind === 'ice') { this.give('water', 1); if (Math.random() < 0.15) this.give('deuterium', 1); }
      else if (a.kind === 'rich') { this.give(Math.random() < 0.5 ? 'titanium' : 'iron', 1); if (Math.random() < 0.08) this.give('rare', 1); }
      else { this.give(Math.random() < 0.7 ? 'iron' : 'silicate', 1); if (Math.random() < 0.05) this.give('titanium', 1); }
      this.s.stats.mined++;
    }
    this.asteroidLeft.set(i, left);
    if (left <= 0) this.emit({ type: 'sfx', name: 'pop' });
    void s;
  }

  dock(where: 'asterion' | 'station') {
    const s = this.s;
    s.mode = 'docked';
    s.docked = where;
    this.cruise = false;
    s.space.speed = 0;
    if (where === 'asterion') { this.setFlag('docked'); this.service(); this.say('dockAsterion', {}, 60); }
    else this.say('dockStation', {}, 60);
    this.emit({ type: 'dock', where });
  }

  undock() {
    const s = this.s;
    if (s.mode !== 'docked') return;
    const base = s.docked === 'station' ? this.layout.station.pos : s.asterion;
    const target = this.layout.bodies.find((b) => b.id === this.layout.arrivalBody)?.pos ?? [0, 0, 0];
    const away = norm3(sub3(target, base));
    s.space.pos = add3(base, scale3(away, 700));
    lookQuat(this.quat, away, [0, 1, 0]);
    s.space.speed = 250;
    s.mode = 'space';
    s.docked = undefined;
    this.emit({ type: 'undock' });
  }

  // ---------------------------------------------------------------- stars
  starsInRange(): (StarSummary & { d: number })[] {
    const here = this.here?.pos ?? this.system.pos;
    const R = this.jumpRange;
    const near = this.game.galaxy.starsNear(here, R).map((x) => ({ ...x, d: dist(x.pos, here) }));
    const anchors = this.game.galaxy.anchors.map((a) => this.game.galaxy.anchorSummary(a)).filter((a) => dist(a.pos, here) <= R).map((x) => ({ ...x, d: dist(x.pos, here) }));
    const all = new Map<string, StarSummary & { d: number }>();
    for (const x of [...near, ...anchors]) if (x.id !== this.s.systemId) all.set(x.id, x);
    return [...all.values()].sort((a, b) => a.d - b.d);
  }

  canJump(targetId: string): { ok: boolean; reason?: string } {
    const s = this.s;
    if (this.warp) return { ok: false, reason: 'Already jumping' };
    if (s.mode === 'surface') return { ok: false, reason: 'Fly up into space first' };
    if (s.mode === 'docked' && s.docked === 'station') return { ok: false, reason: 'Undock from the station first' };
    const t = this.game.galaxy.summaryById(targetId);
    if (!t) return { ok: false, reason: 'Unknown star' };
    if (targetId === s.systemId) return { ok: false, reason: 'You are already here' };
    const d = dist(t.pos, this.here?.pos ?? this.system.pos);
    if (d > this.jumpRange + 1e-6) return { ok: false, reason: `${d.toFixed(1)} ly is beyond the Asterion’s ${this.jumpRange} ly range` };
    if (this.has('jumpcell') < 1) return { ok: false, reason: this.freeMaterials ? 'You need a jump cell (free: Tab → Refine)' : 'You need a jump cell (20 helium-3 + 10 deuterium, Tab → Refine)' };
    return { ok: true };
  }

  jump(targetId: string): { ok: boolean; reason?: string } {
    const ok = this.canJump(targetId);
    if (!ok.ok) { if (this.has('jumpcell') < 1) this.say(this.freeMaterials ? 'noCellFree' : 'noCell', {}, 30); return ok; }
    this.s.inv.jumpcell = this.has('jumpcell') - 1;
    this.warp = { t: 0, dur: 5, to: targetId };
    this.cruise = false;
    this.emit({ type: 'warp', to: targetId });
    this.say('jump', {}, 10);
    return { ok: true };
  }

  private updateWarp(dt: number) {
    const w = this.warp!;
    w.t += dt;
    if (w.t < w.dur) return;
    this.warp = null;
    const s = this.s;
    const from = this.here?.pos ?? this.system.pos;
    this.enterSystem(w.to, true);
    s.stats.jumps++;
    this.game.s.stats.jumps++;
    this.game.s.stats.distanceLy += dist(from, this.system.pos);
    if (!this.game.s.visited.includes(w.to)) this.game.s.visited.push(w.to);
    const arrival = this.layout.bodies.find((b) => b.id === this.layout.arrivalBody);
    const target = arrival?.pos ?? [0, 0, 0];
    const dir = norm3(sub3(target, s.asterion));
    s.space.pos = add3(s.asterion, scale3(dir, 900));
    lookQuat(this.quat, dir, [0, 1, 0]);
    s.space.speed = 300;
    s.mode = 'space';
    s.docked = undefined;
    s.bodyId = undefined;
    if (!s.known.systems.includes(w.to)) { s.known.systems.push(w.to); s.credits += REWARD.system; }
    this.emit({ type: 'arrive', system: this.system.name });
    this.say('arrive', { system: this.system.name, world: arrival ? this.nameOf(arrival.id, arrival.name) : 'the star' });
  }
}

export const POI_NAMES: Record<Poi['kind'], string> = { beacon: 'Survey beacon', cache: 'Supply cache', probe: 'Crashed probe', shelter: 'Survey shelter', pillar: 'Resonance pillar' };

function poiVerb(k: Poi['kind'], known: boolean): string {
  return { beacon: 'Read the beacon', cache: known ? 'Empty cache' : 'Open the cache', probe: known ? 'Salvaged' : 'Salvage the probe', shelter: 'Rest and refill', pillar: known ? 'Silent' : 'Touch the pillar' }[k];
}

function cap1(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }

/** Set q so that -Z points along fwd and +Y leans toward up. */
export function lookQuat(q: THREE.Quaternion, fwd: readonly number[], up: readonly number[]) {
  const z = new THREE.Vector3(-fwd[0], -fwd[1], -fwd[2]).normalize();
  let x = new THREE.Vector3(up[0], up[1], up[2]).cross(z);
  if (x.lengthSq() < 1e-8) x = new THREE.Vector3(1, 0, 0).cross(z);
  x.normalize();
  const y = new THREE.Vector3().crossVectors(z, x);
  q.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

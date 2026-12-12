/**
 * Free play's frame: mouse and keyboard into the explorer, the explorer
 * forward one step, then whichever scene you are in (a world's surface or
 * the star system around it) through the renderer's post chain, then the
 * HUD. The galaxy map is the renderer's own, centred on where you are.
 */
import * as THREE from 'three';
import type { Renderer } from '../../render/renderer';
import type { UI } from '../../ui/ui';
import { type ExInput, type Explorer, NO_INPUT } from '../sim';
import { ExploreHud, type HudView } from '../hud';
import { ExploreSfx } from '../sfx';
import { GroundView } from './ground';
import { OrbitView } from './orbit';

interface AudioLike { ctx?: AudioContext; volume: number; resume(): void }

export class ExploreView {
  ground: GroundView;
  orbit: OrbitView;
  hud: ExploreHud;
  sfx: ExploreSfx;
  private keys = new Set<string>();
  private mdx = 0;
  private mdy = 0;
  private lmb = false;
  private rmb = false;
  private look = { yaw: 0, pitch: 0 };
  private warpAmt = 0;
  private time = 0;
  private fov = 70;

  constructor(private r: Renderer, public x: Explorer, private ui: UI, private audio: AudioLike) {
    this.ground = new GroundView(r.gfx);
    this.orbit = new OrbitView(r.gfx);
    this.hud = new ExploreHud(ui, x);
    this.sfx = new ExploreSfx(audio);
    this.hud.onCommand = (cmd, arg) => this.command(cmd, arg);
    x.on((e) => {
      this.sfx.event(e);
      if (e.type === 'scan' && e.radius > 0) this.ground.scanPulse(e.radius);
      if (e.type === 'arrive') this.hud.menu = null;
      if (e.type === 'dock') this.release();
    });
    ui.exploring = true;
    ui.escHook = () => this.escape();
    r.mapCenter = () => ({ ly: x.here?.pos ?? x.system.pos, range: x.jumpRange });
    r.mapSelect = (id) => { if (id) { this.hud.mapSel = id; this.selectStar(id); } };
    r.setView('explore');
    this.bind();
  }

  get canvas() { return this.r.canvas; }
  get locked() { return document.pointerLockElement === this.canvas; }
  private get busy(): boolean {
    return this.ui.menuOpen || !!this.ui.open || this.ui.modalShown || !!this.hud.menu || this.x.s.mode === 'docked' || this.r.view === 'map';
  }

  private release() { if (document.pointerLockElement) document.exitPointerLock(); }

  // ---------------------------------------------------------------- input
  private bind() {
    const c = this.canvas;
    c.addEventListener('mousedown', (e) => {
      if (this.r.view !== 'explore' || this.busy) return;
      this.audio.resume();
      if (!this.locked) {
        try { const p = c.requestPointerLock() as unknown as Promise<void> | undefined; p?.catch?.(() => {}); } catch { /* no pointer lock: drag to look */ }
      }
      if (e.button === 0) this.lmb = true;
      if (e.button === 2) this.rmb = true;
    });
    window.addEventListener('mouseup', (e) => { if (e.button === 0) this.lmb = false; if (e.button === 2) this.rmb = false; });
    window.addEventListener('mousemove', (e) => {
      if (this.r.view !== 'explore') return;
      if (this.locked || (e.buttons && e.target === c)) { this.mdx += e.movementX; this.mdy += e.movementY; }
    });
    window.addEventListener('blur', () => { this.keys.clear(); this.lmb = this.rmb = false; });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (this.ui.menuOpen || this.ui.open || this.ui.modalShown) return;
      if (e.code === 'Tab') { e.preventDefault(); if (this.r.view === 'explore') { this.hud.toggleMenu(); if (this.hud.menu) this.release(); } return; }
      if (e.code === 'KeyM' && !e.repeat) { this.toggleMap(); return; }
      if (this.r.view !== 'explore') return;
      const x = this.x;
      if (x.s.mode === 'docked') {
        if (e.code === 'Space' && !e.repeat) { e.preventDefault(); this.command('launch', ''); }
        return;
      }
      if (this.hud.menu) return;
      this.keys.add(e.code);
      if (e.code === 'Space') e.preventDefault();
      if (e.repeat) return;
      if (e.code === 'KeyE') x.interact();
      if (e.code === 'KeyC') x.scan();
      if (e.code === 'KeyR') x.recharge();
      if (e.code === 'Space' && x.s.mode === 'space') x.toggleCruise();
    });
  }

  private input(): ExInput {
    const k = this.keys, x = this.x;
    const sens = 0.0022 * this.r.mouseSens;
    const dx = this.mdx * sens, dy = this.mdy * sens * (this.r.invertY ? -1 : 1);
    this.mdx = 0; this.mdy = 0;
    if (this.busy) return NO_INPUT;
    const has = (...c: string[]) => c.some((q) => k.has(q));
    const ship = x.inShip;
    const left = has('KeyA', 'ArrowLeft'), right = has('KeyD', 'ArrowRight');
    const inp: ExInput = {
      mx: (right ? 1 : 0) - (left ? 1 : 0),
      mz: (has('KeyW', 'ArrowUp') ? 1 : 0) - (has('KeyS', 'ArrowDown') ? 1 : 0),
      run: has('ShiftLeft', 'ShiftRight'),
      boost: has('ShiftLeft', 'ShiftRight'),
      jump: has('Space'),
      up: has('Space') && x.s.mode === 'surface',
      down: has('KeyQ', 'ControlLeft', 'ControlRight'),
      primary: this.lmb,
      secondary: this.rmb,
      dx, dy,
      rollL: ship && left,
      rollR: ship && right,
    };
    // Landed in the Wren: the mouse swings the camera around it instead.
    if (x.s.mode === 'surface' && !x.s.onFoot && x.s.ship.landed) {
      this.look.yaw -= dx;
      this.look.pitch = Math.max(-0.6, Math.min(0.9, this.look.pitch + dy));
      inp.dx = 0; inp.dy = 0;
    } else { this.look.yaw *= 0.9; this.look.pitch *= 0.9; }
    return inp;
  }

  // ---------------------------------------------------------------- commands
  private command(cmd: string, arg: string) {
    const x = this.x;
    switch (cmd) {
      case 'launch': x.undock(); this.hud.menu = null; break;
      case 'map': this.toggleMap(); break;
      case 'menu': this.hud.toggleMenu(); if (this.hud.menu) this.release(); break;
      case 'pause': this.ui.act('menu', ''); break;
      case 'jump': {
        const r = x.jump(arg);
        if (!r.ok) this.hud.notice(r.reason ?? 'Cannot jump', 'warn');
        else { if (x.s.mode === 'docked') { x.s.mode = 'space'; x.s.docked = undefined; } this.hud.menu = null; this.r.setView('explore'); }
        break;
      }
    }
  }

  private selectStar(id: string) {
    const s = this.x.game.galaxy.summaryById(id);
    if (s) this.r.map.selected = s;
  }

  toggleMap() {
    if (this.r.view === 'map') { this.r.setView('explore'); return; }
    if (this.hud.menu && this.x.s.mode !== 'docked') this.hud.menu = null;
    const ly = this.x.here?.pos ?? this.x.system.pos;
    this.r.map.target.set(ly[0], ly[1], ly[2]);
    this.r.map.distance = Math.max(30, this.x.jumpRange * 3.2);
    this.release();
    this.r.setView('map');
  }

  /** Esc: close what is open, if anything. */
  private escape(): boolean {
    if (this.r.view === 'map') { this.r.setView('explore'); return true; }
    if (this.hud.menu && this.x.s.mode !== 'docked') { this.hud.menu = null; return true; }
    return false;
  }

  // ---------------------------------------------------------------- frame
  frame(dt: number) {
    const x = this.x, r = this.r, s = x.s;
    this.time += dt;
    r.time += dt;
    r.fps = r.fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
    r.labels = [];
    r.hover = null;
    x.paused = this.busy && !x.warp;
    const inp = this.input();
    x.update(dt, inp);
    const size = r.size;
    const hv: HudView = {
      scene: r.view === 'map' ? 'map' : s.mode === 'surface' ? 'ground' : 'space',
      locked: this.locked,
      size,
      project: (p) => (s.mode === 'surface' ? this.ground.project(p, size) : this.orbit.project(p, size)),
      bearing: () => {
        const d = new THREE.Vector3(0, 0, -1).applyQuaternion(this.ground.camera.quaternion);
        return Math.atan2(d.x, -d.z);
      },
    };
    if (r.view === 'map') {
      r.frame();
    } else {
      const aspect = size.x / Math.max(1, size.y);
      let scene: THREE.Scene, cam: THREE.PerspectiveCamera;
      if (s.mode === 'surface' && x.field) {
        const flying = !s.onFoot && !s.ship.landed;
        this.fov += ((flying ? 72 + Math.min(12, s.ship.speed / 40) : 72) - this.fov) * Math.min(1, dt * 3);
        this.ground.setFov(this.fov);
        this.ground.update(x, dt, this.time, this.look, !s.onFoot);
        scene = this.ground.scene; cam = this.ground.camera;
      } else {
        const want = s.mode === 'space' ? 66 + (x.cruise ? 14 * x.cruiseSpool : Math.min(8, s.space.speed / 400)) : 60;
        this.fov += (want - this.fov) * Math.min(1, dt * 2.5);
        this.orbit.setFov(this.fov);
        this.orbit.update(x, dt, this.time, new THREE.Vector2(size.x, size.y), r.gl.getPixelRatio());
        scene = this.orbit.scene; cam = this.orbit.camera;
      }
      if (cam.aspect !== aspect) { cam.aspect = aspect; cam.updateProjectionMatrix(); }
      this.warpAmt = x.warp ? Math.min(1, this.warpAmt + dt * 0.6) : Math.max(0, this.warpAmt - dt * 1.2);
      r.renderExternal(scene, cam, this.warpAmt);
    }
    this.hud.update(hv, dt);
    this.sfx.update(x, !this.ui.menuOpen);
  }
}

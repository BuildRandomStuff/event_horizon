/**
 * The renderer: one WebGL2 context (WebXR-capable) and four views:
 *   exterior — orbit camera around the ship or any body, from 20 m to whole-system scale
 *   interior — first-person walk through the generated ship interior
 *   surface  — first-person EVA at the landing site, in the body's gravity
 *   map      — the galaxy map
 * Post-processing (desktop): gravitational lensing, drive-transit warp,
 * bloom and ACES tone mapping.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import type { Game } from '../game/game';
import { V3, add, len, sub } from '../core/vec';
import { bodyPosition, effectiveRange, findBody, starPosition } from '../game/travel';
import { temperature } from '../ship/sim';
import { def } from '../ship/components';
import { Gfx, TIERS, Tier } from './gfx';
import { SpaceView, Label } from './space';
import { ShipModel, cellZ } from './shipModel';
import { Interior, Interactable, FLOOR_Y, EYE } from './interior';
import { Surface } from './surface';
import { GalaxyMap } from './map';
import { LENS, WARP } from './shaders';
import { makePainter } from './screens';

export type View = 'exterior' | 'interior' | 'surface' | 'map' | 'explore';

export interface Hover { label: string; panel: string; id: string }

export class Renderer {
  gl: THREE.WebGLRenderer;
  camera = new THREE.PerspectiveCamera(62, 1, 0.05, 1e21);
  rig = new THREE.Group();
  view: View = 'exterior';
  gfx: Gfx;
  space: SpaceView;
  ship = new ShipModel();
  interior: Interior;
  surface: Surface;
  map = new GalaxyMap();
  private composer: EffectComposer;
  private renderPass: RenderPass;
  private lensPass: ShaderPass;
  private warpPass: ShaderPass;
  private bloom: UnrealBloomPass;
  private viewport = new THREE.Vector2(1, 1);
  private painter: ReturnType<typeof makePainter>;
  private clock = new THREE.Clock();
  time = 0;
  // exterior camera
  focus = 'ship';
  yaw = 2.4;
  pitch = 0.25;
  dist = 140;
  // first-person
  player = new THREE.Vector3();
  look = { yaw: 0, pitch: 0 };
  private vy = 0;
  private onGround = true;
  keys = new Set<string>();
  pointerLocked = false;
  hover: Hover | null = null;
  labels: Label[] = [];
  showOrbits = true;
  mouseSens = 1;
  /** Other players in this system, set by the network client. Positions are in system coordinates (m). */
  peers: { id: string; name: string; ship?: string; pos?: V3 }[] = [];
  private peerGroup = new THREE.Group();
  invertY = false;
  showLabels = true;
  onInteract: (h: Hover) => void = () => {};
  onViewChange: (v: View) => void = () => {};
  shipQuat = new THREE.Quaternion();
  camWorld: V3 = [0, 0, 0];
  private lastSystem = '';
  private eliasWander = 0;
  private wanderIdx = 0;
  fps = 60;
  private xrHandlers: ((dt: number) => void)[] = [];
  private placed = false;

  constructor(private container: HTMLElement, private game: Game, tier: Tier) {
    this.gfx = TIERS[tier];
    this.gl = new THREE.WebGLRenderer({ antialias: this.gfx.antialias, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
    this.gl.setPixelRatio(Math.min(window.devicePixelRatio, 2) * this.gfx.pixelRatio);
    this.gl.toneMapping = THREE.ACESFilmicToneMapping;
    this.gl.toneMappingExposure = 0.9;
    this.gl.outputColorSpace = THREE.SRGBColorSpace;
    this.gl.xr.enabled = true;
    this.gl.xr.setReferenceSpaceType('local-floor');
    container.appendChild(this.gl.domElement);
    this.gl.domElement.tabIndex = 0;
    this.space = new SpaceView(this.gfx);
    this.interior = new Interior(this.gfx.interiorLights);
    this.surface = new Surface(this.gfx);
    this.space.scene.add(this.ship.root, this.interior.root, this.rig);
    this.rig.add(this.camera);
    this.painter = makePainter(game);
    this.composer = new EffectComposer(this.gl);
    this.renderPass = new RenderPass(this.space.scene, this.camera);
    this.lensPass = new ShaderPass({ uniforms: THREE.UniformsUtils.clone(LENS.uniforms), vertexShader: LENS.vertexShader, fragmentShader: LENS.fragmentShader });
    this.lensPass.uniforms.lensPos.value = [new THREE.Vector2(), new THREE.Vector2()];
    this.warpPass = new ShaderPass({ uniforms: THREE.UniformsUtils.clone(WARP.uniforms), vertexShader: WARP.vertexShader, fragmentShader: WARP.fragmentShader });
    this.warpPass.uniforms.center.value = new THREE.Vector2(0.5, 0.5);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.5, 0.92);
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.lensPass);
    this.composer.addPass(this.warpPass);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.bindInput();
  }

  setTier(t: Tier) {
    this.gfx = TIERS[t];
    this.gl.setPixelRatio(Math.min(window.devicePixelRatio, 2) * this.gfx.pixelRatio);
    this.space.setGfx(this.gfx);
    this.surface.setGfx(this.gfx);
    this.interior.setLights(this.gfx.interiorLights);
    this.resize();
  }

  resize() {
    const w = this.container.clientWidth || window.innerWidth, h = this.container.clientHeight || window.innerHeight;
    this.gl.setSize(w, h);
    this.composer.setSize(w, h);
    this.composer.setPixelRatio(this.gl.getPixelRatio());
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.viewport.set(w, h);
  }

  get canvas() { return this.gl.domElement; }

  setView(v: View) {
    if (v === this.view) return;
    const g = this.game;
    if (v === 'surface' && g.s.loc.mode !== 'landed') return;
    if (v === 'interior') {
      this.interior.sync(g.stats);
      if (!this.placed || !this.interior.roomAt(this.player.x, this.player.z, 0.1)) { this.player.copy(this.interior.spawnPoint()); this.look.yaw = 0; this.placed = true; }
    }
    if (v === 'surface') { this.player.set(7, 0, 9); this.look.yaw = 0.35; this.look.pitch = -0.08; }
    if (v !== 'interior' && v !== 'surface' && document.pointerLockElement) document.exitPointerLock();
    this.view = v;
    this.onViewChange(v);
  }

  // ---------------------------------------------------------------- input
  private bindInput() {
    const el = this.gl.domElement;
    let dragging = false, lx = 0, ly = 0, moved = 0;
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    // Every view uses the same mouse: drag to look, scroll to zoom, click to use. No pointer lock to get stuck in.
    el.addEventListener('pointerdown', (e) => {
      el.focus();
      dragging = true; moved = 0; lx = e.clientX; ly = e.clientY;
    });
    window.addEventListener('pointerup', (e) => {
      if (dragging && moved < 6 && e.button === 0) {
        if (this.view === 'map') {
          const r = el.getBoundingClientRect();
          const s = this.map.pick(e.clientX - r.left, e.clientY - r.top, this.viewport);
          this.map.selected = s;
          this.mapSelect(s?.id ?? null);
        } else if ((this.view === 'interior' || this.view === 'surface') && this.hover) this.onInteract(this.hover);
      }
      dragging = false;
    });
    window.addEventListener('pointermove', (e) => {
      if (this.pointerLocked) {
        this.look.yaw -= e.movementX * 0.0022 * this.mouseSens;
        this.look.pitch = Math.max(-1.45, Math.min(1.45, this.look.pitch - e.movementY * 0.0022 * this.mouseSens * (this.invertY ? -1 : 1)));
        return;
      }
      if (this.view === 'map' && !dragging) {
        const r = el.getBoundingClientRect();
        this.map.hovered = this.map.pick(e.clientX - r.left, e.clientY - r.top, this.viewport);
      }
      if (!dragging) return;
      const dx = e.clientX - lx, dy = e.clientY - ly;
      moved += Math.abs(dx) + Math.abs(dy);
      lx = e.clientX; ly = e.clientY;
      if (this.view === 'map') {
        if (e.buttons & 2) this.panMap(dx, dy);
        else this.map.orbit(dx, dy);
      } else if (this.view === 'exterior') {
        this.yaw -= dx * 0.005 * this.mouseSens;
        this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch + dy * 0.005 * this.mouseSens));
      } else {
        this.look.yaw += dx * 0.004 * this.mouseSens;
        this.look.pitch = Math.max(-1.45, Math.min(1.45, this.look.pitch + dy * 0.004 * this.mouseSens * (this.invertY ? -1 : 1)));
      }
    });
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const f = Math.pow(1.0015, e.deltaY);
      if (this.view === 'map') this.map.zoom(f);
      else if (this.view === 'exterior') this.dist = Math.max(this.minDist(), Math.min(5e13, this.dist * f));
    }, { passive: false });
    document.addEventListener('pointerlockchange', () => { this.pointerLocked = document.pointerLockElement === el; });
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      this.keys.add(e.code);
      if (e.code === 'KeyE' && this.hover) { this.onInteract(this.hover); if (document.pointerLockElement) document.exitPointerLock(); }
      if (e.code === 'Space' && this.view === 'surface' && this.onGround && !this.game.campaign) {
        this.vy = Math.sqrt(2 * Math.max(this.surface.gravity, 0.05) * 0.45) * (this.surface.gravity < 3 ? 1.6 : 1);
        this.onGround = false;
      }
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  mapSelect: (id: string | null) => void = () => {};

  private panMap(dx: number, dy: number) {
    const k = this.map.distance * 0.0015;
    const right = new THREE.Vector3().setFromMatrixColumn(this.map.camera.matrixWorld, 0);
    const fwd = new THREE.Vector3(-Math.sin(this.map.yaw), 0, -Math.cos(this.map.yaw));
    this.map.target.addScaledVector(right, -dx * k).addScaledVector(fwd, dy * k);
  }

  private minDist(): number {
    if (this.focus === 'ship') return 12;
    const b = findBody(this.game.system, this.focus);
    if (b) return b.radius * 1.05;
    const i = this.game.system.stars.findIndex((s) => s.id === this.focus);
    if (i >= 0) { const s = this.game.system.stars[i]; return s.blackHole ? s.blackHole.rs * 3 : s.radius * 6.957e8 * 1.1; }
    return 200;
  }

  /** Point the exterior camera at an object (ship, body id, star id, 'station'). */
  setFocus(id: string) {
    this.focus = id;
    const md = this.minDist();
    if (id === 'ship') this.dist = 140;
    else this.dist = Math.max(md * 3.5, this.dist < md * 2 ? md * 3.5 : Math.min(this.dist, md * 8));
    if (this.view !== 'exterior') this.setView('exterior');
  }

  private focusPos(t: number): V3 {
    const g = this.game, sys = g.system;
    if (this.focus === 'ship') return g.shipPos(t);
    if (this.focus === 'station') return this.space.stationPos(t) ?? g.shipPos(t);
    if (this.focus.startsWith('peer:')) { const p = this.peers.find((x) => 'peer:' + x.id === this.focus); if (p?.pos) return p.pos; }
    if (findBody(sys, this.focus)) return bodyPosition(sys, this.focus, t);
    const i = sys.stars.findIndex((s) => s.id === this.focus);
    if (i >= 0) return starPosition(sys, i, t);
    this.focus = 'ship';
    return g.shipPos(t);
  }

  /** Ship attitude: bow along the velocity, starboard perpendicular to the star (radiators edge-on). */
  private attitude(t: number): THREE.Quaternion {
    const g = this.game;
    const p = g.shipPos(t);
    let v = sub(g.shipPos(t + 600), g.shipPos(t - 600));
    if (len(v) < 1e-3) v = [-p[2], 0, p[0]];
    if (len(v) < 1e-3) v = [0, 0, -1];
    const s = new THREE.Vector3(-p[0], -p[1], -p[2]).normalize();
    const vv = new THREE.Vector3(...v).normalize();
    let X = new THREE.Vector3().crossVectors(s, vv);
    if (X.lengthSq() < 1e-8) X = new THREE.Vector3(1, 0, 0);
    X.normalize();
    const Z = vv.clone().negate();
    Z.sub(X.clone().multiplyScalar(Z.dot(X))).normalize();
    const Y = new THREE.Vector3().crossVectors(Z, X).normalize();
    const m = new THREE.Matrix4().makeBasis(X, Y, Z);
    return new THREE.Quaternion().setFromRotationMatrix(m);
  }

  // ---------------------------------------------------------------- frame
  frame() {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    this.time += dt;
    this.fps = this.fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
    const g = this.game;
    const t = g.s.t;
    const xr = this.gl.xr.isPresenting;
    if (xr && (this.view === 'exterior' || this.view === 'map')) this.setView(g.s.loc.mode === 'landed' ? 'surface' : 'interior');
    if (this.view === 'surface' && g.s.loc.mode !== 'landed') this.setView('interior');
    for (const h of this.xrHandlers) h(dt);
    if (this.view === 'map') return this.frameMap();
    if (this.view === 'surface') return this.frameSurface(dt, t, xr);
    this.frameSpace(dt, t, xr);
  }

  addXRHandler(fn: (dt: number) => void) { this.xrHandlers.push(fn); }

  private frameSpace(dt: number, t: number, xr: boolean) {
    const g = this.game;
    this.restoreRig();
    const sys = g.system;
    const jumping = g.s.loc.mode === 'jump';
    if (sys.id !== this.lastSystem) { this.lastSystem = sys.id; if (this.focus !== 'ship') this.focus = 'ship'; }
    this.space.build(jumping ? null : sys);
    this.space.updateSky(g.galaxy, g.shipLy(), jumping ? null : sys.id);
    const stats = g.stats;
    this.ship.sync(g.s.ship.design);
    this.interior.sync(stats);
    this.shipQuat.copy(this.attitude(t));
    const shipP = g.shipPos(t);
    const inside = this.view === 'interior';
    this.ship.setInterior(inside);
    this.interior.root.visible = inside;
    let camWorld: V3;
    if (inside) {
      this.moveFirstPerson(dt, false);
      const eye = new THREE.Vector3(this.player.x, xr ? FLOOR_Y : FLOOR_Y + EYE, this.player.z);
      const off = eye.clone().applyQuaternion(this.shipQuat);
      camWorld = add(shipP, [off.x, off.y, off.z]);
      this.ship.root.quaternion.copy(this.shipQuat);
      this.ship.root.position.copy(off).negate();
      this.interior.root.quaternion.copy(this.shipQuat);
      this.interior.root.position.copy(off).negate();
      this.rig.position.set(0, 0, 0);
      const yawQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.look.yaw);
      this.rig.quaternion.copy(this.shipQuat).multiply(yawQ);
      this.camera.position.set(0, 0, 0);
      if (!xr) this.camera.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), this.look.pitch);
      this.updateElias(dt);
      this.interior.update(this.time, this.painter, new THREE.Vector3());
      this.updateHoverInterior(xr);
    } else {
      const fp = this.focusPos(t);
      const cp = Math.cos(this.pitch);
      const dir = new THREE.Vector3(cp * Math.sin(this.yaw), Math.sin(this.pitch), cp * Math.cos(this.yaw));
      // Exterior camera rides in the ship's frame when focused on the ship (so it doesn't swing with the attitude).
      if (this.focus === 'ship') dir.applyQuaternion(this.shipQuat);
      this.dist = Math.max(this.dist, this.minDist());
      camWorld = add(fp, [dir.x * this.dist, dir.y * this.dist, dir.z * this.dist]);
      const rel = sub(shipP, camWorld);
      this.ship.root.position.set(rel[0], rel[1], rel[2]);
      this.ship.root.quaternion.copy(this.shipQuat);
      this.rig.position.set(0, 0, 0);
      this.rig.quaternion.identity();
      this.camera.position.set(0, 0, 0);
      const target = new THREE.Vector3(...sub(fp, camWorld));
      const up = new THREE.Vector3(0, 1, 0);
      if (this.focus === 'ship') up.applyQuaternion(this.shipQuat);
      this.camera.up.copy(up);
      this.camera.lookAt(target);
      this.hover = null;
    }
    this.camWorld = camWorld;
    this.space.update(camWorld, t, this.time, this.camera, this.viewport.clone().multiplyScalar(1), { showOrbits: this.showOrbits && !inside, showLabels: this.showLabels });
    this.space.setSkyDim(0, Math.max(1, this.gl.getPixelRatio()), this.time);
    // Labels for the HUD
    this.labels = this.showLabels && !inside ? this.space.labels : [];
    if (!inside && this.focus !== 'ship') this.labels = [...this.labels, { id: 'ship', name: g.s.ship.design.name, kind: 'ship', pos: this.ship.root.position.clone(), dist: this.ship.root.position.length(), radius: 40 }];
    this.updatePeers(camWorld, inside);
    // Ship animation
    const sunLocal = this.space.sunDir.clone().applyQuaternion(this.shipQuat.clone().invert());
    const need = stats.drive?.chargeEnergy ?? 1;
    const burn = g.s.ship.burn && g.s.ship.burn.until > t ? g.s.ship.burn.prop : g.s.loc.mode === 'transit' ? this.transitBurn() : undefined;
    this.ship.update({ sunLocal, ship: g.s.ship, coolantT: temperature(g.s.ship, stats), chargeFrac: g.s.ship.driveCharge / need, burning: burn, time: this.time, jumping });
    // Interior lighting: starlight through the windows only.
    this.space.sunLight.intensity *= inside ? 0.25 : 1;
    this.render(xr, this.space.scene, jumping);
  }

  /** Other players' ships in this system (multiplayer), as small hulls with labels. */
  private updatePeers(camWorld: V3, inside: boolean) {
    const want = this.peers.filter((p) => p.pos);
    while (this.peerGroup.children.length < want.length) {
      const m = new THREE.Mesh(new THREE.CapsuleGeometry(3, 40, 4, 12).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xb8c2cc, metalness: 0.6, roughness: 0.4, emissive: 0x16324a }));
      this.peerGroup.add(m);
    }
    if (this.peerGroup.parent !== this.space.scene) this.space.scene.add(this.peerGroup);
    this.peerGroup.children.forEach((m, i) => {
      const p = want[i];
      m.visible = !!p;
      if (!p) return;
      const rel = sub(p.pos!, camWorld);
      m.position.set(rel[0], rel[1], rel[2]);
      if (this.showLabels && !inside) this.labels.push({ id: 'peer:' + p.id, name: `${p.name}${p.ship ? ' · ' + p.ship : ''}`, kind: 'ship', pos: m.position.clone(), dist: m.position.length(), radius: 40 });
    });
  }

  private transitBurn(): string | undefined {
    const tr = this.game.s.loc.transfer;
    if (!tr) return undefined;
    const f = (this.game.s.t - tr.depart) / Math.max(tr.arrive - tr.depart, 1);
    if (tr.kind === 'brachistochrone') return f < 0.12 || f > 0.88 ? 'fusion' : undefined;
    if (tr.kind === 'hohmann') return f < 0.03 || f > 0.97 ? 'methalox' : undefined;
    return undefined;
  }

  /** Render a scene the renderer does not own (free play) through the same bloom, warp and tone mapping. */
  renderExternal(scene: THREE.Scene, camera: THREE.Camera, warp: number) {
    this.renderPass.scene = scene;
    this.renderPass.camera = camera;
    this.lensPass.enabled = false;
    const wu = this.warpPass.uniforms;
    wu.amount.value = warp;
    wu.time.value = this.time;
    this.warpPass.enabled = warp > 0.001;
    this.bloom.enabled = this.gfx.bloom;
    if (this.gfx.tier === 'low' && warp <= 0.001) { this.gl.setRenderTarget(null); this.gl.render(scene, camera); }
    else this.composer.render();
    this.renderPass.camera = this.camera;
  }

  private render(xr: boolean, scene: THREE.Scene, jumping: boolean) {
    if (xr || this.gfx.tier === 'low' && !this.space.lenses.length && !jumping) {
      this.gl.setRenderTarget(null);
      this.gl.render(scene, this.camera);
      return;
    }
    this.renderPass.scene = scene;
    this.renderPass.camera = this.camera;
    this.camera.updateMatrixWorld();
    // Lensing
    const lp = this.lensPass.uniforms;
    let n = 0;
    if (scene === this.space.scene && this.gfx.lensing) {
      const tanHalf = Math.tan((this.camera.fov * Math.PI) / 360);
      for (const l of this.space.lenses) {
        if (n >= 2) break;
        const p = l.pos.clone();
        const D = p.length();
        if (D < l.rs * 1.5) continue;
        const ndc = p.clone().project(this.camera);
        if (ndc.z > 1 || Math.abs(ndc.x) > 3 || Math.abs(ndc.y) > 3) continue;
        const camDir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.getWorldQuaternion(new THREE.Quaternion()));
        if (camDir.dot(p) <= 0) continue;
        const thetaE = Math.sqrt((2 * l.rs) / D);
        const shadow = Math.asin(Math.min(1, (2.6 * l.rs) / D));
        lp.lensPos.value[n].set(ndc.x * 0.5 + 0.5, ndc.y * 0.5 + 0.5);
        lp.lensE.value[n] = Math.min(0.6, Math.tan(Math.min(thetaE, 1.2)) / (2 * tanHalf));
        lp.lensShadow.value[n] = Math.min(0.5, Math.tan(Math.min(shadow, 1.2)) / (2 * tanHalf));
        n++;
      }
    }
    lp.count.value = n;
    lp.aspect.value = this.viewport.x / this.viewport.y;
    this.lensPass.enabled = n > 0;
    const wu = this.warpPass.uniforms;
    wu.amount.value = jumping ? Math.min(1, (wu.amount.value as number) + 0.02) : Math.max(0, (wu.amount.value as number) - 0.05);
    wu.time.value = this.time;
    this.warpPass.enabled = wu.amount.value > 0.001;
    this.bloom.enabled = this.gfx.bloom;
    this.composer.render();
  }

  // ---------------------------------------------------------------- first person
  private moveFirstPerson(dt: number, surface: boolean) {
    const k = this.keys;
    const run = k.has('ShiftLeft') || k.has('ShiftRight');
    const speed = surface ? (run ? 6 : 2.6) * Math.min(1.5, Math.sqrt(Math.max(this.surface.gravity, 0.6) / 9.8) * 1.3) : run ? 3.6 : 1.8;
    let fx = 0, fz = 0;
    if (k.has('KeyW') || k.has('ArrowUp')) fz -= 1;
    if (k.has('KeyS') || k.has('ArrowDown')) fz += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) fx -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) fx += 1;
    if (!fx && !fz) return;
    const l = Math.hypot(fx, fz);
    const c = Math.cos(this.look.yaw), s = Math.sin(this.look.yaw);
    const dx = ((fx * c + fz * s) / l) * speed * dt;
    const dz = ((-fx * s + fz * c) / l) * speed * dt;
    const to = this.player.clone().add(new THREE.Vector3(dx, 0, dz));
    if (surface) this.player.copy(to.clamp(new THREE.Vector3(-1100, -1e5, -1100), new THREE.Vector3(1100, 1e5, 1100)));
    else this.player.copy(this.interior.move(this.player, to));
  }

  /** Move the player in XR (thumbstick or teleport) in ship/surface coordinates. */
  xrMove(dx: number, dz: number) {
    const to = this.player.clone().add(new THREE.Vector3(dx, 0, dz));
    if (this.view === 'interior') this.player.copy(this.interior.move(this.player, to));
    else this.player.copy(to);
  }
  xrTeleport(p: THREE.Vector3) {
    if (this.view === 'interior') { if (this.interior.roomAt(p.x, p.z, 0.2)) this.player.set(p.x, this.player.y, p.z); }
    else this.player.set(p.x, this.player.y, p.z);
  }
  xrTurn(a: number) { this.look.yaw += a; }

  private updateHoverInterior(xr: boolean) {
    if (xr) return; // XR uses controller rays
    const fwd = new THREE.Vector3(-Math.sin(this.look.yaw) * Math.cos(this.look.pitch), Math.sin(this.look.pitch), -Math.cos(this.look.yaw) * Math.cos(this.look.pitch));
    const eye = new THREE.Vector3(this.player.x, FLOOR_Y + EYE, this.player.z);
    let best: Hover | null = null, bd = 0.94;
    const consider = (pos: THREE.Vector3, h: Hover, range = 2.4) => {
      const d = pos.clone().sub(eye);
      const L = d.length();
      if (L > range) return;
      const c = d.normalize().dot(fwd);
      if (c > bd) { bd = c; best = h; }
    };
    for (const it of this.interior.interactables) consider(it.pos, { label: it.label, panel: it.panel, id: it.id });
    const e = this.interior.elias;
    consider(e.pos.clone().setY(FLOOR_Y + 1.6), { label: this.game.s.elias.alive ? 'Talk to ELIAS' : 'ELIAS', panel: 'elias', id: 'elias' }, 3);
    this.hover = best;
  }

  /** Interactables in ship-frame coordinates (used by XR ray picking). */
  interactablesNow(): (Interactable & { hover: Hover })[] {
    const list = (this.view === 'surface' ? this.surface.interactables : this.interior.interactables).map((it) => ({ ...it, hover: { label: it.label, panel: it.panel, id: it.id } }));
    if (this.view === 'interior') {
      const e = this.interior.elias;
      list.push({ id: 'elias', panel: 'elias', label: 'ELIAS', object: e.root, pos: e.pos.clone().setY(FLOOR_Y + 1.5), roomUid: '', hover: { label: 'Talk to ELIAS', panel: 'elias', id: 'elias' } });
    }
    return list;
  }

  /** ELIAS walks to wherever his current task is (or follows the player). */
  private updateElias(dt: number) {
    const g = this.game;
    const e = g.s.elias;
    const m = this.interior.elias;
    const task = e.task;
    if (!e.alive) {
      if (!m.dead) {
        const core = this.interior.rooms.find((r) => r.room === 'core');
        if (core) m.target.set(core.half - 0.9, FLOOR_Y, (core.z0 + core.z1) / 2);
      }
    } else if (e.follow || task?.kind === 'follow') {
      const back = new THREE.Vector3(Math.sin(this.look.yaw), 0, Math.cos(this.look.yaw)).multiplyScalar(1.4);
      const want = this.player.clone().add(back);
      const r = this.interior.roomAt(want.x, want.z, 0.3) ? want : this.player.clone();
      if (m.target.distanceTo(r) > 0.8) m.target.copy(r);
      m.facing = this.look.yaw;
    } else if (task && task.kind !== 'idle') {
      let roomUid: string | undefined;
      if (task.kind === 'repair' && task.target) {
        const part = g.s.ship.design.parts.find((p) => p.uid === task.target);
        if (part) {
          const z = cellZ(part.x + def(part.defId).w / 2);
          const room = this.interior.rooms.find((r) => z >= r.z0 && z <= r.z1) ?? [...this.interior.rooms].sort((a, b) => Math.abs((a.z0 + a.z1) / 2 - z) - Math.abs((b.z0 + b.z1) / 2 - z))[0];
          roomUid = room?.uid;
        }
      }
      const st = this.interior.stationFor(task.kind, roomUid);
      m.target.copy(st.p);
      m.facing = st.facing;
    } else {
      // Idle: drift between the core, the observatory and the lab.
      this.eliasWander -= dt;
      if (this.eliasWander <= 0) {
        this.eliasWander = 25 + Math.random() * 30;
        const order = ['core', 'observatory', 'lab', 'core', 'bridge'];
        this.wanderIdx = (this.wanderIdx + 1) % order.length;
        const st = this.interior.stationFor(order[this.wanderIdx] === 'core' ? 'idle' : order[this.wanderIdx] === 'lab' ? 'analyze' : 'console');
        if (order[this.wanderIdx] === 'observatory') {
          const ob = this.interior.rooms.find((r) => r.room === 'observatory');
          if (ob) { st.p.set(-0.8, FLOOR_Y, (ob.z0 + ob.z1) / 2); st.facing = Math.PI / 2; }
        }
        m.target.copy(st.p);
        m.facing = st.facing;
      }
    }
    m.update(dt, { mood: e.mood, glitch: e.glitch, working: !!task && task.kind !== 'idle' && task.kind !== 'follow', time: this.time, alive: e.alive, floorY: FLOOR_Y });
  }

  // ---------------------------------------------------------------- surface
  private frameSurface(dt: number, t: number, xr: boolean) {
    const g = this.game;
    const body = g.currentBody();
    if (!body) return this.setView('interior');
    const sys = g.system;
    const site = g.s.loc.site ?? [0, 0];
    const here = g.s.installations.filter((i) => i.bodyId === body.id && i.systemId === sys.id && i.site);
    const star = sys.stars.find((s) => s.kind !== 'blackHole');
    this.surface.build(body, site, star, here, t);
    const starDist = Math.max(len(bodyPosition(sys, body.id, t)), 1e9);
    this.surface.update(t, star, this.time, site, starDist);
    this.moveFirstPerson(dt, true);
    // Gravity and ground contact
    const ground = this.surface.height(this.player.x, this.player.z);
    if (!this.onGround) {
      this.vy -= this.surface.gravity * dt;
      this.player.y += this.vy * dt;
      if (this.player.y <= ground) { this.player.y = ground; this.vy = 0; this.onGround = true; }
    } else this.player.y = ground;
    const eyeY = this.player.y + (xr ? 0 : 1.7);
    this.rig.position.set(this.player.x, xr ? this.player.y : eyeY, this.player.z);
    this.rig.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.look.yaw);
    this.camera.position.set(0, 0, 0);
    if (!xr) this.camera.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), this.look.pitch);
    if (this.rig.parent !== this.surface.scene) this.surface.scene.add(this.rig);
    this.surface.follow(this.rig.position);
    // Hover
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.getWorldQuaternion(new THREE.Quaternion()));
    const eye = this.rig.position.clone();
    this.surface.setLamp(this.camera.getWorldPosition(new THREE.Vector3()), fwd);
    let best: Hover | null = null, bd = 0.95;
    for (const it of this.surface.interactables) {
      const d = it.pos.clone().sub(eye);
      if (d.length() > 4.5) continue;
      const c = d.normalize().dot(fwd);
      if (c > bd) { bd = c; best = { label: it.label, panel: it.panel, id: it.id }; }
    }
    this.hover = best;
    this.labels = [];
    this.renderSurface(xr);
  }

  private renderSurface(xr: boolean) {
    this.renderPass.scene = this.surface.scene;
    if (xr || this.gfx.tier === 'low') { this.gl.render(this.surface.scene, this.camera); return; }
    this.lensPass.enabled = false;
    this.warpPass.enabled = false;
    this.bloom.enabled = this.gfx.bloom;
    this.composer.render();
    // The rig returns to the space scene when we leave.
  }

  /** Free play centres the map on its own position and range. */
  mapCenter?: () => { ly: V3; range: number };

  private frameMap() {
    const g = this.game;
    const over = this.mapCenter?.();
    const ly = over?.ly ?? g.shipLy();
    this.map.build(g.galaxy, ly);
    const range = over?.range ?? this.jumpRange();
    this.map.update(ly, range, this.viewport);
    this.labels = [];
    this.hover = null;
    this.renderPass.scene = this.map.scene;
    this.renderPass.camera = this.map.camera;
    this.lensPass.enabled = false;
    this.warpPass.enabled = false;
    this.bloom.enabled = this.gfx.bloom;
    if (this.gfx.tier === 'low') this.gl.render(this.map.scene, this.map.camera);
    else this.composer.render();
    this.renderPass.camera = this.camera;
  }

  jumpRange(): number { return effectiveRange(this.game.s.ship, this.game.stats); }

  /** Return the rig to the space scene (after leaving the surface). */
  restoreRig() { if (this.rig.parent !== this.space.scene) this.space.scene.add(this.rig); }

  /** Project a camera-relative point to CSS pixels (null if behind). */
  project(p: THREE.Vector3, cam: THREE.Camera = this.camera): { x: number; y: number } | null {
    const v = p.clone().project(cam);
    if (v.z > 1 || v.z < -1) return null;
    return { x: (v.x * 0.5 + 0.5) * this.viewport.x, y: (-v.y * 0.5 + 0.5) * this.viewport.y };
  }

  get size() { return this.viewport; }
}

/**
 * The space view of the current star system at true scale. The camera sits
 * at the origin and the universe is placed around it each frame from float64
 * positions (floating origin), with a logarithmic depth buffer. Stars,
 * planets, moons, rings, belts, black holes with accretion disks, pulsar
 * beams and the station are built from the simulation's StarSystem.
 */
import * as THREE from 'three';
import { AU, R_SUN } from '../core/units';
import { V3, sub, len, norm } from '../core/vec';
import { hash, RNG } from '../core/rng';
import type { Galaxy, StarSystem } from '../astro/galaxy';
import type { Body } from '../astro/planets';
import type { Star } from '../astro/stellar';
import { orbitPath } from '../astro/orbits';
import { bodyPosition, starPosition } from '../game/travel';
import { NEBULAE } from '../astro/anchors';
import { ATMOSPHERE, DISK, GLOW, PLANET, RINGS, SKY, SKY_STARS, STAR, BEAM } from './shaders';
import type { Gfx } from './gfx';

export const GALACTIC_CENTER: V3 = [0.62, 0, -0.78];

export interface Label {
  id: string;
  name: string;
  kind: 'star' | 'planet' | 'moon' | 'station' | 'ship' | 'belt' | 'point' | 'hole' | 'install';
  pos: THREE.Vector3; // camera-relative
  dist: number; // m
  radius: number;
  info?: string;
}

export interface LensInfo { pos: THREE.Vector3; rs: number }

interface StarView { star: Star; index: number; group: THREE.Group; mesh: THREE.Mesh; glow: THREE.Mesh; beams?: THREE.Group; disk?: THREE.Mesh; hole: boolean; R: number }
interface BodyView { body: Body; parent?: Body; mesh: THREE.Mesh; atmo?: THREE.Mesh; rings?: THREE.Mesh; orbit: THREE.Line; belt?: THREE.Points; tilt: THREE.Group }

function v3(a: V3): THREE.Vector3 { return new THREE.Vector3(a[0], a[1], a[2]); }

function color(c: [number, number, number]): THREE.Color { return new THREE.Color(c[0], c[1], c[2]); }

export class SpaceView {
  scene = new THREE.Scene();
  sky: THREE.Mesh;
  private skyMat: THREE.ShaderMaterial;
  private skyStars?: THREE.Points;
  private skyStarsMat: THREE.ShaderMaterial;
  private skyKey = '';
  private sysGroup = new THREE.Group();
  private sys?: StarSystem;
  private stars: StarView[] = [];
  private bodies: BodyView[] = [];
  private station?: THREE.Group;
  private stationRing?: THREE.Object3D;
  sunLight = new THREE.DirectionalLight(0xffffff, 3);
  private ambient = new THREE.AmbientLight(0x404858, 0.08);
  private hemi = new THREE.HemisphereLight(0x8090a0, 0x201810, 0.05);
  /** Camera-relative direction to the dominant star from the camera. */
  sunDir = new THREE.Vector3(1, 0, 0);
  sunFlux = 1;
  labels: Label[] = [];
  lenses: LensInfo[] = [];
  extraLabels: Label[] = [];

  constructor(private gfx: Gfx) {
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY.vertex,
      fragmentShader: SKY.fragment,
      uniforms: {
        shipLy: { value: new THREE.Vector3() },
        galCenter: { value: v3(GALACTIC_CENTER).normalize() },
        steps: { value: gfx.skySteps },
        nebCount: { value: 0 },
        nebPos: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
        nebCol: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
        nebDensity: { value: new Array(8).fill(0) },
        exposure: { value: 1 },
        dim: { value: 0 },
      },
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(9e3, 48, 24), this.skyMat);
    this.sky.renderOrder = -1000;
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);
    this.skyStarsMat = new THREE.ShaderMaterial({
      vertexShader: SKY_STARS.vertex,
      fragmentShader: SKY_STARS.fragment,
      uniforms: { pixelScale: { value: 1 }, twinkle: { value: 0 }, time: { value: 0 }, dim: { value: 0 } },
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
      transparent: true,
    });
    this.scene.add(this.sysGroup, this.sunLight, this.sunLight.target, this.ambient, this.hemi);
  }

  private lastSys = '';

  /** Change quality tier: the system and sky are rebuilt on the next frame. */
  setGfx(g: Gfx) {
    this.gfx = g;
    this.skyMat.uniforms.steps.value = g.skySteps;
    this.skyKey = '';
    this.lastSys = '';
  }

  // ---------------------------------------------------------------- sky
  /** Real catalogue stars within a few tens of ly plus a deterministic faint background. */
  updateSky(galaxy: Galaxy, shipLy: V3, currentId: string | null) {
    const key = `${currentId}|${shipLy.map((v) => Math.round(v * 2)).join(',')}|${this.gfx.tier}`;
    if (key === this.skyKey) return;
    this.skyKey = key;
    if (this.skyStars) { this.scene.remove(this.skyStars); this.skyStars.geometry.dispose(); }
    const pos: number[] = [], flux: number[] = [], tint: number[] = [];
    const R = 8e3;
    const near = galaxy.starsNear(shipLy, this.gfx.skyStarRadius);
    const anchors = galaxy.anchors.map((a) => galaxy.anchorSummary(a));
    const seen = new Set<string>();
    for (const s of [...near, ...anchors]) {
      if (s.id === currentId || seen.has(s.id)) continue;
      seen.add(s.id);
      const d = sub(s.pos, shipLy);
      const dl = len(d);
      if (dl < 1e-6 || s.absMag > 50) continue;
      const pc = dl / 3.2616;
      const A = galaxy.extinction(shipLy, s.pos);
      const m = s.absMag + 5 * Math.log10(pc / 10) + A;
      if (m > 9.5) continue;
      const u = norm(d);
      pos.push(u[0] * R, u[1] * R, u[2] * R);
      flux.push(Math.pow(10, -0.4 * (m - 1)) * 0.9);
      tint.push(...s.color);
    }
    // Unresolved background: concentrated toward the galactic plane, dimmed by the dark clouds.
    const rng = new RNG(hash('sky', galaxy.seed));
    for (let i = 0; i < this.gfx.backgroundStars; i++) {
      let y = rng.next() * 2 - 1;
      if (rng.chance(0.55)) y *= 0.3;
      const a = rng.next() * Math.PI * 2;
      const r = Math.sqrt(1 - y * y);
      const dir: V3 = [r * Math.cos(a), y, r * Math.sin(a)];
      // Dark nebulae swallow background stars behind them.
      let A = 0;
      for (const n of NEBULAE) {
        if (n.kind !== 'dark') continue;
        const w = sub(n.pos, shipLy);
        const t = w[0] * dir[0] + w[1] * dir[1] + w[2] * dir[2];
        if (t <= 0) continue;
        const closest = Math.hypot(w[0] - dir[0] * t, w[1] - dir[1] * t, w[2] - dir[2] * t);
        if (closest < n.radius * 1.1) A += n.extinction * (1 - closest / (n.radius * 1.1));
      }
      const m = 5.5 + rng.next() * 4 + A;
      if (m > 10) continue;
      pos.push(dir[0] * R, dir[1] * R, dir[2] * R);
      flux.push(Math.pow(10, -0.4 * (m - 1)) * 0.9);
      const T = rng.next();
      tint.push(T < 0.3 ? 1 : 0.8 + T * 0.2, 0.85 + T * 0.1, T > 0.6 ? 1 : 0.7 + T * 0.3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('flux', new THREE.Float32BufferAttribute(flux, 1));
    geo.setAttribute('tint', new THREE.Float32BufferAttribute(tint, 3));
    this.skyStars = new THREE.Points(geo, this.skyStarsMat);
    this.skyStars.renderOrder = -999;
    this.skyStars.frustumCulled = false;
    this.scene.add(this.skyStars);
    // Nebulae for the raymarcher: the nearest eight.
    const nebs = [...NEBULAE].sort((a, b) => len(sub(a.pos, shipLy)) - len(sub(b.pos, shipLy))).slice(0, 8);
    const u = this.skyMat.uniforms;
    u.nebCount.value = nebs.length;
    nebs.forEach((n, i) => {
      const rel = sub(n.pos, shipLy);
      u.nebPos.value[i].set(rel[0], rel[1], rel[2], n.radius);
      const kind = n.kind === 'dark' ? 0 : n.kind === 'emission' ? 1 : n.kind === 'planetary' ? 2 : 3;
      u.nebCol.value[i].set(n.color[0], n.color[1], n.color[2], kind);
      u.nebDensity.value[i] = n.kind === 'dark' ? n.extinction * 0.35 : Math.max(1.5, Math.log10(n.density) * 1.6);
    });
    u.shipLy.value.set(0, 0, 0);
  }

  setSkyDim(dim: number, pixelScale: number, time: number) {
    this.skyMat.uniforms.dim.value = dim;
    this.skyStarsMat.uniforms.dim.value = dim;
    this.skyStarsMat.uniforms.pixelScale.value = pixelScale;
    this.skyStarsMat.uniforms.time.value = time;
  }

  // ---------------------------------------------------------------- system
  build(sys: StarSystem | null) {
    const id = sys?.id ?? '';
    if (id === this.lastSys) return;
    this.lastSys = id;
    for (const c of [...this.sysGroup.children]) {
      this.sysGroup.remove(c);
      c.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose(); if (m.material && (m.material as THREE.Material).dispose) (m.material as THREE.Material).dispose(); });
    }
    this.stars = [];
    this.bodies = [];
    this.station = undefined;
    this.sys = sys ?? undefined;
    if (!sys) return;
    sys.stars.forEach((s, i) => this.stars.push(this.buildStar(s, i)));
    for (const b of sys.bodies) {
      this.bodies.push(this.buildBody(b));
      for (const m of b.moons) this.bodies.push(this.buildBody(m, b));
    }
    if (sys.station) this.buildStation();
  }

  private glowMesh(c: THREE.Color, spikes: number): THREE.Mesh {
    const mat = new THREE.ShaderMaterial({
      vertexShader: GLOW.vertex,
      fragmentShader: GLOW.fragment,
      uniforms: { color: { value: c }, strength: { value: 1 }, sizePx: { value: 40 }, viewport: { value: new THREE.Vector2(1, 1) }, spikes: { value: spikes } },
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    m.frustumCulled = false;
    m.renderOrder = 10;
    return m;
  }

  private buildStar(s: Star, index: number): StarView {
    const group = new THREE.Group();
    const seg = this.gfx.sphereSegments;
    const hole = s.kind === 'blackHole';
    const R = hole ? s.blackHole!.rs : s.radius * R_SUN;
    let mesh: THREE.Mesh;
    if (hole) {
      mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.MeshBasicMaterial({ color: 0x000000 }));
    } else {
      const c = color(s.color);
      const intensity = s.kind === 'neutronStar' ? 8 : s.kind === 'whiteDwarf' ? 5 : s.kind === 'brownDwarf' ? 0.6 : 2.2;
      mesh = new THREE.Mesh(new THREE.SphereGeometry(1, seg, seg / 2), new THREE.ShaderMaterial({
        vertexShader: STAR.vertex, fragmentShader: STAR.fragment,
        uniforms: { color: { value: c }, temperature: { value: s.temperature }, time: { value: 0 }, seed: { value: (hash(s.id) % 1000) / 10 }, intensity: { value: intensity }, spots: { value: s.temperature < 6500 ? 0.4 + s.flareActivity : 0 } },
      }));
    }
    mesh.scale.setScalar(R);
    group.add(mesh);
    const glowColor = hole ? new THREE.Color(1.0, 0.7, 0.45) : color(s.color);
    const glow = this.glowMesh(glowColor, hole ? 0 : 0.6);
    group.add(glow);
    const view: StarView = { star: s, index, group, mesh, glow, hole, R };
    if (hole && s.blackHole) {
      const bh = s.blackHole;
      const inner = Math.max(bh.diskInner, 3 * bh.rs);
      const outer = Math.max(bh.diskOuter, inner * 8);
      const lumNorm = Math.log10(Math.max(bh.accretionLum, 1e20)) - 26;
      const diskMat = new THREE.ShaderMaterial({
        vertexShader: DISK.vertex, fragmentShader: DISK.fragment,
        uniforms: {
          inner: { value: inner }, outer: { value: outer }, tInner: { value: Math.min(9e6, Math.max(3500, 6000 * Math.pow(10, lumNorm * 0.12))) },
          time: { value: 0 }, brightness: { value: Math.max(0.6, Math.min(5, 1 + lumNorm * 0.25)) },
          axisW: { value: new THREE.Vector3(0, 1, 0) }, centerW: { value: new THREE.Vector3() },
        },
        side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
      });
      const disk = new THREE.Mesh(new THREE.RingGeometry(inner, outer, 128, 8), diskMat);
      disk.rotation.x = -Math.PI / 2 + 0.12;
      disk.frustumCulled = false;
      group.add(disk);
      view.disk = disk;
    }
    if (s.pulsar && s.pulsar.active) {
      const beams = new THREE.Group();
      const beamMat = new THREE.ShaderMaterial({
        vertexShader: BEAM.vertex, fragmentShader: BEAM.fragment,
        uniforms: { color: { value: s.pulsar.B > 1e14 ? new THREE.Color(1.0, 0.6, 1.0) : new THREE.Color(0.6, 0.8, 1.0) }, strength: { value: 0.8 } },
        side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
      });
      for (const sgn of [1, -1]) {
        const cone = new THREE.Mesh(new THREE.ConeGeometry(0.18, 1, 24, 1, true), beamMat);
        cone.position.y = sgn * 0.5;
        if (sgn > 0) cone.rotation.x = Math.PI;
        beams.add(cone);
      }
      beams.rotation.z = 0.5; // magnetic axis tilted from the spin axis
      const spin = new THREE.Group();
      spin.add(beams);
      group.add(spin);
      view.beams = spin;
    }
    this.sysGroup.add(group);
    return view;
  }

  private buildBody(b: Body, parent?: Body): BodyView {
    const seg = this.gfx.sphereSegments;
    const tilt = new THREE.Group();
    tilt.rotation.z = b.axialTilt;
    let mesh: THREE.Mesh;
    let atmo: THREE.Mesh | undefined;
    let rings: THREE.Mesh | undefined;
    let belt: THREE.Points | undefined;
    if (b.kind === 'belt') {
      mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 4, 2), new THREE.MeshBasicMaterial({ visible: false }));
      const n = this.gfx.tier === 'low' ? 1500 : 5000;
      const rng = new RNG(b.seed);
      const p: number[] = [];
      for (let i = 0; i < n; i++) {
        const a = rng.next() * Math.PI * 2;
        const r = b.orbit.a + (rng.next() - 0.5) * b.radius;
        p.push(r * Math.cos(a), (rng.next() - 0.5) * b.radius * 0.08, r * Math.sin(a));
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      belt = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0x9a8f80, size: 1.5, sizeAttenuation: false, transparent: true, opacity: 0.6, depthWrite: false }));
      belt.frustumCulled = false;
      this.sysGroup.add(belt);
    } else {
      const pal = b.palette.map((c) => color(c));
      while (pal.length < 4) pal.push(pal[pal.length - 1] ?? new THREE.Color(0.5, 0.5, 0.5));
      const giant = b.type === 'gasGiant' || b.type === 'iceGiant' || b.type === 'subNeptune';
      const atm = b.atmosphere;
      const mat = new THREE.ShaderMaterial({
        vertexShader: PLANET.vertex, fragmentShader: PLANET.fragment,
        uniforms: {
          sunDir: { value: new THREE.Vector3(1, 0, 0) }, sunColor: { value: new THREE.Color(1, 1, 1) }, sunIntensity: { value: 1 },
          pal0: { value: pal[0] }, pal1: { value: pal[1] }, pal2: { value: pal[2] }, pal3: { value: pal[3] },
          giant: { value: giant ? 1 : 0 }, lava: { value: b.type === 'lavaWorld' ? 1 : 0 },
          ocean: { value: b.oceanFraction }, ice: { value: b.type === 'iceWorld' ? 1 : b.iceFraction },
          clouds: { value: atm ? atm.cloudCover : 0 }, seed: { value: (b.seed % 1000) / 37 }, time: { value: 0 },
          bands: { value: b.type === 'gasGiant' ? 14 : 8 }, atmoColor: { value: atm ? color(atm.scatterColor) : new THREE.Color(0, 0, 0) },
          atmoThick: { value: atm ? Math.min(1, atm.pressure / 2) : 0 }, selfGlow: { value: b.tEq > 1200 ? Math.min(0.6, (b.tEq - 1200) / 2000) : 0 },
          detail: { value: this.gfx.planetDetail }, biosig: { value: b.biosignature ? 1 : 0 },
        },
      });
      mesh = new THREE.Mesh(new THREE.SphereGeometry(1, seg, seg / 2), mat);
      mesh.scale.setScalar(b.radius);
      if (atm && atm.pressure > 0.003) {
        const H = Math.max(atm.scaleHeight, 2000);
        const top = giant ? b.radius * 0.04 : Math.min(H * 9, b.radius * 0.12);
        const sc = atm.scatterColor;
        const beta = new THREE.Vector3(5.8e-6, 13.5e-6, 33.1e-6).multiplyScalar(Math.min(4, Math.pow(atm.pressure, 0.6)) * (8500 / H) * 0.9);
        beta.x *= 0.6 + sc[0] * 0.8; beta.y *= 0.6 + sc[1] * 0.8; beta.z *= 0.6 + sc[2] * 0.8;
        const amat = new THREE.ShaderMaterial({
          vertexShader: ATMOSPHERE.vertex, fragmentShader: ATMOSPHERE.fragment,
          uniforms: {
            center: { value: new THREE.Vector3() }, Rp: { value: b.radius }, Ra: { value: b.radius + top }, Hr: { value: H }, Hm: { value: H * 0.15 },
            betaR: { value: beta }, betaM: { value: 4e-6 * (1 + atm.haze * 8) * (8500 / H) * Math.min(3, atm.pressure) }, sunDir: { value: new THREE.Vector3(1, 0, 0) },
            sunIntensity: { value: 1 }, samples: { value: this.gfx.atmoSamples },
          },
          side: THREE.BackSide, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
        });
        atmo = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), amat);
        atmo.scale.setScalar(b.radius + top);
        atmo.frustumCulled = false;
        this.sysGroup.add(atmo);
      }
      if (b.rings) {
        const rmat = new THREE.ShaderMaterial({
          vertexShader: RINGS.vertex, fragmentShader: RINGS.fragment,
          uniforms: {
            color: { value: color(b.rings.color) }, opacity: { value: b.rings.opacity }, inner: { value: b.rings.inner }, outer: { value: b.rings.outer },
            seed: { value: (b.seed % 100) / 7 }, sunDir: { value: new THREE.Vector3(1, 0, 0) }, planetCenter: { value: new THREE.Vector3() }, planetR: { value: b.radius }, sunIntensity: { value: 1 },
          },
          side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.NormalBlending, premultipliedAlpha: true,
        });
        rings = new THREE.Mesh(new THREE.RingGeometry(b.rings.inner, b.rings.outer, 160, 4), rmat);
        rings.rotation.x = -Math.PI / 2;
        rings.frustumCulled = false;
        tilt.add(rings);
      }
    }
    tilt.add(mesh);
    this.sysGroup.add(tilt);
    // Orbit line, relative to the parent.
    const pts = orbitPath(b.orbit, 256);
    const geo = new THREE.BufferGeometry().setFromPoints(pts.map((p) => v3(p)));
    const orbit = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: parent ? 0x5a7088 : 0x7894b0, transparent: true, opacity: parent ? 0.18 : 0.28, depthWrite: false }));
    orbit.frustumCulled = false;
    if (b.kind === 'belt') orbit.visible = false;
    this.sysGroup.add(orbit);
    return { body: b, parent, mesh, atmo, rings, orbit, belt, tilt };
  }

  private buildStation() {
    const g = new THREE.Group();
    const metal = new THREE.MeshStandardMaterial({ color: 0xc8ccd2, metalness: 0.6, roughness: 0.4 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x30343a, metalness: 0.7, roughness: 0.3 });
    const lit = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xffe2b0, emissiveIntensity: 1.5 });
    const ring = new THREE.Group();
    ring.add(new THREE.Mesh(new THREE.TorusGeometry(110, 9, 16, 96), metal));
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const w = new THREE.Mesh(new THREE.BoxGeometry(3, 2, 0.4), lit);
      w.position.set(Math.cos(a) * 119.3, Math.sin(a) * 119.3, 0);
      w.rotation.z = a;
      ring.add(w);
    }
    for (let i = 0; i < 4; i++) {
      const s = new THREE.Mesh(new THREE.CylinderGeometry(2, 2, 100, 8), dark);
      s.rotation.z = (i / 4) * Math.PI * 2;
      s.position.set(Math.cos((i / 4) * Math.PI * 2 + Math.PI / 2) * -50, Math.sin((i / 4) * Math.PI * 2 + Math.PI / 2) * -50, 0);
      ring.add(s);
    }
    g.add(ring);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(14, 14, 80, 24), metal);
    hub.rotation.x = Math.PI / 2;
    g.add(hub);
    const dock = new THREE.Mesh(new THREE.CylinderGeometry(4, 4, 60, 12), dark);
    dock.rotation.x = Math.PI / 2;
    dock.position.z = 60;
    g.add(dock);
    for (const s of [-1, 1]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(160, 0.6, 30), new THREE.MeshStandardMaterial({ color: 0x14244a, metalness: 0.4, roughness: 0.3 }));
      p.position.set(s * 100, 0, -30);
      g.add(p);
    }
    if (this.sys?.station?.kind === 'observatory' || this.sys?.station?.kind === 'array') {
      const pts: THREE.Vector2[] = [];
      for (let i = 0; i <= 16; i++) { const x = (i / 16) * 60; pts.push(new THREE.Vector2(x, (x * x) / 160)); }
      const dish = new THREE.Mesh(new THREE.LatheGeometry(pts, 48), new THREE.MeshStandardMaterial({ color: 0xeeeeee, side: THREE.DoubleSide, roughness: 0.5 }));
      dish.position.z = -90;
      dish.rotation.x = -Math.PI / 2;
      g.add(dish);
    }
    this.stationRing = ring;
    this.station = g;
    this.sysGroup.add(g);
  }

  /** Station position in the system frame: just beyond the docking point. */
  stationPos(t: number): V3 | null {
    const st = this.sys?.station;
    if (!st || !this.sys) return null;
    const p = bodyPosition(this.sys, st.bodyId, t);
    const b = this.bodies.find((x) => x.body.id === st.bodyId)?.body;
    return [p[0] + (b?.radius ?? 0) + st.altitude, p[1] + 40, p[2] - 420];
  }

  // ---------------------------------------------------------------- per-frame
  /**
   * Place everything relative to the camera's float64 system-frame position.
   * `viewport` is in device pixels; `fovY` in radians.
   */
  update(cam: V3, t: number, realTime: number, camera: THREE.PerspectiveCamera, viewport: THREE.Vector2, opts: { showOrbits: boolean; showLabels: boolean }) {
    this.labels = [];
    this.lenses = [];
    const sys = this.sys;
    if (!sys) return;
    const pxPerRad = viewport.y / camera.fov / (Math.PI / 180);
    // Stars
    let bestFlux = -1;
    const starWorld: V3[] = [];
    for (const v of this.stars) {
      const sp = starPosition(sys, v.index, t);
      starWorld.push(sp);
      const rel = sub(sp, cam);
      v.group.position.set(rel[0], rel[1], rel[2]);
      const d = Math.max(len(rel), 1);
      const angPx = (2 * v.R / d) * pxPerRad;
      const s = v.star;
      const lum = v.hole ? (s.blackHole!.accretionLum / 3.828e26) : s.luminosity;
      const flux = lum / Math.pow(d / AU, 2);
      if (!v.hole && flux > bestFlux) { bestFlux = flux; this.sunDir.set(rel[0], rel[1], rel[2]).normalize(); this.sunFlux = flux; }
      const gm = v.glow.material as THREE.ShaderMaterial;
      const visFlux = v.hole ? flux * 0.05 : flux;
      gm.uniforms.sizePx.value = Math.min(viewport.y * 0.9, Math.max(angPx * (v.hole ? 1.2 : 1.9), 6 + 60 * Math.pow(Math.max(visFlux, 1e-12), 0.22)));
      gm.uniforms.viewport.value.copy(viewport);
      gm.uniforms.strength.value = Math.min(1.6, 0.25 + 0.4 * Math.pow(Math.max(visFlux, 1e-9), 0.12)) * (v.hole ? 0.4 : 1);
      if (!v.hole) (v.mesh.material as THREE.ShaderMaterial).uniforms.time.value = realTime;
      v.mesh.rotation.y = (t / Math.max(s.rotationPeriod * 86400, 1)) * Math.PI * 2;
      if (v.beams && s.pulsar) {
        const visP = Math.max(s.pulsar.period, 0.4);
        v.beams.rotation.y = (realTime / visP) * Math.PI * 2;
        const L = Math.max(d * 0.35, 2e8);
        v.beams.children[0].scale.set(L, L, L);
      }
      if (v.disk) {
        const m = v.disk.material as THREE.ShaderMaterial;
        m.uniforms.time.value = realTime * 0.6;
        m.uniforms.centerW.value.set(rel[0], rel[1], rel[2]);
        m.uniforms.axisW.value.set(0, 0, 1).applyQuaternion(v.disk.getWorldQuaternion(new THREE.Quaternion()));
      }
      if (v.hole) this.lenses.push({ pos: v.group.position.clone(), rs: s.blackHole!.rs });
      this.labels.push({ id: s.id, name: s.name, kind: v.hole ? 'hole' : 'star', pos: v.group.position.clone(), dist: d, radius: v.R, info: s.spectral });
    }
    if (bestFlux < 0) { this.sunDir.set(0, 1, 0); this.sunFlux = 0; }
    // Directional light from the dominant star.
    this.sunLight.position.copy(this.sunDir).multiplyScalar(100);
    this.sunLight.target.position.set(0, 0, 0);
    this.sunLight.intensity = Math.min(6, 3 * Math.pow(this.sunFlux, 0.35));
    const primary = this.stars.find((v) => !v.hole) ?? this.stars[0];
    if (primary) this.sunLight.color.setRGB(...primary.star.color);
    // Bodies
    for (const v of this.bodies) {
      const b = v.body;
      const wp = b.kind === 'belt' ? [0, 0, 0] as V3 : bodyPosition(sys, b.id, t);
      const rel = sub(wp, cam);
      v.tilt.position.set(rel[0], rel[1], rel[2]);
      const parentPos = v.parent ? bodyPosition(sys, v.parent.id, t) : ([0, 0, 0] as V3);
      const prel = sub(parentPos, cam);
      v.orbit.position.set(prel[0], prel[1], prel[2]);
      v.orbit.visible = opts.showOrbits && b.kind !== 'belt';
      if (v.belt) { v.belt.position.set(prel[0], prel[1], prel[2]); continue; }
      const d = Math.max(len(rel), 1);
      // Light from the primary at the body's position.
      const toStar = sub(starWorld[0] ?? [0, 0, 0], wp);
      const sd = new THREE.Vector3(toStar[0], toStar[1], toStar[2]);
      const rStar = sd.length();
      sd.normalize();
      const L = (this.stars[0]?.hole ? 0 : this.stars[0]?.star.luminosity ?? 0) + (this.stars[1] && !this.stars[1].hole ? this.stars[1].star.luminosity : 0);
      const fluxHere = L / Math.pow(Math.max(rStar, 1e8) / AU, 2);
      const intensity = Math.min(2.2, 1.1 * Math.pow(fluxHere, 0.25) + (L === 0 ? 0.05 : 0));
      const mu = (v.mesh.material as THREE.ShaderMaterial).uniforms;
      mu.sunDir.value.copy(sd);
      mu.sunIntensity.value = intensity;
      mu.time.value = realTime;
      if (this.stars[0]) mu.sunColor.value.setRGB(...this.stars[0].star.color);
      v.mesh.rotation.y = b.rotationPeriod ? (t / b.rotationPeriod) * Math.PI * 2 % (Math.PI * 2) : 0;
      const angPx = (2 * b.radius / d) * pxPerRad;
      v.mesh.visible = angPx > 0.4;
      if (v.atmo) {
        v.atmo.position.copy(v.tilt.position);
        const au = (v.atmo.material as THREE.ShaderMaterial).uniforms;
        au.center.value.copy(v.tilt.position);
        au.sunDir.value.copy(sd);
        au.sunIntensity.value = intensity;
        v.atmo.visible = angPx > 2;
      }
      if (v.rings) {
        const ru = (v.rings.material as THREE.ShaderMaterial).uniforms;
        ru.sunDir.value.copy(sd);
        ru.planetCenter.value.copy(v.tilt.position);
        ru.sunIntensity.value = intensity;
      }
      this.labels.push({ id: b.id, name: b.name, kind: v.parent ? 'moon' : 'planet', pos: v.tilt.position.clone(), dist: d, radius: b.radius, info: b.type });
    }
    if (this.station) {
      const sp = this.stationPos(t)!;
      const rel = sub(sp, cam);
      this.station.position.set(rel[0], rel[1], rel[2]);
      this.stationRing!.rotation.z = realTime * 0.06;
      this.labels.push({ id: 'station', name: sys.station!.name, kind: 'station', pos: this.station.position.clone(), dist: len(rel), radius: 120 });
    }
  }

  get system() { return this.sys; }
}


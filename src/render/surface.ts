/**
 * Planetary surface at the landing site: a heightfield generated from the
 * body's seed and the site coordinates (cratered when airless, eroded when
 * there is weather, cracked and glowing on lava worlds), an analytic sky
 * from the atmosphere's composition and pressure, the star at its true
 * angular size and local hour angle, the lander and any installations here.
 */
import * as THREE from 'three';
import type { Body } from '../astro/planets';
import type { Star } from '../astro/stellar';
import type { Installation } from '../game/state';
import { hash, RNG } from '../core/rng';
import { R_SUN } from '../core/units';
import { SURFACE_SKY, TERRAIN } from './shaders';
import type { Gfx } from './gfx';
import type { Interactable } from './interior';

function hash2(x: number, y: number, s: number): number {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise2(x: number, y: number, s: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, s), b = hash2(xi + 1, yi, s), c = hash2(xi, yi + 1, s), d = hash2(xi + 1, yi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm2(x: number, y: number, s: number, oct: number): number {
  let a = 0.5, t = 0, f = 1;
  for (let i = 0; i < oct; i++) { t += a * noise2(x * f, y * f, s + i * 17); f *= 2.03; a *= 0.5; }
  return t;
}

export const TERRAIN_SIZE = 2400;

export class Surface {
  scene = new THREE.Scene();
  interactables: Interactable[] = [];
  body?: Body;
  private key = '';
  private terrain?: THREE.Mesh;
  private skyMat: THREE.ShaderMaterial;
  private sky: THREE.Mesh;
  private stars: THREE.Points;
  private terrainMat: THREE.ShaderMaterial;
  private water?: THREE.Mesh;
  private dust?: THREE.Points;
  private sun = new THREE.DirectionalLight(0xffffff, 2.5);
  private amb = new THREE.HemisphereLight(0xffffff, 0x404040, 0.4);
  /** Suit headlamp, switched on automatically after sunset. */
  lamp = new THREE.SpotLight(0xfff2dc, 0, 70, 0.55, 0.6, 1.6);
  night = false;
  private dynamic = new THREE.Group();
  private craters: { x: number; z: number; r: number; d: number }[] = [];
  private amp = 40;
  private seed = 1;
  private rough = 1;
  private seaLevel = -1e9;
  sunDir = new THREE.Vector3(0, 1, 0);
  gravity = 9.8;
  pressure = 0;

  constructor(private gfx: Gfx) {
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SURFACE_SKY.vertex,
      fragmentShader: SURFACE_SKY.fragment,
      uniforms: {
        sunDir: { value: new THREE.Vector3(0, 1, 0) }, scatter: { value: new THREE.Color(0.3, 0.5, 1) }, density: { value: 1 }, haze: { value: 0.2 },
        sunColor: { value: new THREE.Color(1, 1, 1) }, sunSize: { value: 0.0047 }, sunIntensity: { value: 1 },
      },
      side: THREE.BackSide, depthWrite: false, depthTest: false,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(8000, 48, 24), this.skyMat);
    this.sky.renderOrder = -1000;
    this.sky.frustumCulled = false;
    const rng = new RNG(99);
    const p: number[] = [], c: number[] = [];
    for (let i = 0; i < 4000; i++) {
      const y = rng.next() * 2 - 1, a = rng.next() * Math.PI * 2, r = Math.sqrt(1 - y * y);
      p.push(r * Math.cos(a) * 7000, y * 7000, r * Math.sin(a) * 7000);
      const b = Math.pow(rng.next(), 4) * 1.5 + 0.15;
      c.push(b, b, b * (0.9 + rng.next() * 0.2));
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    sg.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, depthWrite: false, depthTest: false, transparent: true }));
    this.stars.renderOrder = -999;
    this.stars.frustumCulled = false;
    this.terrainMat = new THREE.ShaderMaterial({
      vertexShader: TERRAIN.vertex, fragmentShader: TERRAIN.fragment,
      uniforms: {
        sunDir: { value: new THREE.Vector3(0, 1, 0) }, sunColor: { value: new THREE.Color(1, 1, 1) }, sunIntensity: { value: 1 },
        skyColor: { value: new THREE.Color(0.2, 0.3, 0.5) }, fogColor: { value: new THREE.Color(0.5, 0.6, 0.8) }, fogDensity: { value: 0.0002 }, lavaGlow: { value: 0 }, lamp: { value: 0 }, lampDir: { value: new THREE.Vector3(0, 0, -1) },
      },
    });
    this.scene.add(this.sky, this.stars, this.sun, this.sun.target, this.amb, this.dynamic, this.lamp, this.lamp.target);
  }

  setGfx(g: Gfx) { this.gfx = g; this.key = ''; }

  /** Terrain height (m) at local x, z (metres from the lander). */
  height(x: number, z: number): number {
    const s = this.seed;
    const k = 1 / 600;
    let h = (fbm2(x * k, z * k, s, 5) - 0.5) * this.amp * 2;
    h += (fbm2(x * k * 6, z * k * 6, s + 3, 4) - 0.5) * this.amp * 0.25 * this.rough;
    // Ridges
    h += Math.pow(1 - Math.abs(fbm2(x * k * 0.7, z * k * 0.7, s + 9, 4) * 2 - 1), 3) * this.amp * 0.6 * this.rough;
    for (const c of this.craters) {
      const d = Math.hypot(x - c.x, z - c.z) / c.r;
      if (d < 1.4) {
        if (d < 1) h -= c.d * (1 - d * d);
        h += c.d * 0.35 * Math.exp(-Math.pow((d - 1) / 0.15, 2));
      }
    }
    // Flatten the landing pad.
    const pad = Math.hypot(x, z);
    if (pad < 60) h *= Math.min(1, Math.pow(pad / 60, 2));
    return h;
  }

  build(body: Body, site: [number, number], star: Star | undefined, installations: Installation[], t: number) {
    const key = `${body.id}|${site.join(',')}|${this.gfx.tier}|${installations.length}`;
    if (key === this.key) return;
    this.key = key;
    this.body = body;
    this.seed = hash(body.seed, Math.round(site[0] * 10), Math.round(site[1] * 10)) % 100000;
    const rng = new RNG(this.seed);
    this.gravity = body.gravity;
    const atm = body.atmosphere;
    this.pressure = atm?.pressure ?? 0;
    const g = body.gravity;
    this.amp = Math.min(160, 35 * Math.sqrt(9.8 / Math.max(g, 0.3))) * (body.type === 'oceanWorld' ? 0.4 : 1);
    this.rough = body.geology.activity > 0.4 ? 1.4 : 1;
    // Airless bodies keep their craters; weather erases them.
    this.craters = [];
    const nCr = this.pressure < 0.05 ? 40 : this.pressure < 1 ? 10 : 2;
    for (let i = 0; i < nCr; i++) {
      const r = 20 + Math.pow(rng.next(), 3) * 400;
      this.craters.push({ x: (rng.next() - 0.5) * TERRAIN_SIZE, z: (rng.next() - 0.5) * TERRAIN_SIZE, r, d: r * 0.18 });
    }
    // Terrain mesh with vertex colours.
    if (this.terrain) { this.scene.remove(this.terrain); this.terrain.geometry.dispose(); }
    const N = this.gfx.terrainRes;
    const geo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, N, N);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const cols: number[] = [];
    const pal = body.palette.map((c) => new THREE.Color(c[0], c[1], c[2]));
    while (pal.length < 4) pal.push(pal[pal.length - 1] ?? new THREE.Color(0.5, 0.5, 0.5));
    const icy = body.type === 'iceWorld' || body.iceFraction > 0.6 || body.tSurface < 150;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      pos.setY(i, this.height(x, z));
    }
    geo.computeVertexNormals();
    const nrm = geo.attributes.normal as THREE.BufferAttribute;
    this.seaLevel = body.oceanFraction > 0.05 && body.type !== 'lavaWorld' ? -this.amp * 0.3 : -1e9;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const slope = 1 - nrm.getY(i);
      const f = (y / this.amp + 1) / 2;
      const c = pal[1].clone().lerp(pal[2], Math.min(1, Math.max(0, f)));
      c.lerp(pal[3], Math.min(1, Math.max(0, slope * 2.5)));
      if (icy) c.lerp(new THREE.Color(0.85, 0.88, 0.95), 0.55 * (1 - slope));
      if (body.type === 'lavaWorld') c.multiplyScalar(0.35);
      if (y < this.seaLevel + 2) c.lerp(new THREE.Color(0.75, 0.7, 0.55), 0.6);
      if (body.biosignature && f > 0.3 && f < 0.6 && slope < 0.2) c.lerp(new THREE.Color(0.18, 0.34, 0.14), 0.6);
      const n = (hash2(i, 7, this.seed) - 0.5) * 0.08;
      cols.push(c.r + n, c.g + n, c.b + n);
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    this.terrain = new THREE.Mesh(geo, this.terrainMat);
    this.terrain.userData.floor = true;
    this.scene.add(this.terrain);
    if (this.water) { this.scene.remove(this.water); this.water = undefined; }
    if (this.seaLevel > -1e8) {
      this.water = new THREE.Mesh(new THREE.PlaneGeometry(TERRAIN_SIZE * 1.5, TERRAIN_SIZE * 1.5), new THREE.MeshStandardMaterial({ color: new THREE.Color(...(body.palette[0] ?? [0.1, 0.2, 0.4])).multiplyScalar(0.6), metalness: 0.1, roughness: 0.08, transparent: true, opacity: 0.88 }));
      this.water.rotation.x = -Math.PI / 2;
      this.water.position.y = this.seaLevel;
      this.scene.add(this.water);
    }
    // Sky
    const u = this.skyMat.uniforms;
    if (atm && atm.pressure > 0.005) {
      u.scatter.value.setRGB(...atm.scatterColor);
      u.density.value = Math.min(6, Math.pow(atm.pressure, 0.7));
      u.haze.value = atm.haze + body.weather.dust;
      this.sky.visible = true;
    } else this.sky.visible = false;
    this.terrainMat.uniforms.lavaGlow.value = body.type === 'lavaWorld' || body.geology.volcanism === 'extreme' ? 1 : 0;
    if (star) {
      u.sunColor.value.setRGB(...star.color);
      this.sun.color.setRGB(...star.color);
      this.terrainMat.uniforms.sunColor.value.setRGB(...star.color);
    }
    // Wind-blown dust
    if (this.dust) { this.scene.remove(this.dust); this.dust = undefined; }
    if (atm && atm.pressure > 0.003 && body.weather.dust > 0.15) {
      const p: number[] = [];
      for (let i = 0; i < 2500; i++) p.push((rng.next() - 0.5) * 200, rng.next() * 30, (rng.next() - 0.5) * 200);
      const dg = new THREE.BufferGeometry();
      dg.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      this.dust = new THREE.Points(dg, new THREE.PointsMaterial({ color: new THREE.Color(...atm.scatterColor).lerp(new THREE.Color(0.8, 0.6, 0.4), 0.5), size: 0.12, transparent: true, opacity: 0.5, depthWrite: false }));
      this.scene.add(this.dust);
    }
    this.buildProps(body, installations, rng);
    this.update(t, star, 0, site, 1e11);
  }

  private buildProps(body: Body, installs: Installation[], rng: RNG) {
    for (const c of [...this.dynamic.children]) this.dynamic.remove(c);
    this.interactables = [];
    const gold = new THREE.MeshStandardMaterial({ color: 0xc9a14a, metalness: 0.95, roughness: 0.3 });
    const white = new THREE.MeshStandardMaterial({ color: 0xe8e8e4, roughness: 0.6 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x2b2e33, metalness: 0.7, roughness: 0.35 });
    // Lander
    const lander = new THREE.Group();
    const cab = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 2.0, 2.6, 8), gold);
    cab.position.y = 2.9;
    lander.add(cab);
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.3, 0.9, 8), white);
    top.position.y = 4.6;
    lander.add(top);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 2.6, 6), dark);
      leg.position.set(Math.cos(a) * 2.2, 1.0, Math.sin(a) * 2.2);
      leg.rotation.set(Math.sin(a) * 0.5, 0, -Math.cos(a) * 0.5);
      lander.add(leg);
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.08, 10), dark);
      foot.position.set(Math.cos(a) * 2.8, 0.05, Math.sin(a) * 2.8);
      lander.add(foot);
    }
    const ladder = new THREE.Mesh(new THREE.BoxGeometry(0.5, 2.0, 0.05), dark);
    ladder.position.set(0, 1.0, 2.0);
    ladder.rotation.x = -0.25;
    lander.add(ladder);
    lander.position.y = this.height(0, 0);
    this.dynamic.add(lander);
    this.interactables.push({ id: 'lander', panel: 'surface', label: 'Lander hatch', object: lander, pos: new THREE.Vector3(0, lander.position.y + 1.5, 2.2), roomUid: '' });
    // Installations at this body
    installs.forEach((ins, i) => {
      const a = (i / Math.max(1, installs.length)) * Math.PI * 2 + 0.6;
      const r = 18 + (i % 3) * 7;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const y = this.height(x, z);
      const g = new THREE.Group();
      g.position.set(x, y, z);
      if (ins.kind === 'weather-station') {
        const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 3, 6), dark); mast.position.y = 1.5; g.add(mast);
        const cups = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.03, 4, 12), white); cups.position.y = 3; cups.rotation.x = Math.PI / 2; g.add(cups);
        cups.userData.spin = 3;
      } else if (ins.kind === 'seismic-net') {
        for (let k = 0; k < 4; k++) { const n = new THREE.Mesh(new THREE.ConeGeometry(0.25, 0.4, 6), gold); n.position.set((k - 1.5) * 1.6, 0.2, 0); g.add(n); }
      } else if (ins.kind === 'surface-lab') {
        const dome = new THREE.Mesh(new THREE.SphereGeometry(2.2, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), white); g.add(dome);
      } else if (ins.kind === 'rover') {
        const b = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.5, 2.2), white); b.position.y = 0.7; g.add(b);
        for (const dx of [-0.8, 0.8]) for (const dz of [-0.8, 0, 0.8]) { const w = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.2, 12), dark); w.rotation.z = Math.PI / 2; w.position.set(dx, 0.3, dz); g.add(w); }
        const m = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1, 4), dark); m.position.set(0, 1.4, -0.7); g.add(m);
      } else {
        const b = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), gold); b.position.y = 0.5; g.add(b);
        const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2, 4), dark); ant.position.y = 2; g.add(ant);
      }
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 6), new THREE.MeshBasicMaterial({ color: 0x40ff80 }));
      beacon.position.y = 3.2;
      beacon.userData.blink = true;
      g.add(beacon);
      this.dynamic.add(g);
      this.interactables.push({ id: `install:${ins.id}`, panel: 'installations', label: ins.name, object: g, pos: g.position.clone().add(new THREE.Vector3(0, 1, 0)), roomUid: '' });
    });
    // Rocks to sample
    const rockMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(...(body.palette[3] ?? [0.4, 0.38, 0.35])).multiplyScalar(0.8), roughness: 0.95, flatShading: true });
    for (let i = 0; i < 70; i++) {
      const x = (rng.next() - 0.5) * 300, z = (rng.next() - 0.5) * 300;
      if (Math.hypot(x, z) < 8) continue;
      const s = 0.2 + Math.pow(rng.next(), 3) * 2.5;
      const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(s, 0), rockMat);
      rock.position.set(x, this.height(x, z) + s * 0.3, z);
      rock.rotation.set(rng.next() * 3, rng.next() * 3, rng.next() * 3);
      rock.scale.set(1, 0.6 + rng.next() * 0.5, 1);
      this.dynamic.add(rock);
      if (i < 25) this.interactables.push({ id: `rock:${i}`, panel: 'sample', label: 'Rock outcrop — collect a sample', object: rock, pos: rock.position.clone(), roomUid: '' });
    }
  }

  /**
   * Sun position from the local hour angle at the site: tidally locked
   * bodies keep a fixed sun; otherwise it rises and sets with the rotation.
   */
  update(t: number, star: Star | undefined, realTime: number, site: [number, number], starDist: number) {
    const b = this.body;
    if (!b) return;
    const lat = (site[0] * Math.PI) / 180, lon = (site[1] * Math.PI) / 180;
    const P = Math.abs(b.rotationPeriod) || 86400;
    // A moon locked to its planet still sees a solar day: its orbital period. A planet locked to its star does not.
    const moonLocked = b.tidallyLocked && b.kind === 'moon';
    const solarDay = moonLocked ? 2 * Math.PI * Math.sqrt(b.orbit.a ** 3 / b.orbit.mu) : P;
    const H = b.tidallyLocked && !moonLocked ? lon : (2 * Math.PI * t) / solarDay * Math.sign(b.rotationPeriod || 1) + lon;
    const dec = b.axialTilt * Math.sin((2 * Math.PI * t) / (365.25 * 86400));
    const e = -Math.cos(dec) * Math.sin(H);
    const up = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H);
    const n = Math.cos(lat) * Math.sin(dec) - Math.sin(lat) * Math.cos(dec) * Math.cos(H);
    this.sunDir.set(e, up, -n).normalize();
    const flux = star ? star.luminosity / Math.pow(starDist / 1.496e11, 2) : 0;
    const I = Math.min(2.2, 1.3 * Math.pow(flux, 0.25)) * (star ? 1 : 0);
    const dayF = Math.max(0, Math.min(1, (this.sunDir.y + 0.08) / 0.25));
    const atm = b.atmosphere;
    const thick = atm && atm.pressure > 0.005 ? Math.min(1, atm.pressure) : 0;
    const su = this.skyMat.uniforms;
    su.sunDir.value.copy(this.sunDir);
    su.sunIntensity.value = I;
    su.sunSize.value = star ? Math.max(0.0015, (star.radius * R_SUN) / starDist) : 0.001;
    const tu = this.terrainMat.uniforms;
    tu.sunDir.value.copy(this.sunDir);
    tu.sunIntensity.value = I * Math.max(0, Math.min(1, this.sunDir.y * 4 + 0.2)) * (1 - thick * 0.25);
    const sc = atm ? new THREE.Color(...atm.scatterColor) : new THREE.Color(0, 0, 0);
    tu.skyColor.value.copy(sc).multiplyScalar((0.1 + 0.5 * thick) * dayF * I).add(new THREE.Color(0.03, 0.033, 0.04));
    this.night = dayF < 0.35;
    tu.fogColor.value.copy(sc).multiplyScalar(dayF * I * 0.8 * thick + 0.004);
    tu.fogDensity.value = thick > 0 ? 0.00012 * Math.pow(atm!.pressure, 0.6) * (1 + (atm!.haze + b.weather.dust) * 6) : 0.000004;
    this.sun.position.copy(this.sunDir).multiplyScalar(100);
    this.sun.intensity = tu.sunIntensity.value * 2.2;
    this.amb.intensity = 0.15 + 0.5 * thick * dayF;
    this.amb.color.copy(sc.clone().lerp(new THREE.Color(1, 1, 1), 0.5));
    (this.stars.material as THREE.PointsMaterial).opacity = Math.max(0, 1 - thick * dayF * 1.6);
    if (this.dust) {
      const w = (atm?.windSpeed ?? 2) * 0.3;
      const p = this.dust.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        let x = p.getX(i) + w * 0.016;
        if (x > 100) x -= 200;
        p.setX(i, x);
      }
      p.needsUpdate = true;
    }
    this.dynamic.traverse((o) => {
      if (o.userData.spin) o.rotation.z += 0.05 * o.userData.spin;
      if (o.userData.blink) o.visible = Math.sin(realTime * 4) > 0;
    });
  }

  /** Point the headlamp along the view direction. */
  setLamp(eye: THREE.Vector3, dir: THREE.Vector3) {
    const on = this.night ? 1 : 0;
    const tu = this.terrainMat.uniforms;
    tu.lamp.value = on;
    tu.lampDir.value.copy(dir);
    this.lamp.intensity = on * 60;
    this.lamp.position.copy(eye);
    this.lamp.target.position.copy(eye).addScaledVector(dir, 10);
  }

  /** Keep the dust cloud centred on the walker. */
  follow(p: THREE.Vector3) { if (this.dust) this.dust.position.set(p.x, p.y - 5, p.z); this.sky.position.copy(p); this.stars.position.copy(p); }
}

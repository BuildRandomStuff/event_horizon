/**
 * A world's surface, rendered: streamed quadtree terrain that sharpens
 * around you (so you can see mountains kilometres away from the air), an
 * analytic sky, sea, instanced plants, rocks and ground cover, animals,
 * points of interest and the Wren. A floating origin keeps positions small
 * for the GPU wherever you wander, and every material bends with distance so
 * the horizon curves like a small world's.
 */
import * as THREE from 'three';
import type { Explorer } from '../sim';
import type { WorldProfile } from '../world';
import { type Prop, TerrainField } from '../terrain';
import { SURFACE_SKY } from '../../render/shaders';
import type { Gfx } from '../../render/gfx';
import { animateRig, creatureRig, curveValue, curved, depositModel, floraModel, grassModel, poiModel, type CreatureRig, wrenModel } from './models';

const ROOT = 8192;

interface TNode { size: number; x0: number; z0: number; mesh?: THREE.Mesh; kids?: TNode[]; used: number }

function detailTexture(): THREE.Texture {
  const N = 256;
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d')!;
  const img = g.createImageData(N, N);
  let s = 12345;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const base = new Float32Array(N * N);
  // Several octaves of tileable value noise.
  for (let o = 0; o < 5; o++) {
    const cells = 4 << o;
    const grid = new Float32Array(cells * cells).map(() => rnd());
    const amp = 1 / (o + 1.2);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const fx = (x / N) * cells, fy = (y / N) * cells;
      const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      const a = grid[(y0 % cells) * cells + (x0 % cells)], b = grid[(y0 % cells) * cells + ((x0 + 1) % cells)];
      const cc = grid[((y0 + 1) % cells) * cells + (x0 % cells)], d = grid[((y0 + 1) % cells) * cells + ((x0 + 1) % cells)];
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      base[y * N + x] += (a + (b - a) * sx + (cc - a) * sy + (a - b - cc + d) * sx * sy) * amp;
    }
  }
  let mn = Infinity, mx = -Infinity;
  for (const v of base) { mn = Math.min(mn, v); mx = Math.max(mx, v); }
  for (let i = 0; i < N * N; i++) {
    const v = 150 + ((base[i] - mn) / (mx - mn)) * 105;
    img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function glowSprite(color: number, inner = 0.15): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  const col = new THREE.Color(color);
  const rgb = `${Math.round(col.r * 255)},${Math.round(col.g * 255)},${Math.round(col.b * 255)}`;
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(inner, `rgba(${rgb},0.9)`);
  grd.addColorStop(0.45, `rgba(${rgb},0.18)`);
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

interface Layer { mesh: THREE.InstancedMesh; glow?: THREE.InstancedMesh; far?: THREE.InstancedMesh }

export class GroundView {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(70, 1, 0.1, 80000);
  root = new THREE.Group();
  ox = 0;
  oz = 0;
  private world?: WorldProfile;
  private field?: TerrainField;
  private roots = new Map<string, TNode>();
  private terrainGroup = new THREE.Group();
  private terrainMat: THREE.MeshStandardMaterial;
  private frame = 0;
  private skyMat: THREE.ShaderMaterial;
  private sky: THREE.Mesh;
  private stars: THREE.Points;
  private sunSprite: THREE.Sprite;
  private sunLight = new THREE.DirectionalLight(0xffffff, 2);
  private hemi = new THREE.HemisphereLight(0xffffff, 0x404040, 0.5);
  private lamp = new THREE.SpotLight(0xfff2dc, 0, 90, 0.6, 0.55, 1.4);
  private water?: THREE.Mesh;
  private flora: Layer[] = [];
  private deposits: Layer[] = [];
  private grass?: THREE.InstancedMesh;
  private propGroup = new THREE.Group();
  private lastProps = { x: 1e12, z: 1e12, n: -1, t: 0 };
  private rigs = new Map<string, CreatureRig>();
  private pois = new Map<string, { root: THREE.Group; light?: THREE.Mesh }>();
  wren = wrenModel();
  private beam: THREE.Mesh;
  private pulse: THREE.Mesh;
  private pulseT = 9;
  private tool: THREE.Group;
  private toolTip: THREE.Mesh;
  private rain?: THREE.Points;
  private night = 0;

  constructor(private gfx: Gfx) {
    this.scene.add(this.root, this.camera);
    this.root.add(this.terrainGroup, this.propGroup, this.wren.root);
    this.terrainMat = curved(new THREE.MeshStandardMaterial({ vertexColors: true, map: detailTexture(), roughness: 0.95, metalness: 0 }));
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SURFACE_SKY.vertex, fragmentShader: SURFACE_SKY.fragment,
      uniforms: {
        sunDir: { value: new THREE.Vector3(0, 1, 0) }, scatter: { value: new THREE.Color(0.3, 0.5, 1) }, density: { value: 1 }, haze: { value: 0.2 },
        sunColor: { value: new THREE.Color(1, 1, 1) }, sunSize: { value: 0.006 }, sunIntensity: { value: 1 },
      },
      side: THREE.BackSide, depthWrite: false, depthTest: false,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(5000, 48, 24), this.skyMat);
    this.sky.renderOrder = -1000;
    this.sky.frustumCulled = false;
    const p: number[] = [], c: number[] = [];
    let s = 99;
    const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    for (let i = 0; i < 3500; i++) {
      const y = rnd() * 2 - 1, a = rnd() * Math.PI * 2, r = Math.sqrt(1 - y * y);
      p.push(r * Math.cos(a) * 4500, y * 4500, r * Math.sin(a) * 4500);
      const b = Math.pow(rnd(), 4) * 1.4 + 0.15;
      c.push(b, b, b * (0.9 + rnd() * 0.2));
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    sg.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, depthWrite: false, depthTest: false, transparent: true, fog: false }));
    this.stars.renderOrder = -999;
    this.stars.frustumCulled = false;
    this.sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowSprite(0xffffff, 0.08), blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, fog: false, transparent: true }));
    this.sunSprite.renderOrder = -998;
    this.scene.add(this.sky, this.stars, this.sunSprite, this.sunLight, this.sunLight.target, this.hemi, this.lamp, this.lamp.target);
    // Mining beam and the pulse-scan wave.
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.008, 1, 6, 1, true).translate(0, 0.5, 0).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xff8a3a, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    this.beam.visible = false;
    this.beam.frustumCulled = false;
    this.root.add(this.beam);
    this.pulse = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), new THREE.MeshBasicMaterial({ color: 0x6fe3ff, transparent: true, opacity: 0.0, side: THREE.BackSide, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, wireframe: true }));
    this.pulse.frustumCulled = false;
    this.root.add(this.pulse);
    // The Prospector, held in the lower right of the view.
    this.tool = new THREE.Group();
    const toolMat = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, metalness: 0.35, roughness: 0.45 });
    const accent = new THREE.MeshStandardMaterial({ color: 0xd8742a, metalness: 0.4, roughness: 0.5 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.09, 0.36), toolMat);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.026, 0.22, 10).rotateX(Math.PI / 2), accent);
    barrel.position.z = -0.27;
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.13, 0.06), toolMat);
    grip.position.set(0, -0.09, 0.08);
    grip.rotation.x = 0.3;
    this.toolTip = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff9a4a }));
    this.toolTip.position.z = -0.39;
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.035), new THREE.MeshBasicMaterial({ color: 0x5fd0ff }));
    screen.position.set(0, 0.047, 0.05);
    screen.rotation.x = -Math.PI / 2 + 0.3;
    this.tool.add(body, barrel, grip, this.toolTip, screen);
    this.tool.scale.setScalar(0.5);
    this.tool.position.set(0.14, -0.11, -0.4);
    this.tool.rotation.set(0.04, 0.08, 0);
    this.camera.add(this.tool);
    this.scene.fog = new THREE.FogExp2(0x8899aa, 0.0002);
  }

  // ---------------------------------------------------------------- world setup
  setWorld(w: WorldProfile, f: TerrainField) {
    if (this.world?.id === w.id && this.field === f) return;
    this.clearWorld();
    this.needPrime = true;
    this.world = w;
    this.field = f;
    const g = w.ground;
    // Plant species, deposits and ground cover, instanced.
    const rock = g.rock;
    w.flora.forEach((sp) => {
      const m = floraModel(sp);
      const mat = curved(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, flatShading: sp.kind === 'crystal' }));
      const near = new THREE.InstancedMesh(m.body, mat, sp.solid ? 1800 : 2600);
      const far = new THREE.InstancedMesh(m.far, mat, sp.solid ? 5000 : 2000);
      const glow = m.glow ? new THREE.InstancedMesh(m.glow, curved(new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, transparent: true, opacity: 0.0 })), 2600) : undefined;
      for (const im of [near, far, glow]) if (im) { im.count = 0; im.frustumCulled = false; this.propGroup.add(im); }
      this.flora.push({ mesh: near, far, glow });
    });
    w.deposits.forEach((d, i) => {
      const m = depositModel(d, rock, w.seed + i * 31);
      const mesh = new THREE.InstancedMesh(m.body, curved(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: d.kind === 'titanium' || d.kind === 'boulder' ? 0.3 : 0.05, flatShading: true })), 900);
      const glow = m.glow ? new THREE.InstancedMesh(m.glow, curved(new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false })), 900) : undefined;
      for (const im of [mesh, glow]) if (im) { im.count = 0; im.frustumCulled = false; this.propGroup.add(im); }
      this.deposits.push({ mesh, glow });
    });
    if (w.life === 'rich' || w.life === 'moderate') {
      this.grass = new THREE.InstancedMesh(grassModel(g.grass), curved(new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 1, alphaTest: 0.5 })), 9000);
      this.grass.count = 0;
      this.grass.frustumCulled = false;
      this.propGroup.add(this.grass);
    }
    if (w.sea) {
      this.water = new THREE.Mesh(new THREE.PlaneGeometry(40000, 40000, 120, 120).rotateX(-Math.PI / 2), curved(new THREE.MeshStandardMaterial({ color: new THREE.Color(...w.water!), roughness: 0.12, metalness: 0.2, transparent: true, opacity: w.sea === 'water' ? 0.86 : 0.95 })));
      this.water.frustumCulled = false;
      this.water.renderOrder = 1;
      this.root.add(this.water);
    }
    // Sky
    const u = this.skyMat.uniforms;
    if (w.pressure > 0.005) {
      u.scatter.value.setRGB(...w.sky);
      u.density.value = Math.min(6, Math.pow(w.pressure, 0.6));
      u.haze.value = Math.min(1.5, 0.1 + w.dust);
      this.sky.visible = true;
    } else this.sky.visible = false;
    u.sunColor.value.setRGB(...w.starColor);
    this.sunLight.color.setRGB(...w.starColor);
    (this.sunSprite.material as THREE.SpriteMaterial).color.setRGB(...w.starColor);
    curveValue().value = 1 / (2 * Math.max(w.radius, 9000));
    if (w.storms > 0.15 || w.dust > 0.3) {
      const pts: number[] = [];
      for (let i = 0; i < 3000; i++) pts.push((Math.random() - 0.5) * 120, Math.random() * 60, (Math.random() - 0.5) * 120);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const wet = w.sea === 'water' && w.tDay > 273;
      this.rain = new THREE.Points(geo, new THREE.PointsMaterial({ color: wet ? 0x9fb8d0 : new THREE.Color(...w.ground.sand).getHex(), size: wet ? 0.08 : 0.12, transparent: true, opacity: 0, depthWrite: false }));
      this.rain.frustumCulled = false;
      this.root.add(this.rain);
    }
    this.lastProps = { x: 1e12, z: 1e12, n: -1, t: 0 };
  }

  private clearWorld() {
    for (const n of this.roots.values()) this.disposeNode(n);
    this.roots.clear();
    for (const l of [...this.flora, ...this.deposits]) for (const im of [l.mesh, l.far, l.glow]) if (im) { this.propGroup.remove(im); im.geometry.dispose(); (im.material as THREE.Material).dispose(); im.dispose(); }
    this.flora = []; this.deposits = [];
    if (this.grass) { this.propGroup.remove(this.grass); this.grass.geometry.dispose(); this.grass.dispose(); this.grass = undefined; }
    if (this.water) { this.root.remove(this.water); this.water.geometry.dispose(); this.water = undefined; }
    if (this.rain) { this.root.remove(this.rain); this.rain.geometry.dispose(); this.rain = undefined; }
    for (const r of this.rigs.values()) this.root.remove(r.root);
    this.rigs.clear();
    for (const p of this.pois.values()) this.root.remove(p.root);
    this.pois.clear();
  }

  // ---------------------------------------------------------------- terrain
  private disposeNode(n: TNode) {
    if (n.mesh) { this.terrainGroup.remove(n.mesh); n.mesh.geometry.dispose(); n.mesh = undefined; }
    if (n.kids) for (const k of n.kids) this.disposeNode(k);
    n.kids = undefined;
  }

  private buildNode(n: TNode) {
    const f = this.field!;
    const R = n.size <= 256 ? this.gfx.tier === 'low' ? 20 : 28 : this.gfx.tier === 'low' ? 16 : 24;
    const step = n.size / R;
    const W = R + 3;
    const hs = new Float32Array(W * W);
    for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) hs[j * W + i] = f.height(n.x0 + (i - 1) * step, n.z0 + (j - 1) * step);
    const V = (R + 1) * (R + 1);
    const skirt = 4 * (R + 1);
    const pos = new Float32Array((V + skirt) * 3), nor = new Float32Array((V + skirt) * 3), colr = new Float32Array((V + skirt) * 3), uv = new Float32Array((V + skirt) * 2);
    let v = 0;
    const put = (i: number, j: number, dropY: number) => {
      const h = hs[(j + 1) * W + (i + 1)];
      const hx = hs[(j + 1) * W + (i + 2)] - hs[(j + 1) * W + i];
      const hz = hs[(j + 2) * W + (i + 1)] - hs[j * W + (i + 1)];
      const nx = -hx / (2 * step), nz = -hz / (2 * step);
      const l = Math.hypot(nx, 1, nz);
      const ax = n.x0 + i * step, az = n.z0 + j * step;
      pos[v * 3] = i * step; pos[v * 3 + 1] = h - dropY; pos[v * 3 + 2] = j * step;
      nor[v * 3] = nx / l; nor[v * 3 + 1] = 1 / l; nor[v * 3 + 2] = nz / l;
      const c = f.color(ax, az, h, 1 - 1 / l);
      colr[v * 3] = c[0]; colr[v * 3 + 1] = c[1]; colr[v * 3 + 2] = c[2];
      uv[v * 2] = ax / 7; uv[v * 2 + 1] = az / 7;
      return v++;
    };
    for (let j = 0; j <= R; j++) for (let i = 0; i <= R; i++) put(i, j, 0);
    const idx: number[] = [];
    for (let j = 0; j < R; j++) for (let i = 0; i < R; i++) {
      const a = j * (R + 1) + i, b = a + 1, c = a + R + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    // Skirts hide the cracks between tiles of different detail.
    const drop = Math.max(2, n.size * 0.02);
    const edge = (list: [number, number][], flip: boolean) => {
      const top = list.map(([i, j]) => j * (R + 1) + i);
      const bot = list.map(([i, j]) => put(i, j, drop));
      for (let k = 0; k < list.length - 1; k++) {
        if (flip) idx.push(top[k], top[k + 1], bot[k], bot[k], top[k + 1], bot[k + 1]);
        else idx.push(top[k], bot[k], top[k + 1], top[k + 1], bot[k], bot[k + 1]);
      }
    };
    const rng = (a: number) => Array.from({ length: R + 1 }, (_, k) => k).map(a === 0 ? (k) => [k, 0] as [number, number] : a === 1 ? (k) => [k, R] as [number, number] : a === 2 ? (k) => [0, k] as [number, number] : (k) => [R, k] as [number, number]);
    edge(rng(0), false); edge(rng(1), true); edge(rng(2), true); edge(rng(3), false);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, v * 3), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor.subarray(0, v * 3), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colr.subarray(0, v * 3), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv.subarray(0, v * 2), 2));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.terrainMat);
    mesh.position.set(n.x0, 0, n.z0);
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.terrainGroup.add(mesh);
    n.mesh = mesh;
  }

  /** Choose which tiles to draw around the camera and build what's missing, within a time budget. */
  private updateTerrain(cx: number, cz: number, alt: number, budgetMs: number) {
    this.frame++;
    const want = new Set<string>();
    const rx = Math.floor(cx / ROOT), rz = Math.floor(cz / ROOT);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const key = `${rx + i},${rz + j}`;
      want.add(key);
      if (!this.roots.has(key)) this.roots.set(key, { size: ROOT, x0: (rx + i) * ROOT, z0: (rz + j) * ROOT, used: this.frame });
    }
    for (const [k, n] of this.roots) if (!want.has(k)) { this.disposeNode(n); this.roots.delete(k); }
    const draw: TNode[] = [];
    const missing: { n: TNode; d: number }[] = [];
    const minSize = this.gfx.tier === 'low' ? 128 : 64;
    const visit = (n: TNode) => {
      n.used = this.frame;
      const mx = n.x0 + n.size / 2, mz = n.z0 + n.size / 2;
      const d = Math.max(0, Math.hypot(cx - mx, cz - mz, alt * 0.7) - n.size * 0.71);
      const split = n.size > minSize && d < n.size * 1.25;
      if (split) {
        if (!n.kids) { const h = n.size / 2; n.kids = [0, 1, 2, 3].map((q) => ({ size: h, x0: n.x0 + (q & 1) * h, z0: n.z0 + (q >> 1) * h, used: this.frame })); }
        if (n.kids.every((k) => k.mesh)) { for (const k of n.kids) visit(k); return; }
        for (const k of n.kids) if (!k.mesh) missing.push({ n: k, d });
      } else if (n.kids) {
        // Keep children for a moment in case we turn back; drop them when stale.
        for (const k of n.kids) if (this.frame - k.used > 240) { this.disposeNode(k); }
        if (n.kids.every((k) => !k.mesh)) n.kids = undefined;
      }
      if (n.mesh) draw.push(n); else missing.push({ n, d });
    };
    for (const n of this.roots.values()) visit(n);
    const t0 = performance.now();
    missing.sort((a, b) => b.n.size - a.n.size || a.d - b.d);
    for (const m of missing) {
      if (performance.now() - t0 > budgetMs) break;
      if (!m.n.mesh) this.buildNode(m.n);
    }
    for (const c of this.terrainGroup.children) c.visible = false;
    for (const n of draw) n.mesh!.visible = true;
    return missing.length;
  }

  /** Build until the ground around the camera is complete (on arrival). */
  prime(cx: number, cz: number, alt: number, maxMs = 900) {
    const t0 = performance.now();
    while (performance.now() - t0 < maxMs) if (this.updateTerrain(cx, cz, alt, 40) === 0) break;
  }
  private needPrime = true;

  // ---------------------------------------------------------------- props
  private updateProps(cx: number, cz: number, alt: number, harvestedN: number, now: number) {
    const f = this.field!, w = this.world!;
    const moved = Math.hypot(cx - this.lastProps.x, cz - this.lastProps.z);
    const fast = alt > 60;
    if (moved < (fast ? 70 : 20) && harvestedN === this.lastProps.n && now - this.lastProps.t < 4) return;
    this.lastProps = { x: cx, z: cz, n: harvestedN, t: now };
    const visible = alt < 900;
    const nearR = 120, farR = fast ? 900 : 650, smallR = 220, depR = 420, grassR = 70;
    const list: Prop[] = visible ? f.near(cx, cz, farR) : [];
    const counts = this.flora.map(() => ({ n: 0, f: 0 }));
    const dcount = this.deposits.map(() => 0);
    let gcount = 0;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    for (const pr of list) {
      const d = Math.hypot(pr.x - cx, pr.z - cz);
      q.setFromAxisAngle(up, pr.rot);
      p.set(pr.x, pr.y - 0.05, pr.z);
      if (pr.type === 'flora') {
        const sp = w.flora[pr.index];
        const L = this.flora[pr.index];
        if (!sp.solid && d > smallR) continue;
        s.setScalar(pr.scale);
        m.compose(p, q, s);
        const c = counts[pr.index];
        if (d < nearR || !sp.solid) {
          if (c.n < L.mesh.instanceMatrix.count) { L.mesh.setMatrixAt(c.n, m); L.glow?.setMatrixAt(c.n, m); c.n++; }
        } else if (L.far && c.f < L.far.instanceMatrix.count) { L.far.setMatrixAt(c.f++, m); }
      } else if (pr.type === 'deposit') {
        if (d > depR) continue;
        const L = this.deposits[pr.index];
        const k = dcount[pr.index];
        if (k >= L.mesh.instanceMatrix.count) continue;
        s.setScalar(pr.scale);
        m.compose(p, q, s);
        L.mesh.setMatrixAt(k, m);
        L.glow?.setMatrixAt(k, m);
        dcount[pr.index]++;
      } else if (this.grass && d < grassR && gcount < this.grass.instanceMatrix.count) {
        s.setScalar(pr.scale);
        m.compose(p, q, s);
        this.grass.setMatrixAt(gcount++, m);
      }
    }
    this.flora.forEach((L, i) => {
      L.mesh.count = counts[i].n; L.mesh.instanceMatrix.needsUpdate = true;
      if (L.glow) { L.glow.count = counts[i].n; L.glow.instanceMatrix.needsUpdate = true; }
      if (L.far) { L.far.count = counts[i].f; L.far.instanceMatrix.needsUpdate = true; }
    });
    this.deposits.forEach((L, i) => {
      L.mesh.count = dcount[i]; L.mesh.instanceMatrix.needsUpdate = true;
      if (L.glow) { L.glow.count = dcount[i]; L.glow.instanceMatrix.needsUpdate = true; }
    });
    if (this.grass) { this.grass.count = gcount; this.grass.instanceMatrix.needsUpdate = true; }
  }

  // ---------------------------------------------------------------- per frame
  update(x: Explorer, dt: number, time: number, look: { yaw: number; pitch: number }, chase: boolean) {
    const s = x.s, f = x.field!, w = x.world!;
    if (!f || !w) return;
    this.setWorld(w, f);
    // Camera
    const sh = s.ship;
    const cam = this.camera;
    let cx: number, cy: number, cz: number;
    if (!chase) {
      cx = s.player.x; cy = s.player.y + (x.swimming ? 0.35 : 1.7); cz = s.player.z;
      cam.rotation.set(s.player.pitch, s.player.yaw, 0, 'YXZ');
      this.tool.visible = true;
    } else {
      // Third-person behind the Wren, swinging with the mouse when landed.
      const yaw = sh.yaw + look.yaw, pitch = Math.min(1.2, Math.max(-0.5, (sh.landed ? 0.18 : sh.pitch * (sh.pitch < 0 ? 0.85 : 0.6) + 0.12) + look.pitch));
      const dist = sh.landed ? 20 : 17 + Math.min(14, sh.speed * 0.03);
      cx = sh.x + Math.sin(yaw) * Math.cos(pitch) * dist;
      cz = sh.z + Math.cos(yaw) * Math.cos(pitch) * dist;
      cy = sh.y + 2 + Math.sin(pitch) * dist + 3;
      const ground = Math.max(f.height(cx, cz), f.seaLevel) + 1.5;
      if (cy < ground) cy = ground;
      cam.position.set(cx - this.ox, cy, cz - this.oz);
      cam.lookAt(sh.x - this.ox - Math.sin(sh.yaw) * 6, sh.y + 2.5, sh.z - this.oz - Math.cos(sh.yaw) * 6);
      this.tool.visible = false;
    }
    // Floating origin: recentre when far from it.
    if (Math.hypot(cx - this.ox, cz - this.oz) > 1500) { this.ox = Math.round(cx / 512) * 512; this.oz = Math.round(cz / 512) * 512; }
    this.root.position.set(-this.ox, 0, -this.oz);
    cam.position.set(cx - this.ox, cy, cz - this.oz);
    const ground = Math.max(f.height(cx, cz), f.seaLevel);
    const alt = Math.max(0, cy - ground);
    // A new world (or a jump across this one): build the ground around us before the first frame.
    if (this.needPrime) { this.needPrime = false; this.prime(cx, cz, alt); }
    this.updateTerrain(cx, cz, alt, chase && !sh.landed ? 7 : 4);
    this.updateProps(cx, cz, alt, f.harvested.size, time);
    // Sun, sky, fog
    const sun = new THREE.Vector3(...x.sun).normalize();
    const day = Math.max(0, Math.min(1, (sun.y + 0.08) / 0.3));
    this.night = 1 - day;
    const thick = w.pressure > 0.005 ? Math.min(1, w.pressure) : 0;
    const I = Math.min(2.2, 1.3 * Math.pow(Math.max(w.starFlux, 0.02), 0.2));
    const su = this.skyMat.uniforms;
    su.sunDir.value.copy(sun);
    su.sunIntensity.value = I * (x.storm.active ? 0.5 : 1);
    su.sunSize.value = 0.008;
    this.sky.position.copy(cam.position);
    this.stars.position.copy(cam.position);
    (this.stars.material as THREE.PointsMaterial).opacity = Math.max(0, 1 - thick * day * 1.7);
    this.sunSprite.position.copy(cam.position).addScaledVector(sun, 4000);
    this.sunSprite.scale.setScalar(sun.y > -0.1 ? 900 : 0);
    (this.sunSprite.material as THREE.SpriteMaterial).opacity = thick > 0.5 ? 0.6 : 1;
    this.sunLight.position.copy(cam.position).addScaledVector(sun, 500);
    this.sunLight.target.position.copy(cam.position);
    this.sunLight.intensity = I * 2.4 * Math.max(0, Math.min(1, sun.y * 4 + 0.15)) * (x.storm.active ? 0.45 : 1);
    const sc = new THREE.Color(...(w.sky as [number, number, number]));
    this.hemi.color.copy(sc).lerp(new THREE.Color(1, 1, 1), 0.4).multiplyScalar(0.25 + 0.55 * thick * day + 0.05);
    this.hemi.groundColor.setRGB(...w.ground.low).multiplyScalar(0.25 * day + 0.03);
    this.hemi.intensity = 0.8;
    const fog = this.scene.fog as THREE.FogExp2;
    const storm = x.storm.active ? 1 : 0;
    const fogCol = sc.clone().multiplyScalar((0.55 * thick + 0.05) * day * I * 0.8).add(new THREE.Color(0.01, 0.012, 0.016));
    if (thick < 0.02) fogCol.setRGB(0, 0, 0);
    fog.color.copy(fogCol);
    fog.density = thick > 0.02 ? (0.00011 * Math.pow(w.pressure, 0.35) * (1 + w.dust * 2) + storm * 0.0022) : 0.00003;
    // Headlamp after dark.
    const lampOn = this.night > 0.6 && !chase;
    this.lamp.intensity = lampOn ? 120 : 0;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    this.lamp.position.copy(cam.position).addScaledVector(new THREE.Vector3(0, -0.3, 0), 1);
    this.lamp.target.position.copy(cam.position).addScaledVector(fwd, 10);
    // Glowing plants come out at night.
    for (const L of this.flora) if (L.glow) (L.glow.material as THREE.MeshBasicMaterial).opacity = 0.25 + this.night * 0.75;
    // Sea
    if (this.water) this.water.position.set(cx, f.seaLevel, cz);
    // Storm particles
    if (this.rain) {
      const rm = this.rain.material as THREE.PointsMaterial;
      rm.opacity = Math.min(0.8, rm.opacity + (storm - rm.opacity) * dt);
      this.rain.position.set(cx, cy - 30, cz);
      const pa = this.rain.geometry.attributes.position as THREE.BufferAttribute;
      const wind = 18 + storm * 25;
      for (let i = 0; i < pa.count; i++) {
        let px = pa.getX(i) + wind * dt, py = pa.getY(i) - (w.sea ? 14 : 3) * dt;
        if (px > 60) px -= 120;
        if (py < 0) py += 60;
        pa.setX(i, px); pa.setY(i, py);
      }
      pa.needsUpdate = true;
    }
    this.updateCreatures(x, time);
    this.updatePois(x, time, cx, cz);
    this.updateWren(x, time);
    this.updateEffects(x, dt);
  }

  private updateCreatures(x: Explorer, time: number) {
    const w = x.world!;
    const live = new Set<string>();
    for (const c of x.creatures) {
      live.add(c.id);
      let rig = this.rigs.get(c.id);
      if (!rig) { rig = creatureRig(w.fauna[c.species]); this.rigs.set(c.id, rig); this.root.add(rig.root); }
      rig.root.position.set(c.x, c.y + c.alt, c.z);
      rig.root.rotation.y = c.heading + Math.PI;
      animateRig(rig, c.phase, c.state === 'sleep' ? 0 : c.speed, c.state === 'sleep' ? 0 : time);
      rig.root.scale.y = c.state === 'sleep' ? 0.85 : 1;
    }
    for (const [id, r] of this.rigs) if (!live.has(id)) {
      this.root.remove(r.root);
      r.root.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose(); });
      this.rigs.delete(id);
    }
  }

  private updatePois(x: Explorer, time: number, cx: number, cz: number) {
    const f = x.field!;
    const live = new Set<string>();
    for (const p of f.poisNear(cx, cz, 1800)) {
      live.add(p.id);
      let m = this.pois.get(p.id);
      if (!m) { m = poiModel(p.kind, p.seed); m.root.position.set(p.x, p.y, p.z); m.root.rotation.y = p.rot; this.root.add(m.root); this.pois.set(p.id, m); }
      if (m.light) m.light.visible = Math.sin(time * 3 + p.seed) > -0.3;
    }
    for (const [id, m] of this.pois) if (!live.has(id)) { this.root.remove(m.root); this.pois.delete(id); }
  }

  private updateWren(x: Explorer, time: number) {
    const sh = x.s.ship, w = this.wren;
    w.root.position.set(sh.x, sh.y + (sh.landed ? 2.35 : 0), sh.z);
    if (sh.landed && x.field) {
      // Sit on the slope: legs on the ground fore, aft and to each side.
      const f = x.field, sy = Math.sin(sh.yaw), cy = Math.cos(sh.yaw);
      const h = (dx: number, dz: number) => Math.max(f.height(sh.x + dx, sh.z + dz), f.seaLevel);
      const front = h(-sy * 3, -cy * 3), back = h(sy * 3, cy * 3), right = h(cy * 2.5, -sy * 2.5), left = h(-cy * 2.5, sy * 2.5);
      w.root.rotation.set(Math.atan2(front - back, 6), sh.yaw, Math.atan2(right - left, 5), 'YXZ');
      w.root.position.y = (front + back + left + right) / 4 + 2.35;
    } else w.root.rotation.set(sh.pitch, sh.yaw, sh.roll, 'YXZ');
    const alt = x.shipAlt();
    w.legs.visible = sh.landed || alt < 25;
    const thrust = sh.landed ? 0 : Math.min(1, 0.3 + sh.speed / 250 + (x.liftoff > 0 || x.landing ? 0.6 : 0));
    for (const fl of w.flames) { fl.visible = thrust > 0.05; fl.scale.set(1, 0.6 + thrust * 1.6 + Math.sin(time * 40) * 0.08, 1); }
    for (const l of w.lights) l.visible = Math.sin(time * 4) > 0;
  }

  private updateEffects(x: Explorer, dt: number) {
    // Mining beam from the tool tip to the target.
    const t = x.target;
    if (x.mining && t && x.s.onFoot) {
      const tip = new THREE.Vector3();
      this.toolTip.getWorldPosition(tip);
      const end = new THREE.Vector3(t.pos[0] - this.ox, t.pos[1], t.pos[2] - this.oz);
      // Hit point: along the view ray at the target's distance.
      const e = x.eye();
      end.set(e.pos[0] + e.dir[0] * t.dist - this.ox, e.pos[1] + e.dir[1] * t.dist, e.pos[2] + e.dir[2] * t.dist - this.oz);
      const len = tip.distanceTo(end);
      this.beam.visible = true;
      this.beam.position.set(tip.x + this.ox, tip.y, tip.z + this.oz);
      this.beam.lookAt(end);
      this.beam.scale.set(1 + Math.random() * 0.6, 1 + Math.random() * 0.6, len);
      (this.toolTip.material as THREE.MeshBasicMaterial).color.setHex(0xffd0a0);
      this.tool.position.x = 0.14 + (Math.random() - 0.5) * 0.003;
    } else {
      this.beam.visible = false;
      (this.toolTip.material as THREE.MeshBasicMaterial).color.setHex(x.overheated ? 0xff2020 : 0xff9a4a);
      this.tool.position.x = 0.14;
    }
    // Pulse scan wave.
    this.pulseT += dt;
    const pm = this.pulse.material as THREE.MeshBasicMaterial;
    if (this.pulseT < 1.6) {
      const e = x.s.onFoot ? x.s.player : x.s.ship;
      this.pulse.position.set(e.x, e.y, e.z);
      this.pulse.scale.setScalar(4 + this.pulseT * this.pulseRadius / 1.6);
      pm.opacity = 0.35 * (1 - this.pulseT / 1.6);
      this.pulse.visible = true;
    } else this.pulse.visible = false;
    // Bob the tool while walking.
    this.tool.position.y = -0.11 + Math.sin(performance.now() / 160) * 0.002;
  }

  private pulseRadius = 240;
  scanPulse(radius: number) { this.pulseT = 0; this.pulseRadius = radius || 240; }

  /** Screen position of a world point (region coordinates). */
  project(p: readonly number[], size: THREE.Vector2): { x: number; y: number; behind: boolean } {
    const v = new THREE.Vector3(p[0] - this.ox, p[1], p[2] - this.oz);
    const dx = v.x - this.camera.position.x, dz = v.z - this.camera.position.z;
    v.y -= (dx * dx + dz * dz) * curveValue().value;
    v.project(this.camera);
    const behind = v.z > 1;
    return { x: (v.x * 0.5 + 0.5) * size.x, y: (-v.y * 0.5 + 0.5) * size.y, behind };
  }

  setFov(fov: number) { if (this.camera.fov !== fov) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); } }
}

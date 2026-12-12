/**
 * Procedural models for free play, built from primitives with vertex
 * colours: every plant species, mineral deposit, animal, point of interest,
 * the Wren and the waystations. Plants and deposits come out as single merged
 * geometries for instancing; animals as small rigs with legs, wings or
 * tentacles that the view animates.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { DepositInfo, FaunaSpecies, FloraSpecies, RGB } from '../world';
import type { PoiKind } from '../terrain';

const curveUniform: { value: number } = { value: 0 };
/** Shared uniform: how fast the ground falls away with distance (planet curvature). */
export function curveValue(): { value: number } { return curveUniform; }

/** Bend a material's vertices down with distance from the camera so the horizon curves like a small world. */
export function curved<T extends THREE.Material>(m: T): T {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uCurve = curveUniform;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uCurve;')
      .replace('#include <project_vertex>', /* glsl */ `
vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
vec4 cwp = modelMatrix * mvPosition;
vec2 cdd = cwp.xz - cameraPosition.xz;
cwp.y -= dot(cdd, cdd) * uCurve;
mvPosition = viewMatrix * cwp;
gl_Position = projectionMatrix * mvPosition;`);
  };
  m.customProgramCacheKey = () => 'curved-' + m.type;
  return m;
}

class Rand {
  constructor(private s: number) {}
  next(): number { this.s = (this.s * 1664525 + 1013904223) >>> 0; return this.s / 4294967296; }
  range(a: number, b: number) { return a + (b - a) * this.next(); }
}

function col(c: RGB, k = 1): THREE.Color { return new THREE.Color(Math.min(1, c[0] * k), Math.min(1, c[1] * k), Math.min(1, c[2] * k)); }

/** A primitive coloured and placed, ready to merge. */
function part(geo: THREE.BufferGeometry, color: THREE.Color, m?: THREE.Matrix4, shade = 0.15): THREE.BufferGeometry {
  let g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  if (m) g.applyMatrix4(m);
  g.computeVertexNormals();
  const pos = g.attributes.position as THREE.BufferAttribute;
  const cols = new Float32Array(pos.count * 3);
  let minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < pos.count; i++) { minY = Math.min(minY, pos.getY(i)); maxY = Math.max(maxY, pos.getY(i)); }
  for (let i = 0; i < pos.count; i++) {
    // Slightly darker toward the bottom of each part: cheap ambient occlusion.
    const t = maxY > minY ? (pos.getY(i) - minY) / (maxY - minY) : 1;
    const k = 1 - shade + shade * t;
    cols[i * 3] = color.r * k; cols[i * 3 + 1] = color.g * k; cols[i * 3 + 2] = color.b * k;
  }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  if (g === geo) g = g.clone();
  return g;
}

function M(x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx): THREE.Matrix4 {
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts, false)!;
  for (const p of parts) p.dispose();
  g.computeBoundingSphere();
  return g;
}

/** Jitter a blob's vertices so rocks and canopies are lumpy. */
function lumpy(geo: THREE.BufferGeometry, r: Rand, amt: number): THREE.BufferGeometry {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const seen = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
    let k = seen.get(key);
    if (k === undefined) { k = 1 + (r.next() - 0.5) * amt; seen.set(key, k); }
    pos.setXYZ(i, pos.getX(i) * k, pos.getY(i) * k, pos.getZ(i) * k);
  }
  return geo;
}

export interface FloraModel { body: THREE.BufferGeometry; far: THREE.BufferGeometry; glow?: THREE.BufferGeometry }

/** Geometry for one plant species at unit scale (its height is baked in). */
export function floraModel(sp: FloraSpecies): FloraModel {
  const r = new Rand(sp.seed);
  const h = sp.height;
  const crown = col(sp.crown), trunk = col(sp.trunk), crown2 = col(sp.crown, 1.25);
  const glowC = sp.glow ? col(sp.glow) : null;
  const P: THREE.BufferGeometry[] = [];
  const G: THREE.BufferGeometry[] = [];
  const F: THREE.BufferGeometry[] = [];
  const blob = (x: number, y: number, z: number, s: number, c: THREE.Color, sy = 1) => P.push(part(lumpy(new THREE.IcosahedronGeometry(1, 1), r, 0.35), c, M(x, y, z, r.next(), r.next(), 0, s, s * sy, s), 0.4));
  switch (sp.kind) {
    case 'tree': {
      const tr = h * 0.045;
      P.push(part(new THREE.CylinderGeometry(tr * 0.6, tr, h * 0.62, 7), trunk, M(0, h * 0.31, 0)));
      const n = 4 + Math.floor(r.next() * 3);
      for (let i = 0; i < n; i++) { const a = (i / n) * 6.28 + r.next(); const d = h * r.range(0.08, 0.2); blob(Math.cos(a) * d, h * r.range(0.62, 0.85), Math.sin(a) * d, h * r.range(0.17, 0.26), i % 2 ? crown : crown2, 0.8); }
      blob(0, h * 0.88, 0, h * 0.2, crown2, 0.8);
      if (glowC) for (let i = 0; i < 6; i++) { const a = r.next() * 6.28; G.push(part(new THREE.IcosahedronGeometry(h * 0.025, 0), glowC, M(Math.cos(a) * h * 0.22, h * r.range(0.55, 0.7), Math.sin(a) * h * 0.22), 0)); }
      F.push(part(new THREE.CylinderGeometry(tr * 0.6, tr, h * 0.62, 5), trunk, M(0, h * 0.31, 0)), part(new THREE.IcosahedronGeometry(h * 0.3, 0), crown, M(0, h * 0.75, 0, 0, 0, 0, 1, 0.8, 1), 0.4));
      break;
    }
    case 'conifer': {
      const tr = h * 0.035;
      P.push(part(new THREE.CylinderGeometry(tr * 0.5, tr, h * 0.5, 6), trunk, M(0, h * 0.25, 0)));
      const tiers = 3 + Math.floor(r.next() * 3);
      for (let i = 0; i < tiers; i++) {
        const t = i / tiers;
        P.push(part(new THREE.ConeGeometry(h * (0.3 - t * 0.2), h * 0.35, 8), i % 2 ? crown : crown2, M(0, h * (0.3 + t * 0.55), 0, 0, r.next(), 0), 0.5));
      }
      if (glowC) G.push(part(new THREE.IcosahedronGeometry(h * 0.04, 0), glowC, M(0, h * 1.02, 0), 0));
      F.push(part(new THREE.ConeGeometry(h * 0.28, h * 0.9, 5), crown, M(0, h * 0.55, 0), 0.5));
      break;
    }
    case 'parasol': {
      const tr = h * 0.03;
      const lean = r.range(-0.15, 0.15);
      P.push(part(new THREE.CylinderGeometry(tr * 0.7, tr * 1.3, h * 0.88, 6), trunk, M(lean * h * 0.4, h * 0.44, 0, 0, 0, -lean)));
      P.push(part(new THREE.CylinderGeometry(h * 0.42, h * 0.3, h * 0.07, 12), crown, M(lean * h * 0.85, h * 0.9, 0), 0.6));
      P.push(part(new THREE.SphereGeometry(h * 0.3, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2.4), crown2, M(lean * h * 0.85, h * 0.92, 0, 0, 0, 0, 1.3, 0.4, 1.3), 0.3));
      if (glowC) for (let i = 0; i < 8; i++) { const a = (i / 8) * 6.28; G.push(part(new THREE.IcosahedronGeometry(h * 0.02, 0), glowC, M(lean * h * 0.85 + Math.cos(a) * h * 0.4, h * 0.85, Math.sin(a) * h * 0.4), 0)); }
      F.push(part(new THREE.CylinderGeometry(tr, tr, h * 0.88, 4), trunk, M(lean * h * 0.4, h * 0.44, 0, 0, 0, -lean)), part(new THREE.CylinderGeometry(h * 0.42, h * 0.3, h * 0.1, 7), crown, M(lean * h * 0.85, h * 0.9, 0)));
      break;
    }
    case 'spiral': {
      const segs = 7;
      let x = 0, z = 0;
      for (let i = 0; i < segs; i++) {
        const t = i / segs;
        const a = t * 6.28 * 1.3;
        const nx = Math.cos(a) * h * 0.12, nz = Math.sin(a) * h * 0.12;
        const y0 = t * h * 0.9, y1 = (t + 1 / segs) * h * 0.9;
        const len = Math.hypot(nx - x, y1 - y0, nz - z);
        const mid = new THREE.Vector3((x + nx) / 2, (y0 + y1) / 2, (z + nz) / 2);
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(nx - x, y1 - y0, nz - z).normalize());
        P.push(part(new THREE.CylinderGeometry(h * 0.03 * (1 - t * 0.5), h * 0.035 * (1 - t * 0.5), len, 6), trunk, new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1))));
        if (i > 2) blob(nx, y1, nz, h * (0.06 + 0.05 * (1 - t)), crown, 1);
        x = nx; z = nz;
      }
      blob(x, h * 0.95, z, h * 0.13, crown2, 1.2);
      if (glowC) G.push(part(new THREE.IcosahedronGeometry(h * 0.06, 1), glowC, M(x, h * 1.04, z), 0));
      F.push(part(new THREE.CylinderGeometry(h * 0.03, h * 0.04, h * 0.9, 4), trunk, M(0, h * 0.45, 0)), part(new THREE.IcosahedronGeometry(h * 0.16, 0), crown, M(0, h * 0.9, 0)));
      break;
    }
    case 'shrub': {
      const n = 3 + Math.floor(r.next() * 4);
      for (let i = 0; i < n; i++) { const a = (i / n) * 6.28 + r.next(); const d = h * r.range(0.15, 0.45); blob(Math.cos(a) * d, h * r.range(0.3, 0.55), Math.sin(a) * d, h * r.range(0.3, 0.45), i % 2 ? crown : crown2, 0.75); }
      if (glowC) for (let i = 0; i < 5; i++) { const a = r.next() * 6.28; G.push(part(new THREE.IcosahedronGeometry(h * 0.06, 0), glowC, M(Math.cos(a) * h * 0.4, h * 0.75, Math.sin(a) * h * 0.4), 0)); }
      F.push(part(new THREE.IcosahedronGeometry(h * 0.55, 0), crown, M(0, h * 0.4, 0, 0, 0, 0, 1, 0.7, 1), 0.4));
      break;
    }
    case 'fungus': {
      const n = 1 + Math.floor(r.next() * 3);
      for (let i = 0; i < n; i++) {
        const s = i === 0 ? 1 : r.range(0.4, 0.7);
        const a = r.next() * 6.28, d = i === 0 ? 0 : h * 0.35;
        const x = Math.cos(a) * d, z = Math.sin(a) * d;
        P.push(part(new THREE.CylinderGeometry(h * 0.06 * s, h * 0.1 * s, h * 0.8 * s, 7), trunk.clone().lerp(new THREE.Color(1, 1, 1), 0.3), M(x, h * 0.4 * s, z)));
        P.push(part(new THREE.SphereGeometry(h * 0.32 * s, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), crown, M(x, h * 0.78 * s, z, 0, 0, 0, 1, 0.55, 1), 0.3));
        P.push(part(new THREE.CylinderGeometry(h * 0.32 * s, h * 0.1 * s, h * 0.04, 12), crown2.clone().multiplyScalar(0.6), M(x, h * 0.77 * s, z)));
        if (glowC) for (let k = 0; k < 4; k++) { const b = (k / 4) * 6.28 + a; G.push(part(new THREE.IcosahedronGeometry(h * 0.035 * s, 0), glowC, M(x + Math.cos(b) * h * 0.2 * s, h * 0.86 * s, z + Math.sin(b) * h * 0.2 * s), 0)); }
      }
      F.push(part(new THREE.CylinderGeometry(h * 0.08, h * 0.1, h * 0.8, 4), trunk, M(0, h * 0.4, 0)), part(new THREE.ConeGeometry(h * 0.32, h * 0.2, 6), crown, M(0, h * 0.85, 0)));
      break;
    }
    case 'crystal': {
      const n = 4 + Math.floor(r.next() * 4);
      for (let i = 0; i < n; i++) {
        const tilt = r.range(0, 0.6), a = r.next() * 6.28, s = i === 0 ? 1 : r.range(0.4, 0.8);
        const len = h * s, w = h * 0.09 * s;
        const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(tilt * Math.cos(a), 0, tilt * Math.sin(a)));
        const g1 = part(new THREE.CylinderGeometry(w, w, len * 0.8, 6), i % 2 ? crown : crown2, m.clone().multiply(M(0, len * 0.4, 0)), 0.2);
        const g2 = part(new THREE.ConeGeometry(w, len * 0.25, 6), crown2, m.clone().multiply(M(0, len * 0.92, 0)), 0.1);
        if (glowC && i === 0) G.push(g2); else P.push(g2);
        P.push(g1);
      }
      F.push(part(new THREE.ConeGeometry(h * 0.18, h, 5), crown, M(0, h * 0.5, 0)));
      break;
    }
    case 'tube': {
      const n = 3 + Math.floor(r.next() * 4);
      for (let i = 0; i < n; i++) {
        const a = r.next() * 6.28, d = i === 0 ? 0 : h * r.range(0.1, 0.3), s = i === 0 ? 1 : r.range(0.5, 0.9);
        const x = Math.cos(a) * d, z = Math.sin(a) * d;
        P.push(part(new THREE.CylinderGeometry(h * 0.08 * s, h * 0.1 * s, h * s, 8, 1, true), i % 2 ? crown : crown2, M(x, h * s * 0.5, z, r.range(-0.1, 0.1), 0, r.range(-0.1, 0.1)), 0.45));
        const rim = part(new THREE.TorusGeometry(h * 0.085 * s, h * 0.02 * s, 5, 10), glowC ?? crown2, M(x, h * s, z, Math.PI / 2, 0, 0), 0);
        if (glowC) G.push(rim); else P.push(rim);
      }
      F.push(part(new THREE.CylinderGeometry(h * 0.15, h * 0.2, h, 5), crown, M(0, h * 0.5, 0)));
      break;
    }
    case 'reed': {
      const n = 7 + Math.floor(r.next() * 6);
      for (let i = 0; i < n; i++) {
        const a = r.next() * 6.28, lean = r.range(0.05, 0.35), s = r.range(0.6, 1);
        const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(lean * Math.cos(a), r.next() * 3, lean * Math.sin(a)));
        P.push(part(new THREE.CylinderGeometry(h * 0.004, h * 0.02, h * s, 4), i % 3 ? crown : trunk.clone().lerp(crown, 0.5), m.clone().multiply(M(0, h * s * 0.5, 0)), 0.5));
        const tip = part(new THREE.IcosahedronGeometry(h * 0.03, 0), glowC ?? crown2, m.clone().multiply(M(0, h * s, 0)), 0);
        if (glowC) G.push(tip); else P.push(tip);
      }
      F.push(part(new THREE.ConeGeometry(h * 0.2, h, 4), crown, M(0, h * 0.5, 0)));
      break;
    }
  }
  return { body: merge(P), far: merge(F), glow: G.length ? merge(G) : undefined };
}

export interface DepositModel { body: THREE.BufferGeometry; glow?: THREE.BufferGeometry }

/** A mineral deposit at unit scale. */
export function depositModel(d: DepositInfo, rock: RGB, seed: number): DepositModel {
  const r = new Rand(seed);
  const P: THREE.BufferGeometry[] = [];
  const G: THREE.BufferGeometry[] = [];
  const rockC = col(rock), oreC = col(d.color);
  const crystals = (n: number, c: THREE.Color, glow: boolean, len = 1, base = 0.3) => {
    for (let i = 0; i < n; i++) {
      const a = r.next() * 6.28, tilt = r.range(0.2, 0.8), s = r.range(0.5, 1) * len;
      const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(tilt * Math.cos(a), 0, tilt * Math.sin(a)));
      m.premultiply(new THREE.Matrix4().makeTranslation(Math.cos(a) * 0.3, base, Math.sin(a) * 0.3));
      const g = part(new THREE.CylinderGeometry(0.08 * s, 0.12 * s, s, 6), c, m.clone().multiply(M(0, s * 0.5, 0)), 0.1);
      const tip = part(new THREE.ConeGeometry(0.08 * s, 0.25 * s, 6), c.clone().multiplyScalar(1.2), m.clone().multiply(M(0, s * 1.1, 0)), 0);
      (glow ? G : P).push(g, tip);
    }
  };
  switch (d.kind) {
    case 'boulder':
      P.push(part(lumpy(new THREE.IcosahedronGeometry(1, 1), r, 0.4), rockC.clone().lerp(oreC, 0.5), M(0, 0.35, 0, r.next(), r.next(), 0, 1, 0.7, 0.9), 0.35));
      break;
    case 'regolith':
      P.push(part(lumpy(new THREE.SphereGeometry(1, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), r, 0.25), oreC, M(0, -0.05, 0, 0, 0, 0, 1, 0.45, 1), 0.4));
      for (let i = 0; i < 6; i++) { const a = r.next() * 6.28; P.push(part(new THREE.IcosahedronGeometry(0.12, 0), new THREE.Color(1, 0.85, 0.95), M(Math.cos(a) * 0.5, 0.3, Math.sin(a) * 0.5), 0)); }
      break;
    case 'salt':
      P.push(part(new THREE.CylinderGeometry(1, 1.1, 0.15, 9), oreC.clone().multiplyScalar(0.85), M(0, 0.05, 0)));
      for (let i = 0; i < 7; i++) { const a = r.next() * 6.28, d2 = r.range(0, 0.7); P.push(part(new THREE.BoxGeometry(0.3, 0.3, 0.3), oreC, M(Math.cos(a) * d2, 0.2, Math.sin(a) * d2, r.next(), r.next(), r.next(), r.range(0.6, 1.4)), 0.1)); }
      break;
    case 'sulfur':
      P.push(part(lumpy(new THREE.ConeGeometry(1, 0.8, 9, 1, true), r, 0.2), oreC.clone().lerp(rockC, 0.3), M(0, 0.4, 0), 0.3));
      G.push(part(new THREE.CylinderGeometry(0.25, 0.25, 0.05, 8), new THREE.Color(1, 0.6, 0.1), M(0, 0.78, 0), 0));
      break;
    case 'hydrate':
    case 'heavyice':
      crystals(7, oreC, false, 1.3, 0);
      P.push(part(new THREE.CylinderGeometry(0.6, 0.8, 0.2, 7), oreC.clone().multiplyScalar(0.7), M(0, 0.05, 0)));
      break;
    default:
      // Ore: a rock with crystals breaking through.
      P.push(part(lumpy(new THREE.IcosahedronGeometry(0.8, 1), r, 0.35), rockC, M(0, 0.25, 0, r.next(), r.next(), 0, 1, 0.6, 0.9), 0.35));
      crystals(5, oreC, d.kind === 'uranium' || d.kind === 'rare', 0.9, 0.3);
  }
  return { body: merge(P), glow: G.length ? merge(G) : undefined };
}

/** A tuft of ground cover: three crossed blades. */
export function grassModel(c: RGB): THREE.BufferGeometry {
  const P: THREE.BufferGeometry[] = [];
  const base = col(c, 0.7), tip = col(c, 1.4);
  for (let i = 0; i < 3; i++) {
    const g = new THREE.PlaneGeometry(0.5, 0.55, 1, 2).toNonIndexed();
    g.deleteAttribute('uv');
    g.translate(0, 0.27, 0);
    g.rotateY((i / 3) * Math.PI);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const cols = new Float32Array(pos.count * 3);
    for (let k = 0; k < pos.count; k++) {
      const t = pos.getY(k) / 0.55;
      if (t > 0.9) pos.setX(k, pos.getX(k) * 0.2);
      const cc = base.clone().lerp(tip, t);
      cols[k * 3] = cc.r; cols[k * 3 + 1] = cc.g; cols[k * 3 + 2] = cc.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    g.computeVertexNormals();
    // Normals pointing up light the blades like the ground around them.
    const n = g.attributes.normal as THREE.BufferAttribute;
    for (let k = 0; k < n.count; k++) n.setXYZ(k, 0, 1, 0);
    P.push(g);
  }
  return merge(P);
}

// ---------------------------------------------------------------- animals

export interface CreatureRig {
  root: THREE.Group;
  body: THREE.Object3D;
  legs: THREE.Object3D[];
  wings: THREE.Object3D[];
  tail?: THREE.Object3D;
  head?: THREE.Object3D;
  kind: FaunaSpecies['kind'];
  size: number;
}

const mats = new Map<string, THREE.MeshStandardMaterial>();
function mat(c: RGB, k = 1, emissive = 0): THREE.MeshStandardMaterial {
  const key = `${c.map((v) => v.toFixed(2)).join(',')}|${k}|${emissive}`;
  let m = mats.get(key);
  if (!m) {
    m = curved(new THREE.MeshStandardMaterial({ color: col(c, k), roughness: 0.75, metalness: 0.05, emissive: emissive ? col(c, emissive) : 0x000000 }));
    mats.set(key, m);
  }
  return m;
}

export function creatureRig(sp: FaunaSpecies): CreatureRig {
  const r = new Rand(sp.seed);
  const s = sp.size;
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const legs: THREE.Object3D[] = [];
  const wings: THREE.Object3D[] = [];
  const skin = mat(sp.color), accent = mat(sp.color2), dark = mat([0.05, 0.05, 0.06]);
  const mesh = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0, sx = 1, sy = sx, sz = sx) => {
    const o = new THREE.Mesh(g, m);
    o.position.set(x, y, z); o.scale.set(sx, sy, sz);
    parent.add(o);
    return o;
  };
  const sphere = new THREE.SphereGeometry(1, 14, 10);
  const leg = (x: number, z: number, len: number, w: number) => {
    const hip = new THREE.Group();
    hip.position.set(x, 0, z);
    const seg = mesh(new THREE.CylinderGeometry(w * 0.7, w, len, 6), skin, hip, 0, -len / 2, 0);
    seg.castShadow = false;
    mesh(sphere, accent, hip, 0, -len, 0, w * 1.3);
    body.add(hip);
    legs.push(hip);
    return hip;
  };
  let head: THREE.Object3D | undefined;
  let tail: THREE.Object3D | undefined;
  const eyes = (h: THREE.Object3D, rr: number) => { for (const sx of [-1, 1]) mesh(sphere, dark, h, sx * rr * 0.45, rr * 0.25, -rr * 0.75, rr * 0.18); };
  switch (sp.kind) {
    case 'grazer': {
      const legLen = s * r.range(0.35, 0.6);
      body.position.y = legLen + s * 0.25;
      mesh(sphere, skin, body, 0, 0, 0, s * 0.32, s * 0.28, s * 0.55);
      mesh(sphere, accent, body, 0, s * 0.2, 0.05 * s, s * 0.22, s * 0.12, s * 0.42);
      const n = sp.legs / 2;
      for (let i = 0; i < n; i++) for (const sx of [-1, 1]) leg(sx * s * 0.22, s * (-0.35 + (0.7 * i) / Math.max(1, n - 1)), legLen + s * 0.1, s * 0.06);
      const neck = new THREE.Group(); neck.position.set(0, s * 0.1, -s * 0.5); body.add(neck);
      mesh(new THREE.CylinderGeometry(s * 0.08, s * 0.12, s * 0.5, 6), skin, neck, 0, s * 0.1, -s * 0.12).rotation.x = -0.9;
      head = new THREE.Group(); head.position.set(0, s * 0.25, -s * 0.35); neck.add(head);
      mesh(sphere, skin, head, 0, 0, 0, s * 0.15, s * 0.14, s * 0.22);
      eyes(head, s * 0.2);
      if (r.next() < 0.6) for (const sx of [-1, 1]) mesh(new THREE.ConeGeometry(s * 0.03, s * 0.22, 5), accent, head, sx * s * 0.08, s * 0.16, s * 0.05).rotation.z = sx * -0.4;
      tail = new THREE.Group(); tail.position.set(0, s * 0.05, s * 0.5); body.add(tail);
      mesh(new THREE.ConeGeometry(s * 0.07, s * 0.45, 6), skin, tail, 0, 0, s * 0.2).rotation.x = Math.PI / 2 + 0.5;
      break;
    }
    case 'strider': {
      const legLen = s * 0.75;
      body.position.y = legLen + s * 0.1;
      mesh(sphere, skin, body, 0, 0, 0, s * 0.2, s * 0.18, s * 0.28);
      for (const sx of [-1, 1]) leg(sx * s * 0.12, 0, legLen + s * 0.05, s * 0.035);
      head = new THREE.Group(); head.position.set(0, s * 0.35, -s * 0.2); body.add(head);
      mesh(new THREE.CylinderGeometry(s * 0.03, s * 0.05, s * 0.4, 6), skin, body, 0, s * 0.18, -s * 0.12).rotation.x = -0.4;
      mesh(sphere, accent, head, 0, 0, 0, s * 0.09, s * 0.08, s * 0.16);
      eyes(head, s * 0.12);
      tail = new THREE.Group(); tail.position.set(0, 0, s * 0.25); body.add(tail);
      mesh(new THREE.ConeGeometry(s * 0.05, s * 0.35, 5), accent, tail, 0, 0, s * 0.15).rotation.x = Math.PI / 2;
      break;
    }
    case 'hopper': {
      body.position.y = s * 0.45;
      mesh(sphere, skin, body, 0, 0, 0, s * 0.3, s * 0.32, s * 0.3);
      mesh(sphere, accent, body, 0, -s * 0.08, -s * 0.12, s * 0.22, s * 0.2, s * 0.2);
      for (const sx of [-1, 1]) leg(sx * s * 0.2, s * 0.08, s * 0.32, s * 0.07);
      head = new THREE.Group(); head.position.set(0, s * 0.25, -s * 0.18); body.add(head);
      mesh(sphere, skin, head, 0, 0, 0, s * 0.15);
      eyes(head, s * 0.18);
      for (const sx of [-1, 1]) mesh(new THREE.CylinderGeometry(s * 0.02, s * 0.04, s * 0.45, 5), accent, head, sx * s * 0.08, s * 0.25, s * 0.05).rotation.z = sx * -0.3;
      break;
    }
    case 'crawler': {
      body.position.y = s * 0.22;
      mesh(sphere, skin, body, 0, 0, 0, s * 0.35, s * 0.15, s * 0.5);
      for (let i = 0; i < 3; i++) mesh(sphere, accent, body, 0, s * 0.1, s * (-0.3 + i * 0.3), s * 0.25, s * 0.08, s * 0.14);
      const n = sp.legs / 2;
      for (let i = 0; i < n; i++) for (const sx of [-1, 1]) {
        const h = leg(sx * s * 0.3, s * (-0.35 + (0.7 * i) / Math.max(1, n - 1)), s * 0.3, s * 0.035);
        h.rotation.z = sx * 0.8;
      }
      head = new THREE.Group(); head.position.set(0, 0, -s * 0.5); body.add(head);
      mesh(sphere, skin, head, 0, 0, 0, s * 0.16, s * 0.1, s * 0.14);
      eyes(head, s * 0.16);
      break;
    }
    case 'glider': {
      mesh(sphere, skin, body, 0, 0, 0, s * 0.12, s * 0.1, s * 0.4);
      for (const sx of [-1, 1]) {
        const w = new THREE.Group(); w.position.set(sx * s * 0.1, 0, 0); body.add(w);
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, -0.2 * s, sx * 0.9 * s, 0, 0.1 * s, 0, 0, 0.3 * s], 3));
        g.computeVertexNormals();
        const wm = new THREE.Mesh(g, curved(new THREE.MeshStandardMaterial({ color: col(sp.color2), side: THREE.DoubleSide, roughness: 0.6 })));
        w.add(wm);
        wings.push(w);
      }
      head = new THREE.Group(); head.position.set(0, 0, -s * 0.42); body.add(head);
      mesh(sphere, accent, head, 0, 0, 0, s * 0.08, s * 0.07, s * 0.12);
      tail = new THREE.Group(); tail.position.set(0, 0, s * 0.38); body.add(tail);
      mesh(new THREE.ConeGeometry(s * 0.05, s * 0.4, 4), accent, tail, 0, 0, s * 0.2).rotation.x = Math.PI / 2;
      break;
    }
    case 'drifter': {
      mesh(new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat(sp.color, 1, 0.25), body, 0, 0, 0, s * 0.5, s * 0.4, s * 0.5);
      mesh(new THREE.SphereGeometry(1, 12, 6), mat(sp.color2, 1, 0.8), body, 0, s * 0.05, 0, s * 0.18);
      const n = 6 + Math.floor(r.next() * 4);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * 6.28;
        const t = new THREE.Group(); t.position.set(Math.cos(a) * s * 0.35, 0, Math.sin(a) * s * 0.35); body.add(t);
        mesh(new THREE.CylinderGeometry(s * 0.015, s * 0.03, s * 0.9, 4), accent, t, 0, -s * 0.45, 0);
        legs.push(t);
      }
      break;
    }
  }
  return { root, body, legs, wings, tail, head, kind: sp.kind, size: s };
}

/** Pose a creature rig for its gait phase and speed. */
export function animateRig(rig: CreatureRig, phase: number, speed: number, time: number) {
  const walk = Math.min(1, speed / Math.max(0.5, rig.size));
  switch (rig.kind) {
    case 'glider':
      for (const [i, w] of rig.wings.entries()) w.rotation.z = (i ? -1 : 1) * Math.sin(time * 6 + phase) * 0.5;
      rig.body.position.y = Math.sin(time * 1.3 + phase) * rig.size * 0.3;
      break;
    case 'drifter':
      rig.body.scale.set(1 + Math.sin(time * 2 + phase) * 0.06, 1 - Math.sin(time * 2 + phase) * 0.08, 1 + Math.sin(time * 2 + phase) * 0.06);
      for (const [i, t] of rig.legs.entries()) t.rotation.x = Math.sin(time * 1.5 + i) * 0.25;
      rig.body.position.y = Math.sin(time * 0.7 + phase) * rig.size * 0.2;
      break;
    case 'hopper': {
      const hop = Math.max(0, Math.sin(phase * 1.5)) * walk;
      rig.body.position.y = rig.size * 0.45 + hop * rig.size * 0.6;
      for (const l of rig.legs) l.rotation.x = -hop * 0.8;
      break;
    }
    default:
      rig.legs.forEach((l, i) => { l.rotation.x = Math.sin(phase * 2 + (i % 2 ? Math.PI : 0) + Math.floor(i / 2) * 1.3) * 0.55 * walk; });
      if (rig.tail) rig.tail.rotation.y = Math.sin(time * 2 + phase) * 0.3;
      if (rig.head) rig.head.rotation.x = walk < 0.1 ? Math.sin(time * 0.5 + phase) * 0.25 + 0.2 : 0;
  }
}

// ---------------------------------------------------------------- points of interest, ships

export function poiModel(kind: PoiKind, seed: number): { root: THREE.Group; light?: THREE.Mesh } {
  const r = new Rand(seed);
  const g = new THREE.Group();
  const metal = curved(new THREE.MeshStandardMaterial({ color: 0xb8bcc2, metalness: 0.6, roughness: 0.45 }));
  const dark = curved(new THREE.MeshStandardMaterial({ color: 0x2b2e33, metalness: 0.6, roughness: 0.4 }));
  const orange = curved(new THREE.MeshStandardMaterial({ color: 0xd8742a, metalness: 0.3, roughness: 0.5 }));
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.rotation.set(rx, ry, rz); g.add(o); return o; };
  let light: THREE.Mesh | undefined;
  const lamp = (x: number, y: number, z: number, c: number, s = 0.15) => { light = add(new THREE.SphereGeometry(s, 10, 6), new THREE.MeshBasicMaterial({ color: c }), x, y, z) as THREE.Mesh; return light; };
  switch (kind) {
    case 'beacon':
      add(new THREE.CylinderGeometry(0.9, 1.1, 0.6, 8), dark, 0, 0.3, 0);
      add(new THREE.CylinderGeometry(0.08, 0.12, 7, 6), metal, 0, 4, 0);
      add(new THREE.SphereGeometry(1.1, 14, 8, 0, Math.PI * 2, 0, Math.PI / 3), metal, 0, 5.6, 0.3, -1.1, 0, 0).material = curved(new THREE.MeshStandardMaterial({ color: 0xe8e8e8, side: THREE.DoubleSide, roughness: 0.5 }));
      add(new THREE.BoxGeometry(0.6, 0.4, 0.6), orange, 0, 1, 0);
      lamp(0, 7.6, 0, 0xff4040, 0.18);
      break;
    case 'cache':
      add(new THREE.BoxGeometry(1.4, 0.8, 0.9), orange, 0, 0.4, 0, 0, r.next() * 0.5, 0);
      add(new THREE.BoxGeometry(1.45, 0.12, 0.95), dark, 0, 0.82, 0, 0, 0, 0);
      add(new THREE.CylinderGeometry(0.02, 0.02, 1.2, 4), metal, 0.5, 1.4, 0.3);
      lamp(0.5, 2.0, 0.3, 0x40ff80, 0.08);
      break;
    case 'probe': {
      const tilt = r.range(0.4, 0.9);
      add(new THREE.CylinderGeometry(0.7, 0.9, 3, 10), metal, 0, 0.9, 0, tilt, 0, 0.3);
      add(new THREE.ConeGeometry(0.7, 1.2, 10), dark, 0, 2.2, -1.1, tilt, 0, 0.3);
      add(new THREE.BoxGeometry(3, 0.05, 1.1), curved(new THREE.MeshStandardMaterial({ color: 0x1a2a55, metalness: 0.5, roughness: 0.3 })), 1.8, 0.4, 0.5, 0.2, 0.4, 0.5);
      add(new THREE.CylinderGeometry(2.8, 3.2, 0.04, 16), curved(new THREE.MeshStandardMaterial({ color: 0x14100c, roughness: 1 })), 0, 0.02, 0);
      lamp(0.3, 1.6, 0.6, 0xffa040, 0.09);
      break;
    }
    case 'shelter':
      add(new THREE.SphereGeometry(4, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), curved(new THREE.MeshStandardMaterial({ color: 0xe6e2da, roughness: 0.7 })), 0, 0, 0);
      add(new THREE.BoxGeometry(1.6, 2.4, 1.6), metal, 0, 1.2, -3.8);
      add(new THREE.BoxGeometry(1.0, 1.9, 0.1), dark, 0, 1.0, -4.62);
      add(new THREE.TorusGeometry(4.02, 0.12, 6, 40), orange, 0, 0.7, 0, Math.PI / 2, 0, 0);
      lamp(0, 2.65, -4.6, 0xffe0a0, 0.12);
      break;
    case 'pillar': {
      const m = curved(new THREE.MeshStandardMaterial({ color: 0x0c0a12, metalness: 0.9, roughness: 0.15 }));
      add(new THREE.CylinderGeometry(0.7, 1.3, 10, 5), m, 0, 5, 0, 0, r.next(), 0);
      const glow = new THREE.MeshBasicMaterial({ color: 0xff7ae0 });
      for (let i = 0; i < 5; i++) add(new THREE.BoxGeometry(0.05, 1.2 + r.next() * 2, 0.05), glow, Math.cos(i * 1.256) * (1.0 - i * 0.05), 2 + i * 1.5, Math.sin(i * 1.256) * (1.0 - i * 0.05));
      lamp(0, 10.3, 0, 0xff9cf0, 0.25);
      break;
    }
  }
  return { root: g, light };
}

/** The Wren: a compact survey craft with swept wings and twin engines. */
export function wrenModel(): { root: THREE.Group; legs: THREE.Object3D; flames: THREE.Mesh[]; lights: THREE.Mesh[] } {
  const root = new THREE.Group();
  const hull = new THREE.MeshStandardMaterial({ color: 0xe9e6df, metalness: 0.35, roughness: 0.45 });
  const gold = new THREE.MeshStandardMaterial({ color: 0xc9a14a, metalness: 0.9, roughness: 0.3 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2a2d32, metalness: 0.6, roughness: 0.35 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x1a2a3a, metalness: 0.9, roughness: 0.08, emissive: 0x081420 });
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1, parent: THREE.Object3D = root) => {
    const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.rotation.set(rx, ry, rz); o.scale.set(sx, sy, sz); parent.add(o); return o;
  };
  // Fuselage along -Z (nose forward).
  add(new THREE.CapsuleGeometry(1.25, 6, 6, 14), hull, 0, 0, 0, Math.PI / 2, 0, 0, 1, 1, 0.85);
  add(new THREE.ConeGeometry(1.15, 2.6, 14), hull, 0, -0.05, -5.0, -Math.PI / 2, 0, 0, 1, 1, 0.8);
  add(new THREE.SphereGeometry(1.0, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), glass, 0, 0.55, -2.4, 0, 0, 0, 0.85, 0.7, 1.8);
  add(new THREE.BoxGeometry(2.0, 0.25, 3.4), gold, 0, -0.95, 0.4);
  // Wings
  for (const s of [-1, 1]) {
    const g = new THREE.BufferGeometry();
    const v = [0, 0, -1.6, s * 5.6, 0, 1.6, s * 5.2, 0, 2.6, 0, 0, 2.6];
    g.setAttribute('position', new THREE.Float32BufferAttribute([v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8], v[0], v[1], v[2], v[6], v[7], v[8], v[9], v[10], v[11]], 3));
    g.computeVertexNormals();
    const w = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xdcd8cf, metalness: 0.3, roughness: 0.5, side: THREE.DoubleSide }));
    w.position.set(s * 0.9, -0.25, 0.4);
    root.add(w);
    add(new THREE.BoxGeometry(0.15, 1.1, 1.0), gold, s * 6.3, 0.3, 2.3);
    // Engine pods
    add(new THREE.CylinderGeometry(0.55, 0.65, 3.4, 12), dark, s * 2.3, -0.2, 2.2, Math.PI / 2, 0, 0);
    add(new THREE.CylinderGeometry(0.62, 0.5, 0.5, 12, 1, true), gold, s * 2.3, -0.2, 4.0, Math.PI / 2, 0, 0);
  }
  const flames: THREE.Mesh[] = [];
  for (const s of [-1, 1]) {
    const f = add(new THREE.ConeGeometry(0.45, 3, 12, 1, true), new THREE.MeshBasicMaterial({ color: 0x8fc8ff, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }), s * 2.3, -0.2, 5.8, -Math.PI / 2, 0, 0);
    flames.push(f as THREE.Mesh);
  }
  const lights: THREE.Mesh[] = [];
  for (const [x, c] of [[-6.4, 0xff3030], [6.4, 0x30ff60]] as const) lights.push(add(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshBasicMaterial({ color: c }), x, 0.3, 2.9) as THREE.Mesh);
  const legs = new THREE.Group();
  for (const [x, z] of [[-1.6, -2.6], [1.6, -2.6], [-2.2, 2.4], [2.2, 2.4]]) {
    add(new THREE.CylinderGeometry(0.1, 0.12, 1.6, 6), dark, x, -1.5, z, 0, 0, x * 0.08, 1, 1, 1, legs);
    add(new THREE.CylinderGeometry(0.35, 0.4, 0.1, 10), dark, x * 1.05, -2.3, z, 0, 0, 0, 1, 1, 1, legs);
  }
  root.add(legs);
  root.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; if (m && !(m instanceof THREE.MeshBasicMaterial)) curved(m); });
  return { root, legs, flames, lights };
}

/** A small waystation: a spinning ring around a hub, with docking lights. */
export function stationModel(): { root: THREE.Group; ring: THREE.Object3D } {
  const g = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({ color: 0xc8ccd2, metalness: 0.6, roughness: 0.4 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x30343a, metalness: 0.7, roughness: 0.3 });
  const lit = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xffe2b0, emissiveIntensity: 1.6 });
  const ring = new THREE.Group();
  ring.add(new THREE.Mesh(new THREE.TorusGeometry(260, 22, 16, 96), metal));
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    const w = new THREE.Mesh(new THREE.BoxGeometry(8, 5, 1), lit);
    w.position.set(Math.cos(a) * 282, Math.sin(a) * 282, 0);
    w.rotation.z = a;
    ring.add(w);
  }
  for (let i = 0; i < 4; i++) {
    const s = new THREE.Mesh(new THREE.CylinderGeometry(5, 5, 240, 8), dark);
    s.rotation.z = (i / 4) * Math.PI * 2;
    s.position.set(Math.cos((i / 4) * Math.PI * 2 + Math.PI / 2) * -120, Math.sin((i / 4) * Math.PI * 2 + Math.PI / 2) * -120, 0);
    ring.add(s);
  }
  g.add(ring);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(36, 36, 200, 24), metal);
  hub.rotation.x = Math.PI / 2;
  g.add(hub);
  for (let i = 0; i < 8; i++) {
    const l = new THREE.Mesh(new THREE.SphereGeometry(3, 8, 6), new THREE.MeshBasicMaterial({ color: i % 2 ? 0x40ff80 : 0xffffff }));
    l.position.set(Math.cos(i * 0.785) * 40, Math.sin(i * 0.785) * 40, 102);
    g.add(l);
  }
  return { root: g, ring };
}

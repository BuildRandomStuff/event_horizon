/**
 * The galaxy map: every catalogued star within reach of the Kepler Reach
 * frame, coloured by temperature and sized by luminosity, with the story
 * anchors, stations, nebulae, the ship, its jump range and planned route.
 * Units are light-years. Picking works in screen space.
 */
import * as THREE from 'three';
import type { Galaxy, StarSummary } from '../astro/galaxy';
import { NEBULAE } from '../astro/anchors';
import type { V3 } from '../core/vec';
import { GLOW } from './shaders';

const STAR_VERT = /* glsl */ `
attribute float size;
attribute vec3 tint;
varying vec3 vC;
uniform float scale;
void main() {
  vC = tint;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(size * scale / max(-mv.z, 1.0) * 60.0, 1.5, 22.0);
}`;
const STAR_FRAG = /* glsl */ `
varying vec3 vC;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = dot(p, p);
  if (r > 1.0) discard;
  gl_FragColor = vec4(vC * (exp(-r * 6.0) + 0.15 * (1.0 - r)), 1.0);
}`;

export interface MapLabel { id: string; name: string; pos: THREE.Vector3; kind: 'anchor' | 'station' | 'selected' | 'ship' | 'nebula' | 'hover'; sub?: string }

export class GalaxyMap {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(50, 1, 0.05, 5000);
  target = new THREE.Vector3();
  yaw = 0.6;
  pitch = 0.75;
  distance = 70;
  stars: StarSummary[] = [];
  private points?: THREE.Points;
  private pointsMat: THREE.ShaderMaterial;
  private range: THREE.Mesh;
  private route?: THREE.Line;
  private ship: THREE.Mesh;
  private sel: THREE.Mesh;
  private nebs = new THREE.Group();
  private grid: THREE.Group;
  private builtAround = '';
  selected: StarSummary | null = null;
  hovered: StarSummary | null = null;
  labels: MapLabel[] = [];

  constructor() {
    this.pointsMat = new THREE.ShaderMaterial({ vertexShader: STAR_VERT, fragmentShader: STAR_FRAG, uniforms: { scale: { value: 1 } }, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, transparent: true });
    this.range = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.MeshBasicMaterial({ color: 0x4aa3ff, transparent: true, opacity: 0.045, depthWrite: false, side: THREE.DoubleSide }));
    this.ship = new THREE.Mesh(new THREE.OctahedronGeometry(0.6), new THREE.MeshBasicMaterial({ color: 0x7dffb0 }));
    this.sel = new THREE.Mesh(new THREE.TorusGeometry(1.2, 0.08, 6, 32), new THREE.MeshBasicMaterial({ color: 0xffd060 }));
    this.grid = new THREE.Group();
    // Galactic-plane rings every 50 ly around the origin (Halcyon).
    for (let r = 50; r <= 300; r += 50) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 128; i++) { const a = (i / 128) * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r)); }
      this.grid.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x223040, transparent: true, opacity: 0.5 })));
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      this.grid.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(Math.cos(a) * 50, 0, Math.sin(a) * 50), new THREE.Vector3(Math.cos(a) * 300, 0, Math.sin(a) * 300)]), new THREE.LineBasicMaterial({ color: 0x1a2430, transparent: true, opacity: 0.5 })));
    }
    const ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(Array.from({ length: 128 }, (_, i) => new THREE.Vector3(Math.cos((i / 128) * Math.PI * 2), 0, Math.sin((i / 128) * Math.PI * 2)))), new THREE.LineBasicMaterial({ color: 0x6fbfff, transparent: true, opacity: 0.55 }));
    this.range.add(ring);
    this.scene.add(this.range, this.ship, this.sel, this.nebs, this.grid);
    this.scene.background = new THREE.Color(0x020306);
    for (const n of NEBULAE) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: GLOW.vertex.replace(/#include <logdepthbuf_(pars_)?vertex>/g, ''),
        fragmentShader: GLOW.fragment.replace(/#include <logdepthbuf_(pars_)?fragment>/g, ''),
        uniforms: { color: { value: n.kind === 'dark' ? new THREE.Color(0.25, 0.18, 0.12) : new THREE.Color(...n.color) }, strength: { value: n.kind === 'dark' ? 0.5 : 0.8 }, sizePx: { value: 50 }, viewport: { value: new THREE.Vector2(1, 1) }, spikes: { value: 0 } },
        blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, transparent: true,
      });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      m.position.set(...n.pos);
      m.userData.radius = n.radius;
      m.userData.nebula = n;
      m.frustumCulled = false;
      this.nebs.add(m);
    }
  }

  /** Load stars around the ship (and every anchor, wherever it is). */
  build(galaxy: Galaxy, around: V3, radius = 55) {
    const key = around.map((v) => Math.round(v / 10)).join(',');
    if (key === this.builtAround) return;
    this.builtAround = key;
    const near = galaxy.starsNear(around, radius);
    const ids = new Set(near.map((s) => s.id));
    for (const a of galaxy.anchors) {
      const s = galaxy.anchorSummary(a);
      if (!ids.has(s.id)) { near.push(s); ids.add(s.id); }
    }
    this.stars = near;
    if (this.points) { this.scene.remove(this.points); this.points.geometry.dispose(); }
    const pos: number[] = [], size: number[] = [], tint: number[] = [];
    for (const s of near) {
      pos.push(...s.pos);
      const L = Math.max(s.luminosity, 1e-4);
      size.push(s.anchor ? 2.2 : Math.min(3, 0.6 + 0.5 * Math.log10(L * 100 + 1)));
      const c = s.kind === 'blackHole' ? [0.9, 0.5, 0.3] : s.kind === 'neutronStar' ? [0.6, 0.8, 1.0] : s.color;
      tint.push(...c);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('size', new THREE.Float32BufferAttribute(size, 1));
    geo.setAttribute('tint', new THREE.Float32BufferAttribute(tint, 3));
    this.points = new THREE.Points(geo, this.pointsMat);
    this.points.frustumCulled = false;
    this.scene.add(this.points);
  }

  setRoute(points: V3[] | null) {
    if (this.route) { this.scene.remove(this.route); this.route.geometry.dispose(); this.route = undefined; }
    if (!points || points.length < 2) return;
    const geo = new THREE.BufferGeometry().setFromPoints(points.map((p) => new THREE.Vector3(...p)));
    this.route = new THREE.Line(geo, new THREE.LineDashedMaterial({ color: 0xffd060, dashSize: 1.5, gapSize: 0.8 }));
    this.route.computeLineDistances();
    this.scene.add(this.route);
  }

  focus(p: V3) { this.target.set(...p); }

  update(shipLy: V3, rangeLy: number, viewport: THREE.Vector2) {
    this.ship.position.set(...shipLy);
    this.ship.rotation.y += 0.02;
    this.range.position.set(...shipLy);
    this.range.scale.setScalar(Math.max(rangeLy, 0.01));
    this.range.visible = rangeLy > 0;
    const cp = Math.cos(this.pitch);
    this.camera.position.set(
      this.target.x + this.distance * cp * Math.sin(this.yaw),
      this.target.y + this.distance * Math.sin(this.pitch),
      this.target.z + this.distance * cp * Math.cos(this.yaw),
    );
    this.camera.lookAt(this.target);
    this.camera.aspect = viewport.x / viewport.y;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    this.pointsMat.uniforms.scale.value = viewport.y / 900;
    for (const m of this.nebs.children as THREE.Mesh[]) {
      const u = (m.material as THREE.ShaderMaterial).uniforms;
      const d = m.position.distanceTo(this.camera.position);
      u.sizePx.value = Math.min(viewport.y * 2, (m.userData.radius * 2.6 / d) * viewport.y / (2 * Math.tan((this.camera.fov * Math.PI) / 360)));
      u.viewport.value.copy(viewport);
    }
    if (this.selected) {
      this.sel.visible = true;
      this.sel.position.set(...this.selected.pos);
      this.sel.lookAt(this.camera.position);
      this.sel.scale.setScalar(this.distance / 70);
    } else this.sel.visible = false;
    this.labels = [];
    for (const s of this.stars) {
      if (s.anchor || s.station) this.labels.push({ id: s.id, name: s.name, pos: new THREE.Vector3(...s.pos), kind: s.station ? 'station' : 'anchor', sub: s.station ?? s.special });
    }
    for (const n of NEBULAE) this.labels.push({ id: 'neb:' + n.id, name: n.name, pos: new THREE.Vector3(...n.pos).add(new THREE.Vector3(0, n.radius, 0)), kind: 'nebula' });
    this.labels.push({ id: 'ship', name: 'Asterion', pos: this.ship.position.clone(), kind: 'ship' });
    if (this.selected && !this.selected.anchor) this.labels.push({ id: this.selected.id, name: this.selected.name, pos: new THREE.Vector3(...this.selected.pos), kind: 'selected', sub: this.selected.spectral });
    if (this.hovered && this.hovered !== this.selected) this.labels.push({ id: this.hovered.id, name: this.hovered.name, pos: new THREE.Vector3(...this.hovered.pos), kind: 'hover', sub: this.hovered.spectral });
  }

  /** Nearest star to a screen point (pixels), within `maxPx`. */
  pick(x: number, y: number, viewport: THREE.Vector2, maxPx = 14): StarSummary | null {
    let best: StarSummary | null = null;
    let bd = maxPx * maxPx;
    const v = new THREE.Vector3();
    for (const s of this.stars) {
      v.set(...s.pos).project(this.camera);
      if (v.z > 1) continue;
      const px = (v.x * 0.5 + 0.5) * viewport.x, py = (-v.y * 0.5 + 0.5) * viewport.y;
      const d = (px - x) ** 2 + (py - y) ** 2;
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  orbit(dx: number, dy: number) {
    this.yaw -= dx * 0.005;
    this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + dy * 0.005));
  }
  zoom(f: number) { this.distance = Math.max(3, Math.min(900, this.distance * f)); }
}

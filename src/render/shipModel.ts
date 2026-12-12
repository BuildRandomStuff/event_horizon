/**
 * Builds the Asterion's exterior from its design grid. Every placed part gets
 * geometry that reflects its function (spine modules, tanks, radiators edge-on
 * to the star, gimballed solar wings, dishes, the metric-drive torus, nozzles)
 * so a refit in the shipyard changes what you see.
 *
 * Ship frame: bow = −Z, dorsal = +Y, starboard = +X. One grid cell = 4 m.
 */
import * as THREE from 'three';
import { ShipDesign, PlacedPart } from '../ship/design';
import { def } from '../ship/components';
import type { ShipState } from '../ship/sim';
import { hullTexture, radiatorTexture, solarTexture } from './textures';

export const CELL = 4;
export const SPINE_R = 2.7;

export function cellZ(x: number): number { return (x - 10) * CELL; }

interface PartView {
  part: PlacedPart;
  group: THREE.Group;
  glow?: THREE.Material & { emissive?: THREE.Color; emissiveIntensity?: number };
  kind: string;
}

export class ShipModel {
  root = new THREE.Group();
  private parts = new Map<string, PartView>();
  private solarWings: THREE.Object3D[] = [];
  private radiators: { mat: THREE.MeshStandardMaterial; high: boolean }[] = [];
  private driveRing?: THREE.MeshStandardMaterial;
  private plumes: { mesh: THREE.Mesh; prop: string }[] = [];
  private navLights: THREE.Mesh[] = [];
  private design?: ShipDesign;
  private nParts = -1;
  private mats: Record<string, THREE.MeshStandardMaterial>;
  length = 80;

  constructor() {
    const hull = hullTexture();
    hull.repeat.set(2, 1);
    this.mats = {
      hull: new THREE.MeshStandardMaterial({ map: hull, metalness: 0.55, roughness: 0.45 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x2b2e33, metalness: 0.7, roughness: 0.35 }),
      gold: new THREE.MeshStandardMaterial({ color: 0xc9a14a, metalness: 0.95, roughness: 0.3 }),
      white: new THREE.MeshStandardMaterial({ color: 0xe8e8e4, metalness: 0.1, roughness: 0.6 }),
      truss: new THREE.MeshStandardMaterial({ color: 0x8a8f96, metalness: 0.8, roughness: 0.4 }),
      glass: new THREE.MeshStandardMaterial({ color: 0x6fa8ff, metalness: 0.9, roughness: 0.05, emissive: 0x0a1a30, transparent: true, opacity: 0.6 }),
      solar: new THREE.MeshStandardMaterial({ map: solarTexture(), metalness: 0.4, roughness: 0.25 }),
      nozzle: new THREE.MeshStandardMaterial({ color: 0x55585d, metalness: 0.9, roughness: 0.3, side: THREE.DoubleSide }),
      window: new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xffd9a0, emissiveIntensity: 1.6 }),
    };
  }

  /** Rebuild if the design changed. */
  sync(design: ShipDesign) {
    if (this.design === design && this.nParts === design.parts.length) return;
    this.design = design;
    this.nParts = design.parts.length;
    this.build(design);
  }

  private clear() {
    for (const c of [...this.root.children]) {
      this.root.remove(c);
      c.traverse((o) => { if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose(); });
    }
    this.parts.clear();
    this.solarWings = [];
    this.radiators = [];
    this.plumes = [];
    this.navLights = [];
    this.driveRing = undefined;
  }

  private build(design: ShipDesign) {
    this.clear();
    let minX = 99, maxX = -99;
    for (const p of design.parts) {
      const d = def(p.defId);
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x + d.w);
      const g = new THREE.Group();
      g.name = p.uid;
      const cx = cellZ(p.x + d.w / 2);
      const cy = (p.y + d.h / 2 - 0.5) * CELL;
      g.position.set(0, cy, cx);
      const view: PartView = { part: p, group: g, kind: d.exterior };
      this.buildPart(view, d.exterior, d.w, d.h, p);
      // Struts from off-spine parts back to the spine.
      if (p.y !== 0 && !(p.y < 0 && p.y + d.h > 0) && d.exterior !== 'panel') {
        const reach = Math.abs(cy) - (d.h * CELL) / 2;
        if (reach > 0.2) {
          const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, reach + SPINE_R * 0.2, 6), this.mats.truss);
          strut.position.set(0, -Math.sign(cy) * ((d.h * CELL) / 2 + reach / 2 - 0.3), 0);
          g.add(strut);
        }
      }
      this.root.add(g);
      this.parts.set(p.uid, view);
    }
    this.length = (maxX - minX) * CELL;
    // Navigation lights at the extremities: red port, green starboard, white strobes.
    const mk = (c: number, pos: [number, number, number]) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6), new THREE.MeshBasicMaterial({ color: c }));
      m.position.set(...pos);
      this.root.add(m);
      this.navLights.push(m);
    };
    mk(0xff2020, [-SPINE_R - 0.1, 0, cellZ(minX) + 2]);
    mk(0x20ff40, [SPINE_R + 0.1, 0, cellZ(minX) + 2]);
    mk(0xffffff, [0, SPINE_R + 0.1, cellZ(maxX) - 2]);
  }

  private buildPart(v: PartView, ext: string, w: number, h: number, p: PlacedPart) {
    const g = v.group;
    const L = w * CELL, H = h * CELL;
    const M = this.mats;
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, pos: [number, number, number] = [0, 0, 0], rot?: [number, number, number]) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(...pos);
      if (rot) m.rotation.set(...rot);
      g.add(m);
      return m;
    };
    const d = def(p.defId);
    switch (ext) {
      case 'module':
      case 'lander': {
        const room = d.room;
        const r = room === 'corridor' ? SPINE_R * 0.6 : SPINE_R;
        const body = add(new THREE.CylinderGeometry(r, r, L - 0.3, 24, 1, true), M.hull, [0, 0, 0], [Math.PI / 2, 0, 0]);
        body.userData.spine = true;
        // Bulkhead rings
        for (const s of [-1, 1]) {
          const ring = add(new THREE.TorusGeometry(r + 0.05, 0.16, 6, 28), M.dark, [0, 0, (s * (L - 0.3)) / 2]);
          ring.userData.spine = true;
        }
        if (room === 'observatory') {
          const dome = add(new THREE.SphereGeometry(r * 0.98, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), M.glass, [0, 0, -L / 2 + 0.2], [-Math.PI / 2, 0, 0]);
          dome.userData.spine = true;
        }
        if (room === 'bridge' || room === 'habitat' || room === 'lab') {
          for (let i = 0; i < w * 3; i++) for (const s of [-1, 1]) {
            const win = add(new THREE.BoxGeometry(0.06, 0.4, 0.6), M.window, [s * (r + 0.01), 0.5, -L / 2 + 0.9 + i * ((L - 1.8) / Math.max(1, w * 3 - 1))]);
            win.userData.spine = true;
          }
        }
        if (room === 'core') {
          add(new THREE.BoxGeometry(r * 1.5, 0.4, L * 0.6), M.gold, [0, r + 0.1, 0]);
        }
        if (ext === 'lander') {
          // Bay doors and the lander peeking out of the ventral hatch.
          add(new THREE.BoxGeometry(r * 1.6, 0.25, L * 0.85), M.dark, [0, -r - 0.05, 0]);
          const lander = new THREE.Group();
          lander.add(new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.6, 2.2, 8), M.gold));
          const legs = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 1.9, 0.2, 8, 1, true), M.truss);
          legs.position.y = -1.2;
          lander.add(legs);
          lander.position.set(0, -r - 1.2, 0);
          g.add(lander);
        }
        break;
      }
      case 'engine': {
        const fusion = d.propellant === 'fusion';
        const bellLen = fusion ? CELL * 1.4 : CELL * 0.9;
        const rOut = fusion ? 2.4 : 1.2;
        const pts: THREE.Vector2[] = [];
        for (let i = 0; i <= 12; i++) {
          const f = i / 12;
          pts.push(new THREE.Vector2(0.35 + (rOut - 0.35) * Math.pow(f, 0.6), f * bellLen));
        }
        const bell = add(new THREE.LatheGeometry(pts, 24), M.nozzle, [0, 0, -bellLen * 0.2], [Math.PI / 2, 0, 0]);
        bell.rotation.x = Math.PI / 2;
        if (fusion) {
          for (let k = 0; k < 3; k++) add(new THREE.TorusGeometry(1.3 + k * 0.45, 0.22, 8, 24), M.gold, [0, 0, 0.6 + k * 1.6]);
          add(new THREE.CylinderGeometry(1.4, 1.6, CELL * 0.8, 16), M.dark, [0, 0, -CELL * 0.4], [Math.PI / 2, 0, 0]);
        } else {
          add(new THREE.SphereGeometry(0.6, 10, 8), M.dark, [0, 0, -CELL * 0.35]);
        }
        const plumeMat = new THREE.MeshBasicMaterial({
          color: fusion ? 0x9fc8ff : d.propellant === 'methalox' ? 0xffa050 : 0x8080ff,
          transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
        });
        const plume = add(new THREE.ConeGeometry(rOut * 0.9, fusion ? 60 : 14, 20, 1, true), plumeMat, [0, 0, bellLen * 0.8 + (fusion ? 30 : 7)], [-Math.PI / 2, 0, 0]);
        plume.visible = false;
        this.plumes.push({ mesh: plume, prop: d.propellant ?? '' });
        break;
      }
      case 'tank':
      case 'sphereTank': {
        if (ext === 'sphereTank') { add(new THREE.SphereGeometry(Math.min(L, H) * 0.42, 16, 12), M.gold); break; }
        const vertical = H > L;
        const r = Math.min(L, H) * 0.4;
        const len = Math.max(L, H) - 2 * r - 0.3;
        const cap = add(new THREE.CapsuleGeometry(r, Math.max(len, 0.01), 6, 16), p.defId === 'heatsink' ? M.dark : M.white);
        if (!vertical) cap.rotation.x = Math.PI / 2;
        if (p.defId === 'tank-fusion') add(new THREE.CylinderGeometry(r + 0.05, r + 0.05, 0.3, 16), M.gold, [0, 0, 0], vertical ? undefined : [Math.PI / 2, 0, 0]);
        break;
      }
      case 'radiator': {
        const high = p.defId === 'rad-high';
        const mat = new THREE.MeshStandardMaterial({
          map: radiatorTexture(), metalness: 0.2, roughness: 0.7, side: THREE.DoubleSide,
          emissive: new THREE.Color(1, 0.25, 0.05), emissiveIntensity: 0,
        });
        // Fins stand in the ship's Y–Z plane, which the attitude law keeps containing the
        // star: they are always edge-on to it and radiate from both faces.
        const out = Math.sign(g.position.y) || 1;
        const span = H * 1.8;
        add(new THREE.BoxGeometry(0.06, span, L * 0.92), mat, [0, out * span * 0.2, 0]);
        add(new THREE.BoxGeometry(0.25, span, 0.25), M.truss, [0, out * span * 0.2, -L * 0.46]);
        add(new THREE.BoxGeometry(0.25, span, 0.25), M.truss, [0, out * span * 0.2, L * 0.46]);
        this.radiators.push({ mat, high });
        break;
      }
      case 'panel': {
        const wing = new THREE.Group();
        const span = H * 3;
        for (const s of [-1, 1]) {
          const m = new THREE.Mesh(new THREE.BoxGeometry(span, 0.05, L * 0.95), M.solar);
          m.position.x = s * (span / 2 + 0.6);
          wing.add(m);
        }
        wing.add(new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, span * 2 + 1.2, 6).rotateZ(Math.PI / 2), M.truss));
        g.add(wing);
        this.solarWings.push(wing);
        break;
      }
      case 'dish': {
        const r = Math.min(L, H) * 0.75;
        const pts: THREE.Vector2[] = [];
        for (let i = 0; i <= 12; i++) { const x = (i / 12) * r; pts.push(new THREE.Vector2(x, (x * x) / (4 * r * 0.45))); }
        const dish = add(new THREE.LatheGeometry(pts, 32), new THREE.MeshStandardMaterial({ color: 0xe9e9e9, metalness: 0.3, roughness: 0.5, side: THREE.DoubleSide }), [0, 0.6, 0]);
        dish.rotation.x = -0.35;
        add(new THREE.CylinderGeometry(0.06, 0.06, r * 0.5, 4), M.truss, [0, 0.6 + r * 0.3, 0.1]);
        add(new THREE.CylinderGeometry(0.3, 0.5, 1.2, 8), M.dark, [0, -0.3, 0]);
        break;
      }
      case 'telescope': {
        const r = p.defId === 'scope-optical' ? 1.3 : 0.5;
        const len = p.defId === 'scope-optical' ? H * 1.1 : CELL * 0.8;
        add(new THREE.CylinderGeometry(r, r, len, 20, 1, true), M.white, [0, 0, -len * 0.1], [Math.PI / 2, 0, 0]);
        add(new THREE.CircleGeometry(r * 0.95, 20), M.dark, [0, 0, len * 0.38], [0, Math.PI, 0]);
        // Sunshade cut at an angle
        add(new THREE.CylinderGeometry(r * 1.02, r * 1.02, len * 0.25, 20, 1, true, 0, Math.PI), M.gold, [0, 0, -len * 0.62], [Math.PI / 2, 0, 0]);
        break;
      }
      case 'truss': {
        const s = CELL * 0.45;
        for (const a of [-1, 1]) for (const b of [-1, 1]) add(new THREE.CylinderGeometry(0.12, 0.12, L, 5), M.truss, [a * s, b * s, 0], [Math.PI / 2, 0, 0]);
        for (let i = 0; i < 3; i++) {
          const z = -L / 2 + (i + 0.5) * (L / 3);
          for (const a of [-1, 1]) {
            add(new THREE.CylinderGeometry(0.08, 0.08, 2 * s * 1.41, 4), M.truss, [a * s, 0, z], [0.785 * (i % 2 ? 1 : -1), 0, 0]);
            add(new THREE.CylinderGeometry(0.08, 0.08, 2 * s * 1.41, 4), M.truss, [0, a * s, z], [0, 0, Math.PI / 2 + 0.785]);
          }
        }
        break;
      }
      case 'reactor': {
        add(new THREE.CylinderGeometry(1.4, 1.4, L * 0.8, 16), M.dark, [0, 0, 0], [Math.PI / 2, 0, 0]);
        add(new THREE.ConeGeometry(3.2, 1.6, 20, 1, true), M.white, [0, 0, -L * 0.45], [-Math.PI / 2, 0, 0]);
        add(new THREE.CircleGeometry(3.2, 20), M.white, [0, 0, -L * 0.45 + 0.8], [0, Math.PI, 0]);
        break;
      }
      case 'drive': {
        const ringMat = new THREE.MeshStandardMaterial({ color: 0x3a4250, metalness: 0.85, roughness: 0.25, emissive: new THREE.Color(0.3, 0.6, 1.0), emissiveIntensity: 0.05 });
        const R = H * 0.55;
        for (const z of [-L * 0.25, L * 0.25]) add(new THREE.TorusGeometry(R, 0.55, 12, 48), ringMat, [0, 0, z]);
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          add(new THREE.BoxGeometry(0.5, 0.5, L * 0.7), M.gold, [Math.cos(a) * R, Math.sin(a) * R, 0]);
          add(new THREE.CylinderGeometry(0.12, 0.12, R - SPINE_R * 0.6, 4), M.truss, [Math.cos(a) * (R + SPINE_R * 0.6) / 2, Math.sin(a) * (R + SPINE_R * 0.6) / 2, 0], [0, 0, a + Math.PI / 2]);
        }
        add(new THREE.CylinderGeometry(SPINE_R * 0.6, SPINE_R * 0.6, L, 16), M.dark, [0, 0, 0], [Math.PI / 2, 0, 0]);
        this.driveRing = ringMat;
        break;
      }
      case 'boom': {
        add(new THREE.CylinderGeometry(0.06, 0.06, 12, 5), M.truss, [0, 6, 0]);
        add(new THREE.BoxGeometry(0.4, 0.4, 0.4), M.gold, [0, 12, 0]);
        add(new THREE.BoxGeometry(0.6, 0.4, 0.6), M.dark, [0, 0, 0]);
        break;
      }
      case 'antenna': {
        const r = 1.4;
        const pts: THREE.Vector2[] = [];
        for (let i = 0; i <= 8; i++) { const x = (i / 8) * r; pts.push(new THREE.Vector2(x, (x * x) / (4 * r * 0.4))); }
        const dish = add(new THREE.LatheGeometry(pts, 20), new THREE.MeshStandardMaterial({ color: 0xf0f0f0, side: THREE.DoubleSide, roughness: 0.6 }), [0, 1.2, 0]);
        dish.rotation.x = -0.6;
        add(new THREE.CylinderGeometry(0.1, 0.1, 1.4, 6), M.truss, [0, 0.4, 0]);
        break;
      }
      case 'box':
      default: {
        const box = add(new THREE.BoxGeometry(CELL * 0.75, H * 0.7, L * 0.8), p.defId === 'shield-plate' ? M.white : M.gold);
        if (p.defId === 'cargo' || p.defId === 'probe-launcher' || p.defId === 'rtg') box.material = M.dark;
        if (p.defId === 'rtg') for (let i = 0; i < 6; i++) add(new THREE.BoxGeometry(0.05, H * 0.6, 0.8), M.truss, [Math.cos(i) * 1.6, 0, Math.sin(i) * 1.6], [0, i, 0]);
        break;
      }
    }
    v.group.traverse((o) => { o.userData.partUid = p.uid; });
  }

  /** Hide the pressurised spine when walking inside (the interior replaces it). */
  setInterior(inside: boolean) {
    this.root.traverse((o) => { if (o.userData.spine) o.visible = !inside; });
  }

  /**
   * Per-frame animation: solar wings track the star, radiators glow with the
   * coolant loop temperature, the drive torus brightens while charging,
   * plumes burn when an engine fires, damaged parts darken.
   */
  update(opts: { sunLocal: THREE.Vector3; ship: ShipState; coolantT: number; chargeFrac: number; burning?: string; time: number; jumping: boolean }) {
    const sun = opts.sunLocal.clone().normalize();
    for (const w of this.solarWings) {
      // Wing normal (local +Y of the wing) should face the star; rotate about the ship's X axis.
      w.rotation.x = Math.atan2(sun.z, sun.y);
    }
    const T = opts.coolantT;
    for (const r of this.radiators) {
      const glowT = r.high ? Math.max(0, (T + 700 - 900) / 800) : Math.max(0, (T - 650) / 500);
      r.mat.emissiveIntensity = Math.min(3, glowT * glowT * 2);
    }
    if (this.driveRing) {
      const pulse = 0.6 + 0.4 * Math.sin(opts.time * (2 + opts.chargeFrac * 10));
      this.driveRing.emissiveIntensity = opts.jumping ? 4 : 0.05 + opts.chargeFrac * 2.5 * pulse;
    }
    for (const p of this.plumes) {
      const on = !!opts.burning && (opts.burning === p.prop || (opts.burning === 'fusion' && p.prop === 'fusion'));
      p.mesh.visible = on;
      if (on) {
        (p.mesh.material as THREE.MeshBasicMaterial).opacity = 0.5 + 0.15 * Math.sin(opts.time * 40);
        p.mesh.scale.set(1 + 0.05 * Math.sin(opts.time * 31), 1, 1 + 0.05 * Math.sin(opts.time * 27));
      }
    }
    const blink = Math.sin(opts.time * 3) > 0.6;
    for (const l of this.navLights) l.visible = blink;
    for (const [uid, v] of this.parts) {
      const st = opts.ship.parts[uid];
      if (!st) continue;
      const dead = st.failure === 'offline' ? 1 : st.failure === 'degraded' ? 0.5 : 0;
      v.group.userData.damage = dead;
    }
  }

  partGroup(uid: string): THREE.Group | undefined { return this.parts.get(uid)?.group; }
}

/**
 * The walkable interior, generated from the pressurised modules of the
 * current design. Each room type gets its furniture and working consoles
 * whose screens show live data; consoles open the matching station panel.
 * Ship frame: bow = −Z, floor at y = FLOOR_Y.
 */
import * as THREE from 'three';
import type { DesignStats } from '../ship/design';
import type { RoomType } from '../ship/components';
import { CELL, cellZ } from './shipModel';
import { floorTexture, screenCanvas, wallTexture } from './textures';
import { EliasModel } from './eliasModel';

export const FLOOR_Y = -1.25;
export const CEIL_Y = 1.25;
export const EYE = 1.62;

export interface Room { uid: string; room: RoomType; z0: number; z1: number; half: number }

export interface Interactable {
  id: string;
  panel: string;
  label: string;
  object: THREE.Object3D;
  pos: THREE.Vector3;
  roomUid: string;
}

export interface Screen { kind: string; tex: THREE.CanvasTexture; g: CanvasRenderingContext2D; w: number; h: number; mesh: THREE.Mesh; lastDraw: number }

export type ScreenPainter = (kind: string, g: CanvasRenderingContext2D, w: number, h: number, time: number) => void;

const ROOM_NAMES: Record<RoomType, string> = {
  bridge: 'Command Deck', lab: 'Science Laboratory', observatory: 'Observation Deck', engineering: 'Engineering Bay', habitat: 'Habitation',
  core: 'Computer Core', fab: 'Fabrication Shop', airlock: 'Airlock', hangar: 'Lander Bay', corridor: 'Corridor', shelter: 'Storm Shelter',
};

export class Interior {
  root = new THREE.Group();
  rooms: Room[] = [];
  interactables: Interactable[] = [];
  screens: Screen[] = [];
  elias = new EliasModel();
  private leds?: THREE.InstancedMesh;
  private ledPhase: number[] = [];
  private key = '';
  private mats = {
    wall: new THREE.MeshStandardMaterial({ map: wallTexture(), roughness: 0.8, metalness: 0.05, side: THREE.DoubleSide }),
    floor: new THREE.MeshStandardMaterial({ map: floorTexture(), roughness: 0.6, metalness: 0.4 }),
    ceil: new THREE.MeshStandardMaterial({ color: 0xc9ccd0, roughness: 0.9 }),
    lightStrip: new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xf4f0ff, emissiveIntensity: 0.9 }),
    frame: new THREE.MeshStandardMaterial({ color: 0x4a5058, metalness: 0.7, roughness: 0.35 }),
    desk: new THREE.MeshStandardMaterial({ color: 0x30353c, metalness: 0.5, roughness: 0.4 }),
    accent: new THREE.MeshStandardMaterial({ color: 0xd08a2a, metalness: 0.3, roughness: 0.5 }),
    fabric: new THREE.MeshStandardMaterial({ color: 0x3d4a5c, roughness: 0.95 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x9fc4ff, transparent: true, opacity: 0.08, metalness: 1, roughness: 0, depthWrite: false }),
    plant: new THREE.MeshStandardMaterial({ color: 0x3f7f3a, roughness: 0.9 }),
    white: new THREE.MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.5 }),
    rack: new THREE.MeshStandardMaterial({ color: 0x1b1e23, metalness: 0.6, roughness: 0.4 }),
  };

  constructor(private lights: boolean) {
    this.root.add(this.elias.root);
  }

  setLights(on: boolean) { if (on !== this.lights) { this.lights = on; this.key = ''; } }

  sync(stats: DesignStats) {
    const key = stats.rooms.map((r) => `${r.uid}:${r.room}:${r.x}:${r.w}`).join('|') + this.lights;
    if (key === this.key) return;
    this.key = key;
    this.build(stats);
  }

  private clear() {
    for (const c of [...this.root.children]) {
      if (c === this.elias.root) continue;
      this.root.remove(c);
      c.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose(); });
    }
    for (const s of this.screens) s.tex.dispose();
    this.rooms = [];
    this.interactables = [];
    this.screens = [];
    this.leds = undefined;
    this.ledPhase = [];
  }

  private build(stats: DesignStats) {
    this.clear();
    for (const r of stats.rooms) {
      const half = r.room === 'corridor' ? 0.85 : 1.9;
      this.rooms.push({ uid: r.uid, room: r.room, z0: cellZ(r.x), z1: cellZ(r.x + r.w), half });
    }
    const H = CEIL_Y - FLOOR_Y;
    this.rooms.forEach((room, i) => {
      const g = new THREE.Group();
      const len = room.z1 - room.z0;
      const zc = (room.z0 + room.z1) / 2;
      g.position.z = zc;
      const W = room.half * 2;
      const floorTex = this.mats.floor.map!;
      floorTex.repeat.set(W / 2, len / 2);
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, len), this.mats.floor);
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = FLOOR_Y;
      floor.userData.floor = true;
      g.add(floor);
      const glassy = room.room === 'observatory';
      const ceil = new THREE.Mesh(new THREE.PlaneGeometry(W, len), glassy ? this.mats.glass : this.mats.ceil);
      ceil.rotation.x = Math.PI / 2;
      ceil.position.y = CEIL_Y;
      g.add(ceil);
      for (const s of [-1, 1]) {
        if (glassy) {
          const glass = new THREE.Mesh(new THREE.PlaneGeometry(len, H), this.mats.glass);
          glass.rotation.y = s * Math.PI / 2;
          glass.position.set(s * room.half, 0, 0);
          g.add(glass);
          for (let k = 0; k <= 4; k++) {
            const mull = new THREE.Mesh(new THREE.BoxGeometry(0.08, H, 0.08), this.mats.frame);
            mull.position.set(s * room.half, 0, -len / 2 + (k * len) / 4);
            g.add(mull);
          }
          const rib = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, len), this.mats.frame);
          rib.position.set(s * room.half, CEIL_Y, 0);
          g.add(rib);
        } else {
          const wall = new THREE.Mesh(new THREE.PlaneGeometry(len, H), this.mats.wall);
          wall.rotation.y = -s * Math.PI / 2;
          wall.position.set(s * room.half, 0, 0);
          g.add(wall);
          // Portholes in habitable rooms.
          if (room.room === 'habitat' || room.room === 'bridge' || room.room === 'lab') {
            for (let k = 0; k < Math.floor(len / 2.6); k++) {
              const ring = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.04, 6, 20), this.mats.frame);
              ring.rotation.y = Math.PI / 2;
              ring.position.set(s * (room.half - 0.01), 0.45, -len / 2 + 1.3 + k * 2.6);
              g.add(ring);
              const glass = new THREE.Mesh(new THREE.CircleGeometry(0.21, 20), new THREE.MeshBasicMaterial({ color: 0x000000 }));
              glass.rotation.y = -s * Math.PI / 2;
              glass.position.copy(ring.position).x -= s * 0.005;
              glass.userData.porthole = true;
              g.add(glass);
            }
          }
        }
        // Handrail
        const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, len - 0.4, 6), this.mats.frame);
        rail.rotation.x = Math.PI / 2;
        rail.position.set(s * (room.half - 0.08), -0.2, 0);
        g.add(rail);
      }
      // Ceiling light strip
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.03, len - 0.6), this.mats.lightStrip);
      strip.position.y = CEIL_Y - 0.02;
      if (!glassy) g.add(strip);
      if (this.lights) {
        const pl = new THREE.PointLight(room.room === 'core' ? 0x9fc8ff : room.room === 'engineering' ? 0xffd8a8 : 0xfff4e8, glassy ? 0.4 : 1.5, Math.max(len, 5) * 1.4, 1.6);
        pl.position.set(0, CEIL_Y - 0.3, 0);
        g.add(pl);
      }
      this.root.add(g);
      // Bulkhead at the forward end of this room (shared with the previous room).
      const prev = this.rooms[i - 1];
      this.bulkhead(room.z0, Math.max(room.half, prev?.half ?? room.half), !!prev, i === 0 && room.room === 'observatory');
      if (i === this.rooms.length - 1) this.bulkhead(room.z1, room.half, false, false, true);
      this.furnish(room, g);
      // Room sign over the door
      const sign = screenCanvas(256, 48);
      sign.g.fillStyle = '#1a1e24'; sign.g.fillRect(0, 0, 256, 48);
      sign.g.fillStyle = '#e7b85a'; sign.g.font = 'bold 24px system-ui, sans-serif'; sign.g.textAlign = 'center';
      sign.g.fillText(ROOM_NAMES[room.room].toUpperCase(), 128, 32);
      sign.tex.needsUpdate = true;
      const sm = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.22), new THREE.MeshBasicMaterial({ map: sign.tex }));
      sm.position.set(0, 1.0, -len / 2 + 0.02);
      g.add(sm);
    });
    this.buildLeds();
    const core = this.rooms.find((r) => r.room === 'core') ?? this.rooms[0];
    if (core) this.elias.place(new THREE.Vector3(0.9, FLOOR_Y, (core.z0 + core.z1) / 2));
  }

  /** A wall across the spine at z, with a door if `door`. */
  private bulkhead(z: number, half: number, door: boolean, open: boolean, aft = false) {
    if (open) return; // the observatory's bow is the glass dome
    const H = CEIL_Y - FLOOR_Y;
    const shape = new THREE.Shape();
    shape.moveTo(-half, FLOOR_Y); shape.lineTo(half, FLOOR_Y); shape.lineTo(half, CEIL_Y); shape.lineTo(-half, CEIL_Y); shape.lineTo(-half, FLOOR_Y);
    if (door) {
      const hole = new THREE.Path();
      hole.moveTo(-0.55, FLOOR_Y); hole.lineTo(0.55, FLOOR_Y); hole.lineTo(0.55, FLOOR_Y + 2.05); hole.lineTo(-0.55, FLOOR_Y + 2.05); hole.lineTo(-0.55, FLOOR_Y);
      shape.holes.push(hole);
    }
    const wall = new THREE.Mesh(new THREE.ShapeGeometry(shape), this.mats.wall);
    wall.position.z = z;
    this.root.add(wall);
    if (door) {
      const frame = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.12, 0.3), this.mats.accent);
      frame.position.set(0, FLOOR_Y + 2.1, z);
      this.root.add(frame);
      for (const s of [-1, 1]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, 2.1, 0.3), this.mats.frame);
        post.position.set(s * 0.6, FLOOR_Y + 1.05, z);
        this.root.add(post);
      }
    }
    if (aft) {
      const hatch = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 0.08, 24), this.mats.frame);
      hatch.rotation.x = Math.PI / 2;
      hatch.position.set(0, 0, z - 0.05);
      this.root.add(hatch);
      void H;
    }
  }

  private console(room: Room, g: THREE.Group, x: number, z: number, yaw: number, panel: string, label: string, screen: string, big = false) {
    const c = new THREE.Group();
    c.position.set(x, FLOOR_Y, z);
    c.rotation.y = yaw;
    const desk = new THREE.Mesh(new THREE.BoxGeometry(big ? 1.4 : 0.9, 0.08, 0.55), this.mats.desk);
    desk.position.y = 0.9;
    c.add(desk);
    const base = new THREE.Mesh(new THREE.BoxGeometry(big ? 1.2 : 0.7, 0.86, 0.4), this.mats.frame);
    base.position.set(0, 0.43, -0.05);
    c.add(base);
    const sw = big ? 1.3 : 0.8, sh = big ? 0.7 : 0.5;
    const sc = screenCanvas(big ? 640 : 512, big ? 344 : 320);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(sw, sh), new THREE.MeshBasicMaterial({ map: sc.tex, toneMapped: false }));
    // The user stands on the console's local +Z side; the screen faces them.
    mesh.position.set(0, 0.95 + sh / 2 + 0.08, -0.15);
    mesh.rotation.x = -0.18;
    c.add(mesh);
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(sw + 0.06, sh + 0.06, 0.04), this.mats.desk);
    bezel.position.copy(mesh.position);
    bezel.position.z -= 0.025;
    bezel.rotation.x = mesh.rotation.x;
    c.add(bezel);
    g.add(c);
    this.screens.push({ kind: screen, tex: sc.tex, g: sc.g, w: sc.c.width, h: sc.c.height, mesh, lastDraw: -1 });
    const pos = new THREE.Vector3(x, FLOOR_Y + 1.1, z + g.position.z);
    this.interactables.push({ id: `${room.uid}:${panel}`, panel, label, object: c, pos, roomUid: room.uid });
  }

  private seat(g: THREE.Group, x: number, z: number, yaw: number) {
    const s = new THREE.Group();
    s.position.set(x, FLOOR_Y, z);
    s.rotation.y = yaw;
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.1, 0.5), this.mats.fabric);
    seat.position.y = 0.5;
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.7, 0.1), this.mats.fabric);
    back.position.set(0, 0.85, 0.25);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.06, 0.5, 8), this.mats.frame);
    post.position.y = 0.25;
    s.add(seat, back, post);
    g.add(s);
  }

  /** Room-specific furniture and consoles. Consoles face the room centre-line. */
  private furnish(room: Room, g: THREE.Group) {
    const len = room.z1 - room.z0;
    const h = room.half;
    const zf = -len / 2, za = len / 2;
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, p: [number, number, number], r?: [number, number, number]) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(p[0], p[1], p[2]);
      if (r) m.rotation.set(r[0], r[1], r[2]);
      g.add(m);
      return m;
    };
    const L = Math.PI / 2; // console on the port wall faces +X
    switch (room.room) {
      case 'bridge':
        this.console(room, g, -h + 0.45, zf + 1.6, L, 'nav', 'Navigation', 'nav', true);
        this.console(room, g, h - 0.45, zf + 1.6, -L, 'comms', 'Communications', 'comms');
        this.console(room, g, h - 0.45, za - 1.6, -L, 'ship', 'Ship status', 'power');
        this.console(room, g, -h + 0.45, za - 1.6, L, 'story', 'Mission log', 'mission');
        this.seat(g, -0.5, zf + 1.6, -L);
        this.seat(g, 0.5, zf + 1.6, L);
        break;
      case 'observatory':
        this.console(room, g, 0, zf + 1.4, 0, 'science', 'Telescope control', 'sky', true);
        add(new THREE.BoxGeometry(1.6, 0.45, 0.5), this.mats.fabric, [0, FLOOR_Y + 0.22, za - 0.8]);
        break;
      case 'lab':
        this.console(room, g, -h + 0.45, zf + 1.4, L, 'science', 'Analysis workstation', 'residuals', true);
        this.console(room, g, h - 0.45, zf + 1.4, -L, 'samples', 'Sample analyzer', 'spectrum');
        this.console(room, g, h - 0.45, za - 1.4, -L, 'programs', 'Programming terminal', 'code');
        this.console(room, g, -h + 0.45, za - 1.4, L, 'hypotheses', 'Hypothesis board', 'hypotheses');
        add(new THREE.BoxGeometry(1.2, 0.06, 0.6), this.mats.white, [0, FLOOR_Y + 0.92, 0]);
        add(new THREE.BoxGeometry(0.2, 0.25, 0.2), this.mats.desk, [0.3, FLOOR_Y + 1.07, 0]);
        add(new THREE.CylinderGeometry(0.05, 0.05, 0.2, 10), this.mats.glass, [-0.3, FLOOR_Y + 1.05, 0.1]);
        break;
      case 'core': {
        for (const s of [-1, 1]) for (let k = 0; k < Math.max(1, Math.floor(len / 0.9) - 1); k++) {
          add(new THREE.BoxGeometry(0.6, 2.2, 0.7), this.mats.rack, [s * (h - 0.35), FLOOR_Y + 1.1, zf + 0.6 + k * 0.85]);
        }
        this.console(room, g, 0, za - 0.6, Math.PI, 'elias', 'ELIAS cradle', 'elias');
        break;
      }
      case 'habitat':
        for (let k = 0; k < 2; k++) {
          add(new THREE.BoxGeometry(0.9, 0.15, 2.0), this.mats.fabric, [h - 0.5, FLOOR_Y + 0.45 + k * 1.0, zf + 1.4]);
          add(new THREE.BoxGeometry(0.9, 0.04, 2.0), this.mats.frame, [h - 0.5, FLOOR_Y + 0.36 + k * 1.0, zf + 1.4]);
        }
        add(new THREE.CylinderGeometry(0.5, 0.5, 0.05, 20), this.mats.white, [-0.6, FLOOR_Y + 0.75, za - 1.6]);
        add(new THREE.CylinderGeometry(0.05, 0.05, 0.75, 8), this.mats.frame, [-0.6, FLOOR_Y + 0.37, za - 1.6]);
        this.seat(g, -0.6, za - 0.9, 0);
        for (let k = 0; k < 4; k++) {
          add(new THREE.CylinderGeometry(0.12, 0.09, 0.2, 10), this.mats.accent, [-h + 0.25, FLOOR_Y + 1.0, zf + 0.6 + k * 0.5]);
          add(new THREE.IcosahedronGeometry(0.16, 1), this.mats.plant, [-h + 0.25, FLOOR_Y + 1.22, zf + 0.6 + k * 0.5]);
        }
        this.console(room, g, -h + 0.45, zf + 1.0, L, 'journal', 'Personal terminal', 'messages');
        break;
      case 'fab':
        add(new THREE.BoxGeometry(1.0, 1.4, 0.9), this.mats.frame, [-h + 0.6, FLOOR_Y + 0.7, 0]);
        add(new THREE.BoxGeometry(0.7, 0.5, 0.05), this.mats.glass, [-h + 1.11, FLOOR_Y + 0.9, 0], [0, L, 0]);
        this.console(room, g, h - 0.45, 0, -L, 'fab', 'Fabricator', 'fab');
        break;
      case 'airlock':
        // EVA suit on its rack
        add(new THREE.CapsuleGeometry(0.22, 0.6, 6, 12), this.mats.white, [-h + 0.35, FLOOR_Y + 1.1, 0]);
        add(new THREE.SphereGeometry(0.17, 16, 12), this.mats.white, [-h + 0.35, FLOOR_Y + 1.72, 0]);
        add(new THREE.CircleGeometry(0.12, 16), new THREE.MeshStandardMaterial({ color: 0x111111, metalness: 1, roughness: 0.05, emissive: 0x332200 }), [-h + 0.52, FLOOR_Y + 1.72, 0], [0, L, 0]);
        this.console(room, g, h - 0.45, 0, -L, 'surface', 'EVA & landing', 'surface');
        break;
      case 'hangar':
        add(new THREE.CylinderGeometry(0.9, 1.4, 2.0, 8), this.mats.accent, [-0.4, FLOOR_Y + 1.0, 0]);
        add(new THREE.BoxGeometry(0.8, 0.5, 1.4), this.mats.white, [1.1, FLOOR_Y + 0.4, za - 1.2]);
        for (const dx of [-0.35, 0.35]) for (const dz of [-0.5, 0.5]) add(new THREE.CylinderGeometry(0.16, 0.16, 0.1, 12), this.mats.rack, [1.1 + dx, FLOOR_Y + 0.16, za - 1.2 + dz], [0, 0, L]);
        this.console(room, g, h - 0.45, zf + 1.0, -L, 'installations', 'Deployment control', 'installs');
        break;
      case 'engineering':
        this.console(room, g, -h + 0.45, zf + 1.6, L, 'engineering', 'Engineering', 'power', true);
        this.console(room, g, h - 0.45, zf + 1.6, -L, 'shipyard', 'Refit planner', 'design');
        this.console(room, g, 0, za - 0.6, Math.PI, 'drive', 'Drive control', 'drive', true);
        for (let k = 0; k < 3; k++) add(new THREE.CylinderGeometry(0.12, 0.12, len - 1, 10), this.mats.accent, [h - 0.2, CEIL_Y - 0.2 - k * 0.3, 0], [L, 0, 0]);
        break;
      case 'shelter':
        for (let k = 0; k < 3; k++) add(new THREE.BoxGeometry(0.8, 0.12, 1.9), this.mats.fabric, [0, FLOOR_Y + 0.4 + k * 0.75, 0]);
        break;
      default:
        break;
    }
  }

  private buildLeds() {
    const core = this.rooms.filter((r) => r.room === 'core');
    if (!core.length) return;
    const n = 160 * core.length;
    const geo = new THREE.BoxGeometry(0.03, 0.015, 0.01);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    this.leds = new THREE.InstancedMesh(geo, mat, n);
    const m = new THREE.Matrix4();
    let i = 0;
    for (const r of core) {
      const len = r.z1 - r.z0;
      for (let k = 0; k < n / core.length; k++, i++) {
        const s = k % 2 ? 1 : -1;
        const z = r.z0 + 0.3 + ((k * 0.618) % 1) * (len - 0.6);
        const y = FLOOR_Y + 0.2 + ((k * 0.382) % 1) * 1.9;
        m.makeTranslation(s * (r.half - 0.7), y, z);
        if (s > 0) m.multiply(new THREE.Matrix4().makeRotationY(Math.PI));
        this.leds.setMatrixAt(i, m);
        this.ledPhase.push(Math.random() * 10);
      }
    }
    this.root.add(this.leds);
  }

  roomAt(x: number, z: number, margin = 0.25): Room | undefined {
    return this.rooms.find((r) => z >= r.z0 && z <= r.z1 && Math.abs(x) <= r.half - margin);
  }

  roomByUid(uid: string): Room | undefined { return this.rooms.find((r) => r.uid === uid); }

  /**
   * Collision: stay inside rooms; cross a bulkhead only through its door.
   * Returns the corrected position.
   */
  move(from: THREE.Vector3, to: THREE.Vector3): THREE.Vector3 {
    const out = to.clone();
    const r0 = this.roomAt(from.x, from.z, 0.2) ?? this.rooms[0];
    if (!r0) return out;
    const r1 = this.roomAt(out.x, out.z, 0.2);
    if (r1 && (r1 === r0 || Math.abs(out.x) < 0.45)) return out;
    // Slide along walls inside the current room.
    out.x = Math.max(-r0.half + 0.2, Math.min(r0.half - 0.2, out.x));
    const atDoor = Math.abs(out.x) < 0.45;
    const first = this.rooms[0], last = this.rooms[this.rooms.length - 1];
    if (!atDoor || out.z < first.z0 + 0.25 || out.z > last.z1 - 0.25) out.z = Math.max(r0.z0 + 0.25, Math.min(r0.z1 - 0.25, out.z));
    return out;
  }

  spawnPoint(): THREE.Vector3 {
    const b = this.rooms.find((r) => r.room === 'bridge') ?? this.rooms[0];
    return new THREE.Vector3(0, FLOOR_Y, b ? (b.z0 + b.z1) / 2 + 0.8 : 0);
  }

  /** The point ELIAS walks to for a task. */
  stationFor(kind: string, roomUid?: string): { p: THREE.Vector3; facing: number | null } {
    const pick = (t: RoomType) => this.rooms.find((r) => r.room === t);
    let room: Room | undefined = roomUid ? this.roomByUid(roomUid) : undefined;
    if (!room) {
      if (kind === 'calibrate' || kind === 'analyze') room = pick('lab');
      else if (kind === 'console' || kind === 'jump-control') room = kind === 'jump-control' ? pick('engineering') : pick('bridge');
      else if (kind === 'repair' || kind === 'inspect') room = pick('engineering');
      else room = pick('core');
    }
    room = room ?? this.rooms[0];
    const zc = (room.z0 + room.z1) / 2;
    return { p: new THREE.Vector3(room.half > 1 ? 0.8 : 0, FLOOR_Y, zc), facing: room.half > 1 ? -Math.PI / 2 : null };
  }

  update(time: number, painter: ScreenPainter, viewer: THREE.Vector3) {
    if (this.leds) {
      const c = new THREE.Color();
      for (let i = 0; i < this.ledPhase.length; i++) {
        const on = Math.sin(time * (1.5 + (i % 7)) + this.ledPhase[i]) > 0.2;
        c.setHex(on ? (i % 5 === 0 ? 0xffb030 : 0x40ff90) : 0x0a2010);
        this.leds.setColorAt(i, c);
      }
      if (this.leds.instanceColor) this.leds.instanceColor.needsUpdate = true;
    }
    // Repaint nearby screens a few times a second.
    for (const s of this.screens) {
      const wp = s.mesh.getWorldPosition(new THREE.Vector3());
      const near = wp.distanceTo(viewer) < 9;
      const every = near ? 0.4 : 3;
      if (time - s.lastDraw < every) continue;
      s.lastDraw = time;
      painter(s.kind, s.g, s.w, s.h, time);
      s.tex.needsUpdate = true;
    }
  }
}

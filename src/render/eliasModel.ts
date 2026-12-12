/**
 * ELIAS's robot body: a slender articulated frame with a visor whose colour
 * follows his mood, procedural walk cycle, tool-arm motion while working and
 * a flicker when his lattice processors lose sync. After his death the body
 * stays where it fell, visor dark.
 */
import * as THREE from 'three';

const MOOD_COLORS: Record<string, number> = {
  curious: 0x6fd0ff,
  content: 0x7dffb0,
  concerned: 0xffc060,
  unsettled: 0xff7a5a,
  resolved: 0xd8e4ff,
};

export class EliasModel {
  root = new THREE.Group();
  private visorMat: THREE.MeshStandardMaterial;
  private chestMat: THREE.MeshStandardMaterial;
  private head = new THREE.Group();
  private torso = new THREE.Group();
  private armL = new THREE.Group();
  private armR = new THREE.Group();
  private foreR = new THREE.Group();
  private legL = new THREE.Group();
  private legR = new THREE.Group();
  private phase = 0;
  private light: THREE.PointLight;
  pos = new THREE.Vector3();
  heading = 0;
  target = new THREE.Vector3();
  facing: number | null = null;
  dead = false;
  private slump = 0;

  constructor() {
    const shell = new THREE.MeshStandardMaterial({ color: 0xe9ecef, metalness: 0.25, roughness: 0.35 });
    const joint = new THREE.MeshStandardMaterial({ color: 0x2a2e35, metalness: 0.8, roughness: 0.3 });
    this.visorMat = new THREE.MeshStandardMaterial({ color: 0x050608, emissive: 0x6fd0ff, emissiveIntensity: 2.2, metalness: 0.9, roughness: 0.1 });
    this.chestMat = new THREE.MeshStandardMaterial({ color: 0x050608, emissive: 0x6fd0ff, emissiveIntensity: 1.0 });
    const mesh = (g: THREE.BufferGeometry, m: THREE.Material, p: [number, number, number], parent: THREE.Object3D) => {
      const o = new THREE.Mesh(g, m);
      o.position.set(...p);
      o.castShadow = true;
      parent.add(o);
      return o;
    };
    // Pelvis at 0.95 m
    this.torso.position.y = 0.95;
    mesh(new THREE.CapsuleGeometry(0.17, 0.32, 6, 12), shell, [0, 0.36, 0], this.torso);
    mesh(new THREE.BoxGeometry(0.16, 0.08, 0.02), this.chestMat, [0, 0.42, -0.17], this.torso);
    mesh(new THREE.CylinderGeometry(0.13, 0.15, 0.12, 12), joint, [0, 0.05, 0], this.torso);
    // Head on a neck
    this.head.position.set(0, 0.78, 0);
    mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.1, 8), joint, [0, -0.05, 0], this.head);
    const skull = mesh(new THREE.SphereGeometry(0.13, 20, 14), shell, [0, 0.08, 0], this.head);
    skull.scale.set(1, 0.92, 1.08);
    const visor = mesh(new THREE.SphereGeometry(0.115, 20, 10, Math.PI * 0.18, Math.PI * 0.64, Math.PI * 0.32, Math.PI * 0.3), this.visorMat, [0, 0.085, -0.025], this.head);
    visor.rotation.y = Math.PI;
    this.torso.add(this.head);
    // Arms
    for (const [arm, s] of [[this.armL, -1], [this.armR, 1]] as [THREE.Group, number][]) {
      arm.position.set(s * 0.24, 0.6, 0);
      mesh(new THREE.SphereGeometry(0.055, 10, 8), joint, [0, 0, 0], arm);
      mesh(new THREE.CapsuleGeometry(0.04, 0.24, 4, 8), shell, [0, -0.17, 0], arm);
      const fore = s > 0 ? this.foreR : new THREE.Group();
      fore.position.set(0, -0.33, 0);
      mesh(new THREE.SphereGeometry(0.04, 8, 6), joint, [0, 0, 0], fore);
      mesh(new THREE.CapsuleGeometry(0.035, 0.22, 4, 8), shell, [0, -0.15, 0], fore);
      mesh(new THREE.BoxGeometry(0.06, 0.08, 0.04), joint, [0, -0.32, 0], fore);
      arm.add(fore);
      this.torso.add(arm);
    }
    // Legs
    for (const [leg, s] of [[this.legL, -1], [this.legR, 1]] as [THREE.Group, number][]) {
      leg.position.set(s * 0.1, 0.95, 0);
      mesh(new THREE.SphereGeometry(0.06, 10, 8), joint, [0, 0, 0], leg);
      mesh(new THREE.CapsuleGeometry(0.05, 0.36, 4, 8), shell, [0, -0.24, 0], leg);
      mesh(new THREE.CapsuleGeometry(0.045, 0.34, 4, 8), shell, [0, -0.66, 0], leg);
      mesh(new THREE.BoxGeometry(0.1, 0.05, 0.2), joint, [0, -0.92, -0.04], leg);
      this.root.add(leg);
    }
    this.root.add(this.torso);
    this.light = new THREE.PointLight(0x6fd0ff, 0.6, 2.5, 2);
    this.light.position.set(0, 1.85, -0.2);
    this.root.add(this.light);
  }

  /** Place instantly (e.g. on rebuild). */
  place(p: THREE.Vector3) { this.pos.copy(p); this.target.copy(p); this.root.position.copy(p); }

  update(dt: number, s: { mood: string; glitch: number; working: boolean; time: number; alive: boolean; floorY: number }) {
    this.dead = !s.alive;
    const col = MOOD_COLORS[s.mood] ?? 0x6fd0ff;
    if (this.dead) {
      this.slump = Math.min(1, this.slump + dt * 0.6);
      this.visorMat.emissiveIntensity = Math.max(0, this.visorMat.emissiveIntensity - dt);
      this.chestMat.emissiveIntensity = Math.max(0, this.chestMat.emissiveIntensity - dt);
      this.light.intensity = Math.max(0, this.light.intensity - dt);
      // Seated against the wall, head bowed.
      const k = this.slump;
      this.torso.position.y = 0.95 - 0.6 * k;
      this.torso.rotation.x = 0.35 * k;
      this.head.rotation.x = 0.7 * k;
      this.armL.rotation.set(0.3 * k, 0, -0.15 * k);
      this.armR.rotation.set(0.3 * k, 0, 0.15 * k);
      this.foreR.rotation.x = -0.4 * k;
      this.legL.position.y = this.legR.position.y = 0.95 - 0.6 * k;
      this.legL.rotation.x = this.legR.rotation.x = -1.45 * k;
      this.root.position.set(this.pos.x, s.floorY, this.pos.z);
      return;
    }
    this.slump = 0;
    const flicker = s.glitch > 0.02 && Math.sin(s.time * 70) > 1 - s.glitch * 1.6;
    this.visorMat.emissive.setHex(flicker ? 0xffffff : col);
    this.visorMat.emissiveIntensity = flicker ? 4 : 2.2;
    this.chestMat.emissive.setHex(col);
    this.chestMat.emissiveIntensity = 0.7 + 0.3 * Math.sin(s.time * 1.5);
    this.light.color.setHex(col);
    this.light.intensity = 0.6;
    // Walk toward the target point.
    const to = new THREE.Vector3(this.target.x - this.pos.x, 0, this.target.z - this.pos.z);
    const d = to.length();
    const walking = d > 0.08;
    if (walking) {
      const step = Math.min(d, dt * 1.25);
      to.normalize();
      this.pos.addScaledVector(to, step);
      const want = Math.atan2(-to.x, -to.z);
      this.heading = lerpAngle(this.heading, want, Math.min(1, dt * 6));
      this.phase += dt * 7.5;
    } else {
      if (this.facing !== null) this.heading = lerpAngle(this.heading, this.facing, Math.min(1, dt * 3));
      this.phase += (Math.round(this.phase / Math.PI) * Math.PI - this.phase) * Math.min(1, dt * 6);
    }
    const sw = Math.sin(this.phase) * (walking ? 0.5 : 0);
    this.legL.rotation.x = sw;
    this.legR.rotation.x = -sw;
    this.armL.rotation.x = -sw * 0.7;
    const work = s.working && !walking;
    this.armR.rotation.x = work ? -1.1 + 0.15 * Math.sin(s.time * 5) : sw * 0.7;
    this.foreR.rotation.x = work ? -0.6 + 0.2 * Math.sin(s.time * 7.3) : -0.1;
    this.armR.rotation.z = 0;
    this.torso.position.y = 0.95 + Math.abs(Math.cos(this.phase)) * 0.025 * (walking ? 1 : 0);
    this.torso.rotation.x = work ? 0.18 : 0;
    this.head.rotation.x = work ? 0.35 : 0.05 * Math.sin(s.time * 0.5);
    this.head.rotation.y = flicker ? (Math.random() - 0.5) * 0.3 : 0.15 * Math.sin(s.time * 0.31);
    this.legL.position.y = this.legR.position.y = 0.95;
    this.root.position.set(this.pos.x, s.floorY, this.pos.z);
    this.root.rotation.y = this.heading;
  }
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

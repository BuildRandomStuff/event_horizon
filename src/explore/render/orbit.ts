/**
 * A star system in free play, rendered around the Wren: the star, every
 * planet and moon with its atmosphere and rings, the belts, the Asterion,
 * the system's station and a field of asteroids you can mine. Everything is
 * placed relative to the camera (which stays at the origin), so a ship
 * millions of metres from the star still renders without jitter.
 */
import * as THREE from 'three';
import type { Explorer } from '../sim';
import type { Gfx } from '../../render/gfx';
import { SpaceView } from '../../render/space';
import { ShipModel } from '../../render/shipModel';
import { ATMOSPHERE, GLOW, PLANET, RINGS, STAR } from '../../render/shaders';
import { RNG, hash } from '../../core/rng';
import { bodyFrame, planetSpin, type SpaceBody, type SpaceLayout } from '../world';
import { curveValue, stationModel, wrenModel } from './models';

interface BodyView { sb: SpaceBody; group: THREE.Group; mesh: THREE.Mesh; atmo?: THREE.Mesh; rings?: THREE.Mesh }

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpV = new THREE.Vector3();
const tmpS = new THREE.Vector3();

export class OrbitView {
  scene: THREE.Scene;
  camera = new THREE.PerspectiveCamera(66, 1, 0.5, 2e9);
  sky: SpaceView;
  private root = new THREE.Group();
  private layout?: SpaceLayout;
  private star?: THREE.Mesh;
  private glow?: THREE.Mesh;
  private bodies: BodyView[] = [];
  private belts: { pts: THREE.Points }[] = [];
  private station = stationModel();
  private asterion = new ShipModel();
  private asterionQ = new THREE.Quaternion();
  private stationQ = new THREE.Quaternion();
  private rocks?: THREE.InstancedMesh;
  private rockSpin: { axis: THREE.Vector3; rate: number }[] = [];
  private dust: THREE.Points;
  private wren = wrenModel();
  private beam: THREE.Mesh;
  private camQ = new THREE.Quaternion();
  private camPos: [number, number, number] = [0, 0, 0];
  private dockAngle = 0;
  private fill = new THREE.AmbientLight(0x8898b0, 0.7);

  constructor(private gfx: Gfx) {
    this.sky = new SpaceView(gfx);
    this.scene = this.sky.scene;
    this.scene.add(this.root, this.fill);
    this.root.add(this.station.root, this.asterion.root, this.wren.root);
    this.asterion.root.scale.setScalar(3);
    this.wren.legs.visible = false;
    // Space dust that streams past to show speed.
    const pts: number[] = [];
    for (let i = 0; i < 700; i++) pts.push((Math.random() - 0.5) * 400, (Math.random() - 0.5) * 400, (Math.random() - 0.5) * 400);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.dust = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xbfd0e8, size: 0.6, transparent: true, opacity: 0.5, depthWrite: false }));
    this.dust.frustumCulled = false;
    this.scene.add(this.dust);
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 1, 8, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5),
      new THREE.MeshBasicMaterial({ color: 0xffb070, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    this.beam.visible = false;
    this.beam.frustumCulled = false;
    this.scene.add(this.beam);
  }

  setGfx(g: Gfx) { this.gfx = g; this.sky.setGfx(g); this.layout = undefined; }

  // ---------------------------------------------------------------- build
  private build(x: Explorer) {
    const L = x.layout;
    if (this.layout === L) return;
    this.layout = L;
    for (const c of [...this.root.children]) {
      if (c === this.station.root || c === this.asterion.root || c === this.wren.root) continue;
      this.root.remove(c);
      c.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose(); const mat = m.material as THREE.Material | undefined; mat?.dispose?.(); });
    }
    this.bodies = [];
    this.belts = [];
    const seg = Math.max(96, this.gfx.sphereSegments);
    // Star
    const sc = new THREE.Color(...L.starColor);
    this.star = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), new THREE.ShaderMaterial({
      vertexShader: STAR.vertex, fragmentShader: STAR.fragment,
      uniforms: { color: { value: sc }, temperature: { value: x.system.stars[0]?.temperature ?? 5800 }, time: { value: 0 }, seed: { value: (hash(L.systemId) % 1000) / 10 }, intensity: { value: 2.2 }, spots: { value: 0.3 } },
    }));
    this.star.scale.setScalar(L.starRadius);
    this.root.add(this.star);
    this.glow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      vertexShader: GLOW.vertex, fragmentShader: GLOW.fragment,
      uniforms: { color: { value: sc.clone() }, strength: { value: 1.2 }, sizePx: { value: 80 }, viewport: { value: new THREE.Vector2(1, 1) }, spikes: { value: 0.5 } },
      blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
    }));
    this.glow.frustumCulled = false;
    this.glow.renderOrder = 10;
    this.root.add(this.glow);
    this.sky.sunLight.color.copy(sc);
    // Planets and moons
    for (const sb of L.bodies) {
      const b = sb.body;
      const w = x.profile(sb.id);
      const pal = b.palette.map((c) => new THREE.Color(...c));
      while (pal.length < 4) pal.push(pal[pal.length - 1] ?? new THREE.Color(0.5, 0.5, 0.5));
      // Landable worlds take their colours from what you will walk on.
      // (The shader reads pal0 as sea, pal1 lowland, pal2 highland, pal3 peaks.)
      if (sb.landable) {
        pal[0] = w.water ? new THREE.Color(...w.water) : new THREE.Color(...w.ground.low).multiplyScalar(0.6);
        pal[1] = new THREE.Color(...w.ground.low);
        pal[2] = new THREE.Color(...w.ground.high).lerp(new THREE.Color(...w.ground.rock), 0.4);
        pal[3] = new THREE.Color(...(w.terrain.snowLine < 1e5 ? w.ground.snow : w.ground.rock));
      }
      const atm = b.atmosphere;
      const group = new THREE.Group();
      const f = bodyFrame(sb, 0);
      tmpM.makeBasis(tmpV.set(...f.x), tmpS.set(...f.y), new THREE.Vector3(...f.z));
      group.quaternion.setFromRotationMatrix(tmpM);
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, seg, seg / 2), new THREE.ShaderMaterial({
        vertexShader: PLANET.vertex, fragmentShader: PLANET.fragment,
        uniforms: {
          sunDir: { value: new THREE.Vector3(1, 0, 0) }, sunColor: { value: sc.clone() }, sunIntensity: { value: 1.2 },
          pal0: { value: pal[0] }, pal1: { value: pal[1] }, pal2: { value: pal[2] }, pal3: { value: pal[3] },
          giant: { value: sb.giant ? 1 : 0 }, lava: { value: b.type === 'lavaWorld' ? 1 : 0 },
          ocean: { value: w.sea ? Math.max(0.15, w.terrain.sea) : 0 }, ice: { value: b.type === 'iceWorld' ? 1 : b.iceFraction },
          clouds: { value: atm ? Math.min(sb.landable ? 0.4 : 0.7, atm.cloudCover) : 0 }, seed: { value: (b.seed % 1000) / 37 }, time: { value: 0 },
          bands: { value: b.type === 'gasGiant' ? 14 : 8 }, atmoColor: { value: atm ? new THREE.Color(...w.sky) : new THREE.Color(0, 0, 0) },
          atmoThick: { value: atm ? Math.min(1, atm.pressure / 2) : 0 }, selfGlow: { value: b.tEq > 1200 ? Math.min(0.6, (b.tEq - 1200) / 2000) : 0 },
          detail: { value: this.gfx.planetDetail }, biosig: { value: 0 },
        },
      }));
      mesh.scale.setScalar(sb.radius);
      group.add(mesh);
      const view: BodyView = { sb, group, mesh };
      if (atm && atm.pressure > 0.003) {
        // Scale height shrunk with the world so the shell keeps its real proportions.
        const H = Math.max(sb.radius * 0.0025, Math.min(sb.radius * 0.02, Math.max(atm.scaleHeight, 2000) * sb.radius / b.radius));
        const top = sb.giant ? sb.radius * 0.04 : Math.min(H * 9, sb.radius * 0.12);
        const tint = w.sky;
        const beta = new THREE.Vector3(5.8e-6, 13.5e-6, 33.1e-6).multiplyScalar(Math.min(4, Math.pow(atm.pressure, 0.6)) * (8500 / H) * 0.9);
        beta.x *= 0.6 + tint[0] * 0.8; beta.y *= 0.6 + tint[1] * 0.8; beta.z *= 0.6 + tint[2] * 0.8;
        const atmo = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), new THREE.ShaderMaterial({
          vertexShader: ATMOSPHERE.vertex, fragmentShader: ATMOSPHERE.fragment,
          uniforms: {
            center: { value: new THREE.Vector3() }, Rp: { value: sb.radius }, Ra: { value: sb.radius + top }, Hr: { value: H }, Hm: { value: H * 0.15 },
            betaR: { value: beta }, betaM: { value: 4e-6 * (1 + atm.haze * 8) * (8500 / H) * Math.min(3, atm.pressure) }, sunDir: { value: new THREE.Vector3(1, 0, 0) },
            sunIntensity: { value: 1.2 }, samples: { value: this.gfx.atmoSamples },
          },
          side: THREE.BackSide, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
        }));
        atmo.scale.setScalar(sb.radius + top);
        atmo.frustumCulled = false;
        this.root.add(atmo);
        view.atmo = atmo;
      }
      if (sb.ring) {
        const r = sb.ring;
        const rings = new THREE.Mesh(new THREE.RingGeometry(r.inner, r.outer, 160, 4), new THREE.ShaderMaterial({
          vertexShader: RINGS.vertex, fragmentShader: RINGS.fragment,
          uniforms: {
            color: { value: new THREE.Color(...r.color) }, opacity: { value: r.opacity }, inner: { value: r.inner }, outer: { value: r.outer },
            seed: { value: (b.seed % 100) / 7 }, sunDir: { value: new THREE.Vector3(1, 0, 0) }, planetCenter: { value: new THREE.Vector3() }, planetR: { value: sb.radius }, sunIntensity: { value: 1.2 },
          },
          side: THREE.DoubleSide, transparent: true, depthWrite: false, premultipliedAlpha: true,
        }));
        rings.rotation.x = -Math.PI / 2 + 0.18;
        rings.frustumCulled = false;
        group.add(rings);
        view.rings = rings;
      }
      this.root.add(group);
      this.bodies.push(view);
    }
    // Belts
    for (const bl of L.belts) {
      const rng = new RNG(hash(L.systemId, 'belt', bl.radius));
      const p: number[] = [];
      for (let i = 0; i < 2500; i++) {
        const a = rng.next() * Math.PI * 2, r = bl.radius + (rng.next() - 0.5) * bl.width;
        p.push(r * Math.cos(a), (rng.next() - 0.5) * bl.width * 0.08, r * Math.sin(a));
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      const pts = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0x9a8f80, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0.55, depthWrite: false }));
      pts.frustumCulled = false;
      this.root.add(pts);
      this.belts.push({ pts });
    }
    // Asteroids: one lumpy rock, instanced and tinted.
    const rockGeo = new THREE.IcosahedronGeometry(1, 2);
    const pa = rockGeo.attributes.position as THREE.BufferAttribute;
    const rr = new RNG(hash(L.systemId, 'rock'));
    const bumps = Array.from({ length: 6 }, () => new THREE.Vector3(rr.next() - 0.5, rr.next() - 0.5, rr.next() - 0.5).normalize());
    for (let i = 0; i < pa.count; i++) {
      tmpV.fromBufferAttribute(pa, i).normalize();
      let k = 1;
      for (const b of bumps) k += 0.18 * Math.max(0, tmpV.dot(b)) ** 3 - 0.08 * Math.max(0, -tmpV.dot(b)) ** 2;
      pa.setXYZ(i, tmpV.x * k, tmpV.y * k * 0.8, tmpV.z * k);
    }
    rockGeo.computeVertexNormals();
    this.rocks = new THREE.InstancedMesh(rockGeo, new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.1, flatShading: true }), L.asteroids.length);
    this.rocks.frustumCulled = false;
    this.rockSpin = [];
    L.asteroids.forEach((a, i) => {
      const c = a.kind === 'ice' ? new THREE.Color(0.75, 0.85, 0.95) : a.kind === 'rich' ? new THREE.Color(0.62, 0.5, 0.32) : new THREE.Color(0.4, 0.37, 0.34);
      this.rocks!.setColorAt(i, c);
      this.rockSpin.push({ axis: new THREE.Vector3(rr.next() - 0.5, rr.next() - 0.5, rr.next() - 0.5).normalize(), rate: 0.02 + rr.next() * 0.08 });
    });
    this.root.add(this.rocks);
    // Ships and the station face sensible ways.
    const arr = L.bodies.find((b) => b.id === L.arrivalBody);
    const ahead = arr ? new THREE.Vector3(arr.pos[0] - L.asterion[0], 0, arr.pos[2] - L.asterion[2]).normalize() : new THREE.Vector3(0, 0, -1);
    const side = new THREE.Vector3().crossVectors(ahead, new THREE.Vector3(0, 1, 0)).normalize();
    tmpM.lookAt(new THREE.Vector3(), side, new THREE.Vector3(0, 1, 0));
    this.asterionQ.setFromRotationMatrix(tmpM);
    const host = L.bodies.find((b) => b.id === L.station.bodyId);
    const toward = host ? new THREE.Vector3(host.pos[0] - L.station.pos[0], host.pos[1] - L.station.pos[1], host.pos[2] - L.station.pos[2]).normalize() : new THREE.Vector3(1, 0, 0);
    tmpM.lookAt(new THREE.Vector3(), toward, new THREE.Vector3(0, 1, 0));
    this.stationQ.setFromRotationMatrix(tmpM);
  }

  // ---------------------------------------------------------------- frame
  update(x: Explorer, dt: number, time: number, viewport: THREE.Vector2, pixelScale: number) {
    this.build(x);
    const L = this.layout!;
    const s = x.s;
    curveValue().value = 0;
    this.asterion.sync(x.game.s.ship.design);
    // Camera: chase the Wren, or circle the dock while docked.
    const P = s.space.pos;
    const cam = this.camera;
    if (s.mode === 'docked') {
      this.dockAngle += dt * 0.05;
      const base = s.docked === 'station' ? L.station.pos : s.asterion;
      const R = s.docked === 'station' ? 1100 : 620;
      this.camPos = [base[0] + Math.cos(this.dockAngle) * R, base[1] + R * 0.28, base[2] + Math.sin(this.dockAngle) * R];
      cam.position.set(0, 0, 0);
      cam.lookAt(base[0] - this.camPos[0], base[1] - this.camPos[1], base[2] - this.camPos[2]);
      this.camQ.copy(x.quat);
      this.wren.root.visible = false;
    } else {
      const k = 1 - Math.exp(-dt * (x.cruise ? 4 : 7));
      this.camQ.slerp(x.quat, k);
      const sp = s.space.speed;
      const back = 15 + Math.min(10, sp / 260) + (x.cruise ? 6 : 0);
      tmpV.set(0, 3.4, back).applyQuaternion(this.camQ);
      this.camPos = [P[0] + tmpV.x, P[1] + tmpV.y, P[2] + tmpV.z];
      cam.position.set(0, 0, 0);
      cam.quaternion.copy(this.camQ);
      tmpQ.setFromAxisAngle(tmpV.set(1, 0, 0), -0.06);
      cam.quaternion.multiply(tmpQ);
      this.wren.root.visible = true;
      this.wren.root.position.set(P[0] - this.camPos[0], P[1] - this.camPos[1], P[2] - this.camPos[2]);
      this.wren.root.quaternion.copy(x.quat);
      const thrust = Math.min(1.6, 0.25 + sp / 900 + (x.cruise ? 0.8 : 0));
      for (const fl of this.wren.flames) { fl.visible = true; fl.scale.set(0.75, 0.35 + thrust * 0.9 + Math.sin(time * 40) * 0.05, 0.75); }
      for (const l of this.wren.lights) l.visible = Math.sin(time * 4) > 0;
    }
    cam.updateMatrixWorld();
    const C = this.camPos;
    const rel = (p: readonly number[], o: THREE.Object3D) => o.position.set(p[0] - C[0], p[1] - C[1], p[2] - C[2]);
    // Sky
    this.sky.updateSky(x.game.galaxy, x.system.pos, s.systemId);
    this.sky.setSkyDim(0, pixelScale, time);
    // Star and its light
    const pxPerRad = viewport.y / (cam.fov * Math.PI / 180);
    rel([0, 0, 0], this.star!);
    rel([0, 0, 0], this.glow!);
    const dStar = Math.max(1, Math.hypot(C[0], C[1], C[2]));
    const ang = (2 * L.starRadius / dStar) * pxPerRad;
    const gu = (this.glow!.material as THREE.ShaderMaterial).uniforms;
    gu.sizePx.value = Math.min(viewport.y * 0.9, Math.max(ang * 2.2, 70));
    gu.viewport.value.copy(viewport);
    (this.star!.material as THREE.ShaderMaterial).uniforms.time.value = time;
    const toStar = tmpS.set(-C[0], -C[1], -C[2]).normalize();
    this.sky.sunLight.position.copy(toStar).multiplyScalar(100);
    this.sky.sunLight.target.position.set(0, 0, 0);
    this.sky.sunLight.intensity = 3.2;
    // Bodies
    for (const v of this.bodies) {
      const sb = v.sb;
      rel(sb.pos, v.group);
      const w = x.profile(sb.id);
      v.mesh.rotation.y = -planetSpin(w, s.time);
      const sd = tmpV.set(-sb.pos[0], -sb.pos[1], -sb.pos[2]).normalize();
      const I = Math.min(2.0, 1.1 * Math.pow(Math.max(w.starFlux, 0.02), 0.22));
      const mu = (v.mesh.material as THREE.ShaderMaterial).uniforms;
      mu.sunDir.value.copy(sd);
      mu.sunIntensity.value = I;
      mu.time.value = time;
      const d = v.group.position.length();
      const angPx = (2 * sb.radius / Math.max(d, 1)) * pxPerRad;
      v.mesh.visible = angPx > 0.3;
      if (v.atmo) {
        v.atmo.position.copy(v.group.position);
        const au = (v.atmo.material as THREE.ShaderMaterial).uniforms;
        au.center.value.copy(v.group.position);
        au.sunDir.value.copy(sd);
        au.sunIntensity.value = I;
        v.atmo.visible = angPx > 2;
      }
      if (v.rings) {
        const ru = (v.rings.material as THREE.ShaderMaterial).uniforms;
        ru.sunDir.value.copy(sd);
        ru.planetCenter.value.copy(v.group.position);
        ru.sunIntensity.value = I;
      }
    }
    for (const b of this.belts) rel([0, 0, 0], b.pts);
    // Station and Asterion
    rel(L.station.pos, this.station.root);
    this.station.root.quaternion.copy(this.stationQ);
    this.station.ring.rotation.z = time * 0.05;
    rel(s.asterion, this.asterion.root);
    this.asterion.root.quaternion.copy(this.asterionQ);
    const sunLocal = toStar.clone().applyQuaternion(this.asterionQ.clone().invert());
    this.asterion.update({ sunLocal, ship: x.game.s.ship, coolantT: 320, chargeFrac: x.warp ? 1 : 0.15, time, jumping: !!x.warp });
    // Asteroids
    if (this.rocks) {
      L.asteroids.forEach((a, i) => {
        const alive = x.asteroidAlive(i);
        const sp = this.rockSpin[i];
        tmpQ.setFromAxisAngle(sp.axis, time * sp.rate);
        tmpV.set(a.pos[0] - C[0], a.pos[1] - C[1], a.pos[2] - C[2]);
        tmpS.setScalar(alive ? a.r : 0);
        tmpM.compose(tmpV, tmpQ, tmpS);
        this.rocks!.setMatrixAt(i, tmpM);
      });
      this.rocks.instanceMatrix.needsUpdate = true;
    }
    // Speed dust drifts past the camera.
    const pa = this.dust.geometry.attributes.position as THREE.BufferAttribute;
    const fwd = x.forward();
    const v = s.mode === 'docked' ? 0 : Math.min(s.space.speed, 700) * dt;
    for (let i = 0; i < pa.count; i++) {
      let px = pa.getX(i) - fwd.x * v, py = pa.getY(i) - fwd.y * v, pz = pa.getZ(i) - fwd.z * v;
      if (px > 200) px -= 400; else if (px < -200) px += 400;
      if (py > 200) py -= 400; else if (py < -200) py += 400;
      if (pz > 200) pz -= 400; else if (pz < -200) pz += 400;
      pa.setXYZ(i, px, py, pz);
    }
    pa.needsUpdate = true;
    (this.dust.material as THREE.PointsMaterial).opacity = s.mode === 'docked' ? 0 : Math.min(0.6, 0.1 + s.space.speed / 1500);
    // Mining laser from the nose to an asteroid.
    const t = x.target;
    if (x.mining && t?.kind === 'asteroid' && s.mode === 'space') {
      const nose = new THREE.Vector3(0, -0.3, -6).applyQuaternion(x.quat).add(this.wren.root.position);
      const hit = new THREE.Vector3(P[0] + fwd.x * t.dist - C[0], P[1] + fwd.y * t.dist - C[1], P[2] + fwd.z * t.dist - C[2]);
      this.beam.position.copy(nose);
      this.beam.lookAt(hit);
      this.beam.scale.set(1 + Math.random() * 0.8, 1 + Math.random() * 0.8, nose.distanceTo(hit));
      this.beam.visible = true;
    } else this.beam.visible = false;
  }

  /** Screen position (CSS px) of a system-space point; null when behind the camera. */
  project(p: readonly number[], size: THREE.Vector2): { x: number; y: number; behind: boolean } {
    const C = this.camPos;
    const v = new THREE.Vector3(p[0] - C[0], p[1] - C[1], p[2] - C[2]).project(this.camera);
    return { x: (v.x * 0.5 + 0.5) * size.x, y: (-v.y * 0.5 + 0.5) * size.y, behind: v.z > 1 };
  }

  setFov(fov: number) { if (this.camera.fov !== fov) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); } }
}

/**
 * WebXR support. You stand inside the Asterion, or on a surface, at real
 * scale.
 *
 * - Each controller casts a ray. Pulling the trigger on a console opens its
 *   panel on a floating board in front of you. Pulling it on the floor
 *   teleports you there.
 * - The left stick walks and the right stick snap-turns, in steps of 30°.
 * - The board shows the console's text and its buttons. Point at a button
 *   and pull the trigger to press it.
 * - ELIAS' subtitles float just below your line of sight.
 *
 * The exterior and map views are not shown in VR, because a ship's length
 * and a planet's radius cannot share a comfortable scale. Look out of the
 * observatory dome instead.
 */
import * as THREE from 'three';
import type { Renderer, Hover } from '../render/renderer';
import type { UI } from '../ui/ui';
import { FLOOR_Y } from '../render/interior';

interface BoardButton { x: number; y: number; w: number; h: number; act: string; arg: string; label: string }

export class XR {
  supported = false;
  private controllers: THREE.Group[] = [];
  private rays: THREE.Line[] = [];
  private reticle: THREE.Mesh;
  private board: THREE.Mesh;
  private boardCanvas: HTMLCanvasElement;
  private boardCtx: CanvasRenderingContext2D;
  private boardTex: THREE.CanvasTexture;
  private boardButtons: BoardButton[] = [];
  private boardScroll = 0;
  private boardLast = 0;
  private boardHtml = '';
  private subs: THREE.Mesh;
  private subsCtx: CanvasRenderingContext2D;
  private subsTex: THREE.CanvasTexture;
  private subsText = '';
  private turnLatch = false;
  private hovered: { i: number; hover?: Hover; board?: BoardButton; floor?: THREE.Vector3 }[] = [];
  lastSubtitle = '';
  /** Caption under your view: the current line of dialogue and what the grip button will do. */
  caption?: () => string;

  constructor(private r: Renderer, private ui: UI) {
    const nav = navigator as Navigator & { xr?: XRSystem };
    nav.xr?.isSessionSupported('immersive-vr').then((ok) => { this.supported = ok; }).catch(() => {});

    // Pointer rays
    for (let i = 0; i < 2; i++) {
      const c = r.gl.xr.getController(i);
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]);
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x8fd8ff, transparent: true, opacity: 0.7 }));
      line.scale.z = 4;
      c.add(line);
      c.addEventListener('selectstart', () => this.select(i));
      // Grip: the campaign's continue button.
      c.addEventListener('squeezestart', () => { if (this.r.gl.xr.isPresenting) { this.ui.services.audio?.click(); this.ui.next(); } });
      r.rig.add(c);
      this.controllers.push(c);
      this.rays.push(line);
      const grip = r.gl.xr.getControllerGrip(i);
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.024, 0.14, 12).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x30363d, metalness: 0.4, roughness: 0.5 }));
      grip.add(body);
      r.rig.add(grip);
    }
    this.reticle = new THREE.Mesh(new THREE.RingGeometry(0.12, 0.16, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x8fd8ff, transparent: true, opacity: 0.8, depthTest: false }));
    this.reticle.visible = false;
    r.rig.add(this.reticle);

    // Console board
    this.boardCanvas = document.createElement('canvas');
    this.boardCanvas.width = 1024; this.boardCanvas.height = 768;
    this.boardCtx = this.boardCanvas.getContext('2d')!;
    this.boardTex = new THREE.CanvasTexture(this.boardCanvas);
    this.boardTex.colorSpace = THREE.SRGBColorSpace;
    this.board = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.9), new THREE.MeshBasicMaterial({ map: this.boardTex, transparent: true, depthTest: false, toneMapped: false }));
    this.board.renderOrder = 10;
    this.board.visible = false;
    r.rig.add(this.board);

    // Subtitles strip attached to the head
    const sc = document.createElement('canvas'); sc.width = 1024; sc.height = 160;
    this.subsCtx = sc.getContext('2d')!;
    this.subsTex = new THREE.CanvasTexture(sc); this.subsTex.colorSpace = THREE.SRGBColorSpace;
    this.subs = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.156), new THREE.MeshBasicMaterial({ map: this.subsTex, transparent: true, depthTest: false, toneMapped: false }));
    this.subs.position.set(0, -0.32, -1.3);
    this.subs.renderOrder = 11;
    r.camera.add(this.subs);
    this.subs.visible = false;

    r.gl.xr.addEventListener('sessionstart', () => { ui.close(); this.board.visible = false; });
    r.gl.xr.addEventListener('sessionend', () => { this.board.visible = false; this.subs.visible = false; });
    r.addXRHandler((dt) => this.frame(dt));
  }

  async enter() {
    const nav = navigator as Navigator & { xr?: XRSystem };
    if (!nav.xr) { this.ui.toast('WebXR is not available in this browser.', 'warn'); return; }
    try {
      const session = await nav.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'] });
      await this.r.gl.xr.setSession(session);
      this.ui.hideModal();
      this.ui.menuOpen = false;
      this.ui.v.titleShown = false;
      this.ui.game.paused = false;
    } catch (e) { this.ui.toast('Could not start VR: ' + (e as Error).message, 'bad'); }
  }

  // ---------------------------------------------------------------- per frame
  private frame(dt: number) {
    if (!this.r.gl.xr.isPresenting) return;
    this.locomotion(dt);
    this.updateRays();
    this.updateBoard();
    this.updateSubtitles();
  }

  private headYaw(): number {
    const e = new THREE.Euler().setFromQuaternion(this.r.camera.quaternion, 'YXZ');
    return e.y;
  }

  private locomotion(dt: number) {
    const session = this.r.gl.xr.getSession();
    if (!session) return;
    for (const src of session.inputSources) {
      const gp = src.gamepad;
      if (!gp || gp.axes.length < 4) continue;
      const ax = gp.axes[2], ay = gp.axes[3];
      if (src.handedness === 'left' || (src.handedness !== 'right' && session.inputSources.length === 1)) {
        if (Math.abs(ax) > 0.15 || Math.abs(ay) > 0.15) {
          const yaw = this.r.look.yaw + this.headYaw();
          const speed = (this.r.view === 'surface' ? 3.2 : 1.6) * dt;
          const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
          const rx = Math.cos(yaw), rz = -Math.sin(yaw);
          this.r.xrMove((fx * -ay + rx * ax) * speed, (fz * -ay + rz * ax) * speed);
        }
      } else if (src.handedness === 'right') {
        if (Math.abs(ax) > 0.7 && !this.turnLatch) { this.r.xrTurn(ax > 0 ? -Math.PI / 6 : Math.PI / 6); this.turnLatch = true; }
        if (Math.abs(ax) < 0.3) this.turnLatch = false;
        if (this.board.visible && Math.abs(ay) > 0.5) this.boardScroll = Math.max(0, this.boardScroll + Math.sign(ay) * dt * 12);
      }
    }
  }

  /** The ray of controller i in world space. */
  private ray(i: number): THREE.Ray {
    const c = this.controllers[i];
    const o = new THREE.Vector3().setFromMatrixPosition(c.matrixWorld);
    const q = new THREE.Quaternion();
    c.getWorldQuaternion(q);
    return new THREE.Ray(o, new THREE.Vector3(0, 0, -1).applyQuaternion(q));
  }

  private updateRays() {
    this.hovered = [];
    this.reticle.visible = false;
    const r = this.r;
    const inside = r.view === 'interior';
    const space = inside ? r.interior.root : null;
    for (let i = 0; i < 2; i++) {
      if (!this.controllers[i].visible) continue;
      const ray = this.ray(i);
      let hit: { i: number; hover?: Hover; board?: BoardButton; floor?: THREE.Vector3 } = { i };
      let len = 4;
      // 1. The board
      if (this.board.visible) {
        const inv = new THREE.Matrix4().copy(this.board.matrixWorld).invert();
        const lo = ray.origin.clone().applyMatrix4(inv);
        const ld = ray.direction.clone().transformDirection(inv);
        if (ld.z < 0 && lo.z > 0) {
          const t = -lo.z / ld.z;
          const p = lo.addScaledVector(ld, t);
          if (Math.abs(p.x) < 0.6 && Math.abs(p.y) < 0.45) {
            const u = (p.x / 1.2 + 0.5) * 1024, v = (0.5 - p.y / 0.9) * 768;
            hit.board = this.boardButtons.find((b) => u >= b.x && u <= b.x + b.w && v >= b.y && v <= b.y + b.h) ?? { x: 0, y: 0, w: 0, h: 0, act: '', arg: '', label: '' };
            len = t * new THREE.Vector3().setFromMatrixScale(this.board.matrixWorld).x;
          }
        }
      }
      // 2. Interactables
      if (!hit.board) {
        let best = 0.12;
        for (const it of r.interactablesNow()) {
          const wp = space ? space.localToWorld(it.pos.clone()) : it.pos.clone();
          const d = ray.distanceToPoint(wp);
          const along = wp.clone().sub(ray.origin).dot(ray.direction);
          if (along > 0 && along < 6 && d < best + along * 0.02) { best = d; hit.hover = it.hover; len = along; }
        }
      }
      // 3. The floor
      if (!hit.board && !hit.hover) {
        let p: THREE.Vector3 | null = null;
        if (space) {
          const inv = new THREE.Matrix4().copy(space.matrixWorld).invert();
          const lo = ray.origin.clone().applyMatrix4(inv), ld = ray.direction.clone().transformDirection(inv);
          if (ld.y < -0.05) { const t = (FLOOR_Y - lo.y) / ld.y; if (t < 12) { const lp = lo.addScaledVector(ld, t); if (r.interior.roomAt(lp.x, lp.z, 0.2)) { p = lp; len = t; } } }
        } else if (r.view === 'surface') {
          for (let t = 0.5; t < 30; t += 0.25) {
            const q = ray.origin.clone().addScaledVector(ray.direction, t);
            if (q.y <= r.surface.height(q.x, q.z)) { p = q; len = t; break; }
          }
        }
        if (p) {
          hit.floor = p;
          const wp = space ? space.localToWorld(p.clone()) : p.clone();
          this.reticle.visible = true;
          this.reticle.position.copy(r.rig.worldToLocal(wp.clone().add(new THREE.Vector3(0, 0.01, 0))));
          this.reticle.quaternion.copy(r.rig.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(space ? space.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion()));
        }
      }
      this.rays[i].scale.z = len;
      (this.rays[i].material as THREE.LineBasicMaterial).color.set(hit.hover || hit.board?.act ? 0xffd27a : 0x8fd8ff);
      this.hovered.push(hit);
    }
  }

  private select(i: number) {
    if (!this.r.gl.xr.isPresenting) return;
    const h = this.hovered.find((x) => x.i === i);
    if (!h) return;
    this.ui.services.audio?.click();
    if (h.board) {
      if (h.board.act === '__close') { this.ui.close(); this.board.visible = false; return; }
      if (h.board.act === '__up') { this.boardScroll = Math.max(0, this.boardScroll - 4); this.boardHtml = ''; return; }
      if (h.board.act === '__down') { this.boardScroll += 4; this.boardHtml = ''; return; }
      if (h.board.act) { this.ui.act(h.board.act, h.board.arg); this.boardHtml = ''; }
      return;
    }
    if (h.hover) { this.r.onInteract(h.hover); this.openBoard(); return; }
    if (h.floor) {
      if (this.r.view === 'interior') this.r.xrTeleport(h.floor);
      else this.r.xrTeleport(h.floor);
    }
  }

  /** Place the board in front of the head, at a comfortable reading distance. */
  private openBoard() {
    if (!this.ui.open) return;
    const cam = this.r.camera;
    const yaw = this.headYaw();
    this.board.position.set(cam.position.x - Math.sin(yaw) * 1.1, cam.position.y - 0.1, cam.position.z - Math.cos(yaw) * 1.1);
    this.board.rotation.set(0, yaw, 0);
    this.board.visible = true;
    this.boardScroll = 0;
    this.boardHtml = '';
  }

  private updateBoard() {
    const ui = this.ui;
    if (!ui.open) { this.board.visible = false; return; }
    if (!this.board.visible) this.openBoard();
    const now = performance.now();
    if (now - this.boardLast < 500 && this.boardHtml) return;
    this.boardLast = now;
    const p = ui.panels.get(ui.open)!;
    let html = '';
    try { html = p.render(ui); } catch { html = '<p>Panel error</p>'; }
    if (html === this.boardHtml) return;
    this.boardHtml = html;
    const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
    const root = doc.body.firstElementChild as HTMLElement;
    const buttons = [...root.querySelectorAll('[data-act]')] as HTMLElement[];
    buttons.forEach((b) => b.setAttribute('data-x', '1'));
    // Text: walk the tree, turning blocks into lines and dropping button labels.
    const lines: string[] = [];
    const walk = (n: Node) => {
      if (n.nodeType === 3) { const t = n.textContent?.replace(/\s+/g, ' ') ?? ''; if (t.trim()) lines.push((lines.pop() ?? '') + t); return; }
      if (!(n instanceof doc.defaultView!.HTMLElement) && n.nodeType !== 1) return;
      const el = n as HTMLElement;
      if (el.dataset?.act || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.tagName === 'SCRIPT') return;
      const block = /^(P|DIV|TR|LI|H\d|PRE|TABLE|DETAILS|BR)$/.test(el.tagName);
      if (block) lines.push('');
      if (el.tagName === 'TH' || el.tagName === 'TD') lines.push((lines.pop() ?? '') + '  ');
      el.childNodes.forEach(walk);
      if (block) lines.push('');
    };
    walk(root);
    const g = this.boardCtx, W = 1024, H = 768;
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(8,14,22,0.92)'; g.fillRect(0, 0, W, H);
    g.strokeStyle = 'rgba(143,216,255,0.6)'; g.lineWidth = 3; g.strokeRect(2, 2, W - 4, H - 4);
    g.fillStyle = '#8fd8ff'; g.font = '600 30px system-ui, sans-serif';
    g.fillText(`${p.icon} ${typeof p.title === 'function' ? p.title(ui) : p.title}`, 24, 44);
    // Wrapped text
    g.font = '20px system-ui, sans-serif'; g.fillStyle = '#d7e3ee';
    const wrapped: string[] = [];
    for (const l of lines.map((x) => x.trim()).filter(Boolean)) {
      let cur = '';
      for (const w of l.split(' ')) { if (g.measureText(cur + w).width > W - 60) { wrapped.push(cur); cur = ''; } cur += w + ' '; }
      if (cur) wrapped.push(cur);
    }
    const maxLines = 17;
    this.boardScroll = Math.min(this.boardScroll, Math.max(0, wrapped.length - maxLines));
    const s0 = Math.floor(this.boardScroll);
    wrapped.slice(s0, s0 + maxLines).forEach((l, i) => g.fillText(l, 28, 86 + i * 25));
    // Buttons
    this.boardButtons = [];
    const bw = 236, bh = 44, gap = 10, cols = 4;
    const btns: { act: string; arg: string; label: string }[] = buttons.slice(0, 16).map((b) => ({ act: b.dataset.act!, arg: b.dataset.arg ?? '', label: (b.textContent ?? '').trim().slice(0, 26) }));
    btns.push({ act: '__up', arg: '', label: '▲ Scroll' }, { act: '__down', arg: '', label: '▼ Scroll' }, { act: '__close', arg: '', label: '✕ Close' });
    const rows = Math.ceil(btns.length / cols);
    const top = H - rows * (bh + gap) - 12;
    g.font = '600 19px system-ui, sans-serif';
    btns.forEach((b, i) => {
      const x = 24 + (i % cols) * (bw + gap), y = top + Math.floor(i / cols) * (bh + gap);
      g.fillStyle = b.act.startsWith('__') ? 'rgba(60,70,84,0.9)' : 'rgba(30,70,100,0.95)'; g.fillRect(x, y, bw, bh);
      g.strokeStyle = 'rgba(143,216,255,0.5)'; g.lineWidth = 1.5; g.strokeRect(x, y, bw, bh);
      g.fillStyle = '#eaf6ff'; g.fillText(b.label || b.act, x + 12, y + 29, bw - 20);
      this.boardButtons.push({ x, y, w: bw, h: bh, ...b });
    });
    this.boardTex.needsUpdate = true;
  }

  private updateSubtitles() {
    const text = this.caption ? this.caption() : this.lastSubtitle;
    if (text === this.subsText) return;
    this.subsText = text;
    const g = this.subsCtx;
    g.clearRect(0, 0, 1024, 160);
    this.subs.visible = !!text;
    if (!text) { this.subsTex.needsUpdate = true; return; }
    g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(0, 0, 1024, 160);
    const paras = text.split('\n');
    let y = 36;
    paras.forEach((p, pi) => {
      const last = pi === paras.length - 1 && paras.length > 1;
      g.fillStyle = last ? '#ffd27a' : '#e9f4ff';
      g.font = last ? '600 24px system-ui, sans-serif' : '25px system-ui, sans-serif';
      let line = '';
      for (const w of p.split(' ')) {
        if (g.measureText(line + w).width > 980) { if (y < 150) g.fillText(line, 22, y); y += 31; line = ''; }
        line += w + ' ';
      }
      if (y < 155) g.fillText(line, 22, y);
      y += 33;
    });
    this.subsTex.needsUpdate = true;
  }
}

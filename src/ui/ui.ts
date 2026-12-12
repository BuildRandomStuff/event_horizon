/**
 * The HTML interface laid over the 3D view: HUD, object labels, notices,
 * ELIAS subtitles, the objective tracker, interaction prompts, the panel
 * host (each station's console) and modal dialogs. Panels are registered by
 * modules in ./panels; they render HTML strings and declare actions that the
 * click delegate dispatches. Everything calls Game actions; nothing here
 * changes simulation state directly.
 */
import type { Game } from '../game/game';
import { WARP_STEPS } from '../game/game';
import type { Renderer, View } from '../render/renderer';
import { EV } from '../core/events';
import { fmtDate, fmtDistance, fmtDuration } from '../core/units';
import { esc, el } from './dom';
import { nextObjective } from '../story/campaign';
import { serialize, SAVE_KEY } from '../game/state';

export interface PanelDef {
  id: string;
  title: string | ((ui: UI) => string);
  icon: string;
  key?: string;
  render: (ui: UI) => string;
  /** Called after each render with the panel body element. */
  after?: (ui: UI, body: HTMLElement) => void;
  /** Re-render interval in ms (0 = only on demand). */
  live?: number;
  wide?: boolean;
  dock?: boolean;
  visible?: (ui: UI) => boolean;
}

export type Action = (arg: string, target: HTMLElement, ui: UI) => void;

export interface Services {
  audio?: { click(): void; chime(kind: string): void; cue(kind: string): void; setMusic(on: boolean): void; setVolume(v: number): void; voice: boolean; musicOn: boolean; volume: number; resume(): void };
  net?: { connected: boolean; status: string; connect(url: string, name: string): void; disconnect(): void; chat(text: string): void; peers: { name: string; system: string }[]; org?: string; log: { t: number; from: string; text: string }[]; joinOrg(name: string): void; shareDiscoveries(): void };
  xr?: { supported: boolean; enter(): void };
  elias?: { available: boolean; busy: boolean; ask(text: string): Promise<string> };
}

export class UI {
  root: HTMLElement;
  panels = new Map<string, PanelDef>();
  actions = new Map<string, Action>();
  /** Free-form UI state for panels (selected tabs, inputs). */
  v: Record<string, any> = {};
  open: string | null = null;
  private panelEl: HTMLElement;
  private panelTitle: HTMLElement;
  private panelBody: HTMLElement;
  private lastHtml = '';
  private lastRender = 0;
  private hud: Record<string, HTMLElement> = {};
  private labelLayer: HTMLElement;
  private labelPool: HTMLElement[] = [];
  private noticeEl: HTMLElement;
  private subEl: HTMLElement;
  private promptEl: HTMLElement;
  private modalEl: HTMLElement;
  private crosshair: HTMLElement;
  private dockEl: HTMLElement;
  private alertEl: HTMLElement;
  private objEl: HTMLElement;
  private toastSeen = new Set<string>();
  private subtitles: { text: string; who: string; until: number }[] = [];
  private lastHud = 0;
  private lastSave = 0;
  private promptShown: unknown = null;
  menuOpen = false;

  constructor(parent: HTMLElement, public game: Game, public r: Renderer, public services: Services = {}) {
    this.root = parent;
    parent.innerHTML = '';
    this.labelLayer = el('div', 'labels', parent);
    // HUD
    const top = el('div', 'hud-top', parent);
    this.hud.left = el('div', 'hud-left', top);
    const mid = el('div', 'hud-mid', top);
    this.hud.warp = el('div', 'warp', mid);
    this.hud.right = el('div', 'hud-right', top);
    this.alertEl = el('div', 'alerts', parent);
    this.dockEl = el('div', 'dock', parent);
    this.objEl = el('div', 'objective', parent);
    this.noticeEl = el('div', 'notices', parent);
    this.subEl = el('div', 'subtitles', parent);
    this.promptEl = el('div', 'interact', parent);
    this.crosshair = el('div', 'crosshair', parent);
    this.panelEl = el('div', 'panel hidden', parent);
    const head = el('div', 'panel-head', this.panelEl);
    this.panelTitle = el('div', 'panel-title', head);
    el('button', 'close', head, '✕').addEventListener('click', () => this.close());
    this.panelBody = el('div', 'panel-body', this.panelEl);
    this.modalEl = el('div', 'modal hidden', parent);
    // Event delegation for actions.
    parent.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
      if (!t || (t as HTMLButtonElement).disabled) return;
      e.stopPropagation();
      this.services.audio?.click();
      this.act(t.dataset.act!, t.dataset.arg ?? '', t);
    });
    parent.addEventListener('change', (e) => {
      const t = e.target as HTMLElement;
      const a = t.dataset?.change;
      if (a) this.act(a, (t as HTMLInputElement).value, t);
    });
    for (const ev of ['pointerdown', 'wheel', 'keydown'] as const) this.panelEl.addEventListener(ev, (e) => e.stopPropagation());
    this.bindKeys();
    this.bindGame();
    this.registerCore();
  }

  // ---------------------------------------------------------------- registry
  panel(p: PanelDef) { this.panels.set(p.id, p); }
  action(name: string, fn: Action) { this.actions.set(name, fn); }

  act(name: string, arg: string, target: HTMLElement = document.body) {
    const fn = this.actions.get(name);
    if (!fn) { console.warn('No UI action', name); return; }
    try { fn(arg, target, this); } catch (err) { console.error(err); this.toast(String((err as Error).message ?? err), 'bad'); }
    this.refresh();
  }

  /** Show the outcome of a Game action that returns {ok, reason}. */
  result(r: { ok: boolean; reason?: string } | null | undefined, okText?: string) {
    if (!r) return;
    if (!r.ok) this.toast(r.reason ?? 'Not possible.', 'warn');
    else if (okText) this.toast(okText, 'good');
  }

  show(id: string, opts: Record<string, any> = {}) {
    const p = this.panels.get(id);
    if (!p) return;
    Object.assign(this.v, opts);
    this.open = id;
    this.panelEl.classList.remove('hidden');
    this.panelEl.classList.toggle('wide', !!p.wide);
    this.root.classList.toggle('has-panel', true);
    this.root.classList.toggle('has-wide', !!p.wide);
    this.lastHtml = '';
    this.refresh(true);
    if (document.pointerLockElement) document.exitPointerLock();
  }

  toggle(id: string) { if (this.open === id) this.close(); else this.show(id); }

  close() {
    this.open = null;
    this.panelEl.classList.add('hidden');
    this.root.classList.remove('has-panel', 'has-wide');
    this.lastHtml = '';
    const cb = this.onClose;
    this.onClose = undefined;
    cb?.();
  }

  /** One-shot callback run when the open panel is closed (used to return to a menu). */
  onClose?: () => void;

  /** Re-render the open panel (skipped while the user is typing in it). */
  refresh(force = false) {
    if (!this.open) return;
    const p = this.panels.get(this.open)!;
    const active = document.activeElement as HTMLElement | null;
    if (!force && active && this.panelBody.contains(active) && /INPUT|TEXTAREA|SELECT/.test(active.tagName)) return;
    const title = typeof p.title === 'function' ? p.title(this) : p.title;
    this.panelTitle.innerHTML = `${p.icon} ${esc(title)}`;
    let html: string;
    try { html = p.render(this); } catch (e) { console.error(e); html = `<p class="bad">Panel error: ${esc((e as Error).message)}</p>`; }
    if (html !== this.lastHtml) {
      const scroll = this.panelBody.querySelector('.scroll')?.scrollTop ?? 0;
      const bodyScroll = this.panelBody.scrollTop;
      this.panelBody.innerHTML = html;
      this.lastHtml = html;
      const sc = this.panelBody.querySelector('.scroll');
      if (sc) sc.scrollTop = scroll;
      this.panelBody.scrollTop = bodyScroll;
      p.after?.(this, this.panelBody);
    }
    this.lastRender = performance.now();
  }

  // ---------------------------------------------------------------- notices
  toast(text: string, kind = 'info', ms = 7000) {
    const n = el('div', `notice ${kind}`, this.noticeEl, esc(text));
    this.services.audio?.chime(kind);
    setTimeout(() => n.classList.add('fade'), ms);
    setTimeout(() => n.remove(), ms + 900);
    while (this.noticeEl.children.length > 6) this.noticeEl.firstElementChild?.remove();
  }

  private bindGame() {
    const g = this.game;
    g.bus.on(EV.NOTIFY, (n) => { if (!this.toastSeen.has(n.id)) { this.toastSeen.add(n.id); this.toast(n.text, n.kind); } });
    g.bus.on(EV.ELIAS_SAY, (s) => {
      const dur = 4000 + s.text.length * 45;
      if (this.subtitles.some((x) => x.text === s.text)) return;
      this.subtitles.push({ text: s.text, who: s.who, until: performance.now() + dur });
      if (this.subtitles.length > 3) this.subtitles.shift();
    });
    g.bus.on(EV.STORY_EVENT, (e) => { if (e.id === 'credits') setTimeout(() => this.credits(), 2500); });
  }

  // ---------------------------------------------------------------- keys
  private bindKeys() {
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') { if (e.key === 'Escape') (e.target as HTMLElement).blur(); return; }
      if (this.menuOpen && e.key !== 'Escape') return;
      const k = e.key.toLowerCase();
      if (e.key === 'Escape') {
        if (this.open) this.close();
        else if (this.menuOpen) { if (!this.v.titleShown) this.act('menu-resume', ''); }
        else if (!this.modalEl.classList.contains('hidden') && !this.game.prompt) this.hideModal();
        else this.act('menu', '');
        return;
      }
      for (const p of this.panels.values()) if (p.key && p.key === k && (!p.visible || p.visible(this))) { this.toggle(p.id); e.preventDefault(); return; }
      const views: Record<string, View> = { '1': 'exterior', '2': 'interior', '3': 'surface', m: 'map' };
      if (views[k]) { this.setView(this.r.view === views[k] && k === 'm' ? 'exterior' : views[k]); return; }
      if (k === ',' ) this.act('warp', String(Math.max(0, this.game.warpIndex - 1)));
      if (k === '.') this.act('warp', String(Math.min(WARP_STEPS.length - 1, this.game.warpIndex + 1)));
      if (k === '/' || k === 'pause') this.act('pause', '');
      if (k === 't') this.show('elias');
      if (k === 'f5') { e.preventDefault(); this.save(true); }
    });
  }

  setView(v: View) {
    if (v === 'surface' && this.game.s.loc.mode !== 'landed') { this.toast('Not landed.', 'warn'); return; }
    this.r.setView(v);
  }

  // ---------------------------------------------------------------- core actions
  private registerCore() {
    const g = this.game;
    this.action('view', (a) => this.setView(a as View));
    this.action('panel', (a) => this.toggle(a));
    this.action('warp', (a) => { g.warpIndex = Number(a); g.paused = false; g.waitUntil = null; });
    this.action('pause', () => { g.paused = !g.paused; });
    this.action('skip', (a) => g.waitTo(g.s.t + Number(a)));
    this.action('focus', (a) => this.r.setFocus(a));
    this.action('prompt', (a) => { const p = g.prompt; if (p) p.options[Number(a)]?.run(); this.hideModal(); });
    this.action('modal-close', () => this.hideModal());
  }

  // ---------------------------------------------------------------- modal
  modal(html: string, cls = '') {
    this.modalEl.className = `modal ${cls}`;
    this.modalEl.innerHTML = `<div class="modal-card">${html}</div>`;
    if (document.pointerLockElement) document.exitPointerLock();
  }
  hideModal() { this.modalEl.className = 'modal hidden'; this.modalEl.innerHTML = ''; this.promptShown = null; }

  private credits() {
    const g = this.game;
    const msg = [...g.s.messages].reverse().find((m) => m.subject === 'Report accepted');
    this.modal(`
      <h1 class="title-small">EVENT HORIZON</h1>
      <p class="dim">The Last Observatory</p>
      <pre class="report">${esc(msg?.body ?? '')}</pre>
      ${g.s.elias.finalMessage ? `<h3>ELIAS — final message</h3><pre class="report">${esc(g.s.elias.finalMessage)}</pre>` : ''}
      <p class="dim">The main story is complete. The Reach — and every unexplained thing in it — is still open.</p>
      <button data-act="modal-close" class="primary">Continue exploring</button>`, 'credits');
  }

  // ---------------------------------------------------------------- per-frame
  update() {
    const now = performance.now();
    const g = this.game;
    this.updateLabels();
    // Interaction prompt + crosshair
    const fp = this.r.view === 'interior' || this.r.view === 'surface';
    this.crosshair.style.display = fp && !this.open ? 'block' : 'none';
    const h = this.r.hover;
    this.promptEl.innerHTML = h && !this.open ? `<kbd>E</kbd> ${esc(h.label)}` : fp && !this.r.pointerLocked && !this.open ? 'Click to look around · WASD to move · Shift to run' : '';
    // Prompt from a scripted sequence
    if (g.prompt && this.promptShown !== g.prompt) {
      this.promptShown = g.prompt;
      this.modal(`<p class="prompt-text">${esc(g.prompt.text)}</p>${g.prompt.options.map((o, i) => `<button data-act="prompt" data-arg="${i}" class="primary block">${esc(o.label)}</button>`).join('')}`, 'prompt');
    }
    // Subtitles
    this.subtitles = this.subtitles.filter((s) => s.until > now);
    const subHtml = this.subtitles.map((s) => `<div class="sub"><b>${esc(s.who)}</b> ${esc(s.text)}</div>`).join('');
    if (this.subEl.innerHTML !== subHtml) this.subEl.innerHTML = subHtml;
    if (now - this.lastHud > 150) { this.lastHud = now; this.updateHud(); }
    if (this.open) {
      const p = this.panels.get(this.open)!;
      if (p.live && now - this.lastRender > p.live) this.refresh();
    }
    if (now - this.lastSave > 60000) { this.lastSave = now; this.save(false); }
  }

  save(announce: boolean) {
    try {
      localStorage.setItem(SAVE_KEY, serialize(this.game.s));
      if (announce) this.toast('Game saved.', 'good');
    } catch (e) { if (announce) this.toast('Could not save: ' + (e as Error).message, 'bad'); }
  }

  private updateHud() {
    const g = this.game, s = g.s;
    const loc = s.loc;
    const body = g.currentBody();
    const where = loc.mode === 'jump' ? `Metric transit → ${g.galaxy.summaryById(loc.jump!.to)?.name ?? ''}` :
      loc.mode === 'transit' ? `Transfer → ${loc.transfer?.toBody ? g.galaxy.getSystem(loc.systemId).bodies.flatMap((b) => [b, ...b.moons]).find((b) => b.id === loc.transfer!.toBody)?.name : 'jump point'} (${fmtDuration(Math.max(0, (loc.transfer?.arrive ?? 0) - s.t))})` :
      loc.mode === 'docked' ? `Docked · ${g.system.station?.name ?? ''}` :
      loc.mode === 'orbit' ? `Orbit · ${body?.name}` :
      loc.mode === 'landed' ? `Landed · ${body?.name}` : `Free space · ${(g.primaryDistance() / 1.496e11).toFixed(2)} AU`;
    this.hud.left.innerHTML = `<div class="date">${fmtDate(s.t)}</div><div class="where">${esc(g.system.special === 'choir' ? 'The Choir' : g.system.name)} — ${esc(where)}</div>`;
    const eff = g.paused ? 0 : g.waitUntil !== null ? Math.max(g.warp, 1) : Math.min(g.warp, g.maxWarp());
    let w = `<button data-act="pause" class="${g.paused ? 'on' : ''}" title="Pause (/)">${g.paused ? '▶' : '❚❚'}</button>`;
    WARP_STEPS.forEach((x, i) => { w += `<button data-act="warp" data-arg="${i}" class="${!g.paused && g.warpIndex === i ? 'on' : ''}" title="Time ×${x}">${x >= 1e6 ? '1M' : x >= 1000 ? x / 1000 + 'k' : x}×</button>`; });
    w += `<span class="warp-eff">${g.waitUntil !== null ? 'skipping…' : g.paused ? 'paused' : `×${eff >= 1000 ? (eff / 1000).toFixed(0) + 'k' : eff}`}</span>`;
    if (this.hud.warp.innerHTML !== w) this.hud.warp.innerHTML = w;
    const e = s.elias;
    const net = this.services.net;
    this.hud.right.innerHTML = `<span title="Credits">◈ ${Math.round(s.db.credits)}</span><span class="${e.alive ? 'mood-' + e.mood : 'dim'}" title="ELIAS">ELIAS ${e.alive ? e.mood : '—'}</span>${net ? `<span class="${net.connected ? 'good' : 'dim'}" title="Network">${net.connected ? '● ' + net.peers.length + ' online' : '○ offline'}</span>` : ''}<span class="dim">${Math.round(this.r.fps)} fps</span>`;
    // Alerts
    const issues = g.shipIssues();
    const ah = issues.slice(0, 3).map((i) => `<div class="alert">${esc(i)}</div>`).join('');
    if (this.alertEl.innerHTML !== ah) this.alertEl.innerHTML = ah;
    // Dock
    let d = '';
    const views: [View, string, string][] = [['exterior', '◉', 'Exterior (1)'], ['interior', '⌂', 'Interior (2)'], ['surface', '⛰', 'Surface (3)'], ['map', '✦', 'Galaxy map (M)']];
    for (const [v, ic, t] of views) if (v !== 'surface' || loc.mode === 'landed') d += `<button data-act="view" data-arg="${v}" class="${this.r.view === v ? 'on' : ''}" title="${t}">${ic}</button>`;
    d += '<hr>';
    for (const p of this.panels.values()) {
      if (!p.dock || (p.visible && !p.visible(this))) continue;
      const badge = p.id === 'comms' ? s.messages.filter((m) => !m.read).length : 0;
      const title = typeof p.title === 'function' ? p.title(this) : p.title;
      d += `<button data-act="panel" data-arg="${p.id}" class="${this.open === p.id ? 'on' : ''}" title="${esc(title)}${p.key ? ` (${p.key.toUpperCase()})` : ''}">${p.icon}${badge ? `<i class="badge">${badge}</i>` : ''}</button>`;
    }
    if (this.dockEl.innerHTML !== d) this.dockEl.innerHTML = d;
    // Objective tracker
    const ch = g.chapter();
    const obj = nextObjective(s.story);
    const merger = s.story.chapter === 'instrument' || s.story.chapter === 'two-voices' ? `<div class="merger">Wavefront in ${fmtDuration(Math.max(0, g.mergerIn()))}</div>` : '';
    const oh = ch ? `<div class="act">Act ${ch.act} · ${esc(ch.title)}</div>${obj ? `<div class="obj">○ ${esc(obj.text)}</div>${obj.progress ? `<div class="dim small">${esc(obj.progress(g.storyView()))}</div>` : ''}` : ''}${merger}` : s.story.ended ? '<div class="act">Open universe</div>' : '';
    if (this.objEl.innerHTML !== oh) this.objEl.innerHTML = oh;
    this.objEl.onclick = () => this.show('comms', { commsTab: 'mission' });
  }

  private updateLabels() {
    const labels = this.r.labels;
    const used: { x: number; y: number }[] = [];
    let i = 0;
    const sorted = [...labels].sort((a, b) => (a.kind === 'star' || a.kind === 'hole' ? -1 : 0) - (b.kind === 'star' || b.kind === 'hole' ? -1 : 0) || a.dist - b.dist);
    for (const l of sorted) {
      const p = this.r.project(l.pos);
      if (!p || p.x < -50 || p.y < -20 || p.x > this.r.size.x + 50 || p.y > this.r.size.y + 20) continue;
      if (used.some((u) => Math.abs(u.x - p.x) < 60 && Math.abs(u.y - p.y) < 16)) continue;
      used.push(p);
      let e = this.labelPool[i];
      if (!e) { e = el('div', 'label', this.labelLayer); this.labelPool.push(e); }
      const id = l.id;
      e.onclick = () => this.r.setFocus(id);
      e.ondblclick = () => this.show('nav', { navTab: 'system', navDest: id });
      e.style.display = 'block';
      e.style.transform = `translate(${p.x.toFixed(0)}px, ${p.y.toFixed(0)}px)`;
      e.dataset.id = l.id;
      e.className = `label ${l.kind}${this.r.focus === l.id ? ' focus' : ''}`;
      const txt = `<i></i>${esc(l.name)} <span>${l.kind === 'station' || l.kind === 'ship' ? '' : fmtDistance(l.dist)}</span>`;
      if (e.innerHTML !== txt) e.innerHTML = txt;
      i++;
    }
    for (; i < this.labelPool.length; i++) this.labelPool[i].style.display = 'none';
    // Map labels
    if (this.r.view === 'map') this.mapLabels();
  }

  private mapLabels() {
    const map = this.r.map;
    let i = this.labelPool.findIndex((e) => e.style.display === 'none');
    if (i < 0) i = this.labelPool.length;
    for (const l of map.labels) {
      const p = this.r.project(l.pos, map.camera);
      if (!p) continue;
      let e = this.labelPool[i];
      if (!e) { e = el('div', 'label', this.labelLayer); this.labelPool.push(e); }
      e.onclick = () => this.mapClick(l.id);
      e.ondblclick = null;
      e.style.display = 'block';
      e.style.transform = `translate(${p.x.toFixed(0)}px, ${p.y.toFixed(0)}px)`;
      e.dataset.id = l.id;
      e.className = `label map-${l.kind}`;
      e.innerHTML = `<i></i>${esc(l.name)}${l.sub ? ` <span>${esc(l.sub)}</span>` : ''}`;
      i++;
    }
    for (; i < this.labelPool.length; i++) this.labelPool[i].style.display = 'none';
  }

  mapClick(id: string) {
    if (id.startsWith('neb:') || id === 'ship') return;
    const s = this.game.galaxy.summaryById(id);
    if (s) { this.r.map.selected = s; this.show('nav', { navTab: 'jump', jumpTarget: id }); }
  }
}

/**
 * The free-play HUD: suit and ship meters, a compass with markers, the
 * crosshair and what it is on, the pickup feed, discovery cards, short
 * notices, the field guide, key hints, and the menus (pack, refining,
 * upgrades, survey log, trade, the galaxy map's jump card). ELIAS and
 * recovered logs speak through the shared dialogue box, never a pop-up.
 */
import type { UI } from '../ui/ui';
import { el, esc } from '../ui/dom';
import { type Explorer, type ExEvent, GUIDE, POI_NAMES } from './sim';
import { RECIPES, RES, RESOURCES, REWARD, UPGRADES, type ResId, type UpgradeId } from './data';
import { LOGS } from './lines';
import type { StarSummary } from '../astro/galaxy';

export interface HudView {
  scene: 'ground' | 'space' | 'map';
  locked: boolean;
  size: { x: number; y: number };
  project(p: readonly number[]): { x: number; y: number; behind: boolean } | null;
  /** Compass bearing the camera faces, radians clockwise from north. */
  bearing(): number;
}

type Tab = 'pack' | 'refine' | 'upgrades' | 'survey' | 'guide' | 'trade';

const TAU = Math.PI * 2;

export function fmtDist(m: number): string {
  if (m < 1000) return `${Math.round(m)} m`;
  if (m < 100000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.round(m / 1000).toLocaleString('en')} km`;
}

function meter(label: string, v: number, max: number, cls: string, extra = ''): string {
  const f = Math.max(0, Math.min(1, v / max));
  const low = f < 0.25 ? ' low' : '';
  return `<div class="exm ${cls}${low}"><div class="exm-l">${label}${extra ? ` <span>${extra}</span>` : ''}</div><div class="exm-bar"><i style="width:${(f * 100).toFixed(1)}%"></i></div><div class="exm-v">${Math.round(f * 100)}%</div></div>`;
}

export class ExploreHud {
  root: HTMLElement;
  menu: Tab | null = null;
  mapSel: string | null = null;
  private els: Record<string, HTMLElement> = {};
  private html: Record<string, string> = {};
  private feed = new Map<ResId, { n: number; t: number; el: HTMLElement }>();
  private cards: { el: HTMLElement; t: number }[] = [];
  private cardQueue: Extract<ExEvent, { type: 'discover' }>[] = [];
  private markerPool: HTMLElement[] = [];
  private compassPool: HTMLElement[] = [];
  private hurtFx = 0;
  private flashFx = 0;
  private flashColor = '255,255,255';
  private last = 0;
  private menuHtml = '';
  /** Pressed "Launch", "Jump", "Close" etc.: handled by the view. */
  onCommand: (cmd: string, arg: string) => void = () => {};

  constructor(private ui: UI, private x: Explorer) {
    this.root = el('div', 'ex-hud', ui.root);
    const mk = (k: string, cls: string, parent: HTMLElement = this.root) => (this.els[k] = el('div', cls, parent));
    mk('vignette', 'ex-vignette');
    mk('markers', 'ex-markers');
    mk('compass', 'ex-compass');
    mk('info', 'ex-info');
    mk('right', 'ex-right');
    mk('cards', 'ex-cards');
    mk('cross', 'ex-cross');
    mk('target', 'ex-target');
    mk('ring', 'ex-ring');
    mk('notices', 'ex-notices');
    mk('feed', 'ex-feed');
    mk('meters', 'ex-meters');
    mk('tool', 'ex-tool');
    mk('keys', 'ex-keys');
    mk('click', 'ex-click');
    mk('menu', 'ex-menu hidden');
    mk('mapcard', 'ex-mapcard hidden');
    this.els.click.innerHTML = '<div>Click to take control</div><span>Esc releases the mouse · Esc again for the menu</span>';
    this.root.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest('[data-x]') as HTMLElement | null;
      if (!t || (t as HTMLButtonElement).disabled) return;
      e.stopPropagation();
      this.ui.services.audio?.click();
      this.command(t.dataset.x!, t.dataset.arg ?? '');
    });
    this.root.addEventListener('change', (e) => {
      const t = e.target as HTMLInputElement;
      if (t.dataset.rename) { this.x.rename(t.dataset.rename, t.value); this.refreshMenu(true); }
    });
    for (const k of ['menu', 'mapcard'] as const) for (const ev of ['pointerdown', 'wheel', 'mousedown'] as const) this.els[k].addEventListener(ev, (e) => e.stopPropagation());
    x.on((e) => this.event(e));
  }

  destroy() { this.root.remove(); }

  // ---------------------------------------------------------------- events
  private event(e: ExEvent) {
    const ui = this.ui;
    switch (e.type) {
      case 'say': ui.game.speak(e.who ?? 'ELIAS', e.text); break;
      case 'gain': this.gain(e.res, e.n); break;
      case 'discover': this.cardQueue.push(e); break;
      case 'notice': this.notice(e.text, e.tone ?? 'info'); break;
      case 'hurt': this.hurtFx = Math.min(1, this.hurtFx + 0.25 + e.amount / 40); break;
      case 'died': this.flash('255,60,40', 2); break;
      case 'enter': this.flash('255,160,90', 0.6); break;
      case 'arrive': this.flash('255,255,255', 0.8); ui.banner(e.system, 'Arrived. ELIAS is surveying the system.', 4500); break;
      case 'dock': this.menu = e.where === 'station' ? 'trade' : 'refine'; this.menuHtml = ''; break;
      case 'undock': this.menu = null; break;
      default: break;
    }
  }

  flash(rgb: string, amount: number) { this.flashColor = rgb; this.flashFx = Math.max(this.flashFx, amount); }

  notice(text: string, tone: string) {
    const n = el('div', `exn ${tone}`, this.els.notices, esc(text));
    setTimeout(() => n.classList.add('fade'), 3800);
    setTimeout(() => n.remove(), 4600);
    while (this.els.notices.children.length > 3) this.els.notices.firstElementChild?.remove();
  }

  private gain(r: ResId, n: number) {
    const now = performance.now();
    let f = this.feed.get(r);
    if (!f || now - f.t > 2500) {
      f?.el.remove();
      f = { n: 0, t: now, el: el('div', 'exf', this.els.feed) };
      this.feed.set(r, f);
    }
    f.n += n; f.t = now;
    f.el.className = 'exf';
    f.el.innerHTML = `<i style="background:${RES[r].color}"></i>+${f.n} ${esc(RES[r].name)} <span>${this.x.has(r)}/${this.x.cap(r)}</span>`;
  }

  // ---------------------------------------------------------------- commands
  private command(cmd: string, arg: string) {
    const x = this.x;
    const res = (r: { ok: boolean; reason?: string } | null | undefined, ok?: string) => {
      if (!r) return;
      if (!r.ok) this.notice(r.reason ?? 'Not possible', 'warn');
      else if (ok) this.notice(ok, 'good');
    };
    switch (cmd) {
      case 'tab': this.menu = arg as Tab; break;
      case 'close': if (x.s.mode !== 'docked') this.menu = null; break;
      case 'refine': { const [id, n] = arg.split(':'); res(x.refine(id, Number(n) || 1)); break; }
      case 'upgrade': res(x.upgrade(arg as UpgradeId), 'Upgrade installed'); break;
      case 'sell': { const [r, n] = arg.split(':'); res(x.sell(r as ResId, n === 'all' ? x.has(r as ResId) : Number(n))); break; }
      case 'buy': { const [r, n] = arg.split(':'); res(x.buy(r as ResId, Number(n))); break; }
      case 'service': res(x.service()); break;
      case 'recharge': x.recharge(); break;
      case 'mapsel': this.mapSel = arg; this.onCommand('mapsel', arg); break;
      default: this.onCommand(cmd, arg);
    }
    this.refreshMenu(true);
  }

  // ---------------------------------------------------------------- frame
  update(v: HudView, dt: number) {
    const x = this.x, s = x.s, ui = this.ui;
    const now = performance.now();
    const map = v.scene === 'map';
    const docked = s.mode === 'docked';
    const busy = !!ui.menuOpen || !!ui.open || !!this.menu || docked || map;
    this.root.classList.toggle('in-space', v.scene === 'space');
    this.root.classList.toggle('busy', busy);
    this.root.classList.toggle('on-map', map);
    // Effects
    this.hurtFx = Math.max(0, this.hurtFx - dt * 1.2);
    this.flashFx = Math.max(0, this.flashFx - dt * 0.9);
    const lowO2 = s.mode === 'surface' && s.onFoot && s.suit.o2 < 20 ? 0.25 + 0.2 * Math.sin(now / 250) : 0;
    const warp = x.warp ? Math.min(1, x.warp.t / x.warp.dur) : 0;
    const entry = Math.min(1, x.entryFx / 2);
    const vg = this.els.vignette;
    vg.style.boxShadow = `inset 0 0 ${120 + 200 * this.hurtFx}px rgba(255,40,30,${(this.hurtFx * 0.8).toFixed(2)}), inset 0 0 160px rgba(80,170,255,${lowO2.toFixed(2)}), inset 0 0 220px rgba(255,140,60,${(entry * 0.7).toFixed(2)})`;
    vg.style.background = this.flashFx > 0.01 || warp > 0 ? `rgba(${warp > 0 ? '220,235,255' : this.flashColor},${Math.min(0.85, Math.max(this.flashFx * 0.6, warp > 0.8 ? (warp - 0.8) * 4 : 0)).toFixed(2)})` : 'transparent';
    // Markers every frame (they move with the camera).
    this.updateMarkers(v);
    // Discovery cards
    if (this.cardQueue.length && this.cards.length < 2) this.showCard(this.cardQueue.shift()!);
    for (const c of this.cards) if (now - c.t > 6500 && !c.el.classList.contains('fade')) { c.el.classList.add('fade'); setTimeout(() => c.el.remove(), 700); }
    this.cards = this.cards.filter((c) => now - c.t < 7300);
    for (const [r, f] of this.feed) if (now - f.t > 3000) { f.el.classList.add('fade'); if (now - f.t > 3700) { f.el.remove(); this.feed.delete(r); } }
    // Crosshair, target and analysis ring
    const showCross = !busy && v.scene !== 'map';
    this.els.cross.style.display = showCross ? 'block' : 'none';
    this.els.cross.className = `ex-cross${x.mining ? ' mining' : ''}${x.target ? ' on' : ''}`;
    const ring = this.els.ring;
    if (showCross && x.analyse > 0 && x.target && !x.target.known) {
      ring.style.display = 'block';
      ring.style.background = `conic-gradient(var(--accent) ${(x.analyse * 360).toFixed(0)}deg, rgba(143,216,255,0.12) 0)`;
    } else ring.style.display = 'none';
    this.els.click.style.display = !v.locked && !busy && !x.warp ? 'flex' : 'none';
    if (now - this.last < 100) return;
    this.last = now;
    this.set('target', showCross ? this.targetHtml() : '');
    this.set('info', map ? '' : this.infoHtml());
    this.set('right', this.rightHtml());
    this.set('meters', map || docked ? '' : this.metersHtml());
    this.set('tool', map || docked || s.mode === 'space' ? '' : this.toolHtml());
    this.set('keys', this.keysHtml(v));
    this.refreshMenu(false);
    this.updateMapCard(v);
  }

  private set(k: string, html: string) {
    if (this.html[k] === html) return;
    this.html[k] = html;
    this.els[k].innerHTML = html;
  }

  private showCard(e: Extract<ExEvent, { type: 'discover' }>) {
    const c = el('div', 'ex-card', this.els.cards);
    c.innerHTML = `<div class="k">${esc(e.kind)} discovered</div><div class="n">${esc(e.name)}</div>${e.latin ? `<div class="l">${esc(e.latin)}</div>` : ''}${e.lines.map((l) => `<div class="d">${esc(l)}</div>`).join('')}<div class="r">+${e.reward.toLocaleString('en')} ◈</div>`;
    this.cards.push({ el: c, t: performance.now() });
    this.ui.services.audio?.chime('good');
  }

  // ---------------------------------------------------------------- pieces
  private targetHtml(): string {
    const t = this.x.target;
    if (!t) return '';
    const x = this.x;
    let sub = '';
    let act = '';
    if (t.kind === 'flora' || t.kind === 'deposit' || t.kind === 'creature') {
      const w = x.world!;
      if (t.kind === 'deposit') {
        const d = w.deposits.find((dd) => `${w.id}:${dd.kind}` === t.id);
        if (d) sub = d.yields.map(([r]) => RES[r].name).join(' · ');
      } else if (t.kind === 'flora') {
        const sp = w.flora.find((f) => f.id === t.id);
        if (sp && t.known) sub = sp.latin;
      } else if (t.creature) {
        const sp = w.fauna[t.creature.species];
        if (t.known) sub = `${sp.latin} · ${sp.temperament}`;
        if (t.creature.state === 'stunned') sub += (sub ? ' · ' : '') + 'stunned';
      }
      act = t.known ? (t.kind === 'creature' ? '<b>LMB</b> stun' : '<b>LMB</b> mine') : `<b>RMB</b> analyse${t.kind === 'creature' ? '' : ' · <b>LMB</b> mine'}`;
      if (!t.known && t.kind === 'creature') act = '<b>RMB</b> analyse · <b>LMB</b> stun';
    } else if (t.kind === 'poi') { act = t.dist < 8 ? `<b>E</b> ${esc(t.use ?? 'use')}` : 'Get closer'; sub = t.known ? 'Visited' : ''; }
    else if (t.kind === 'wren') act = '<b>E</b> climb in';
    else if (t.kind === 'asteroid') act = t.dist < 1500 ? '<b>LMB</b> mine' : 'Get within 1.5 km to mine';
    else if (t.kind === 'asterion' || t.kind === 'station') act = t.dist < 1500 ? '<b>E</b> dock' : '';
    else if (t.kind === 'body') { const sb = x.layout.bodies.find((b) => b.id === t.id); sub = sb ? (sb.giant ? 'Gas giant · skim it for fuel' : sb.landable ? x.profile(sb.id).hazardLabel : 'Cannot land: ' + x.profile(sb.id).why) : ''; }
    const unknown = !t.known && (t.kind === 'flora' || t.kind === 'creature' || t.kind === 'deposit');
    return `<div class="tn${unknown ? ' unk' : ''}">${unknown ? '? ' : ''}${esc(t.name)} <span>${fmtDist(t.dist)}</span></div>${sub ? `<div class="ts">${esc(sub)}</div>` : ''}${act ? `<div class="ta">${act}</div>` : ''}`;
  }

  private infoHtml(): string {
    const x = this.x, s = x.s;
    const sys = x.system.name;
    let where = '', detail = '';
    if (s.mode === 'surface' && x.world) {
      const w = x.world;
      const day = x.sun[1] > 0.05 ? 'Day' : x.sun[1] > -0.08 ? 'Dusk' : 'Night';
      const p = x.progress(w);
      where = `${esc(w.name)}`;
      detail = `${esc(x.tempLabel())} · ${w.breathable ? 'Breathable' : esc(w.hazardLabel)}${x.storm.active ? ' · <b class="warn">Storm</b>' : ''} · ${day}`;
      detail += `<div class="prog">Flora ${p.flora[0]}/${p.flora[1]} · Fauna ${p.fauna[0]}/${p.fauna[1]} · Minerals ${p.minerals[0]}/${p.minerals[1]}</div>`;
      if (!s.onFoot) detail += `<div class="prog">Altitude ${fmtDist(Math.max(0, x.shipAlt()))} · ${Math.round(s.ship.speed)} m/s${x.landing ? ' · <b>landing</b>' : ''}</div>`;
    } else if (s.mode === 'space') {
      const n = x.nearest();
      where = 'Space';
      detail = `${Math.round(s.space.speed).toLocaleString('en')} m/s${x.cruise ? ` · <b class="accent">Cruise ${Math.round(x.cruiseSpool * 100)}%</b>` : ''}`;
      if (n.sb) detail += `<div class="prog">Nearest: ${esc(x.nameOf(n.sb.id, n.sb.name))} ${fmtDist(Math.max(0, n.d))}</div>`;
    } else if (s.mode === 'docked') {
      where = s.docked === 'station' ? esc(x.layout.station.name) : 'Asterion';
      detail = 'Docked';
    }
    const g = s.guide < GUIDE.length ? `<div class="guide"><span>Field guide ${s.guide + 1}/${GUIDE.length}</span>${esc(GUIDE[s.guide].text)}</div>` : '';
    return `<div class="sys">${esc(sys)}</div><div class="where">${where}</div><div class="det">${detail}</div>${g}`;
  }

  private rightHtml(): string {
    const s = this.x.s;
    return `<span class="cred">◈ ${Math.round(s.credits).toLocaleString('en')}</span><span class="cells" title="Jump cells">⬢ ${this.x.has('jumpcell')}</span><button data-x="menu" title="Pack and crafting (Tab)">Pack <kbd>Tab</kbd></button><button data-x="pause" title="Menu (Esc)">☰</button>`;
  }

  private metersHtml(): string {
    const x = this.x, s = x.s, su = s.suit;
    let h = '';
    if (s.mode === 'surface' && s.onFoot) {
      h += meter('Life support', su.o2, 100, 'o2', x.world?.breathable ? 'air is breathable' : '');
      const hz = x.severity > 0.05 ? `${esc(x.world?.hazardLabel ?? '')} · ${esc(x.tempLabel())}` : 'mild';
      h += meter('Hazard protection', su.hazard, 100, 'hz', hz);
      h += meter('Health', su.health, 100, 'hp', su.shield > 0 ? `shield ${Math.round(su.shield)}%` : '');
      h += `<div class="exm jet"><div class="exm-l">Jetpack</div><div class="exm-bar thin"><i style="width:${su.jet.toFixed(0)}%"></i></div></div>`;
    } else {
      h += meter('Hull', s.wren.hull, x.shipMaxHull, 'hull');
      h += meter('Fuel', s.wren.fuel, 100, 'fuel', 'hydrogen');
      if (s.mode === 'surface') h += meter('Life support', su.o2, 100, 'o2', 'refilling in the ship');
    }
    return h;
  }

  private toolHtml(): string {
    const t = this.x.s.tool;
    return `<div class="exm tool"><div class="exm-l">Prospector</div><div class="exm-bar"><i style="width:${t.charge.toFixed(0)}%"></i></div><div class="exm-v">${Math.round(t.charge)}%</div></div><div class="exm heat${this.x.overheated ? ' low' : ''}"><div class="exm-l">${this.x.overheated ? 'Overheated' : 'Heat'}</div><div class="exm-bar thin"><i style="width:${t.heat.toFixed(0)}%"></i></div></div>`;
  }

  private keysHtml(v: HudView): string {
    const x = this.x, s = x.s;
    const k = (key: string, what: string) => `<span><kbd>${key}</kbd> ${what}</span>`;
    if (v.scene === 'map') return k('Drag', 'rotate') + k('Scroll', 'zoom') + k('Click', 'pick a star') + k('M', 'back');
    if (s.mode === 'docked' || x.warp) return '';
    if (this.menu) return k('Tab', 'close') + k('Esc', 'menu');
    if (s.mode === 'space') return k('Mouse', 'steer') + k('W/S', 'throttle') + k('Shift', 'boost') + k('A/D', 'roll') + k('Space', x.cruise ? 'drop out' : 'cruise') + k('LMB', 'mine') + k('E', 'dock') + k('M', 'map') + k('Tab', 'pack');
    if (!s.onFoot) {
      if (s.ship.landed) return k('W or Space', 'take off') + k('E', 'climb out') + k('Mouse', 'look') + k('Tab', 'pack') + k('M', 'map');
      return k('Mouse', 'steer') + k('W/S', 'throttle') + k('Shift', 'boost') + k('A/D', 'turn') + k('Space/Q', 'up/down') + k('E', 'land') + k('C', 'scan') + k('Climb', 'to reach space');
    }
    return k('WASD', 'move') + k('Shift', 'run') + k('Space', 'jump · hold: jetpack') + k('LMB', 'mine') + k('RMB', 'analyse') + k('C', 'scan') + k('E', 'use') + k('R', 'recharge') + k('Tab', 'pack') + k('M', 'map');
  }

  // ---------------------------------------------------------------- markers and compass
  private updateMarkers(v: HudView) {
    const x = this.x, s = x.s;
    const items: { pos: readonly number[]; icon: string; label: string; cls: string; far?: boolean }[] = [];
    const busy = v.scene === 'map' || s.mode === 'docked';
    if (!busy && v.scene === 'ground' && x.field) {
      const me = s.onFoot ? s.player : s.ship;
      const d2 = (p: readonly number[]) => Math.hypot(p[0] - me.x, p[2] - me.z);
      if (s.onFoot) items.push({ pos: [s.ship.x, s.ship.y + 4, s.ship.z], icon: '✈', label: `Wren ${fmtDist(d2([s.ship.x, 0, s.ship.z]))}`, cls: 'wren' });
      for (const p of x.knownPois()) {
        const known = s.known.pois.includes(p.id);
        items.push({ pos: [p.x, p.y + 3, p.z], icon: '◆', label: `${known ? '' : POI_NAMES[p.kind] + ' '}${fmtDist(d2([p.x, 0, p.z]))}`, cls: known ? 'poi done' : 'poi' });
      }
      for (const m of x.markers) {
        const d = d2(m.pos);
        if (d > 300) continue;
        items.push({ pos: m.pos, icon: '•', label: m.label, cls: 'dep', far: d > 60 });
      }
    } else if (!busy && v.scene === 'space') {
      const P = s.space.pos;
      const dist = (p: readonly number[], r = 0) => Math.max(0, Math.hypot(p[0] - P[0], p[1] - P[1], p[2] - P[2]) - r);
      for (const b of x.layout.bodies) items.push({ pos: b.pos, icon: b.giant ? '◍' : b.landable ? '◉' : '○', label: `${x.nameOf(b.id, b.name)} ${fmtDist(dist(b.pos, b.radius))}`, cls: b.landable ? 'body land' : 'body' });
      items.push({ pos: s.asterion, icon: '⬡', label: `Asterion ${fmtDist(dist(s.asterion))}`, cls: 'home' });
      items.push({ pos: x.layout.station.pos, icon: '◇', label: `${x.layout.station.name} ${fmtDist(dist(x.layout.station.pos))}`, cls: 'station' });
    }
    let i = 0;
    for (const it of items) {
      const p = v.project(it.pos);
      if (!p || p.behind || p.x < -40 || p.y < -40 || p.x > v.size.x + 40 || p.y > v.size.y + 40) continue;
      let e = this.markerPool[i];
      if (!e) { e = el('div', 'exk', this.els.markers); this.markerPool.push(e); }
      e.style.display = 'block';
      e.style.transform = `translate(${p.x.toFixed(0)}px, ${p.y.toFixed(0)}px)`;
      const cls = `exk ${it.cls}${it.far ? ' far' : ''}`;
      if (e.className !== cls) e.className = cls;
      const html = `<i>${it.icon}</i><span>${esc(it.label)}</span>`;
      if (e.innerHTML !== html) e.innerHTML = html;
      i++;
    }
    for (; i < this.markerPool.length; i++) this.markerPool[i].style.display = 'none';
    // Compass (ground only)
    const cp = this.els.compass;
    if (busy || v.scene !== 'ground') { cp.style.display = 'none'; return; }
    cp.style.display = 'block';
    const W = 560, half = Math.PI / 2;
    const head = v.bearing();
    const ticks: { a: number; label: string; cls: string }[] = [['N', 0], ['NE', 0.25], ['E', 0.5], ['SE', 0.75], ['S', 1], ['SW', 1.25], ['W', 1.5], ['NW', 1.75]].map(([l, f]) => ({ a: (f as number) * Math.PI, label: l as string, cls: (l as string).length === 1 ? 'cardinal' : 'ordinal' }));
    const me = s.onFoot ? s.player : s.ship;
    const brg = (p: readonly number[]) => Math.atan2(p[0] - me.x, -(p[2] - me.z));
    if (s.onFoot) ticks.push({ a: brg([s.ship.x, 0, s.ship.z]), label: '✈', cls: 'wren' });
    for (const p of x.knownPois()) ticks.push({ a: brg([p.x, 0, p.z]), label: '◆', cls: s.known.pois.includes(p.id) ? 'poi done' : 'poi' });
    let j = 0;
    for (const t of ticks) {
      let d = ((t.a - head) % TAU + TAU) % TAU;
      if (d > Math.PI) d -= TAU;
      if (Math.abs(d) > half) continue;
      let e = this.compassPool[j];
      if (!e) { e = el('div', 'exc', cp); this.compassPool.push(e); }
      e.style.display = 'block';
      e.style.left = `${(W / 2 + (d / half) * (W / 2)).toFixed(0)}px`;
      const cls = `exc ${t.cls}`;
      if (e.className !== cls) e.className = cls;
      if (e.textContent !== t.label) e.textContent = t.label;
      j++;
    }
    for (; j < this.compassPool.length; j++) this.compassPool[j].style.display = 'none';
  }

  // ---------------------------------------------------------------- menus
  toggleMenu() {
    if (this.x.s.mode === 'docked') return;
    this.menu = this.menu ? null : 'pack';
    this.menuHtml = '';
    this.refreshMenu(true);
  }

  refreshMenu(force: boolean) {
    const m = this.els.menu;
    if (!this.menu) { m.classList.add('hidden'); this.menuHtml = ''; return; }
    m.classList.remove('hidden');
    const active = document.activeElement as HTMLElement | null;
    if (!force && active && m.contains(active) && active.tagName === 'INPUT') return;
    const html = this.menuBody();
    if (html === this.menuHtml) return;
    const sc = m.querySelector('.exmenu-body')?.scrollTop ?? 0;
    m.innerHTML = html;
    this.menuHtml = html;
    const body = m.querySelector('.exmenu-body');
    if (body) body.scrollTop = sc;
  }

  private menuBody(): string {
    const x = this.x, s = x.s;
    const docked = s.mode === 'docked';
    const station = docked && s.docked === 'station';
    const tabs: [Tab, string][] = [...(station ? [['trade', 'Trade'] as [Tab, string]] : []), ['pack', 'Pack'], ['refine', 'Refine'], ['upgrades', 'Upgrades'], ['survey', 'Survey'], ['guide', 'Guide']];
    if (!tabs.some(([t]) => t === this.menu)) this.menu = tabs[0][0];
    let head = '';
    if (docked) {
      const where = station ? x.layout.station.name : 'The Asterion';
      head = `<div class="exmenu-dock"><div><div class="dk">Docked</div><div class="dn">${esc(where)}</div><div class="dim small">${station ? 'Trade post. Repairs and fuel cost credits here.' : 'Home. Repairs, fuel and refills are free. The fabricator can upgrade the drive.'}</div></div>
        <div class="row"><button data-x="launch" class="primary">Launch <kbd>Space</kbd></button>${station ? '<button data-x="service">Refuel and repair</button>' : ''}${!station ? '<button data-x="map">Galaxy map · jump <kbd>M</kbd></button>' : ''}</div></div>`;
    }
    let h = `<div class="exmenu-card">${head}<div class="exmenu-tabs">${tabs.map(([t, l]) => `<button data-x="tab" data-arg="${t}" class="${this.menu === t ? 'on' : ''}">${l}</button>`).join('')}${docked ? '' : '<button data-x="close" class="ghost close">✕</button>'}</div><div class="exmenu-body">`;
    switch (this.menu) {
      case 'pack': h += this.packTab(); break;
      case 'refine': h += this.refineTab(); break;
      case 'upgrades': h += this.upgradesTab(); break;
      case 'survey': h += this.surveyTab(); break;
      case 'guide': h += this.guideTab(); break;
      case 'trade': h += this.tradeTab(); break;
    }
    return h + '</div></div>';
  }

  private resCell(r: ResId): string {
    const x = this.x, n = x.has(r);
    return `<div class="exres${n ? '' : ' none'}" title="${esc(RES[r].note)}"><i style="background:${RES[r].color}">${esc(RES[r].symbol)}</i><b>${esc(RES[r].name)}</b><span>${n}<small>/${x.cap(r)}</small></span></div>`;
  }

  private packTab(): string {
    const x = this.x, s = x.s;
    let h = `<div class="exgrid">${RESOURCES.map((r) => this.resCell(r.id)).join('')}</div>`;
    h += `<h4>Recharge</h4><p class="small dim">Life support uses oxygen, hazard protection uses lithium, the Prospector uses carbon. Near or in the Wren, hydrogen refuels it and iron patches the hull.</p>`;
    h += `<div class="row"><button data-x="recharge" class="primary">Recharge everything <kbd>R</kbd></button></div>`;
    h += `<div class="small dim">Life support ${Math.round(s.suit.o2)}% · Hazard ${Math.round(s.suit.hazard)}% · Prospector ${Math.round(s.tool.charge)}% · Wren fuel ${Math.round(s.wren.fuel)}% · Hull ${Math.round(s.wren.hull)}/${x.shipMaxHull}</div>`;
    return h;
  }

  private cost(c: Partial<Record<ResId, number>>): string {
    if (this.x.freeMaterials) return `<span class="ok">No materials needed</span>`;
    return (Object.entries(c) as [ResId, number][]).map(([r, n]) => `<span class="${this.x.has(r) >= n ? 'ok' : 'short'}">${n} ${esc(RES[r].name)} <small>(${this.x.has(r)})</small></span>`).join(' + ');
  }

  private refineTab(): string {
    const x = this.x;
    let h = '<p class="small dim">The suit carries a small refiner. Turn what you mine into what you need.</p>';
    for (const r of RECIPES) {
      const room = Math.min(...(Object.entries(r.out) as [ResId, number][]).map(([k, n]) => Math.floor((x.cap(k) - x.has(k)) / n)));
      const max = x.freeMaterials ? Math.max(0, Math.min(room, 50)) : Math.min(...(Object.entries(r.in) as [ResId, number][]).map(([k, n]) => Math.floor(x.has(k) / n)));
      const out = (Object.entries(r.out) as [ResId, number][]).map(([k, n]) => `${n} ${esc(RES[k].name)}`).join(' + ');
      h += `<div class="exrow"><div class="exrow-main"><b>${esc(r.name)}</b><div class="small">${x.freeMaterials ? `<span class="ok">Free</span>` : this.cost(r.in)} → ${out}</div><div class="small dim">${esc(r.note)}</div></div><div class="exrow-act"><button data-x="refine" data-arg="${r.id}:1" ${max < 1 ? 'disabled' : ''}>×1</button><button data-x="refine" data-arg="${r.id}:5" ${max < 5 ? 'disabled' : ''}>×5</button><button data-x="refine" data-arg="${r.id}:${Math.max(1, max)}" ${max < 1 ? 'disabled' : ''}>All (${max})</button></div></div>`;
    }
    return h;
  }

  private upgradesTab(): string {
    const x = this.x;
    let h = '';
    let group = '';
    for (const u of UPGRADES) {
      if (u.group !== group) { group = u.group; h += `<h4>${group === 'Wren' ? 'The Wren' : group === 'Asterion' ? 'The Asterion (fabricator only)' : group === 'Prospector' ? 'Prospector (mining tool)' : 'Suit'}</h4>`; }
      const l = x.lvl(u.id);
      const pips = u.levels.map((_, i) => `<i class="${i < l ? 'on' : ''}"></i>`).join('');
      const next = u.levels[l];
      const can = x.canUpgrade(u.id);
      h += `<div class="exrow"><div class="exrow-main"><b>${esc(u.name)}</b> <span class="pips">${pips}</span><div class="small dim">${esc(u.effect)}</div>${next ? `<div class="small">${x.freeMaterials ? '' : `${this.cost(next.cost)} + `}<span class="${x.s.credits >= next.credits ? 'ok' : 'short'}">${next.credits.toLocaleString('en')} ◈</span></div>` : '<div class="small good">Fully upgraded</div>'}</div><div class="exrow-act">${next ? `<button data-x="upgrade" data-arg="${u.id}" class="${can.ok ? 'primary' : ''}" ${can.ok ? '' : `disabled title="${esc(can.reason ?? '')}"`}>Install</button>` : ''}</div></div>`;
    }
    h += `<p class="small dim">Jump range: ${x.jumpRange} light-years.</p>`;
    return h;
  }

  private surveyTab(): string {
    const x = this.x, s = x.s;
    let h = '';
    const w = s.mode === 'surface' ? x.world : undefined;
    if (w) {
      const p = x.progress(w);
      h += `<h4>${esc(w.name)} <span class="dim small">${esc(w.body.type)} · ${(w.gravity / 9.81).toFixed(2)} g · ${w.pressure.toFixed(2)} bar · ${esc(w.life)} life</span></h4>`;
      h += `<div class="small">Flora ${p.flora[0]}/${p.flora[1]} · Fauna ${p.fauna[0]}/${p.fauna[1]} · Minerals ${p.minerals[0]}/${p.minerals[1]} — catalogue everything for a ${REWARD.complete.toLocaleString('en')} ◈ survey bonus.</div>`;
      h += `<div class="exrow"><div class="exrow-main">Rename this world</div><div class="exrow-act"><input data-rename="${esc(w.id)}" value="${esc(w.name)}" maxlength="32"></div></div>`;
      const row = (id: string, name: string, latin: string, known: boolean, note: string) => known
        ? `<div class="exrow"><div class="exrow-main"><b>${esc(name)}</b> <i class="dim small">${esc(latin)}</i><div class="small dim">${esc(note)}</div></div><div class="exrow-act"><input data-rename="${esc(id)}" value="${esc(name)}" maxlength="32" title="Rename"></div></div>`
        : `<div class="exrow unk"><div class="exrow-main"><b>? Uncatalogued</b><div class="small dim">${esc(note)}</div></div></div>`;
      if (w.flora.length) { h += '<h4>Flora</h4>'; for (const f of w.flora) h += row(f.id, x.nameOf(f.id, f.name), f.latin, s.known.flora.includes(f.id), `${f.kind}${f.solid ? ', tall' : ''}`); }
      if (w.fauna.length) { h += '<h4>Fauna</h4>'; for (const f of w.fauna) h += row(f.id, x.nameOf(f.id, f.name), f.latin, s.known.fauna.includes(f.id), s.known.fauna.includes(f.id) ? `${f.kind} · ${f.temperament} · ${f.diet} · active ${f.active}` : f.kind); }
      h += '<h4>Minerals</h4>';
      for (const d of w.deposits) {
        const known = s.known.minerals.includes(`${w.id}:${d.kind}`);
        h += `<div class="exrow${known ? '' : ' unk'}"><div class="exrow-main"><b>${known ? esc(d.name) : '? ' + esc(d.name)}</b><div class="small dim">${d.yields.map(([r]) => esc(RES[r].name)).join(' · ')}</div></div></div>`;
      }
    } else h += `<p class="dim">Land on a world to survey it. You are in ${esc(x.system.name)}.</p>`;
    h += `<h4>Your record</h4><div class="small">${s.known.flora.length} plants · ${s.known.fauna.length} animals · ${s.known.minerals.length} minerals catalogued · ${s.known.worlds.length} worlds landed on · ${s.known.systems.length} systems visited · ${s.stats.jumps} jumps · ${fmtDist(s.stats.walked)} walked</div>`;
    return h;
  }

  private guideTab(): string {
    const s = this.x.s;
    let h = '<h4>Field guide</h4><ol class="exguide">';
    GUIDE.forEach((g, i) => { h += `<li class="${i < s.guide ? 'done' : i === s.guide ? 'now' : ''}">${i < s.guide ? '✓ ' : ''}${esc(g.text)}</li>`; });
    h += '</ol><p class="small dim">Every finished step pays 250 ◈.</p>';
    h += `<h4>Survival</h4><ul class="small"><li>Life support drains everywhere you cannot breathe. Mine oxygen-bearing plants and press <kbd>R</kbd>.</li><li>Hazard protection drains in cold, heat, radiation and corrosive air. Lithium (white salt crusts) recharges it. Shelters refill everything.</li><li>The Wren refills your suit while you sit in it. Climb in to get warm.</li><li>Rare and valuable finds sell well at stations. ${this.x.freeMaterials ? 'In free play the refiner and upgrades need no materials: make jump cells from nothing in Tab → Refine.' : 'Jump cells take helium-3 (airless moons, gas giants) and deuterium (frozen worlds, ice asteroids).'}</li></ul>`;
    h += '<h4>Controls</h4><table class="tbl small">' + [
      ['WASD · Shift · Space', 'Walk · run · jump (hold in the air for the jetpack)'],
      ['Left mouse (hold)', 'Mine with the Prospector · stun an animal'],
      ['Right mouse (hold)', 'Analyse a plant, animal or mineral'],
      ['C · E · R', 'Scan · use, board, land, dock · recharge'],
      ['In the Wren', 'Mouse steers, W/S throttle, Shift boost, A/D turn, Space/Q hover up/down'],
      ['In space', 'Space toggles the cruise drive, A/D roll, E docks'],
      ['Tab · M · Esc · F5', 'Pack · galaxy map · menu · save'],
    ].map(([k, v]) => `<tr><td><kbd>${k}</kbd></td><td>${v}</td></tr>`).join('') + '</table>';
    const read = LOGS.filter((_, i) => s.flags.includes('log:' + i));
    if (read.length) h += '<h4>Recovered logs</h4>' + read.map((l) => `<div class="exlog"><b>${esc(l.title)}</b> <span class="dim small">${esc(l.who)}</span><p class="small">${esc(l.text)}</p></div>`).join('');
    return h;
  }

  private tradeTab(): string {
    const x = this.x;
    let h = '<p class="small dim">Sell what you carry. Fuels and common materials can be bought at one and a half times their price.</p><h4>Sell</h4>';
    for (const r of RESOURCES) {
      const n = x.has(r.id);
      if (!n || r.noTrade) continue;
      h += `<div class="exrow"><div class="exrow-main">${this.resCell(r.id)}<div class="small dim">${r.price} ◈ each</div></div><div class="exrow-act"><button data-x="sell" data-arg="${r.id}:1">1</button><button data-x="sell" data-arg="${r.id}:10" ${n < 10 ? 'disabled' : ''}>10</button><button data-x="sell" data-arg="${r.id}:all" class="primary">All · ${(n * r.price).toLocaleString('en')} ◈</button></div></div>`;
    }
    h += '<h4>Buy</h4>';
    for (const id of ['oxygen', 'hydrogen', 'lithium', 'carbon', 'iron', 'copper', 'helium3', 'deuterium'] as ResId[]) {
      const p = Math.ceil(RES[id].price * 1.5);
      h += `<div class="exrow"><div class="exrow-main">${this.resCell(id)}<div class="small dim">${p} ◈ each</div></div><div class="exrow-act"><button data-x="buy" data-arg="${id}:1">1</button><button data-x="buy" data-arg="${id}:10">10</button><button data-x="buy" data-arg="${id}:50">50</button></div></div>`;
    }
    return h;
  }

  // ---------------------------------------------------------------- galaxy map card
  private updateMapCard(v: HudView) {
    const card = this.els.mapcard;
    if (v.scene !== 'map') { card.classList.add('hidden'); this.html.mapcard = ''; return; }
    card.classList.remove('hidden');
    const x = this.x;
    const list = x.starsInRange().slice(0, 14);
    const sel: (StarSummary & { d?: number }) | undefined = this.mapSel ? x.game.galaxy.summaryById(this.mapSel) : undefined;
    const visited = (id: string) => x.s.known.systems.includes(id);
    let h = `<div class="mc-head"><b>Galaxy map</b><button data-x="map" class="ghost">✕ <kbd>M</kbd></button></div>`;
    h += `<div class="small">You are at <b>${esc(x.system.name)}</b>. Jump range ${x.jumpRange} ly · jump cells ⬢ ${x.has('jumpcell')}</div>`;
    if (sel) {
      const here = x.here?.pos ?? x.system.pos;
      const d = Math.hypot(sel.pos[0] - here[0], sel.pos[1] - here[1], sel.pos[2] - here[2]);
      const can = x.canJump(sel.id);
      h += `<div class="mc-sel"><div class="n">${esc(sel.name)}</div><div class="small">${esc(sel.spectral)} · ${d.toFixed(1)} ly${sel.multiplicity > 1 ? ` · ${sel.multiplicity} stars` : ''}${sel.station ? ' · station' : ''}${visited(sel.id) ? ' · visited' : ''}</div>`;
      h += `<button data-x="jump" data-arg="${esc(sel.id)}" class="${can.ok ? 'primary' : ''} block" ${can.ok ? '' : 'disabled'}>Jump (uses 1 jump cell)</button>${can.ok ? '' : `<div class="small warn">${esc(can.reason ?? '')}</div>`}</div>`;
    }
    h += '<div class="mc-list">' + (list.length ? list.map((st) => `<button data-x="mapsel" data-arg="${esc(st.id)}" class="${this.mapSel === st.id ? 'on' : ''}"><b>${esc(st.name)}</b> <span>${esc(st.spectral)} · ${st.d.toFixed(1)} ly${visited(st.id) ? ' ✓' : ''}</span></button>`).join('') : '<p class="dim small">No stars within range. Upgrade the drive lattice at the Asterion.</p>') + '</div>';
    if (this.html.mapcard !== h) { this.html.mapcard = h; card.innerHTML = h; }
  }
}

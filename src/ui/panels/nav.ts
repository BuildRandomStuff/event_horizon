/** Navigation console: in-system transfers, docking, landing, the metric drive and route planning. */
import type { UI } from '../ui';
import { btn, bar, esc, kv, tabs } from '../dom';
import { AU, fmtDuration, fmtDistance, fmtMass } from '../../core/units';
import { allBodies } from '../../astro/planets';
import { dist } from '../../core/vec';
import { jumpRange } from '../../ship/sim';

export function registerNav(ui: UI) {
  const g = ui.game;
  ui.v.navTab ??= 'system';

  ui.panel({
    id: 'nav', title: 'Navigation', icon: '⌖', key: 'n', dock: true, short: 'Navigate', live: 600, wide: false,
    // Opening the navigation console counts as taking the command chair (first commissioning objective).
    after: () => { g.s.story.flags.satBridge = true; },
    render: () => {
      const s = g.s;
      const tab = ui.v.navTab;
      let h = tabs(tab, [['system', 'This system'], ['jump', 'Interstellar']], 'nav-tab');
      if (tab === 'system') h += systemTab(ui);
      else h += jumpTab(ui);
      if (s.loc.mode === 'transit' || s.loc.mode === 'jump') {
        const arrive = s.loc.transfer?.arrive ?? s.loc.jump?.arrive ?? s.t;
        h = `<div class="card"><b>Under way.</b> Arrival in ${fmtDuration(arrive - s.t)}. ${btn('Skip to arrival', 'skip', String(arrive - s.t + 1), 'primary')}</div>` + h;
      }
      return h;
    },
  });

  ui.action('nav-tab', (a) => { ui.v.navTab = a; });
  ui.action('travel', (a) => {
    const r = a === 'jump-point' ? g.travelTo({ jumpPoint: true }) : g.travelTo({ bodyId: a });
    ui.result(r);
    if (r.ok) ui.r.setFocus('ship');
  });
  ui.action('dock', () => ui.result(g.dock()));
  ui.action('undock', () => { g.undock(); });
  ui.action('land', () => { const r = g.land(); ui.result(r, 'Touchdown.'); if (r.ok) { ui.close(); ui.setView('surface'); } });
  ui.action('launch', () => { const r = g.launch(); ui.result(r, 'Back in orbit.'); if (r.ok) ui.setView('exterior'); });
  ui.action('orbit-alt', (a) => g.setOrbitAltitude(Number(a) * 1000));
  ui.action('charge', (a) => { if (a === 'on') g.startCharging(); else g.stopCharging(); });
  ui.action('charge-wait', (a) => { g.startCharging(); g.waitTo(g.s.t + Number(a)); });
  ui.action('jump', (a) => { const r = g.jump(a); ui.result(r); if (r.ok) { ui.close(); ui.setView('exterior'); ui.r.setFocus('ship'); } });
  ui.action('route', (a) => {
    const r = g.planRouteTo(a);
    if (!r) ui.toast('No route within the drive’s range. Upgrade the drive or reduce mass.', 'warn');
    else { ui.toast(`Route: ${r.length} jumps.`, 'good'); updateRouteLine(ui); }
  });
  ui.action('route-clear', () => { g.s.route = undefined; ui.r.map.setRoute(null); });
  ui.action('select-star', (a) => { ui.v.jumpTarget = a; ui.r.map.selected = g.galaxy.summaryById(a) ?? null; });
  ui.action('show-map', () => { ui.setView('map'); const t = ui.v.jumpTarget && g.galaxy.summaryById(ui.v.jumpTarget); if (t) ui.r.map.focus(t.pos); });
  ui.action('nav-dest', (a) => { ui.v.navDest = a; });
}

function updateRouteLine(ui: UI) {
  const g = ui.game;
  const r = g.s.route;
  if (!r) { ui.r.map.setRoute(null); return; }
  const pts = [g.shipLy(), ...r.hops.map((h) => g.galaxy.summaryById(h.id)?.pos ?? g.shipLy())];
  ui.r.map.setRoute(pts);
}

function systemTab(ui: UI): string {
  const g = ui.game;
  const s = g.s;
  const sys = g.system;
  const loc = s.loc;
  const body = g.currentBody();
  let h = '';
  // Current situation
  const rows: [string, string][] = [
    ['System', esc(sys.special === 'choir' ? 'The Choir (Veil core)' : sys.name)],
    ['Position', loc.mode === 'docked' ? `Docked at ${esc(sys.station?.name)}` : loc.mode === 'orbit' ? `Orbiting ${esc(body?.name)} at ${((loc.orbitAlt ?? 0) / 1000).toFixed(0)} km` : loc.mode === 'landed' ? `On the surface of ${esc(body?.name)}` : `${(g.primaryDistance() / AU).toFixed(2)} AU from the primary`],
    ['Jump threshold', `${(sys.jumpThreshold / AU).toFixed(2)} AU`],
    ['Propellant', Object.entries(s.ship.propellant).filter(([, v]) => v > 1).map(([k, v]) => `${k} ${fmtMass(v)}`).join(' · ') || 'none'],
  ];
  h += kv(rows);
  // Local actions
  h += '<div class="row">';
  if (loc.mode === 'docked') h += btn('Undock', 'undock');
  if (loc.mode === 'orbit' && sys.station && loc.bodyId === sys.station.bodyId) h += btn(`Dock at ${esc(sys.station.name)}`, 'dock', '', 'primary');
  if (loc.mode === 'orbit' && body) h += body.landable ? btn(`Land on ${esc(body.name)}`, 'land', '', 'primary') : `<span class="dim small">${esc(body.landingNote)}</span>`;
  if (loc.mode === 'landed') h += btn('Launch to orbit', 'launch', '', 'primary');
  if (loc.mode === 'orbit') h += ` <label class="small">Altitude <select data-change="orbit-alt">${[200, 400, 1000, 5000, 20000, 100000].map((k) => `<option value="${k}"${Math.abs((loc.orbitAlt ?? 0) / 1000 - k) < 1 ? ' selected' : ''}>${k.toLocaleString()} km</option>`).join('')}</select></label>`;
  h += '</div>';
  // Destinations
  h += '<h3>Destinations</h3><div class="scroll list">';
  const here = g.shipPos();
  const dests: { id: string; name: string; info: string; d: number }[] = [];
  for (const b of allBodies(sys.bodies)) {
    if (b.kind === 'belt') continue;
    const p = g.planTo({ bodyId: b.id });
    dests.push({ id: b.id, name: b.name, info: `${b.type}${b.landable ? ' · landable' : ''}${sys.station?.bodyId === b.id ? ' · station' : ''}`, d: p.distance });
  }
  dests.sort((a, b) => a.d - b.d);
  dests.push({ id: 'jump-point', name: 'Jump point', info: `beyond ${(sys.jumpThreshold / AU).toFixed(2)} AU`, d: g.planTo({ jumpPoint: true }).distance });
  for (const d of dests) {
    const plan = d.id === 'jump-point' ? g.planTo({ jumpPoint: true }) : g.planTo({ bodyId: d.id });
    const here2 = (d.id === loc.bodyId && (loc.mode === 'orbit' || loc.mode === 'docked' || loc.mode === 'landed')) || (d.id === 'jump-point' && loc.mode === 'space' && g.canJumpFromHere().ok);
    const sel = ui.v.navDest === d.id ? ' sel' : '';
    h += `<div class="item${sel}" data-act="nav-dest" data-arg="${esc(d.id)}"><div><b>${esc(d.name)}</b> <span class="dim">${esc(d.info)}</span><br><span class="small">${fmtDistance(d.d)} · ${plan.ok ? `${fmtDuration(plan.time)} · Δv ${(plan.dv / 1000).toFixed(1)} km/s${plan.propellant ? ` · ${fmtMass(plan.propellant)} ${plan.prop}` : ''}` : `<span class="warn">${esc(plan.reason ?? '')}</span>`}</span></div>
      <div>${here2 ? '<span class="good small">here</span>' : btn('Go', 'travel', d.id, plan.ok ? 'primary' : '', plan.ok ? '' : plan.reason)}${d.id !== 'jump-point' ? btn('👁', 'focus', d.id, 'ghost', 'Look at it') : ''}</div></div>`;
  }
  void here;
  h += '</div>';
  return h;
}

function jumpTab(ui: UI): string {
  const g = ui.game;
  const s = g.s;
  const st = g.stats;
  if (!st.drive) return '<p class="warn">No metric displacement drive fitted.</p>';
  const range = jumpRange(s.ship, st);
  const charge = s.ship.driveCharge;
  const can = g.canJumpFromHere();
  let h = kv([
    ['Drive', `${esc(st.drive ? 'MDD' : '')} · range ${range.toFixed(1)} ly at current mass`],
    ['Charge', `${(charge / 1e9).toFixed(0)} GJ ${bar(charge / st.drive.chargeEnergy)} ${s.ship.charging ? '<span class="good">charging</span>' : ''}`],
    ['Departure', can.ok ? '<span class="good">clear of the gravity well</span>' : `<span class="warn">${esc(can.reason)}</span>`],
  ]);
  h += `<div class="row">${s.ship.charging ? btn('Stop charging', 'charge', 'off') : btn('Charge drive', 'charge', 'on', 'primary')}${!can.ok && s.loc.mode !== 'jump' ? btn('Go to jump point', 'travel', 'jump-point') : ''}${btn('Open galaxy map', 'show-map')}</div>`;
  // Route
  const route = s.route;
  if (route?.hops.length) {
    const next = route.hops[0];
    const info = g.jumpInfo(next.id);
    h += `<h3>Route to ${esc(g.galaxy.summaryById(route.target)?.name ?? '')}</h3><ol class="route">${route.hops.map((x) => `<li>${esc(x.name)} <span class="dim">${x.distance.toFixed(1)} ly</span></li>`).join('')}</ol>`;
    h += jumpControls(ui, next.id, info);
    h += btn('Clear route', 'route-clear', '', 'ghost');
  }
  // Target selection
  const t = ui.v.jumpTarget ? g.galaxy.summaryById(ui.v.jumpTarget) : undefined;
  h += '<h3>Target</h3>';
  if (t) {
    const info = g.jumpInfo(t.id);
    const sys = g.galaxy.getSystem(t.id);
    h += `<div class="card"><b>${esc(t.special === 'choir' ? 'The Choir' : t.name)}</b> <span class="dim">${esc(t.spectral)} ${esc(t.kind)}${t.station ? ' · ' + esc(t.station) : ''}</span><br>
      <span class="small">${info.distance.toFixed(2)} ly · transit ${fmtDuration(info.transit)} · needs ${(info.need / 1e9).toFixed(0)} GJ</span>
      ${sys.lore ? `<p class="small dim">${esc(sys.lore)}</p>` : ''}
      ${s.visited.includes(t.id) ? '<span class="small good">visited</span>' : ''}</div>`;
    h += jumpControls(ui, t.id, info);
    if (info.distance > info.range) h += btn('Plot multi-jump route', 'route', t.id, 'primary');
  } else h += '<p class="dim small">Pick a star on the galaxy map (M), or one of the catalogued destinations:</p>';
  // Quick list: anchors and nearest stars
  const pos = g.shipLy();
  const anchors = g.galaxy.anchors.filter((a) => a.station || a.special || a.pulsar).map((a) => g.galaxy.anchorSummary(a)).filter((x) => x.id !== g.system.id).sort((a, b) => dist(a.pos, pos) - dist(b.pos, pos));
  h += '<div class="scroll list short">';
  for (const a of anchors.slice(0, 24)) {
    const d = dist(a.pos, pos);
    h += `<div class="item${ui.v.jumpTarget === a.id ? ' sel' : ''}" data-act="select-star" data-arg="${esc(a.id)}"><div><b>${esc(a.special === 'choir' ? 'The Choir' : a.name)}</b> <span class="dim small">${esc(a.station ?? a.special ?? a.spectral)}</span></div><div class="small ${d <= range ? 'good' : 'dim'}">${d.toFixed(1)} ly</div></div>`;
  }
  h += '</div>';
  return h;
}

function jumpControls(ui: UI, id: string, info: ReturnType<UI['game']['jumpInfo']>): string {
  const g = ui.game;
  let h = '<div class="row">';
  if (info.ok) h += btn(`Engage drive → ${esc(info.target?.name ?? '')}`, 'jump', id, 'primary big');
  else {
    h += `<span class="warn small">${esc(info.reason ?? '')}</span> `;
    if (info.distance <= info.range && g.s.ship.driveCharge < info.need) {
      const eta = g.chargeEta(info.need);
      if (isFinite(eta)) h += btn(`Charge & wait (${fmtDuration(eta)})`, 'charge-wait', String(eta + 60));
    }
  }
  return h + '</div>';
}

export { updateRouteLine };

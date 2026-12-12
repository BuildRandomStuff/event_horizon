/**
 * Engineering console: power, heat, propellant, radiation and life support;
 * every component's health with repair options; and the refit planner, a
 * grid editor where every change is re-analysed (mass, Δv, power and heat
 * balance, structural margin, jump range) before you commit it at a yard.
 */
import type { UI } from '../ui';
import { btn, bar, esc, kv, tabs } from '../dom';
import { COMPONENTS, def, MATERIAL_NAMES, PROPELLANT_INFO, Category } from '../../ship/components';
import { GRID_W, GRID_Y0, GRID_Y1, ShipDesign, analyzeDesign, canPlace, cloneDesign, deltaV, partAt, refitCost, structuralMargin, validateDesign, DesignStats } from '../../ship/design';
import { jumpRange, repairCost, repairPart, temperature, totalMass } from '../../ship/sim';
import { uid } from '../../core/rng';
import { fmtDate, fmtMass } from '../../core/units';
import { si } from '../dom';

const CAT_NAMES: Record<Category, string> = {
  habitat: 'Pressurised modules', propulsion: 'Engines', drive: 'Metric drive', tank: 'Tanks', power: 'Power', storage: 'Storage', thermal: 'Thermal', structure: 'Structure', science: 'Science', computing: 'Computing', comms: 'Comms', utility: 'Utility',
};

function designSummary(d: ShipDesign, st: DesignStats): [string, string][] {
  const prop = st.propellantCapacity;
  const dry = st.dryMass;
  const wet = dry + Object.values(prop).reduce((a, b) => a + b, 0);
  const rows: [string, string][] = [['Dry / wet mass', `${fmtMass(dry)} / ${fmtMass(wet)}`]];
  for (const [p, e] of Object.entries(st.thrustByProp)) {
    if (!e) continue;
    const dv = deltaV(e.isp, dry, prop as any, p as any);
    rows.push([`${p} engines`, `${si(e.thrust, 'N')} · Isp ${Math.round(e.isp).toLocaleString()} s · Δv ${(dv / 1000).toFixed(1)} km/s · ${(e.thrust / wet / 9.81).toFixed(3)} g`]);
  }
  const maxThrust = Math.max(0, ...Object.values(st.thrustByProp).map((e) => e?.thrust ?? 0));
  const sm = structuralMargin(d, wet, maxThrust);
  rows.push(['Power', `${si(st.generation, 'W')} generated + ${Math.round(st.solarArea)} m² solar · idle load ${si(st.consumptionIdle, 'W')} · all systems ${si(st.consumptionAll, 'W')}`]);
  rows.push(['Heat', `rejection ${si(st.heatRejection, 'W')} vs idle ${si(st.heatIdle, 'W')} ${st.heatRejection < st.heatIdle ? '<span class="bad">(insufficient)</span>' : ''}`]);
  rows.push(['Structure', isFinite(sm.margin) ? `margin ×${sm.margin.toFixed(2)}${sm.margin < 1.2 ? ' <span class="bad">weak</span>' : ''}` : '—']);
  if (st.drive) rows.push(['Metric drive', `${(st.drive.chargeEnergy / 1e9).toFixed(0)} GJ charge · ${si(st.drive.chargePower, 'W')} max charge rate · ref. range ${st.drive.rangeLy} ly at ${fmtMass(st.drive.refMass)}`]);
  rows.push(['Crew / compute', `${st.crew} berths · ${st.compute} TOPS · ${st.instruments.size} instrument suites`]);
  return rows;
}

export function registerEngineering(ui: UI) {
  const g = ui.game;
  ui.v.engTab ??= 'status';

  ui.panel({
    id: 'engineering', title: 'Engineering', icon: '⚙', key: 'g', dock: true, short: 'Ship', live: 700, wide: true,
    render: () => {
      const tab = ui.v.engTab;
      let h = tabs(tab, [['status', 'Status'], ['parts', 'Components'], ['shipyard', 'Refit planner'], ['log', 'Ship log']], 'eng-tab');
      if (tab === 'status') h += statusTab(ui);
      if (tab === 'parts') h += partsTab(ui);
      if (tab === 'shipyard') h += shipyardTab(ui);
      if (tab === 'log') h += `<div class="scroll"><table class="data">${[...g.s.ship.log].reverse().slice(0, 120).map((l) => `<tr class="${l.kind}"><td class="small dim">${fmtDate(l.t)}</td><td>${esc(l.text)}</td></tr>`).join('')}</table></div>`;
      return h;
    },
  });
  ui.panel({ id: 'ship', title: 'Ship status', icon: '⚙', render: () => statusTab(ui), live: 700 });
  ui.panel({ id: 'shipyard', title: 'Refit planner', icon: '✎', render: () => shipyardTab(ui), wide: true });
  ui.panel({ id: 'fab', title: 'Fabrication', icon: '🛠', render: () => fabTab(ui), live: 1500 });

  ui.action('eng-tab', (a) => { ui.v.engTab = a; });
  ui.action('toggle-part', (a) => { const ps = g.s.ship.parts[a]; if (ps) ps.enabled = !ps.enabled; });
  ui.action('repair-self', (a) => { const r = repairPart(g.s.ship, a, g.s.t); ui.result(r, 'Repaired.'); if (r.ok) g.s.t += 3600 * repairCost(g.s.ship.design.parts.find((p) => p.uid === a)!.defId); });
  ui.action('repair-elias', (a) => ui.toast(g.askEliasRepair(a)));
  // Shipyard
  ui.action('yard-pick', (a) => { ui.v.yardPick = a; ui.v.yardSel = undefined; });
  ui.action('yard-cell', (a) => {
    const d: ShipDesign = ui.v.draft;
    const [x, y] = a.split(',').map(Number);
    const hit = partAt(d, x, y);
    if (hit) { ui.v.yardSel = hit.uid; return; }
    if (ui.v.yardSel) {
      const p = d.parts.find((q) => q.uid === ui.v.yardSel);
      if (p && canPlace(d, p.defId, x, y, p.uid)) { p.x = x; p.y = y; ui.v.draftN++; }
      else ui.toast('It does not fit there.', 'warn');
      return;
    }
    if (!ui.v.yardPick) return;
    if (!canPlace(d, ui.v.yardPick, x, y)) return ui.toast('It does not fit there.', 'warn');
    d.parts.push({ uid: uid('p'), defId: ui.v.yardPick, x, y });
    ui.v.draftN++;
  });
  ui.action('yard-remove', () => {
    const d: ShipDesign = ui.v.draft;
    d.parts = d.parts.filter((p) => p.uid !== ui.v.yardSel);
    ui.v.yardSel = undefined; ui.v.draftN++;
  });
  ui.action('yard-deselect', () => { ui.v.yardSel = undefined; });
  ui.action('yard-reset', () => { ui.v.draft = cloneDesign(g.s.ship.design); ui.v.draftN = 0; ui.v.yardSel = undefined; });
  ui.action('yard-name', (a) => { (ui.v.draft as ShipDesign).name = a || 'Asterion'; });
  ui.action('yard-commit', () => {
    const r = g.refit(cloneDesign(ui.v.draft));
    ui.result(r, 'Refit complete.');
    if (r.ok) { ui.v.draft = cloneDesign(g.s.ship.design); ui.v.draftN = 0; }
  });
}

function statusTab(ui: UI): string {
  const g = ui.game;
  const s = g.s.ship;
  const st = g.stats;
  const T = temperature(s, st);
  const p = s.lastPower, h = s.lastHeat;
  let html = '<div class="grid2"><div>';
  html += `<h3>Power</h3>${kv([
    ['Generation', si(p.gen, 'W') + (p.solar ? ` (solar ${si(p.solar, 'W')})` : '')],
    ['Load', `${si(p.load, 'W')} ${p.net < 0 ? '<span class="warn">deficit</span>' : ''}`],
    ['Battery', `${bar(s.battery / Math.max(st.batteryCapacity, 1), s.battery < st.batteryCapacity * 0.3 ? 'bad' : 'good')} ${(s.battery / 3.6e9).toFixed(1)} MWh`],
  ])}`;
  html += `<h3>Thermal</h3>${kv([
    ['Waste heat', si(h.produced, 'W')],
    ['Rejected', si(h.rejected, 'W')],
    ['Coolant loop', `<span class="${T > 400 ? 'bad' : T > 330 ? 'warn' : 'good'}">${T.toFixed(0)} K</span>`],
    ['Heat sink', bar(Math.min(1, s.heatExcess / Math.max(st.heatSink, 1)), 'warn')],
  ])}`;
  html += '</div><div>';
  html += `<h3>Propellant</h3>${kv(Object.entries(st.propellantCapacity).filter(([, c]) => c > 0).map(([k, c]) => [PROPELLANT_INFO[k as keyof typeof PROPELLANT_INFO].name, `${bar(s.propellant[k as keyof typeof s.propellant] / c)} ${fmtMass(s.propellant[k as keyof typeof s.propellant])}`]))}`;
  html += `<h3>Crew safety</h3>${kv([
    ['Dose rate', `${(s.doseRate * 1e6).toFixed(2)} µSv/h`],
    ['Accumulated dose', `${(s.crewDose * 1000).toFixed(1)} mSv ${s.crewDose > 0.5 ? '<span class="bad">career limit exceeded</span>' : ''}`],
    ['O₂ reserve / CO₂', `${s.o2.toFixed(0)} kg / ${s.co2.toFixed(0)} ppm`],
    ['Spare parts', String(s.spares)],
    ['Mass now', fmtMass(totalMass(s, st))],
    ['Jump range', `${jumpRange(s, st).toFixed(1)} ly`],
  ])}`;
  html += '</div></div>';
  const issues = g.shipIssues();
  if (issues.length) html += `<div class="card warn">${issues.map(esc).join('<br>')}</div>`;
  return html;
}

function partsTab(ui: UI): string {
  const g = ui.game;
  const s = g.s.ship;
  let h = `<p class="small dim">Spares: ${s.spares}. ELIAS can repair while you work; repairs need spares either way.</p><div class="scroll"><table class="data"><tr><th>Component</th><th>Health</th><th>Wear</th><th>State</th><th></th></tr>`;
  const parts = [...s.design.parts].sort((a, b) => (s.parts[a.uid]?.health ?? 1) - (s.parts[b.uid]?.health ?? 1));
  for (const p of parts) {
    const d = def(p.defId);
    const ps = s.parts[p.uid];
    if (!ps) continue;
    const state = ps.failure ? `<span class="bad">${ps.failure}</span>` : ps.shed ? '<span class="warn">shed</span>' : ps.enabled ? '<span class="good">on</span>' : '<span class="dim">off</span>';
    const needs = ps.health < 1 || ps.wear > 0.2;
    h += `<tr><td>${esc(d.name)}</td><td>${bar(ps.health, ps.health < 0.5 ? 'bad' : '')}</td><td class="small">${(ps.wear * 100).toFixed(0)}%</td><td>${state}</td><td>${d.power < 0 ? btn(ps.enabled ? 'Off' : 'On', 'toggle-part', p.uid, 'ghost small') : ''}${needs ? btn(`Repair (${repairCost(p.defId)})`, 'repair-self', p.uid, 'small') + (g.s.elias.alive ? btn('ELIAS', 'repair-elias', p.uid, 'ghost small') : '') : ''}</td></tr>`;
  }
  return h + '</table></div>';
}

function shipyardTab(ui: UI): string {
  const g = ui.game;
  if (!ui.v.draft) { ui.v.draft = cloneDesign(g.s.ship.design); ui.v.draftN = 0; }
  const d: ShipDesign = ui.v.draft;
  const st = analyzeDesign(d);
  const cur = g.stats;
  const issues = validateDesign(d);
  const atYard = g.station()?.services.includes('shipyard');
  const cell = 34;
  let grid = `<div class="yard" style="width:${GRID_W * cell}px;height:${(GRID_Y1 - GRID_Y0 + 1) * cell}px">`;
  for (let x = 0; x < GRID_W; x++) for (let y = GRID_Y0; y <= GRID_Y1; y++) {
    grid += `<div class="cell${y === 0 ? ' spine' : ''}" style="left:${x * cell}px;top:${(GRID_Y1 - y) * cell}px;width:${cell}px;height:${cell}px" data-act="yard-cell" data-arg="${x},${y}"></div>`;
  }
  for (const p of d.parts) {
    const dd = def(p.defId);
    const bad = issues.some((i) => i.partUid === p.uid && i.severity === 'error');
    grid += `<div class="part cat-${dd.category}${ui.v.yardSel === p.uid ? ' sel' : ''}${bad ? ' bad' : ''}" style="left:${p.x * cell + 1}px;top:${(GRID_Y1 - (p.y + dd.h - 1)) * cell + 1}px;width:${dd.w * cell - 2}px;height:${dd.h * cell - 2}px" data-act="yard-cell" data-arg="${p.x},${p.y}" title="${esc(dd.name)}">${esc(dd.name.split(' ')[0].slice(0, 8))}</div>`;
  }
  grid += '</div>';
  const cats = [...new Set(COMPONENTS.map((c) => c.category))];
  let palette = '<div class="palette scroll">';
  for (const c of cats) {
    palette += `<div class="pcat">${CAT_NAMES[c]}</div>`;
    for (const comp of COMPONENTS.filter((x) => x.category === c)) palette += `<div class="item small${ui.v.yardPick === comp.id ? ' sel' : ''}" data-act="yard-pick" data-arg="${comp.id}" title="${esc(comp.description)}"><b>${esc(comp.name)}</b> <span class="dim">${comp.w}×${comp.h} · ${fmtMass(comp.mass)}</span></div>`;
  }
  palette += '</div>';
  const sel = ui.v.yardSel ? d.parts.find((p) => p.uid === ui.v.yardSel) : undefined;
  const pick = ui.v.yardPick ? def(ui.v.yardPick) : undefined;
  let h = `<div class="row"><label>Name <input value="${esc(d.name)}" data-change="yard-name" style="width:10em"></label>${btn('Reset to current', 'yard-reset', '', 'ghost')}${btn(atYard ? 'Commit refit' : 'Commit (needs a shipyard)', 'yard-commit', '', atYard ? 'primary' : '')}</div>`;
  h += `<div class="split yardsplit">${palette}<div>${grid}`;
  if (sel) h += `<div class="card"><b>${esc(def(sel.defId).name)}</b> <span class="small dim">${esc(def(sel.defId).description)}</span><div class="row">${btn('Remove', 'yard-remove', '', 'small')}${btn('Deselect', 'yard-deselect', '', 'ghost small')}</div><p class="small dim">Click an empty cell to move it.</p></div>`;
  else if (pick) h += `<div class="card small"><b>${esc(pick.name)}</b> — ${esc(pick.description)}<br><span class="dim">${pick.power > 0 ? `+${si(pick.power, 'W')}` : si(pick.power, 'W')} · heat ${si(pick.heat, 'W')} · MTBF ${pick.mtbf.toLocaleString()} h</span><br>Click the grid to place it.</div>`;
  h += `<div class="issues">${issues.map((i) => `<div class="${i.severity === 'error' ? 'bad' : 'warn'} small">${i.severity === 'error' ? '✖' : '⚠'} ${esc(i.text)}</div>`).join('') || '<div class="good small">✔ Design valid</div>'}</div>`;
  const cost = refitCost(g.s.ship.design, d);
  const costTxt = Object.entries(cost).filter(([, v]) => v).map(([k, v]) => `${MATERIAL_NAMES[k as keyof typeof MATERIAL_NAMES]} ${v}`).join(', ') || 'nothing';
  h += `<div class="grid2"><div><h3>Draft</h3>${kv(designSummary(d, st))}</div><div><h3>Current</h3>${kv(designSummary(g.s.ship.design, cur))}<p class="small">Refit materials: ${esc(costTxt)}</p></div></div>`;
  return h + '</div></div>';
}

function fabTab(ui: UI): string {
  const g = ui.game;
  const m = g.s.materials;
  let h = kv(Object.entries(m).map(([k, v]) => [MATERIAL_NAMES[k as keyof typeof MATERIAL_NAMES], String(Math.round(v))]));
  h += `<p class="small dim">Regolith and ice come from surface sampling; everything else from station markets. Refits draw on these stocks, and missing materials are bought at the yard.</p>`;
  h += `<p>Spare parts: ${g.s.ship.spares}</p>`;
  return h;
}

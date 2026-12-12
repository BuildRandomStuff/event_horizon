/**
 * Science console: point instruments, run analyses on what you measured,
 * propose hypotheses and watch the evidence move them, browse the database.
 */
import type { UI } from '../ui';
import { btn, bar, esc, kv, select, tabs, val } from '../dom';
import { ANALYSES, timingGroups } from '../../science/analysis';
import { TEMPLATES, TEMPLATE_BY_ID } from '../../science/hypotheses';
import { DEFAULT_INTEGRATION, INSTRUMENT_NAMES } from '../../science/instruments';
import type { InstrumentType } from '../../ship/components';
import { fmtDate, fmtDuration } from '../../core/units';
import type { Derived, Measurement } from '../../science/types';

const GLOBAL_SUBJECTS: Record<string, string> = {
  gw: 'the anomaly', 'source-corwin': 'Corwin X-1', 'source-veil': 'the Veil', smbh: 'the Veil', binary: 'the Choir', 'third-body': 'the Choir', 'elias-detector': 'ELIAS',
};

function fmtVal(m: Measurement): string {
  if (m.text) return esc(m.text.length > 90 ? m.text.slice(0, 90) + '…' : m.text);
  if (m.series || m.archive) return `${m.archive ? 'archive series' : `${m.series!.t.length} points`}${m.freqMHz ? ` @ ${m.freqMHz} MHz` : ''}`;
  const v = Math.abs(m.value) >= 1e5 || (Math.abs(m.value) < 1e-3 && m.value !== 0) ? m.value.toExponential(3) : m.value.toPrecision(4);
  const s = m.sigma ? ` ± ${Math.abs(m.sigma) >= 1e5 || Math.abs(m.sigma) < 1e-3 ? m.sigma.toExponential(1) : m.sigma.toPrecision(2)}` : '';
  return `${v}${s} ${esc(m.unit)}`;
}

export function registerScience(ui: UI) {
  const g = ui.game;
  ui.v.sciTab ??= 'observe';
  ui.v.analysis ??= 'timing';

  ui.panel({
    id: 'science', title: 'Science', icon: '🔭', key: 'f', dock: true, short: 'Science', live: 800, wide: true,
    render: () => {
      const tab = ui.v.sciTab;
      let h = tabs(tab, [['observe', 'Observe'], ['analyze', 'Analyze'], ['hypotheses', 'Hypotheses'], ['database', 'Database'], ['samples', 'Samples'], ['discoveries', 'Discoveries']], 'sci-tab');
      if (tab === 'observe') h += observeTab(ui);
      if (tab === 'analyze') h += analyzeTab(ui);
      if (tab === 'hypotheses') h += hypothesesTab(ui);
      if (tab === 'database') h += databaseTab(ui);
      if (tab === 'samples') h += samplesTab(ui);
      if (tab === 'discoveries') h += discoveriesTab(ui);
      return h;
    },
  });
  // Aliases used by interior consoles
  ui.panel({ id: 'hypotheses', title: 'Hypothesis board', icon: '⚖', render: () => hypothesesTab(ui), live: 1000, wide: true });
  ui.panel({ id: 'samples', title: 'Sample analyzer', icon: '⚗', render: () => samplesTab(ui), live: 1000 });

  ui.action('sci-tab', (a) => { ui.v.sciTab = a; });
  ui.action('obs-instrument', (a) => { ui.v.instrument = a; ui.v.integration = undefined; });
  ui.action('obs-target', (a) => { ui.v.target = a; });
  ui.action('observe', () => {
    const ins = (val('obs-ins') || ui.v.instrument) as InstrumentType;
    const tgt = val('obs-tgt') || ui.v.target;
    if (!ins || !tgt) return ui.toast('Choose an instrument and a target.', 'warn');
    const [kind, ...rest] = tgt.split('::');
    const integ = Number(val('obs-int')) * 60 || DEFAULT_INTEGRATION[ins];
    const fr = val('obs-freq');
    const opts = ins === 'radio' ? (fr === 'dual' ? { dual: true } : { freqMHz: Number(fr) || 1400 }) : {};
    ui.v.instrument = ins; ui.v.target = tgt;
    const r = g.startObservation(ins, { kind: kind as any, id: rest.join('::') }, integ, opts);
    ui.result(r, r.ok ? `Observation started (${fmtDuration(r.duration ?? 0)}).` : undefined);
  });
  ui.action('hurry', () => g.hurryObservation());
  ui.action('calibrate', (a) => ui.result(g.calibrateInstrument(a as InstrumentType), 'Calibrated.'));
  ui.action('elias-calibrate', () => ui.toast(g.askEliasCalibrate(), 'info'));
  ui.action('analysis', (a) => { ui.v.analysis = a; ui.v.aTarget = undefined; ui.v.aInputs = undefined; });
  ui.action('run-analysis', () => {
    const id = ui.v.analysis;
    const input: { targetId?: string; inputs?: string[] } = {};
    const t = val('a-target');
    if (t) input.targetId = t;
    const checks = [...document.querySelectorAll<HTMLInputElement>('input[name="a-in"]:checked')].map((c) => c.value);
    const single = val('a-input');
    if (checks.length) input.inputs = checks;
    else if (single) input.inputs = [single];
    const r = g.analyze(id, input);
    if ('error' in r) ui.toast(r.error, 'warn');
    else { ui.v.lastDerived = r.id; ui.toast(r.title, 'good'); }
  });
  ui.action('propose', () => {
    const tpl = TEMPLATE_BY_ID.get(val('h-tpl'));
    if (!tpl) return;
    let subjectId = 'global', subjectName = GLOBAL_SUBJECTS[tpl.id] ?? 'the anomaly';
    if (tpl.subject !== 'global') {
      const v = val('h-sub');
      if (!v) return ui.toast('Choose a subject.', 'warn');
      [subjectId, subjectName] = v.split('::');
    }
    const h = g.propose(tpl.id, subjectId, subjectName);
    ui.toast(`Proposed: ${h.claim}`, 'info');
  });
  ui.action('h-tpl', (a) => { ui.v.hTpl = a; });
  ui.action('analyze-sample', (a) => { const r = g.analyzeSample(a); ui.result(r as any, 'Sample analysed.'); });
  ui.action('db-filter', (a) => { ui.v.dbFilter = a; });
  ui.action('db-show', (a) => { ui.v.dbShow = ui.v.dbShow === a ? undefined : a; });
  ui.action('collect', (a) => { const r = g.collectSample(a as any); ui.result(r as any, 'Sample collected.'); });
}

function observeTab(ui: UI): string {
  const g = ui.game;
  const s = g.s;
  const insMap = g.instrumentMap();
  const ins = [...insMap.keys()];
  if (!ins.length) return '<p class="warn">No working instruments.</p>';
  const cur = (ui.v.instrument && insMap.has(ui.v.instrument) ? ui.v.instrument : ins[0]) as InstrumentType;
  ui.v.instrument = cur;
  const targets = g.targets();
  const tOpts = targets.map((t) => ({ value: `${t.ref.kind}::${t.ref.id}`, label: `${t.name}${t.distance ? ' — ' + t.distance : ''}`, group: t.group }));
  let h = '';
  if (s.pendingObs) {
    const left = s.pendingObs.until - s.t;
    h += `<div class="card busy"><b>${esc(s.pendingObs.label)}</b><br>${fmtDuration(Math.max(0, left))} remaining ${btn('Skip ahead', 'hurry', '', 'primary')}</div>`;
  }
  h += `<div class="form">
    <label>Instrument ${select('obs-ins', ins.map((i) => ({ value: i, label: `${INSTRUMENT_NAMES[i]} (q ${(insMap.get(i)!.quality * 100).toFixed(0)}%)` })), cur, 'obs-instrument')}</label>
    <label>Target ${select('obs-tgt', tOpts, ui.v.target, 'obs-target')}</label>
    <label>Integration (min) <input id="obs-int" type="number" min="1" value="${Math.round((ui.v.integration ?? DEFAULT_INTEGRATION[cur]) / 60)}"></label>
    ${cur === 'radio' ? `<label>Band <select id="obs-freq"><option value="1400">1.4 GHz</option><option value="400">400 MHz</option><option value="dual">Both (dual-band)</option></select></label>` : ''}
    ${btn('Observe', 'observe', '', 'primary big')}
  </div>`;
  const t = targets.find((x) => `${x.ref.kind}::${x.ref.id}` === ui.v.target);
  if (t) h += `<p class="small dim">${esc(t.info)}</p>`;
  // Calibration
  h += '<h3>Calibration</h3><div class="grid3">';
  for (const i of ins) {
    const c = s.db.calibration[i];
    const drift = c?.drift ?? 0;
    h += `<div class="mini"><b>${esc(INSTRUMENT_NAMES[i])}</b><br><span class="small ${drift > 0.5 ? 'warn' : 'dim'}">drift ${(drift * 100).toFixed(0)}%</span> ${btn('Calibrate', 'calibrate', i, 'ghost small')}</div>`;
  }
  h += `</div>${s.elias.alive ? btn('Ask ELIAS to calibrate everything', 'elias-calibrate', '', 'ghost') : ''}`;
  // Recent results
  const recent = [...s.db.measurements].filter((m) => m.source !== 'archive').slice(-8).reverse();
  if (recent.length) h += `<h3>Latest measurements</h3><table class="data">${recent.map((m) => `<tr><td>${esc(m.targetName)}</td><td>${esc(m.quantity)}</td><td>${fmtVal(m)}</td></tr>`).join('')}</table>`;
  return h;
}

function analysisInputs(ui: UI, id: string): string {
  const g = ui.game;
  const db = g.s.db;
  const der = (a: string) => db.derived.filter((d) => d.analysis === a);
  const targetIds = (qs: string[]) => {
    const seen = new Map<string, string>();
    for (const m of db.measurements) if (qs.length === 0 || qs.includes(m.quantity)) seen.set(m.targetId, m.targetName);
    return [...seen].map(([value, label]) => ({ value, label }));
  };
  const checks = (list: Derived[], preselect: (d: Derived) => boolean) => list.length ? `<div class="checks scroll short">${list.map((d) => `<label><input type="checkbox" name="a-in" value="${d.id}"${preselect(d) ? ' checked' : ''}> ${esc(d.title)} <span class="dim small">${fmtDate(d.t, false)}</span></label>`).join('')}</div>` : '<p class="dim small">Nothing suitable yet.</p>';
  const one = (list: Derived[]) => list.length ? select('a-input', list.slice().reverse().map((d) => ({ value: d.id, label: `${d.title} (${fmtDate(d.t, false)})` }))) : '<p class="dim small">Nothing suitable yet.</p>';
  switch (id) {
    case 'kepler': case 'density': case 'dipole': case 'stellar-radius': case 'traceback': {
      const opts = targetIds([]).filter((o) => !o.value.includes('|'));
      return opts.length ? `<label>Subject ${select('a-target', opts)}</label>` : '<p class="dim small">Measure something first.</p>';
    }
    case 'timing': case 'chromatic': {
      const groups = timingGroups(db);
      return groups.length ? `<label>Pulsar / observing site ${select('a-target', groups.map((x) => ({ value: x.key, label: `${x.psrName} — from ${x.observerName}` })))}</label>` : '<p class="dim small">No timing data. Record pulsar timing with the radio telescope or download a station archive.</p>';
    }
    case 'coincidence': {
      const list = der('timing');
      const lastObs = list.length ? JSON.stringify(list[list.length - 1].data?.observer ?? '') : '';
      return checks(list, (d) => JSON.stringify(d.data?.observer ?? '') === lastObs);
    }
    case 'clockcheck': case 'chirp': return one(der('coincidence'));
    case 'localize': return checks(der('chirp'), () => true);
    case 'periodogram': {
      const ms = db.measurements.filter((m) => m.series && !m.archive).slice(-30).reverse();
      return ms.length ? `<label>Event series ${select('a-target', ms.map((m) => ({ value: m.id, label: `${m.targetName}: ${m.quantity} (${m.series!.t.length})` })))}</label>` : '<p class="dim small">No event series yet (try ELIAS diagnostics or X-ray monitoring).</p>';
    }
    default: return '<p class="dim small">Uses everything relevant in the database.</p>';
  }
}

function analyzeTab(ui: UI): string {
  const g = ui.game;
  const def = ANALYSES.find((a) => a.id === ui.v.analysis) ?? ANALYSES[0];
  let h = `<div class="split"><div class="list scroll">${ANALYSES.map((a) => `<div class="item${a.id === def.id ? ' sel' : ''}" data-act="analysis" data-arg="${a.id}"><b>${esc(a.name)}</b></div>`).join('')}</div><div>`;
  h += `<h3>${esc(def.name)}</h3><p>${esc(def.description)}</p><p class="small dim">Input: ${esc(def.inputs)}</p>`;
  h += `<div class="form">${analysisInputs(ui, def.id)}${btn('Run analysis', 'run-analysis', '', 'primary')}</div>`;
  const recent = [...g.s.db.derived].reverse().slice(0, 6);
  for (const d of recent) {
    h += `<div class="card${d.id === ui.v.lastDerived ? ' hl' : ''}"><b>${esc(d.title)}</b> <span class="dim small">${fmtDate(d.t)}</span><p class="small">${esc(d.text)}</p>${d.flags?.length ? `<div>${d.flags.map((f) => `<span class="tag">${esc(f)}</span>`).join('')}</div>` : ''}</div>`;
  }
  return h + '</div></div>';
}

function hypothesesTab(ui: UI): string {
  const g = ui.game;
  const db = g.s.db;
  const col: Record<string, string> = { proposed: '', supported: 'good', confirmed: 'good', refuted: 'bad', contested: 'warn' };
  let h = '';
  const tpl = TEMPLATE_BY_ID.get(ui.v.hTpl) ?? TEMPLATES[0];
  // Subject options for the selected template
  let subjects: { value: string; label: string }[] = [];
  if (tpl.subject === 'pulsar') {
    const seen = new Map<string, string>();
    for (const m of db.measurements) if (m.targetKind === 'pulsar' || m.tags?.includes('timing')) seen.set(m.targetId.split('|')[0], m.targetName);
    subjects = [...seen].map(([id, n]) => ({ value: `${id}::${n}`, label: n }));
  } else if (tpl.subject === 'observatory') {
    const seen = new Set(timingGroups(db).map((x) => x.observerName));
    subjects = [...seen].map((n) => ({ value: `${n}::${n}`, label: n }));
  } else if (tpl.subject === 'body' || tpl.subject === 'star') {
    const seen = new Map<string, string>();
    for (const m of db.measurements) if ((tpl.subject === 'body' ? ['planet', 'moon', 'body', 'sample'] : ['star', 'white dwarf', 'whiteDwarf', 'blackHole', 'neutronStar']).includes(m.targetKind)) seen.set(m.targetId, m.targetName);
    subjects = [...seen].map(([id, n]) => ({ value: `${id}::${n}`, label: n }));
  }
  h += `<div class="form"><label>Hypothesis ${select('h-tpl', TEMPLATES.map((t) => ({ value: t.id, label: t.title, group: t.campaign ? 'The anomaly' : 'Planetary & stellar' })), tpl.id, 'h-tpl')}</label>
    ${tpl.subject === 'global' ? `<span class="small dim">Subject: ${esc(GLOBAL_SUBJECTS[tpl.id] ?? 'the anomaly')}</span>` : `<label>Subject ${subjects.length ? select('h-sub', subjects) : '<span class="dim small">no measured candidates yet</span>'}</label>`}
    ${btn('Propose', 'propose', '', 'primary')}</div>
    <p class="small dim">${esc(tpl.claim(tpl.subject === 'global' ? GLOBAL_SUBJECTS[tpl.id] ?? 'the anomaly' : '…'))}</p>`;
  if (!db.hypotheses.length) return h + '<p class="dim">No hypotheses yet. Propose one, then gather the evidence that could prove it wrong.</p>';
  h += '<div class="scroll">';
  for (const hy of [...db.hypotheses].reverse()) {
    h += `<div class="card"><div class="row spread"><b>${esc(TEMPLATE_BY_ID.get(hy.templateId)?.title ?? hy.templateId)}</b><span class="${col[hy.status]}">${hy.status.toUpperCase()} ${(hy.confidence * 100).toFixed(0)}%</span></div>
      ${bar(hy.confidence, col[hy.status])}<p class="small">${esc(hy.claim)}</p>
      ${hy.evidence.length ? `<ul class="evidence">${hy.evidence.map((e) => `<li class="${e.weight > 0 ? 'good' : 'bad'}">${e.weight > 0 ? '+' : '−'}${Math.abs(e.weight).toFixed(1)} ${esc(e.note)}</li>`).join('')}</ul>` : '<p class="small dim">No evidence yet.</p>'}</div>`;
  }
  return h + '</div>';
}

function databaseTab(ui: UI): string {
  const db = ui.game.s.db;
  const f = (ui.v.dbFilter ?? '').toLowerCase();
  const list = db.measurements.filter((m) => !f || m.targetName.toLowerCase().includes(f) || m.quantity.toLowerCase().includes(f) || m.instrument.toLowerCase().includes(f)).slice(-150).reverse();
  let h = `<div class="row"><input id="db-f" placeholder="Filter (target, quantity, instrument)" value="${esc(ui.v.dbFilter ?? '')}" data-change="db-filter"> <span class="dim small">${db.measurements.length} measurements · ${db.derived.length} analyses · ${db.notes.length} notes</span></div>`;
  h += `<div class="scroll"><table class="data"><tr><th>Date</th><th>Target</th><th>Quantity</th><th>Value</th><th>Source</th></tr>`;
  for (const m of list) {
    h += `<tr data-act="db-show" data-arg="${m.id}" class="${ui.v.dbShow === m.id ? 'sel' : ''}"><td class="small">${fmtDate(m.t, false)}</td><td>${esc(m.targetName)}</td><td>${esc(m.quantity)}</td><td>${fmtVal(m)}</td><td class="small dim">${esc(m.source)}${m.freqMHz ? ` ${m.freqMHz}MHz` : ''}</td></tr>`;
    if (ui.v.dbShow === m.id) h += `<tr><td colspan="5">${kv([['Instrument', esc(m.instrument)], ['System', esc(ui.game.galaxy.summaryById(m.systemId)?.name ?? m.systemId)], ['Observer (ly)', m.observerPos.map((x) => x.toFixed(1)).join(', ')], ['Text', esc(m.text ?? '—')], ['Tags', esc((m.tags ?? []).join(', '))]])}</td></tr>`;
  }
  h += '</table>';
  if (db.notes.length) h += `<h3>Program reports & notes</h3>${db.notes.slice(-20).reverse().map((n) => `<div class="card small"><span class="dim">${fmtDate(n.t)}</span> ${esc(n.text)}</div>`).join('')}`;
  return h + '</div>';
}

function samplesTab(ui: UI): string {
  const g = ui.game;
  const db = g.s.db;
  let h = '';
  if (g.s.loc.mode === 'landed') h += `<div class="row">${btn('Collect rock', 'collect', 'rock')}${btn('Collect regolith', 'collect', 'regolith')}${btn('Collect ice', 'collect', 'ice')}${g.currentBody()?.atmosphere ? btn('Sample atmosphere', 'collect', 'atmosphere') : ''}</div>`;
  if (!db.samples.length) return h + '<p class="dim">No samples. Land somewhere and collect a few.</p>';
  h += '<div class="scroll">';
  for (const smp of [...db.samples].reverse()) {
    h += `<div class="card"><div class="row spread"><b>${esc(smp.bodyName)} — ${smp.kind}</b><span class="dim small">${fmtDate(smp.t, false)} · ${smp.site.map((x) => x.toFixed(1)).join('°, ')}°</span></div>`;
    if (smp.analyzed) h += `<table class="data">${Object.entries(smp.composition).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${bar(v)}</td><td>${(v * 100).toFixed(1)}%</td></tr>`).join('')}</table>`;
    else h += btn('Analyse (2 h, needs the lab)', 'analyze-sample', smp.id, 'primary');
    h += '</div>';
  }
  return h + '</div>';
}

function discoveriesTab(ui: UI): string {
  const d = ui.game.s.db.discoveries;
  if (!d.length) return '<p class="dim">Nothing first-characterised yet.</p>';
  return `<div class="scroll"><table class="data"><tr><th>Object</th><th>Kind</th><th>By</th><th>Date</th></tr>${[...d].reverse().map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.kind)}</td><td>${esc(x.by)}</td><td class="small">${fmtDate(x.t, false)}</td></tr>`).join('')}</table></div>`;
}

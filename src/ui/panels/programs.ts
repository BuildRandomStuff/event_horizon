/**
 * Programming console: write ASTRA as text or assemble it from blocks, pick
 * the device that runs it (the ship or any installation), run it under time
 * warp and read its console. Blocks always compile to readable ASTRA.
 */
import type { UI } from '../ui';
import { btn, esc, select, val } from '../dom';
import { BLOCK_SPECS, Block, EXAMPLES, SPEC_BY_TYPE, buildProgram } from '../../programming/blocks';
import type { ProgramRecord } from '../../programming/api';
import { uid } from '../../core/rng';

const HELP = `ASTRA quick reference
  let x = 3            variables          fn f(a, b) { return a + b }
  if c { } else { }    for p in list { }  while c { }
  catalog.find("pulsar", 60)   catalog.here()   catalog.get("name")
  telescope.point(t)   observe("radio", t, 3600)   observe("magnetometer", nil, 120)
  analyze("timing", t)  db.query({target: t.id})  db.hypotheses()
  wait(hours(6))  now()  report("text", data)  alert("text")  print(x)
  instruments()  ship.status()  len  range  sum  mean  min  max  sort  format`;

function getBlocks(rec: ProgramRecord): Block[] { return (rec.blocks as Block[]) ?? []; }

function at(list: Block[], path: string): { list: Block[]; i: number } | null {
  const parts = path.split('.');
  let cur = list;
  for (let k = 0; k < parts.length - 1; k += 2) {
    const b = cur[Number(parts[k])] as any;
    if (!b) return null;
    cur = b[parts[k + 1]];
  }
  return { list: cur, i: Number(parts[parts.length - 1]) };
}

function renderBlocks(list: Block[], prefix: string): string {
  let h = '';
  list.forEach((b, i) => {
    const path = prefix ? `${prefix}.${i}` : String(i);
    const spec = SPEC_BY_TYPE.get(b.type)!;
    const field = (name: string, w = 10, ph = '') => `<input class="bf" style="width:${w}em" value="${esc((b as any)[name])}" placeholder="${esc(ph)}" data-change="blk-field" data-arg="${path}:${name}" data-path="${path}" data-field="${name}">`;
    let inner = '';
    switch (b.type) {
      case 'point': inner = `target ${field('target', 12)}`; break;
      case 'observe': inner = `${select(`bi-${path}`, ['radio', 'spectrometer', 'magnetometer', 'radiation', 'gravimeter', 'atmosphere', 'seismic', 'imaging', 'xray', 'photometer'].map((x) => ({ value: x, label: x })), b.instrument)} on ${field('target', 9)} for ${field('seconds', 5)} s → ${field('into', 4)}`; break;
      case 'foreach': inner = `${field('var', 5)} in ${field('list', 16)}`; break;
      case 'repeat': inner = `every ${field('everyDays', 3)} days, ${field('times', 3)} times`; break;
      case 'if': inner = field('cond', 18); break;
      case 'wait': inner = `${field('hours', 4)} hours`; break;
      case 'report': inner = `${field('text', 14)} with ${field('data', 6)}`; break;
      case 'alert': inner = field('text', 18); break;
      case 'analyze': inner = `${field('analysis', 8)} on ${field('target', 8)} → ${field('into', 5)}`; break;
      case 'set': inner = `${field('var', 6)} = ${field('expr', 14)}`; break;
      case 'print': inner = field('expr', 18); break;
      case 'code': inner = `<textarea class="bf code" data-change="blk-field" data-arg="${path}:source" rows="2">${esc(b.source)}</textarea>`; break;
    }
    h += `<div class="blk" style="border-left-color:${spec.color}"><div class="blk-row"><b style="color:${spec.color}">${esc(spec.label)}</b> ${inner}<span class="blk-tools">${btn('↑', 'blk-move', `${path}:-1`, 'ghost small')}${btn('↓', 'blk-move', `${path}:1`, 'ghost small')}${btn('✕', 'blk-del', path, 'ghost small')}</span></div>`;
    if (spec.container) {
      h += `<div class="blk-body">${renderBlocks((b as any).body, `${path}.body`)}${addMenu(`${path}.body`)}</div>`;
      if (b.type === 'if') h += `<div class="blk-else">else</div><div class="blk-body">${renderBlocks(b.else, `${path}.else`)}${addMenu(`${path}.else`)}</div>`;
    }
    h += '</div>';
  });
  return h;
}

function addMenu(path: string): string {
  return `<select class="blk-add" data-change="blk-add" data-path="${path}"><option value="">+ add block…</option>${BLOCK_SPECS.map((s) => `<option value="${path}|${s.type}">${esc(s.label)}</option>`).join('')}</select>`;
}

export function registerPrograms(ui: UI) {
  const g = ui.game;
  ui.v.progMode ??= 'text';

  const current = (): ProgramRecord | undefined => g.s.programs.find((p) => p.id === ui.v.progId);

  ui.panel({
    id: 'programs', title: 'Programs (ASTRA)', icon: '⌨', key: 'p', dock: true, short: 'Programs', live: 800, wide: true,
    render: () => {
      const rec = current();
      let h = '<div class="split prog">';
      h += `<div class="list scroll">${g.s.programs.map((p) => {
        const run = g.runner.runs.get(p.id);
        return `<div class="item${p.id === ui.v.progId ? ' sel' : ''}" data-act="prog-open" data-arg="${p.id}"><b>${esc(p.name)}</b><br><span class="small dim">${esc(g.devices().find((d) => d.id === p.deviceId)?.name ?? p.deviceId)} · ${run?.status ?? 'idle'}</span></div>`;
      }).join('')}
        ${btn('+ New program', 'prog-new', '', 'primary block')}
        <div class="pcat">Examples</div>${EXAMPLES.map((e, i) => `<div class="item small" data-act="prog-example" data-arg="${i}" title="${esc(e.description)}">${esc(e.name)}</div>`).join('')}</div><div>`;
      if (!rec) return h + `<pre class="help">${esc(HELP)}</pre></div></div>`;
      const run = g.runner.runs.get(rec.id);
      h += `<div class="row"><input id="prog-name" value="${esc(rec.name)}" data-change="prog-name" style="width:14em">
        <label class="small">Runs on ${select('prog-dev', g.devices().map((d) => ({ value: d.id, label: d.name })), rec.deviceId, 'prog-dev')}</label>
        <span class="seg">${btn('Text', 'prog-mode', 'text', ui.v.progMode === 'text' ? 'on' : '')}${btn('Blocks', 'prog-mode', 'blocks', ui.v.progMode === 'blocks' ? 'on' : '')}</span></div>`;
      if (ui.v.progMode === 'blocks') {
        h += `<div class="blocks scroll">${renderBlocks(getBlocks(rec), '')}${addMenu('')}</div>`;
        h += `<details><summary class="small">Compiled ASTRA</summary><pre class="code">${esc(buildProgram(getBlocks(rec)).source)}</pre></details>`;
      } else {
        h += `<textarea id="prog-src" class="code editor" spellcheck="false" rows="16">${esc(rec.source)}</textarea>`;
      }
      const err = ui.v.progMode === 'text' ? null : buildProgram(getBlocks(rec)).error;
      h += `<div class="row">${btn('Save', 'prog-save')}${btn('Check', 'prog-check')}${run && (run.status === 'running' || run.status === 'waiting') ? btn('Stop', 'prog-stop', '', 'bad') : btn('▶ Run', 'prog-run', '', 'primary')}${btn('Delete', 'prog-del', '', 'ghost')}
        <span class="small ${run?.status === 'error' ? 'bad' : 'dim'}">${run ? `${run.status}${run.waitLabel ? ' — ' + esc(run.waitLabel) : ''}${run.error ? ': ' + esc(run.error) : ''}` : ''}${err ? `<span class="bad"> ${esc(err)}</span>` : ''}</span></div>`;
      h += `<pre class="console scroll">${esc((run?.output ?? []).slice(-60).join('\n')) || '<span class="dim">console</span>'}</pre>`;
      return h + '</div></div>';
    },
    after: (_ui, body) => {
      const ta = body.querySelector('#prog-src') as HTMLTextAreaElement | null;
      if (ta) {
        ta.addEventListener('keydown', (e) => {
          if (e.key === 'Tab') { e.preventDefault(); const s = ta.selectionStart; ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(ta.selectionEnd); ta.selectionStart = ta.selectionEnd = s + 2; }
          e.stopPropagation();
        });
        ta.addEventListener('input', () => { const rec = current(); if (rec) rec.source = ta.value; });
      }
      body.querySelectorAll<HTMLSelectElement>('select[id^="bi-"]').forEach((s) => s.addEventListener('change', () => {
        const rec = current(); if (!rec) return;
        const loc = at(getBlocks(rec), s.id.slice(3));
        if (loc) (loc.list[loc.i] as any).instrument = s.value;
        rec.source = buildProgram(getBlocks(rec)).source;
      }));
    },
  });

  const save = () => {
    const rec = current();
    if (!rec) return;
    if (ui.v.progMode === 'text') { const src = (document.getElementById('prog-src') as HTMLTextAreaElement | null)?.value; if (src !== undefined) rec.source = src; }
    else rec.source = buildProgram(getBlocks(rec)).source;
    g.saveProgram(rec);
  };
  ui.action('prog-open', (a) => { save(); ui.v.progId = a; const rec = current(); ui.v.progMode = rec?.blocks && (rec.blocks as Block[]).length ? 'blocks' : 'text'; });
  ui.action('prog-new', () => {
    save();
    const rec: ProgramRecord = { id: uid('prog'), name: `Program ${g.s.programs.length + 1}`, source: '# ASTRA\nlet here = catalog.here()\nfor b in here {\n  print(b.name)\n}\n', deviceId: 'ship', blocks: [] };
    g.saveProgram(rec);
    ui.v.progId = rec.id;
    ui.v.progMode = 'text';
  });
  ui.action('prog-example', (a) => {
    save();
    const ex = EXAMPLES[Number(a)];
    const rec: ProgramRecord = { id: uid('prog'), name: ex.name, source: ex.source, deviceId: 'ship', blocks: ex.blocks ? JSON.parse(JSON.stringify(ex.blocks)) : [] };
    g.saveProgram(rec);
    ui.v.progId = rec.id;
    ui.v.progMode = ex.blocks ? 'blocks' : 'text';
  });
  ui.action('prog-name', (a) => { const rec = current(); if (rec) rec.name = a || rec.name; });
  ui.action('prog-dev', (a) => { const rec = current(); if (rec) rec.deviceId = a; });
  ui.action('prog-mode', (a) => {
    save();
    const rec = current();
    if (a === 'blocks' && rec && !getBlocks(rec).length && rec.source.trim()) rec.blocks = [{ type: 'code', source: rec.source }];
    ui.v.progMode = a;
  });
  ui.action('prog-save', () => { save(); ui.toast('Saved.', 'good'); });
  ui.action('prog-check', () => { save(); const rec = current(); if (!rec) return; const e = g.runner.check(rec.source); ui.toast(e ? `Syntax: ${e}` : 'No syntax errors.', e ? 'warn' : 'good'); });
  ui.action('prog-run', () => { save(); const rec = current(); if (!rec) return; const r = g.runProgram(rec.id); if (r?.status === 'error') ui.toast(r.error ?? 'error', 'bad'); });
  ui.action('prog-stop', () => { if (ui.v.progId) g.runner.stop(ui.v.progId); });
  ui.action('prog-del', () => { const id = ui.v.progId; if (!id) return; g.runner.stop(id); g.s.programs = g.s.programs.filter((p) => p.id !== id); ui.v.progId = undefined; });
  // Block editing
  const edit = (fn: (blocks: Block[]) => void) => { const rec = current(); if (!rec) return; rec.blocks ??= []; fn(rec.blocks as Block[]); rec.source = buildProgram(rec.blocks as Block[]).source; };
  ui.action('blk-add', (a, el) => {
    if (!a) return;
    const [path, type] = a.split('|');
    (el as HTMLSelectElement).value = '';
    edit((blocks) => {
      const block = SPEC_BY_TYPE.get(type as Block['type'])!.make();
      if (!path) { blocks.push(block); return; }
      const parts = path.split('.');
      const loc = at(blocks, [...parts, '0'].join('.'));
      loc?.list.push(block);
    });
  });
  ui.action('blk-field', (a, el) => {
    const [path, field] = a.split(':');
    const value = (el as HTMLInputElement).value;
    edit((blocks) => {
      const loc = at(blocks, path);
      if (!loc) return;
      const b = loc.list[loc.i] as any;
      b[field] = typeof b[field] === 'number' ? Number(value) || 0 : value;
    });
  });
  ui.action('blk-del', (a) => edit((blocks) => { const loc = at(blocks, a); loc?.list.splice(loc.i, 1); }));
  ui.action('blk-move', (a) => {
    const [path, dir] = a.split(':');
    edit((blocks) => {
      const loc = at(blocks, path);
      if (!loc) return;
      const j = loc.i + Number(dir);
      if (j < 0 || j >= loc.list.length) return;
      [loc.list[loc.i], loc.list[j]] = [loc.list[j], loc.list[loc.i]];
    });
  });
  void val;
}

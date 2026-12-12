/**
 * Visual procedure blocks. The block editor manipulates this tree; it compiles
 * to ASTRA source, so anything built visually can be opened and extended as
 * text. Expression slots hold short ASTRA expressions (picked from menus in
 * the editor, or typed).
 */
import { parse } from './lang';

export type Block =
  | { type: 'point'; target: string }
  | { type: 'observe'; instrument: string; target: string; seconds: number; into: string }
  | { type: 'foreach'; var: string; list: string; body: Block[] }
  | { type: 'repeat'; everyDays: number; times: number; body: Block[] }
  | { type: 'if'; cond: string; body: Block[]; else: Block[] }
  | { type: 'wait'; hours: number }
  | { type: 'report'; text: string; data: string }
  | { type: 'alert'; text: string }
  | { type: 'analyze'; analysis: string; target: string; into: string }
  | { type: 'set'; var: string; expr: string }
  | { type: 'print'; expr: string }
  | { type: 'code'; source: string };

export interface BlockSpec {
  type: Block['type'];
  label: string;
  color: string;
  container: boolean;
  make: () => Block;
  help: string;
}

export const BLOCK_SPECS: BlockSpec[] = [
  { type: 'point', label: 'Point telescope', color: '#3f7fbf', container: false, make: () => ({ type: 'point', target: 'target' }), help: 'Slew the telescope to a target. Takes real time.' },
  { type: 'observe', label: 'Observe', color: '#3f7fbf', container: false, make: () => ({ type: 'observe', instrument: 'radio', target: 'target', seconds: 3600, into: 'm' }), help: 'Integrate an instrument on a target and store the measurement.' },
  { type: 'foreach', label: 'For each', color: '#8a5fbf', container: true, make: () => ({ type: 'foreach', var: 'target', list: 'catalog.find("pulsar", 60)', body: [] }), help: 'Run the inner blocks for every item of a list.' },
  { type: 'repeat', label: 'Repeat every', color: '#8a5fbf', container: true, make: () => ({ type: 'repeat', everyDays: 3, times: 10, body: [] }), help: 'Run the inner blocks on a cadence (0 times = forever).' },
  { type: 'if', label: 'If', color: '#bf8a3f', container: true, make: () => ({ type: 'if', cond: 'abs(m.value) > 5 * m.sigma', body: [], else: [] }), help: 'Branch on a condition.' },
  { type: 'wait', label: 'Wait', color: '#6f6f6f', container: false, make: () => ({ type: 'wait', hours: 6 }), help: 'Pause the program in game time.' },
  { type: 'analyze', label: 'Analyze', color: '#3fbf8a', container: false, make: () => ({ type: 'analyze', analysis: 'timing', target: 'target', into: 'result' }), help: 'Run an analysis on the database.' },
  { type: 'report', label: 'Report', color: '#bf3f5f', container: false, make: () => ({ type: 'report', text: '"Observation of " + target.name', data: 'm' }), help: 'File a report in the journal.' },
  { type: 'alert', label: 'Alert', color: '#bf3f5f', container: false, make: () => ({ type: 'alert', text: '"Anomaly!"' }), help: 'Notify the crew immediately.' },
  { type: 'set', label: 'Set', color: '#6f8f3f', container: false, make: () => ({ type: 'set', var: 'count', expr: '0' }), help: 'Create or update a variable.' },
  { type: 'print', label: 'Print', color: '#6f6f6f', container: false, make: () => ({ type: 'print', expr: 'm' }), help: 'Write to the program console.' },
  { type: 'code', label: 'ASTRA code', color: '#444', container: false, make: () => ({ type: 'code', source: '# any ASTRA statements' }), help: 'Free-form ASTRA source.' },
];

export const SPEC_BY_TYPE = new Map(BLOCK_SPECS.map((s) => [s.type, s]));

const ident = (s: string, fallback: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s) ? s : fallback);

export function compileBlocks(blocks: Block[], indent = ''): string {
  const lines: string[] = [];
  const declared = new Set<string>();
  const emit = (bs: Block[], ind: string, scope: Set<string>) => {
    for (const b of bs) {
      switch (b.type) {
        case 'point': lines.push(`${ind}telescope.point(${b.target})`); break;
        case 'observe': {
          const v = ident(b.into, 'm');
          const call = b.target.trim() ? `observe("${b.instrument}", ${b.target}, ${Math.max(0, b.seconds)})` : `observe("${b.instrument}", nil, ${Math.max(0, b.seconds)})`;
          lines.push(scope.has(v) ? `${ind}${v} = ${call}` : `${ind}let ${v} = ${call}`);
          scope.add(v);
          break;
        }
        case 'foreach':
          lines.push(`${ind}for ${ident(b.var, 'item')} in ${b.list} {`);
          emit(b.body, ind + '  ', new Set([...scope, ident(b.var, 'item')]));
          lines.push(`${ind}}`);
          break;
        case 'repeat': {
          const n = Math.max(0, Math.floor(b.times));
          lines.push(n > 0 ? `${ind}for _cycle in range(${n}) {` : `${ind}while true {`);
          emit(b.body, ind + '  ', new Set(scope));
          lines.push(`${ind}  wait(days(${b.everyDays}))`);
          lines.push(`${ind}}`);
          break;
        }
        case 'if':
          lines.push(`${ind}if ${b.cond} {`);
          emit(b.body, ind + '  ', new Set(scope));
          if (b.else.length) { lines.push(`${ind}} else {`); emit(b.else, ind + '  ', new Set(scope)); }
          lines.push(`${ind}}`);
          break;
        case 'wait': lines.push(`${ind}wait(hours(${b.hours}))`); break;
        case 'analyze': {
          const v = ident(b.into, 'result');
          const arg = b.target.trim() ? `, {target: ${b.target}}` : '';
          lines.push(scope.has(v) ? `${ind}${v} = analyze("${b.analysis}"${arg})` : `${ind}let ${v} = analyze("${b.analysis}"${arg})`);
          scope.add(v);
          break;
        }
        case 'report': lines.push(`${ind}report(${b.text}${b.data.trim() ? ', ' + b.data : ''})`); break;
        case 'alert': lines.push(`${ind}alert(${b.text})`); break;
        case 'set': {
          const v = ident(b.var, 'x');
          lines.push(scope.has(v) ? `${ind}${v} = ${b.expr}` : `${ind}let ${v} = ${b.expr}`);
          scope.add(v);
          break;
        }
        case 'print': lines.push(`${ind}print(${b.expr})`); break;
        case 'code': for (const l of b.source.split('\n')) lines.push(ind + l); break;
      }
    }
  };
  emit(blocks, indent, declared);
  return lines.join('\n') + '\n';
}

/** Compile and syntax-check; returns the source and any error. */
export function buildProgram(blocks: Block[]): { source: string; error: string | null } {
  const source = compileBlocks(blocks);
  try { parse(source); return { source, error: null }; } catch (e) { return { source, error: (e as Error).message }; }
}

/** Ready-made procedures the player can start from. */
export const EXAMPLES: { name: string; description: string; source: string; blocks?: Block[] }[] = [
  {
    name: 'Pulsar timing campaign',
    description: 'Time every pulsar visible from here on a three-day cadence and flag large residuals.',
    blocks: [
      {
        type: 'repeat', everyDays: 3, times: 0, body: [
          {
            type: 'foreach', var: 'psr', list: 'catalog.find("pulsar", 400)', body: [
              { type: 'point', target: 'psr' },
              { type: 'observe', instrument: 'radio', target: 'psr', seconds: 4 * 3600, into: 'toa' },
              { type: 'if', cond: 'abs(toa.residual) > 6 * toa.sigma', body: [{ type: 'alert', text: '"Timing excursion on " + psr.name' }], else: [] },
            ],
          },
        ],
      },
    ],
    source: '',
  },
  {
    name: 'Survey this system',
    description: 'Photometry and spectroscopy of every star, imaging of every body.',
    source: `# Survey every object in the current system
for obj in catalog.here() {
  telescope.point(obj)
  if obj.kind == "star" {
    let s = telescope.observe("spectrometer", 1800)
    print(obj.name, s)
  } else {
    let img = telescope.observe("imaging", 900)
    print(obj.name, img)
  }
}
report("System survey complete")
`,
  },
  {
    name: 'Magnetosphere profile',
    description: 'Map a body’s magnetic field at several radii to fit its dipole moment.',
    source: `# Point the telescope at (or orbit) a body first
let body = telescope.target()
for r in [2, 3, 5, 8] {
  let b = observe("magnetometer", body, 600, {radius: r})
  print("r =", r, "R:", b.value, b.unit)
}
let fit = analyze("dipole", {target: body})
report("Dipole fit for " + body.name, fit)
`,
  },
  {
    name: 'Watch for flares',
    description: 'Monitor X-ray flux of a target and alert on outbursts.',
    source: `let tgt = telescope.target()
let base = nil
while true {
  let x = telescope.observe("xray", 3600)
  if base == nil { base = x.value }
  if x.value > 3 * base { alert("X-ray outburst: " + str(x.value) + " " + x.unit) }
  wait(hours(6))
}
`,
  },
];
for (const ex of EXAMPLES) if (ex.blocks && !ex.source) ex.source = compileBlocks(ex.blocks);

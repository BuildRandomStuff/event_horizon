import { describe, expect, it } from 'vitest';
import { Env, Interpreter, parse, standardLibrary } from '../src/programming/lang';
import { AstraHost, AstraTarget, DeviceHandle, ScriptRunner } from '../src/programming/api';
import { EXAMPLES, buildProgram, compileBlocks } from '../src/programming/blocks';

function runPure(src: string): { out: string[]; ret: any } {
  const env = new Env();
  const out: string[] = [];
  standardLibrary(env, (s) => out.push(s));
  const it = new Interpreter(env).run(parse(src));
  let r = it.next();
  while (!r.done) r = it.next();
  return { out, ret: r.value };
}

describe('ASTRA language', () => {
  it('evaluates arithmetic with precedence and right-assoc power', () => {
    expect(runPure('print(1 + 2 * 3, 2 ^ 3 ^ 2, (1 + 2) * 3, -2 ^ 2, 7 % 3)').out[0]).toBe('7 512 9 -4 1');
  });
  it('supports functions, closures and recursion', () => {
    const src = `
fn fib(n) { if n < 2 { return n } return fib(n - 1) + fib(n - 2) }
fn counter() { let c = 0  return fn() { c += 1  return c } }
let k = counter()
k()
k()
print(fib(15), k())
`;
    expect(runPure(src).out[0]).toBe('610 3');
  });
  it('handles lists, maps, loops, break and continue', () => {
    const src = `
let xs = []
for i in range(10) {
  if i % 2 == 0 { continue }
  if i > 7 { break }
  push(xs, i)
}
let m = {a: 1, "b": 2}
m.c = 3
let total = 0
for k in m { total += m[k] }
print(xs, total, len(m), xs[-1])
`;
    expect(runPure(src).out[0]).toBe('[1, 3, 5, 7] 6 3 7');
  });
  it('reports errors with line numbers', () => {
    expect(() => parse('let x = (1 + \n')).toThrow(/line/);
    expect(() => runPure('let a = 1\nprint(b)')).toThrow(/line 2/);
    expect(() => runPure('print(1 / 0)')).toThrow(/division by zero/);
  });
  it('short-circuits and/or and treats nil as falsy', () => {
    expect(runPure('let x = nil\nprint(x or 5, x and 1, not x, 0 or "z")').out[0]).toBe('5 nil true z');
  });
});

describe('ASTRA runner', () => {
  const targets: AstraTarget[] = [
    { __target: true, id: 'p1', kind: 'remote', name: 'PSR A', type: 'pulsar', distance: 40 },
    { __target: true, id: 'p2', kind: 'remote', name: 'PSR B', type: 'pulsar', distance: 90 },
  ];
  const reports: { t: number; text: string }[] = [];
  const obsTimes: number[] = [];
  const host: AstraHost = {
    findTargets: () => targets,
    localTargets: () => [],
    target: (n) => targets.find((t) => t.name === n || t.id === n) ?? null,
    analyze: () => ({ ok: true }),
    query: () => [],
    hypotheses: () => [],
    report: (t, text) => reports.push({ t, text }),
    alert: () => {},
  };
  const dev: DeviceHandle = {
    id: 'ship', name: 'Asterion', kind: 'ship',
    instruments: () => ['radio'],
    slew: () => 120,
    observe: (t, inst, tg, secs) => ({
      duration: secs,
      result: () => { obsTimes.push(t); return [{ id: 'm' + t, quantity: 'toa', value: tg!.id === 'p2' ? 50 : 1, sigma: 1, unit: 'ns', target: tg!.id, t, residual: tg!.id === 'p2' ? 50 : 1 }]; },
    }),
    status: () => ({ power: 1 }),
  };

  it('suspends on device actions and advances in game time', () => {
    const runner = new ScriptRunner(host, () => dev);
    const src = `
let n = 0
for cycle in range(3) {
  for p in catalog.find("pulsar", 100) {
    telescope.point(p)
    let toa = telescope.observe("radio", 3600)
    if abs(toa.residual) > 6 * toa.sigma { n += 1 }
  }
  wait(days(1))
}
report("excursions: " + str(n))
`;
    runner.start({ id: 'a', name: 'timing', source: src, deviceId: 'ship' }, 0);
    runner.update(0);
    const run = runner.runs.get('a')!;
    expect(run.status).toBe('waiting');
    expect(run.waitLabel).toMatch(/slewing/);
    runner.update(1000);
    expect(obsTimes.length).toBe(0); // still integrating the first observation
    runner.update(10 * 86400);
    expect(run.status).toBe('done');
    expect(obsTimes.length).toBe(6);
    // Observations happen at increasing program times, spaced by slews, integrations and waits.
    expect(obsTimes[2]).toBeGreaterThan(86400);
    expect(reports.at(-1)!.text).toBe('excursions: 3');
  });

  it('stops runaway loops from freezing a frame and reports runtime errors', () => {
    const runner = new ScriptRunner(host, () => dev);
    runner.start({ id: 'b', name: 'spin', source: 'let i = 0\nwhile true { i += 1 }', deviceId: 'ship' }, 0);
    runner.update(0);
    expect(runner.runs.get('b')!.status).toBe('running');
    runner.start({ id: 'c', name: 'bad', source: 'observe("xray", catalog.get("PSR A"), 10)', deviceId: 'ship' }, 0);
    runner.update(0);
    expect(runner.runs.get('c')!.status).toBe('error');
    expect(runner.runs.get('c')!.error).toMatch(/no working xray/);
  });
});

describe('visual blocks', () => {
  it('compiles to valid ASTRA', () => {
    for (const ex of EXAMPLES) expect(() => parse(ex.source), ex.name).not.toThrow();
    const { source, error } = buildProgram([
      { type: 'set', var: 'count', expr: '0' },
      { type: 'repeat', everyDays: 2, times: 5, body: [{ type: 'set', var: 'count', expr: 'count + 1' }] },
      { type: 'if', cond: 'count > 3', body: [{ type: 'print', expr: '"many"' }], else: [{ type: 'print', expr: '"few"' }] },
    ]);
    expect(error).toBeNull();
    expect(source).toContain('let count = 0');
    expect(source).toContain('count = count + 1');
    expect(compileBlocks([{ type: 'wait', hours: 2 }])).toBe('wait(hours(2))\n');
  });
});

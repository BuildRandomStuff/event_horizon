/**
 * ASTRA device bindings and the cooperative script runner.
 *
 * Programs run on a *device*: the ship itself, a probe parked at a body, or a
 * research installation. Each device exposes the instruments it carries and
 * its own clock. A program's clock advances only through device actions
 * (slewing, integrating, waiting), so under heavy time warp a program can
 * execute many observation cycles in one frame while remaining causally
 * consistent: every measurement is stamped with the program's own time.
 */
import { AstraError, Env, Interpreter, Node, Yielded, native, parse, pending, show, standardLibrary } from './lang';

export interface AstraTarget {
  __target: true;
  id: string;
  kind: 'star' | 'body' | 'remote' | 'nebula' | 'local' | 'elias';
  name: string;
  type: string;
  distance?: number; // ly for remote targets, m for local
  [k: string]: any;
}

export interface AstraMeasurement {
  id: string;
  quantity: string;
  value: number;
  sigma: number;
  unit: string;
  target: string;
  t: number;
  residual?: number;
  points?: number;
  text?: string;
}

/** What a device can do. Implemented by the game for ships, probes, installations. */
export interface DeviceHandle {
  id: string;
  name: string;
  kind: 'ship' | 'probe' | 'station';
  instruments(): string[];
  /** Seconds needed to slew to the target, or an error string. */
  slew(target: AstraTarget): number | string;
  observe(t: number, instrument: string, target: AstraTarget | null, integration: number, opts: Record<string, any>): { duration: number; result: () => AstraMeasurement[] | string };
  status(): Record<string, any>;
}

/** Game services available to every program. */
export interface AstraHost {
  findTargets(kind: string, radiusLy: number, from: DeviceHandle): AstraTarget[];
  localTargets(from: DeviceHandle): AstraTarget[];
  target(name: string, from: DeviceHandle): AstraTarget | null;
  analyze(t: number, id: string, input: Record<string, any>): Record<string, any> | string;
  query(filter: Record<string, any>): AstraMeasurement[];
  hypotheses(): { id: string; claim: string; status: string; confidence: number }[];
  report(t: number, text: string, data: any, from: DeviceHandle): void;
  alert(t: number, text: string, from: DeviceHandle): void;
}

const DAY = 86400;

export function buildEnv(host: AstraHost, device: DeviceHandle, clock: { t: number }, out: (s: string) => void): Env {
  const env = new Env();
  standardLibrary(env, out);
  const def = (n: string, f: (a: any[], l: number) => any) => env.define(n, native(n, f));
  let pointed: AstraTarget | null = null;

  const toTarget = (v: any, line: number): AstraTarget => {
    if (v && v.__target) return v;
    if (typeof v === 'string') {
      const tg = host.target(v, device);
      if (!tg) throw new AstraError(`no target named '${v}'`, line);
      return tg;
    }
    throw new AstraError(`expected a target, got ${show(v)}`, line);
  };

  const observeNow = (inst: string, tg: AstraTarget | null, secs: number, opts: Record<string, any>, line: number) => {
    if (!device.instruments().includes(inst)) throw new AstraError(`${device.name} has no working ${inst}`, line);
    const r = device.observe(clock.t, inst, tg, secs, opts ?? {});
    return pending(r.duration, () => {
      clock.t += r.duration;
      const res = r.result();
      if (typeof res === 'string') throw new AstraError(res, line);
      return res.length === 1 ? res[0] : res;
    }, `${inst} → ${tg?.name ?? 'local'}`);
  };

  const telescope: Record<string, any> = {
    point: native('telescope.point', (a, line) => {
      const tg = toTarget(a[0], line);
      const s = device.slew(tg);
      if (typeof s === 'string') throw new AstraError(s, line);
      return pending(s, () => { clock.t += s; pointed = tg; return tg; }, `slewing to ${tg.name}`);
    }),
    observe: native('telescope.observe', (a, line) => {
      if (!pointed) throw new AstraError('telescope.point(target) first', line);
      return observeNow(String(a[0]), pointed, Number(a[1] ?? 0), a[2], line);
    }),
    target: native('telescope.target', () => pointed),
  };
  env.define('telescope', telescope);

  def('observe', (a, line) => {
    const inst = String(a[0]);
    const tg = a[1] === undefined || a[1] === null ? null : toTarget(a[1], line);
    return observeNow(inst, tg, Number(a[2] ?? 0), a[3], line);
  });

  env.define('catalog', {
    find: native('catalog.find', (a) => host.findTargets(String(a[0] ?? 'star'), Number(a[1] ?? 50), device)),
    here: native('catalog.here', () => host.localTargets(device)),
    get: native('catalog.get', (a, line) => toTarget(a[0], line)),
  });

  def('analyze', (a, line) => {
    const opt = a[1] ?? {};
    const input: Record<string, any> = { ...opt };
    if (opt.target && opt.target.__target) input.targetId = opt.target.id;
    if (Array.isArray(opt.inputs)) input.inputs = opt.inputs.map((x: any) => (typeof x === 'string' ? x : x.id));
    const r = host.analyze(clock.t, String(a[0]), input);
    if (typeof r === 'string') throw new AstraError(r, line);
    return pending(600, () => { clock.t += 600; return r; }, `analysis ${a[0]}`);
  });

  env.define('db', {
    query: native('db.query', (a) => host.query(a[0] ?? {})),
    latest: native('db.latest', (a, line) => {
      const tg = a[0] ? toTarget(a[0], line) : null;
      const ms = host.query({ target: tg?.id, quantity: a[1] });
      return ms.length ? ms[ms.length - 1] : null;
    }),
    hypotheses: native('db.hypotheses', () => host.hypotheses()),
  });

  def('report', (a) => { host.report(clock.t, show(a[0]), a[1] ?? null, device); out(`REPORT: ${show(a[0])}`); return null; });
  def('alert', (a) => { host.alert(clock.t, show(a[0]), device); out(`ALERT: ${show(a[0])}`); return null; });
  def('wait', (a, line) => {
    const s = Number(a[0]);
    if (!(s >= 0)) throw new AstraError('wait needs a duration in seconds', line);
    return pending(s, () => { clock.t += s; return null; }, `waiting ${fmtWait(s)}`);
  });
  def('now', () => clock.t);
  def('days', (a) => Number(a[0]) * DAY);
  def('hours', (a) => Number(a[0]) * 3600);
  def('minutes', (a) => Number(a[0]) * 60);
  env.define('device', { name: device.name, kind: device.kind, id: device.id });
  def('instruments', () => device.instruments());
  env.define('ship', { status: native('ship.status', () => device.status()) });
  return env;
}

function fmtWait(s: number): string {
  if (s >= DAY) return `${(s / DAY).toFixed(1)} d`;
  if (s >= 3600) return `${(s / 3600).toFixed(1)} h`;
  return `${Math.round(s)} s`;
}

// ---------------------------------------------------------------- Runner
export type ProgramStatus = 'idle' | 'running' | 'waiting' | 'done' | 'error' | 'stopped';

export interface ProgramRecord {
  id: string;
  name: string;
  source: string;
  deviceId: string;
  /** Saved block layout if the program was authored visually. */
  blocks?: any;
  autorun?: boolean;
}

export interface ProgramRun {
  rec: ProgramRecord;
  status: ProgramStatus;
  clock: { t: number };
  waitLabel?: string;
  output: string[];
  error?: string;
  ops: number;
  holdUntil?: number;
  gen?: Generator<Yielded, any, void>;
}

export class ScriptRunner {
  runs = new Map<string, ProgramRun>();
  /** Interpreter operations allowed per program per update (keeps frames smooth). */
  opsBudget = 4000;
  /** Device actions completed per program per update under time warp. */
  maxActions = 400;

  constructor(private host: AstraHost, private devices: (id: string) => DeviceHandle | undefined) {}

  check(source: string): string | null {
    try { parse(source); return null; } catch (e) { return (e as Error).message; }
  }

  start(rec: ProgramRecord, t: number): ProgramRun {
    this.stop(rec.id);
    const run: ProgramRun = { rec, status: 'running', clock: { t }, output: [], ops: 0 };
    this.runs.set(rec.id, run);
    const dev = this.devices(rec.deviceId);
    if (!dev) { run.status = 'error'; run.error = `device ${rec.deviceId} is not available`; return run; }
    let prog: Node[];
    try { prog = parse(rec.source); } catch (e) { run.status = 'error'; run.error = (e as Error).message; return run; }
    const out = (s: string) => { run.output.push(s); if (run.output.length > 400) run.output.splice(0, run.output.length - 400); };
    const env = buildEnv(this.host, dev, run.clock, out);
    const interp = new Interpreter(env, 250);
    run.gen = interp.run(prog);
    return run;
  }

  stop(id: string) {
    const r = this.runs.get(id);
    if (r && (r.status === 'running' || r.status === 'waiting')) { r.status = 'stopped'; r.gen = undefined; }
  }

  /** Advance all programs to game time `now`. */
  update(now: number) {
    const tickLimit = Math.ceil(this.opsBudget / 250);
    for (const run of this.runs.values()) {
      if (!run.gen) continue;
      if (run.holdUntil !== undefined) {
        if (now < run.holdUntil) continue;
        run.holdUntil = undefined;
      }
      run.status = 'running';
      run.waitLabel = undefined;
      let ticks = 0, actions = 0;
      while (run.gen && ticks < tickLimit && actions < this.maxActions) {
        let step: IteratorResult<Yielded, any>;
        try { step = run.gen.next(); }
        catch (e) {
          run.status = 'error';
          run.error = (e as Error).message;
          run.output.push(`ERROR ${run.error}`);
          run.gen = undefined;
          break;
        }
        if (step.done) { run.status = 'done'; run.gen = undefined; break; }
        const y = step.value;
        if ('tick' in y) { ticks++; run.ops += 250; continue; }
        actions++;
        // The action completes at clock.t + wait; its result is delivered (and
        // the program clock advanced) when the generator is next resumed.
        const until = run.clock.t + y.wait;
        if (until > now) { run.holdUntil = until; run.status = 'waiting'; run.waitLabel = y.label; break; }
      }
    }
  }

  /** Remove finished runs from the table. */
  prune() {
    for (const [id, r] of this.runs) if (!r.gen && r.status !== 'error') this.runs.delete(id);
  }
}

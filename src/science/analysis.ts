/**
 * Analysis tools. Each takes measurements from the database and produces a
 * Derived result with propagated uncertainties. These are the operations a
 * scientist would actually perform: Kepler's third law, densities, dipole
 * extrapolation, Stefan–Boltzmann radii, pulsar timing event detection,
 * cross-pulsar coincidence, chromaticity tests, chirp (period-derivative)
 * fitting, time-difference-of-arrival source localisation, virial masses,
 * periodograms and black-hole ringdown spectroscopy.
 */
import { uid } from '../core/rng';
import { C, DAY, G, LY, M_SUN, YEAR, fmtSI, fmtSci } from '../core/units';
import { V3, dist, len, sub } from '../core/vec';
import type { AnomalyClock } from '../astro/anomaly';
import { NEBULAE, ANCHORS } from '../astro/anchors';
import type { Galaxy } from '../astro/galaxy';
import { stellarVelocity, tracebackYears } from '../astro/kinematics';
import { expandTiming } from './instruments';
import { polyfit } from './timing';
import { Derived, Measurement, ScienceDB } from './types';

export interface AnalysisContext {
  db: ScienceDB;
  galaxy: Galaxy;
  clock: AnomalyClock;
  t: number;
}

export interface AnalysisDef {
  id: string;
  name: string;
  description: string;
  inputs: string;
}

export const ANALYSES: AnalysisDef[] = [
  { id: 'kepler', name: 'Kepler mass', description: 'Central mass from a satellite’s orbital period and semi-major axis: M = 4π²a³/(GP²).', inputs: 'orbital period + semi-major axis of an orbiting body' },
  { id: 'density', name: 'Bulk density', description: 'ρ = 3M/(4πR³). Distinguishes iron-rich, rocky, icy and gaseous bodies.', inputs: 'mass + radius of one body' },
  { id: 'dipole', name: 'Dipole extrapolation', description: 'Surface field from an orbital measurement: B_s = B(r)·(r/R)³.', inputs: 'magnetic field measured near a body' },
  { id: 'stellar-radius', name: 'Stellar radius', description: 'R = √L/(4πσT⁴) from luminosity (photometry + distance) and spectroscopic temperature.', inputs: 'apparent magnitude + distance + effective temperature' },
  { id: 'timing', name: 'Pulsar timing events', description: 'Detects breaks in the residual slope (apparent spin-frequency steps) and phase jumps in a pulsar’s residuals from one observing location.', inputs: 'TOA residuals of one pulsar from one location' },
  { id: 'coincidence', name: 'Cross-pulsar coincidence', description: 'Finds events shared by several pulsars watched from the same place, and compares their signs.', inputs: '≥ 2 timing analyses from the same location' },
  { id: 'chromatic', name: 'Chromaticity test', description: 'Compares event amplitudes at two radio frequencies. Plasma delays scale as ν⁻²; gravitational effects are achromatic.', inputs: 'TOAs of one pulsar at 400 MHz and 1.4 GHz' },
  { id: 'clockcheck', name: 'Clock comparison', description: 'Applies the observatory’s clock-comparison log (maser vs. the Survey time standard) as clock corrections, and tests whether timing events survive.', inputs: 'a coincidence analysis + the station’s clock log (from its archive)' },
  { id: 'chirp', name: 'Burst chirp fit', description: 'Fits event epochs with a quadratic ephemeris to obtain the burst period P, its derivative Ṗ and the local time-to-merger τ = (3/8)P/|Ṗ|.', inputs: 'coincidence analysis with ≥ 6 common events' },
  { id: 'localize', name: 'TDOA localisation', description: 'Differences in local time-to-merger are differences in distance to the source. Solves for the source position.', inputs: '≥ 4 chirp fits from different locations' },
  { id: 'kinematic', name: 'Kinematic mass', description: 'Projected-mass estimator from stellar radial velocities around a centre: M ≈ 3⟨v²r⟩/G after removing the field dispersion.', inputs: 'radial velocities of ≥ 6 stars near a candidate centre' },
  { id: 'periodogram', name: 'Event periodogram', description: 'Finds the dominant recurrence interval in any list of event times.', inputs: 'any event series (X-ray flares, ELIAS sync faults, timing events)' },
  { id: 'traceback', name: 'Kinematic traceback', description: 'Traces a star’s motion back in time to find where it came from.', inputs: 'a star with measured radial velocity' },
  { id: 'ringdown', name: 'Ringdown spectroscopy', description: 'Fits the quasi-normal mode frequency and damping time to obtain the final black hole’s mass and spin.', inputs: 'strain record of a merger' },
];

function derived(ctx: AnalysisContext, analysis: string, title: string, inputs: string[], results: Derived['results'], text: string, extra: Partial<Derived> = {}): Derived {
  return { id: uid('d'), t: ctx.t, analysis, title, inputs, results, text, ...extra };
}

const latest = (ms: Measurement[], q: string, targetId?: string) =>
  ms.filter((m) => m.quantity === q && (!targetId || m.targetId === targetId)).sort((a, b) => b.t - a.t)[0];

/** Weighted mean of all measurements of a quantity for a target (reduces noise, averages bias). */
function best(ms: Measurement[], q: string, targetId: string): { v: number; s: number; ids: string[] } | undefined {
  const list = ms.filter((m) => m.quantity === q && m.targetId === targetId && m.sigma > 0);
  if (!list.length) return undefined;
  let w = 0, sum = 0;
  for (const m of list) {
    const wi = 1 / (m.sigma * m.sigma);
    w += wi;
    sum += wi * m.value;
  }
  return { v: sum / w, s: Math.sqrt(1 / w), ids: list.map((m) => m.id) };
}

export type AnalysisInput = { targetId?: string; inputs?: string[]; center?: V3 };

export function runAnalysis(ctx: AnalysisContext, id: string, input: AnalysisInput): Derived | { error: string } {
  const ms = ctx.db.measurements;
  switch (id) {
    case 'kepler': {
      const tid = input.targetId!;
      const P = best(ms, 'orbital period', tid);
      const a = best(ms, 'semi-major axis', tid);
      if (!P || !a) return { error: 'Need orbital period and semi-major axis for the orbiting body (imaging with orbit tracking).' };
      const M = (4 * Math.PI * Math.PI * a.v ** 3) / (G * P.v * P.v);
      const rel = Math.sqrt((3 * a.s / a.v) ** 2 + (2 * P.s / P.v) ** 2);
      const parent = latest(ms, 'semi-major axis', tid)?.text ?? '';
      return derived(ctx, 'kepler', `Central mass from ${latest(ms, 'orbital period', tid).targetName}'s orbit`, [...P.ids, ...a.ids], {
        mass: { value: M, sigma: M * rel, unit: 'kg' },
        massSolar: { value: M / M_SUN, sigma: (M * rel) / M_SUN, unit: 'M☉' },
      }, `Mass of the primary ${parent}: ${fmtSci(M, 4)} kg (±${(rel * 100).toPrecision(2)}%).`, { targetId: tid, data: { parentHint: parent } });
    }
    case 'density': {
      const tid = input.targetId!;
      const M = best(ms, 'mass', tid);
      const R = best(ms, 'radius', tid);
      if (!M || !R) return { error: 'Need both mass (gravimeter or Kepler) and radius (imaging) of the body.' };
      const rho = (3 * M.v) / (4 * Math.PI * R.v ** 3);
      const rel = Math.sqrt((M.s / M.v) ** 2 + (3 * R.s / R.v) ** 2);
      const cls = rho > 5500 ? 'iron-rich (large metallic core)' : rho > 3500 ? 'rocky (silicate mantle, iron core)' : rho > 2200 ? 'rock–ice mixture' : rho > 1100 ? 'icy or gas-rich' : 'gas giant / low-density envelope';
      return derived(ctx, 'density', `Bulk density of ${latest(ms, 'radius', tid).targetName}`, [...M.ids, ...R.ids], {
        density: { value: rho, sigma: rho * rel, unit: 'kg/m³' },
        gravity: { value: (G * M.v) / R.v ** 2, sigma: ((G * M.v) / R.v ** 2) * rel, unit: 'm/s²' },
      }, `ρ = ${rho.toFixed(0)} ± ${(rho * rel).toFixed(0)} kg/m³ → ${cls}.`, { targetId: tid, flags: [rho > 4500 ? 'dense' : 'light'] });
    }
    case 'dipole': {
      const tid = input.targetId!;
      const list = ms.filter((m) => m.quantity === 'magnetic field' && m.targetId === tid && m.extra?.r);
      if (!list.length) return { error: 'Need a magnetometer reading taken in orbit of (or on) this body.' };
      const mm = list.sort((a, b) => a.extra!.r - b.extra!.r)[0];
      const R = mm.extra!.bodyRadius;
      const Bs = (mm.value * Math.pow(mm.extra!.r / R, 3)) / 1000; // µT
      const sig = (mm.sigma * Math.pow(mm.extra!.r / R, 3)) / 1000;
      const moment = (Bs * 1e-6 * 4 * Math.PI * R ** 3) / (4 * Math.PI * 1e-7);
      return derived(ctx, 'dipole', `Surface magnetic field of ${mm.targetName}`, [mm.id], {
        surfaceField: { value: Bs, sigma: sig + 0.05 * Bs, unit: 'µT' },
        dipoleMoment: { value: moment, sigma: moment * 0.1, unit: 'A·m²' },
      }, `Surface field ≈ ${Bs.toPrecision(3)} µT (Earth ≈ 45 µT). ${Bs > 5 ? 'An active dynamo: requires a convecting, electrically conducting core.' : 'No significant dynamo.'}`, { targetId: tid, flags: [Bs > 5 ? 'dynamo' : 'no-dynamo'] });
    }
    case 'stellar-radius': {
      const tid = input.targetId!;
      const m = best(ms, 'apparent magnitude', tid);
      const dp = best(ms, 'distance (parallax)', tid);
      const dl = best(ms, 'distance', tid); // geometric distance (m) for the local star
      const d = dp ?? (dl ? { v: dl.v / LY, s: dl.s / LY, ids: dl.ids } : undefined);
      const T = best(ms, 'effective temperature', tid);
      if (!m || !d || !T) return { error: 'Need apparent magnitude, parallax distance and effective temperature of the star.' };
      const ext = best(ms, 'extinction (colour excess)', tid)?.v ?? 0;
      const M = m.v - ext - 5 * Math.log10(d.v / 3.2616 / 10);
      const L = Math.pow(10, (4.74 - M) / 2.5);
      const R = Math.sqrt(L) * Math.pow(5772 / T.v, 2);
      const relL = Math.sqrt((0.921 * m.s) ** 2 + (2 * d.s / d.v) ** 2);
      const relR = Math.sqrt((relL / 2) ** 2 + (2 * T.s / T.v) ** 2);
      const cls = R < 0.03 ? 'compact (white dwarf)' : R > 10 ? 'giant' : 'main-sequence-like';
      return derived(ctx, 'stellar-radius', `Radius and luminosity of ${latest(ms, 'effective temperature', tid).targetName}`, [...m.ids, ...d.ids, ...T.ids], {
        luminosity: { value: L, sigma: L * relL, unit: 'L☉' },
        radius: { value: R, sigma: R * relR, unit: 'R☉' },
      }, `L = ${L.toPrecision(3)} L☉, R = ${R.toPrecision(3)} R☉ → ${cls}.`, { targetId: tid, flags: [cls.split(' ')[0]] });
    }
    case 'timing': return timingAnalysis(ctx, input);
    case 'coincidence': return coincidence(ctx, input);
    case 'chromatic': return chromatic(ctx, input);
    case 'clockcheck': return clockCheck(ctx, input);
    case 'chirp': return chirp(ctx, input);
    case 'localize': return localize(ctx, input);
    case 'kinematic': return kinematic(ctx, input);
    case 'periodogram': return periodogram(ctx, input);
    case 'traceback': return traceback(ctx, input);
    case 'ringdown': return ringdown(ctx, input);
  }
  return { error: `Unknown analysis ${id}` };
}

// ---------------- Pulsar timing ----------------

interface TimingEvent {
  t: number;
  dnu: number; // fractional frequency step (−Δslope)
  snr: number;
  kind: 'kink' | 'jump';
}

/** Group timing measurements by pulsar and observing location (0.5 ly). */
export function timingGroups(db: ScienceDB): { key: string; psrId: string; psrName: string; observer: V3; observerName: string; ids: string[] }[] {
  const groups = new Map<string, { key: string; psrId: string; psrName: string; observer: V3; observerName: string; ids: string[] }>();
  for (const m of db.measurements) {
    if (!m.tags?.includes('timing')) continue;
    const ok = `${Math.round(m.observerPos[0] * 2)},${Math.round(m.observerPos[1] * 2)},${Math.round(m.observerPos[2] * 2)}`;
    const key = `${m.targetId}|${ok}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, psrId: m.targetId, psrName: m.targetName, observer: m.observerPos, observerName: m.source === 'archive' ? (m.text ?? m.systemId).split(' timing')[0] : `Asterion near ${m.systemId.replace('anchor:', '')}`, ids: [] }));
    g.ids.push(m.id);
  }
  return [...groups.values()];
}

function timingSeries(ctx: AnalysisContext, ids: string[], freq?: number) {
  const pts: { t: number; v: number; s: number; f: number }[] = [];
  for (const id of ids) {
    const m = ctx.db.measurements.find((x) => x.id === id);
    if (!m) continue;
    const e = expandTiming(ctx.galaxy, ctx.clock, m);
    if (freq && e.freq !== freq) continue;
    for (let i = 0; i < e.t.length; i++) pts.push({ t: e.t[i], v: e.v[i], s: e.s[i], f: e.freq });
  }
  pts.sort((a, b) => a.t - b.t);
  // de-duplicate identical epochs
  return pts.filter((p, i) => i === 0 || Math.abs(p.t - pts[i - 1].t) > 60 || p.f !== pts[i - 1].f);
}

export function detectEvents(pts: { t: number; v: number; s: number }[]): TimingEvent[] {
  const ev: TimingEvent[] = [];
  if (pts.length < 6) return ev;
  const sigma = median(pts.map((p) => p.s));
  const z: number[] = new Array(pts.length).fill(0);
  const ds: number[] = new Array(pts.length).fill(0);
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const s1 = (b.v - a.v) / (b.t - a.t);
    const s2 = (c.v - b.v) / (c.t - b.t);
    ds[i] = s2 - s1; // ns per second
  }
  // Remove smooth curvature (from the spin-down model fit or large glitch ramps) with a running median.
  const base = ds.map((_, i) => median(ds.slice(Math.max(1, i - 15), Math.min(ds.length - 1, i + 16))));
  for (let i = 1; i < pts.length - 1; i++) {
    ds[i] -= base[i];
    const dt = Math.min(pts[i].t - pts[i - 1].t, pts[i + 1].t - pts[i].t);
    z[i] = Math.abs(ds[i]) / ((sigma * Math.sqrt(6)) / dt);
  }
  const used = new Set<number>();
  const out: TimingEvent[] = [];
  for (let i = 2; i < pts.length - 2; i++) {
    if (z[i] < 4.5 || used.has(i)) continue;
    // local maximum of the same-sign curvature run
    if ((z[i - 1] > z[i] && Math.sign(ds[i - 1]) === Math.sign(ds[i])) || (z[i + 1] >= z[i] && Math.sign(ds[i + 1]) === Math.sign(ds[i]))) continue;
    // Refine the epoch with a hinge fit (line + slope change at t_k) over ±2 samples.
    const lo = Math.max(0, i - 2), hi = Math.min(pts.length - 1, i + 2);
    const win = pts.slice(lo, hi + 1);
    let tk = pts[i].t, bestSSE = Infinity, dslope = ds[i];
    const tA = pts[i - 1].t, tB = pts[i + 1].t;
    for (let k = 0; k <= 40; k++) {
      const tc = tA + ((tB - tA) * k) / 40;
      const f = hingeFit(win, tc);
      if (f.sse < bestSSE) { bestSSE = f.sse; tk = tc; dslope = f.c; }
    }
    out.push({ t: tk, dnu: -dslope * 1e-9, snr: z[i], kind: 'kink' });
  }
  // Phase jumps: offset steps where both sides are individually well fit by straight lines.
  const W = 4;
  for (let i = W; i < pts.length - W; i++) {
    const before = pts.slice(i - W, i), after = pts.slice(i, i + W);
    const fb = polyfit(before.map((p) => p.t / DAY), before.map((p) => p.v), 1);
    const fa = polyfit(after.map((p) => p.t / DAY), after.map((p) => p.v), 1);
    const chi = (seg: typeof before, f: number[]) => Math.sqrt(seg.reduce((s2, p) => s2 + (p.v - f[0] - f[1] * p.t / DAY) ** 2, 0) / seg.length);
    if (chi(before, fb) > 3 * sigma || chi(after, fa) > 3 * sigma) continue;
    const tj = (pts[i - 1].t + pts[i].t) / 2 / DAY;
    const jump = fa[0] + fa[1] * tj - (fb[0] + fb[1] * tj);
    if (Math.abs(jump) > 15 * sigma && !out.some((e) => e.kind === 'jump' && Math.abs(e.t - tj * DAY) < 10 * DAY)) {
      out.push({ t: tj * DAY, dnu: jump * 1e-9, snr: Math.abs(jump) / sigma, kind: 'jump' });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Least squares for v = a + b(t - t0) + c·max(0, t - tk). */
function hingeFit(pts: { t: number; v: number }[], tk: number): { c: number; sse: number } {
  const t0 = pts[0].t;
  const X = pts.map((p) => [1, (p.t - t0) / DAY, Math.max(0, p.t - tk) / DAY]);
  const y = pts.map((p) => p.v);
  // normal equations 3x3
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const B = [0, 0, 0];
  for (let r = 0; r < X.length; r++) for (let i = 0; i < 3; i++) { B[i] += X[r][i] * y[r]; for (let j = 0; j < 3; j++) A[i][j] += X[r][i] * X[r][j]; }
  const det = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(A);
  if (Math.abs(D) < 1e-20) return { c: 0, sse: Infinity };
  const sol = [0, 1, 2].map((k) => det(A.map((row, i) => row.map((v, j) => (j === k ? B[i] : v)))) / D);
  let sse = 0;
  for (let r = 0; r < X.length; r++) { const e = y[r] - (sol[0] * X[r][0] + sol[1] * X[r][1] + sol[2] * X[r][2]); sse += e * e; }
  return { c: sol[2] / DAY, sse };
}

function invert3(m: number[][]): number[][] | null {
  const [a, b, c] = m[0], [d, e, f] = m[1], [g, h, i] = m[2];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-300) return null;
  return [
    [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
  ];
}

function median(a: number[]): number {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

function timingAnalysis(ctx: AnalysisContext, input: AnalysisInput): Derived | { error: string } {
  const groups = timingGroups(ctx.db);
  const g = groups.find((x) => x.key === input.targetId) ?? groups.find((x) => x.psrId === input.targetId);
  if (!g) return { error: 'No timing data for that pulsar.' };
  const pts = timingSeries(ctx, g.ids, 1400);
  const use = pts.length >= 6 ? pts : timingSeries(ctx, g.ids);
  if (use.length < 6) return { error: `Only ${use.length} TOAs. Observe this pulsar repeatedly over weeks (or download an observatory archive).` };
  const events = detectEvents(use);
  const kinks = events.filter((e) => e.kind === 'kink');
  const rms = Math.sqrt(use.reduce((a, p) => a + p.v * p.v, 0) / use.length);
  const span = (use[use.length - 1].t - use[0].t) / DAY;
  return derived(ctx, 'timing', `Timing events: ${g.psrName} from ${g.observerName}`, g.ids.slice(0, 50), {
    toas: { value: use.length, sigma: 0, unit: '' },
    spanDays: { value: span, sigma: 0, unit: 'd' },
    rms: { value: rms, sigma: 0, unit: 'ns' },
    events: { value: kinks.length, sigma: 0, unit: '' },
    jumps: { value: events.length - kinks.length, sigma: 0, unit: '' },
  }, `${use.length} TOAs over ${span.toFixed(0)} days. ${kinks.length} apparent spin-frequency steps (|Δν/ν| ~ ${kinks.length ? fmtSci(median(kinks.map((k) => Math.abs(k.dnu))), 2) : '—'}), ${events.length - kinks.length} phase jumps. Residual RMS ${fmtSI(rms * 1e-9, 's')}.`, {
    targetId: g.key,
    data: { psrId: g.psrId, psrName: g.psrName, observer: g.observer, observerName: g.observerName, events, series: { t: use.map((p) => p.t), v: use.map((p) => p.v) } },
    flags: kinks.length ? ['events'] : [],
  });
}

function coincidence(ctx: AnalysisContext, input: AnalysisInput): Derived | { error: string } {
  const list = (input.inputs ?? []).map((id) => ctx.db.derived.find((d) => d.id === id)).filter((d): d is Derived => !!d && d.analysis === 'timing');
  if (list.length < 2) return { error: 'Select at least two timing analyses.' };
  const obs = list[0].data.observer as V3;
  if (list.some((d) => dist(d.data.observer, obs) > 0.5)) return { error: 'Coincidence analysis needs pulsars watched from the same location: the effect being tested is local to the observer.' };
  const tol = 2 * DAY;
  const all = list.flatMap((d, k) => (d.data.events as TimingEvent[]).map((e) => ({ ...e, k })));
  all.sort((a, b) => a.t - b.t);
  const clusters: { t: number; members: { k: number; dnu: number; kind: string }[] }[] = [];
  for (const e of all) {
    const c = clusters.find((x) => Math.abs(x.t - e.t) < tol && !x.members.some((m) => m.k === e.k));
    if (c) {
      c.members.push({ k: e.k, dnu: e.dnu, kind: e.kind });
      c.t = (c.t * (c.members.length - 1) + e.t) / c.members.length;
    } else clusters.push({ t: e.t, members: [{ k: e.k, dnu: e.dnu, kind: e.kind }] });
  }
  const common = clusters.filter((c) => c.members.length >= 2);
  const kinks = common.filter((c) => c.members.every((m) => m.kind === 'kink'));
  const jumps = common.filter((c) => c.members.every((m) => m.kind === 'jump'));
  const mixed = kinks.filter((c) => new Set(c.members.map((m) => Math.sign(m.dnu))).size > 1).length;
  const sameSignJumps = jumps.filter((c) => new Set(c.members.map((m) => Math.sign(m.dnu))).size === 1).length;
  // sign consistency per pulsar across events (a fixed antenna pattern gives a fixed sign per pulsar)
  const perPulsarSign = list.map((_, k) => {
    const s = kinks.flatMap((c) => c.members.filter((m) => m.k === k).map((m) => Math.sign(m.dnu)));
    const pos = s.filter((x) => x > 0).length;
    // Pulsars that share too few events (near-null antenna response) carry no sign information.
    return s.length >= 3 ? Math.max(pos, s.length - pos) / s.length : -1;
  });
  // A fixed antenna pattern gives each pulsar a fixed sign. One unreliable witness (a magnetar
  // glitching on its own) should not veto the pattern, so require most informative pulsars to agree.
  const informative = perPulsarSign.filter((x) => x >= 0);
  const steady = informative.filter((x) => x > 0.75).length;
  const consistent = steady >= 2 && steady >= Math.ceil(informative.length * 0.6);
  const totalEvents = list.reduce((a, d) => a + (d.data.events as TimingEvent[]).filter((e) => e.kind === 'kink').length, 0);
  const flags: string[] = [];
  if (kinks.length >= 2) flags.push('simultaneous');
  if (mixed >= Math.max(1, kinks.length * 0.5) && consistent) flags.push('quadrupolar');
  if (kinks.length >= 2 && mixed === 0) flags.push('same-sign');
  if (sameSignJumps) flags.push('clock-jump');
  const names = list.map((d) => d.data.psrName).join(', ');
  const text = [
    `${kinks.length} slope-break events are shared by ${list.length} pulsars (${names}) within ±2 days, out of ${totalEvents} detected.`,
    kinks.length >= 2 ? (mixed ? `The shared events have opposite signs in different pulsars (${mixed}/${kinks.length}), and each pulsar keeps its own sign from event to event. A clock fault or a change in the observer's motion would push every pulsar the same way; this pattern does not.` : 'All shared events have the same sign.') : 'No significant coincidences.',
    sameSignJumps ? `${sameSignJumps} same-sign phase jump(s) common to all pulsars: a local clock fault.` : '',
  ].filter(Boolean).join(' ');
  return derived(ctx, 'coincidence', `Coincidence test at ${list[0].data.observerName}`, list.map((d) => d.id), {
    commonEvents: { value: kinks.length, sigma: 0, unit: '' },
    mixedSign: { value: mixed, sigma: 0, unit: '' },
    clockJumps: { value: sameSignJumps, sigma: 0, unit: '' },
  }, text, { flags, data: { observer: obs, observerName: list[0].data.observerName, epochs: kinks.map((c) => c.t), pulsars: list.map((d) => d.data.psrId) } });
}

function chromatic(ctx: AnalysisContext, input: AnalysisInput): Derived | { error: string } {
  const groups = timingGroups(ctx.db);
  const g = groups.find((x) => x.key === input.targetId) ?? groups.find((x) => x.psrId === input.targetId);
  if (!g) return { error: 'No timing data for that pulsar.' };
  const lo = timingSeries(ctx, g.ids, 400);
  const hiAll = timingSeries(ctx, g.ids, 1400);
  // Compare like with like: sample the high band at the low band's epochs, so both
  // event-amplitude estimates suffer the same cadence smoothing.
  const hi: typeof hiAll = [];
  let j = 0;
  for (const p of lo) {
    while (j < hiAll.length - 1 && Math.abs(hiAll[j + 1].t - p.t) <= Math.abs(hiAll[j].t - p.t)) j++;
    if (hiAll[j] && Math.abs(hiAll[j].t - p.t) < 2 * DAY) hi.push(hiAll[j]);
  }
  if (lo.length < 6 || hi.length < 6) return { error: 'Need TOAs at both 400 MHz and 1.4 GHz (use dual-band observations or an archive with both bands).' };
  const eLo = detectEvents(lo).filter((e) => e.kind === 'kink');
  const eHi = detectEvents(hi).filter((e) => e.kind === 'kink');
  const pairs = eHi.map((h) => ({ h, l: eLo.find((l) => Math.abs(l.t - h.t) < 2 * DAY) })).filter((p) => p.l);
  if (!pairs.length) return { error: 'No events visible in both bands over the overlapping span.' };
  const ratios = pairs.map((p) => p.l!.dnu / p.h.dnu);
  const r = median(ratios);
  const plasma = (1400 / 400) ** 2;
  const achromatic = Math.abs(r - 1) < 0.35; // plasma would give (ν_hi/ν_lo)² ≈ 12
  return derived(ctx, 'chromatic', `Chromaticity of ${g.psrName} events`, g.ids.slice(0, 50), {
    ratio: { value: r, sigma: 0.1, unit: '' },
    plasmaExpectation: { value: plasma, sigma: 0, unit: '' },
  }, `Event amplitude ratio 400 MHz / 1.4 GHz = ${r.toFixed(2)} across ${pairs.length} events. Interstellar plasma would give ${plasma.toFixed(1)}. ${achromatic ? 'The events are achromatic: not dispersive plasma.' : 'The events scale with frequency.'}`, { flags: [achromatic ? 'achromatic' : 'chromatic'], targetId: g.key });
}

function clockCheck(ctx: AnalysisContext, input: AnalysisInput): Derived | { error: string } {
  const src = (input.inputs ?? [input.targetId]).map((id) => ctx.db.derived.find((d) => d.id === id)).find((d) => d?.analysis === 'coincidence');
  if (!src) return { error: 'Select a coincidence analysis.' };
  const obs = src.data.observer as V3;
  const log = ctx.db.measurements.find((m) => m.tags?.includes('clock-log') && dist(m.observerPos, obs) < 0.5);
  if (!log?.series) return { error: 'No clock-comparison log for this location. Station archives include one when the station keeps a maser log.' };
  // Steps in the clock log
  const st: { t: number; size: number }[] = [];
  const { t, v } = log.series;
  for (let i = 2; i < t.length - 2; i++) {
    const before = (v[i - 2] + v[i - 1]) / 2, after = (v[i] + v[i + 1]) / 2;
    if (Math.abs(after - before) > 40 && !st.some((x) => Math.abs(x.t - t[i]) < 20 * DAY)) st.push({ t: (t[i - 1] + t[i]) / 2, size: after - before });
  }
  const epochs = src.data.epochs as number[];
  // The clock log is monthly, so a step is located to within a month.
  const explained = epochs.filter((e) => st.some((x) => Math.abs(x.t - e) < 20 * DAY)).length;
  const persist = epochs.length - explained;
  const flags = [...(st.length ? ['clock-jump'] : []), ...(persist >= 5 ? ['events-persist'] : [])];
  return derived(ctx, 'clockcheck', `Clock comparison at ${src.data.observerName}`, [src.id, log.id], {
    clockSteps: { value: st.length, sigma: 0, unit: '' },
    persisting: { value: persist, sigma: 0, unit: '' },
  }, `${st.length ? `The clock log shows ${st.length} step${st.length > 1 ? 's' : ''} (${st.map((x) => `${x.size > 0 ? '+' : ''}${x.size.toFixed(0)} ns`).join(', ')}). ` : 'The clock log is clean. '}After applying clock corrections, ${persist} of ${epochs.length} shared timing events remain. ${persist >= 5 ? 'The recurring events are not clock errors.' : ''}`, { flags, data: { observer: obs, observerName: src.data.observerName, steps: st } });
}

function chirp(ctx: AnalysisContext, input: AnalysisInput): Derived | { error: string } {
  const src = (input.inputs ?? []).map((id) => ctx.db.derived.find((d) => d.id === id)).find((d) => d && (d.analysis === 'coincidence' || d.analysis === 'periodogram'));
  if (!src) return { error: 'Select a coincidence analysis (or an event periodogram).' };
  const epochs: number[] = [...(src.data.epochs as number[])].sort((a, b) => a - b);
  if (epochs.length < 6) return { error: `Only ${epochs.length} common events — need at least 6 (a longer data span).` };
  // Robust tracking: find the recent period by phase coherence, then walk backwards through
  // the epochs predicting each previous burst and accepting only events near the prediction.
  const recent = epochs.filter((t) => t > epochs[epochs.length - 1] - 3 * YEAR);
  let P0 = 0, bestZ = 0;
  const scan: [number, number][] = [];
  for (let P = 2 * DAY; P < 90 * DAY; P *= 1.001) {
    let c = 0, s2 = 0;
    for (const t of recent) { c += Math.cos((2 * Math.PI * t) / P); s2 += Math.sin((2 * Math.PI * t) / P); }
    const Z = (c * c + s2 * s2) / recent.length;
    scan.push([P, Z]);
    if (Z > bestZ) { bestZ = Z; P0 = P; }
  }
  // Sub-harmonics (P/2, P/3) are as coherent as the true period; take the longest strong peak.
  for (const [P, Z] of scan) if (Z > 0.7 * bestZ && P > P0 && recent.length * (P0 / P) > 4) {
    const frac = P / P0;
    if (Math.abs(frac - Math.round(frac)) < 0.03) P0 = P;
  }
  // Try several recent anchors and keep the longest coherent burst track.
  const walk = (anchor: number) => {
    const picked: { t: number; k: number }[] = [{ t: epochs[anchor], k: 0 }];
    let P = P0, k = 0, misses = 0;
    const tLast = () => picked[picked.length - 1];
    while (misses < 25) {
      k -= 1;
      const pred = tLast().t - P * (tLast().k - k);
      if (pred < epochs[0] - P) break;
      let near = epochs[0];
      for (const e of epochs) if (Math.abs(e - pred) < Math.abs(near - pred)) near = e;
      if (Math.abs(near - pred) < Math.max(2 * DAY, 0.07 * P)) {
        picked.push({ t: near, k });
        misses = 0;
        const last = picked.slice(-8);
        if (last.length >= 3) {
          const f = polyfit(last.map((p) => p.k), last.map((p) => p.t), 1);
          if (f[1] > 0.5 * P0 && f[1] < 1.5 * P0) P = f[1];
        }
      } else misses++;
    }
    return picked;
  };
  let picked: { t: number; k: number }[] = [];
  for (let a = epochs.length - 1; a >= Math.max(0, epochs.length - 12); a--) {
    const p = walk(a);
    if (p.length > picked.length) picked = p;
  }
  picked.reverse();
  if (picked.length < 6) return { error: `Only ${picked.length} events follow a regular rhythm — need at least 6 (longer span or more pulsars).` };
  const kk = picked.map((p) => p.k - picked[0].k);
  const tt = picked.map((p) => p.t / DAY);
  let fit = polyfit(kk, tt, 2);
  // one round of outlier rejection
  const r0 = tt.map((v, i) => v - (fit[0] + fit[1] * kk[i] + fit[2] * kk[i] * kk[i]));
  const rms0 = Math.sqrt(r0.reduce((a, r) => a + r * r, 0) / r0.length);
  const keep = r0.map((r) => Math.abs(r) < 3 * rms0 + 0.05);
  const k2 = kk.filter((_, i) => keep[i]);
  const t2 = tt.filter((_, i) => keep[i]);
  fit = polyfit(k2, t2, 2);
  const resid = t2.map((v, i) => v - (fit[0] + fit[1] * k2[i] + fit[2] * k2[i] * k2[i]));
  const rms = Math.max(0.01, Math.sqrt(resid.reduce((a, r) => a + r * r, 0) / Math.max(1, resid.length - 3)));
  const kEnd = k2[k2.length - 1];
  const Pend = fit[1] + 2 * fit[2] * kEnd; // days
  const Pdot = (2 * fit[2]) / Pend; // days/day
  const N = k2.length;
  const sigC = (rms * Math.sqrt(180)) / Math.pow(Math.max(kEnd, 1), 2.5) * Math.sqrt(kEnd / N);
  let tau = Pdot < 0 ? ((3 / 8) * Pend) / -Pdot / 365.25 : Infinity;
  let tauSig = isFinite(tau) ? Math.hypot(tau * Math.abs(sigC / fit[2]), 0.012 * tau) + 0.2 : Infinity;
  const significant = Pdot < 0 && Math.abs(fit[2]) > 3 * sigC;
  if (significant) {
    // Refine with the inspiral template t_k = T − (A − B·k)^{8/5} (days), which accounts for Ṗ changing over long baselines.
    const tEndD = t2[t2.length - 1];
    let T = tEndD + tau * 365.25;
    let B = (5 / 8) * Pend * Math.pow(tau * 365.25, -3 / 8);
    let A = Math.pow(tau * 365.25, 5 / 8) + B * kEnd;
    let lambda = 1e-3;
    const sse = (T_: number, A_: number, B_: number) => {
      let e = 0;
      for (let i = 0; i < k2.length; i++) { const x = A_ - B_ * k2[i]; if (x <= 0) return Infinity; const r = t2[i] - (T_ - Math.pow(x, 1.6)); e += r * r; }
      return e;
    };
    let cur = sse(T, A, B);
    let JtJinv: number[][] | null = null;
    for (let it = 0; it < 60; it++) {
      const JtJ = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      const Jtr = [0, 0, 0];
      for (let i = 0; i < k2.length; i++) {
        const x = A - B * k2[i];
        const f = T - Math.pow(x, 1.6);
        const r = t2[i] - f;
        const g = 1.6 * Math.pow(x, 0.6);
        const J = [1, -g, g * k2[i]];
        for (let a = 0; a < 3; a++) { Jtr[a] += J[a] * r; for (let b = 0; b < 3; b++) JtJ[a][b] += J[a] * J[b]; }
      }
      const M = JtJ.map((row, a) => row.map((v, b) => v * (a === b ? 1 + lambda : 1)));
      const inv = invert3(M);
      if (!inv) break;
      const d = [0, 1, 2].map((a) => inv[a][0] * Jtr[0] + inv[a][1] * Jtr[1] + inv[a][2] * Jtr[2]);
      const next = sse(T + d[0], A + d[1], B + d[2]);
      if (next < cur) { T += d[0]; A += d[1]; B += d[2]; cur = next; lambda *= 0.3; JtJinv = invert3(JtJ); if (Math.abs(d[0]) < 1e-6) break; } else lambda *= 10;
    }
    const tauT = (T - tEndD) / 365.25;
    if (tauT > 0 && isFinite(tauT) && JtJinv) {
      const s2 = cur / Math.max(1, k2.length - 3);
      tau = tauT;
      tauSig = Math.hypot(Math.sqrt(Math.max(0, JtJinv[0][0] * s2)) / 365.25, 0.012 * tau) + 0.3;
    }
  }
  epochs.splice(0, epochs.length, ...t2.map((d) => d * DAY));
  const tEnd = epochs[epochs.length - 1];
  const obs = (src.data.observer ?? [0, 0, 0]) as V3;
  return derived(ctx, 'chirp', `Burst chirp at ${src.data.observerName ?? 'observer'}`, [src.id], {
    period: { value: Pend, sigma: rms / Math.sqrt(N), unit: 'd' },
    pdot: { value: Pdot, sigma: (2 * sigC) / Pend, unit: "d/d" },
    tau: { value: tau, sigma: tauSig, unit: 'yr' },
    epoch: { value: tEnd, sigma: 0, unit: 's' },
  }, significant
    ? `${N} bursts tracked. Interval ${Pend.toFixed(3)} d, shrinking by ${fmtSci(-Pdot * 86400, 3)} s per day. If the interval follows a gravitational-radiation inspiral (P ∝ τ^{3/8}), the source merges ${tau.toPrecision(4)} ± ${tauSig.toPrecision(2)} years from now as seen from here.`
    : `${N} bursts tracked. Interval ${Pend.toFixed(3)} d; no significant change over the span (need a longer baseline).`, { flags: significant ? ['chirping'] : [], data: { observer: obs, observerName: src.data.observerName, epochs, tau: significant ? tau : Infinity, tauSig, tEnd } });
}

function localize(ctx: AnalysisContext, input: AnalysisInput): Derived | { error: string } {
  const list = (input.inputs ?? []).map((id) => ctx.db.derived.find((d) => d.id === id)).filter((d): d is Derived => !!d && d.analysis === 'chirp' && isFinite(d.data.tau));
  const uniq: Derived[] = [];
  for (const d of list) if (!uniq.some((u) => dist(u.data.observer, d.data.observer) < 1)) uniq.push(d);
  if (uniq.length < 4) return { error: `Need chirp fits from at least 4 different locations (have ${uniq.length}). Three give a curve; the fourth picks the point.` };
  const obs = uniq.map((d) => ({ x: d.data.observer as V3, y: d.data.tau + d.data.tEnd / YEAR, s: Math.max(d.data.tauSig, 0.5) }));
  const cost = (s: V3) => {
    // optimal Tm for this s: weighted mean of (y_i - |x_i - s|)
    let w = 0, sum = 0;
    for (const o of obs) { const wi = 1 / (o.s * o.s); w += wi; sum += wi * (o.y - dist(o.x, s)); }
    const Tm = sum / w;
    let c = 0;
    for (const o of obs) c += ((o.y - (Tm + dist(o.x, s))) / o.s) ** 2;
    return { c, Tm };
  };
  // Search directions × distances from the observers' centroid (bounded to the mapped region).
  const cen: V3 = [0, 0, 0];
  for (const o of obs) for (let i = 0; i < 3; i++) cen[i] += o.x[i] / obs.length;
  const dirs: V3[] = [];
  const ND = 1500;
  for (let i = 0; i < ND; i++) {
    const z = 1 - (2 * (i + 0.5)) / ND;
    const r = Math.sqrt(1 - z * z);
    const phi = i * Math.PI * (3 - Math.sqrt(5));
    dirs.push([r * Math.cos(phi), z * 0.999, r * Math.sin(phi)]);
  }
  const at = (u: V3, d: number): V3 => [cen[0] + u[0] * d, cen[1] + u[1] * d, cen[2] + u[2] * d];
  let bestU: V3 = dirs[0], bestD = 100, bestC = Infinity;
  for (const u of dirs)
    for (let d = 10; d <= 700; d *= 1.08) {
      const { c } = cost(at(u, d));
      if (c < bestC) { bestC = c; bestU = u; bestD = d; }
    }
  let bestS = at(bestU, bestD);
  let step = 6;
  while (step > 0.05) {
    let improved = false;
    for (const dv of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as V3[]) {
      const cand: V3 = [bestS[0] + dv[0] * step, bestS[1] + dv[1] * step, bestS[2] + dv[2] * step];
      if (dist(cand, cen) > 700) continue;
      const { c } = cost(cand);
      if (c < bestC) { bestC = c; bestS = cand; improved = true; }
    }
    if (!improved) step /= 2;
  }
  const { Tm } = cost(bestS);
  const u = (() => { const d = sub(bestS, cen); const l = len(d) || 1; return [d[0] / l, d[1] / l, d[2] / l] as V3; })();
  const dBest = dist(bestS, cen);
  // Profile likelihood along the ray (distance range) and across it (angular error).
  let dMin = dBest, dMax = dBest;
  while (dMin > 2 && cost(at(u, dMin * 0.97)).c - bestC < 4) dMin *= 0.97;
  while (dMax < 700 && cost(at(u, dMax * 1.03)).c - bestC < 4) dMax *= 1.03;
  let ang = 0.002;
  const perp = (() => { const ref: V3 = Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]; const c = [u[1] * ref[2] - u[2] * ref[1], u[2] * ref[0] - u[0] * ref[2], u[0] * ref[1] - u[1] * ref[0]]; const l = Math.hypot(...c); return c.map((x) => x / l) as V3; })();
  while (ang < 0.6) {
    const v = [u[0] + perp[0] * ang, u[1] + perp[1] * ang, u[2] + perp[2] * ang] as V3;
    const l = Math.hypot(...v);
    if (cost(at([v[0] / l, v[1] / l, v[2] / l], dBest)).c - bestC > 4) break;
    ang *= 1.25;
  }
  const r = Math.max(dBest * Math.sin(ang), (dMax - dMin) / 2);
  const features = [...NEBULAE.map((n) => ({ name: n.name, pos: n.pos, r: n.radius })), ...ANCHORS.filter((a) => a.special === 'xrb' || a.special === 'magnetar').map((a) => ({ name: a.name, pos: a.pos, r: 2 }))];
  // Hypothesis test for each catalogued candidate: Δχ² of placing the source anywhere inside it.
  const scored = features.map((f) => {
    let c = cost(f.pos).c;
    for (const dv of dirs.filter((_, i) => i % 50 === 0)) {
      for (const fr of [0.5, 1]) c = Math.min(c, cost([f.pos[0] + dv[0] * f.r * fr, f.pos[1] + dv[1] * f.r * fr, f.pos[2] + dv[2] * f.r * fr]).c);
    }
    return { ...f, d: dist(f.pos, bestS), dchi2: c - bestC };
  }).sort((a, b) => a.dchi2 - b.dchi2);
  const consistent = scored.filter((f) => f.dchi2 < 11.3);
  const near = consistent[0] ?? scored[0];
  const inside = consistent.length > 0;
  const lDeg = (Math.atan2(u[0], -u[2]) * 180) / Math.PI;
  const bDeg = (Math.asin(u[1]) * 180) / Math.PI;
  return derived(ctx, 'localize', 'Gravitational-wave source localisation', uniq.map((d) => d.id), {
    x: { value: bestS[0], sigma: r, unit: 'ly' },
    y: { value: bestS[1], sigma: r, unit: 'ly' },
    z: { value: bestS[2], sigma: r, unit: 'ly' },
    distanceMin: { value: dMin, sigma: 0, unit: 'ly' },
    distanceMax: { value: dMax, sigma: 0, unit: 'ly' },
    angularError: { value: (ang * 180) / Math.PI, sigma: 0, unit: '°' },
    mergerYear: { value: 2479 + Tm, sigma: (dMax - dMin) / 2, unit: 'yr (source frame)' },
    chi2: { value: bestC, sigma: 0, unit: '' },
  }, `Direction from the observers' centroid: bearing ${lDeg.toFixed(1)}°, elevation ${bDeg.toFixed(1)}° (±${((ang * 180) / Math.PI).toFixed(1)}°); distance ${dMin.toFixed(0)}–${dMax.toFixed(0)} ly (best ${dBest.toFixed(0)}). Best-fit point (${bestS.map((v) => v.toFixed(0)).join(', ')}). ${inside ? `Consistent with: ${consistent.map((c) => `${c.name} (Δχ² = ${c.dchi2.toFixed(1)})`).join(', ')}.` : `No catalogued object is consistent; least excluded is ${near?.name} (Δχ² = ${near?.dchi2.toFixed(1)}).`} Excluded: ${scored.filter((f) => f.dchi2 >= 11.3).slice(0, 4).map((f) => `${f.name} (Δχ² = ${f.dchi2.toFixed(0)})`).join(', ')}. ${dMax - dMin > 80 ? 'The distance is poorly constrained: observations from locations at very different distances along this direction would pin it down.' : ''} χ² = ${bestC.toFixed(1)} for ${uniq.length - 4} degrees of freedom.`, {
    flags: ['localized', ...(consistent[0]?.name === 'The Veil' ? ['veil'] : []), ...(consistent.some((c) => c.name === 'Corwin X-1') ? ['corwin'] : [])],
    data: { pos: consistent[0]?.name === 'The Veil' ? consistent[0].pos : bestS, bestFit: bestS, radius: r, Tm, nearest: near?.name, consistent: consistent.map((c) => c.name), scores: scored.map((f) => ({ name: f.name, dchi2: f.dchi2 })), dir: u, dMin, dMax, center: cen },
  });
}

function kinematic(ctx: AnalysisContext, input: AnalysisInput): Derived | { error: string } {
  const loc = [...ctx.db.derived].reverse().find((d) => d.analysis === 'localize');
  const center: V3 = input.center ?? loc?.data.pos ?? [0, 2, -280];
  const rvs = ctx.db.measurements.filter((m) => m.quantity === 'radial velocity' && m.targetId.length > 0 && m.targetId !== 'anchor:kestrel');
  const byStar = new Map<string, Measurement>();
  for (const m of rvs) if (!byStar.has(m.targetId)) byStar.set(m.targetId, m);
  const inner: { r: number; v2: number; id: string }[] = [];
  const field: number[] = [];
  for (const m of byStar.values()) {
    const s = ctx.galaxy.summaryById(m.targetId);
    if (!s) continue;
    const r = dist(s.pos, center);
    // correct for the observer's own line of sight: we use the measured LOS velocity directly
    if (r < 40) inner.push({ r, v2: m.value * m.value, id: m.id });
    else if (r > 70) field.push(m.value * m.value);
  }
  if (inner.length < 6) return { error: `Need radial velocities of at least 6 stars within 40 ly of the centre (have ${inner.length}). Control stars beyond 70 ly improve the field-dispersion correction.` };
  const sig2 = field.length >= 3 ? field.reduce((a, b) => a + b, 0) / field.length : 18 * 18;
  const est = inner.map((p) => Math.max(0, p.v2 - sig2) * 1e6 * p.r * LY);
  const M = (3 * est.reduce((a, b) => a + b, 0)) / est.length / G / M_SUN;
  const rel = 1 / Math.sqrt(inner.length) + (field.length >= 3 ? 0.1 : 0.35);
  return derived(ctx, 'kinematic', 'Kinematic mass of the central object', inner.map((p) => p.id), {
    mass: { value: M, sigma: M * rel, unit: 'M☉' },
    stars: { value: inner.length, sigma: 0, unit: '' },
    fieldDispersion: { value: Math.sqrt(sig2), sigma: 0, unit: 'km/s' },
  }, `${inner.length} stars within 40 ly of (${center.map((v) => v.toFixed(0)).join(', ')}): enclosed mass ≈ ${fmtSci(M, 2)} M☉ (±${Math.round(rel * 100)}%). ${M > 1e5 ? 'Far more mass than anything visible: a supermassive dark object.' : 'No significant central mass.'}`, { flags: M > 1e5 ? ['smbh'] : [], data: { center } });
}

function periodogram(ctx: AnalysisContext, input: AnalysisInput): Derived | { error: string } {
  const m = ctx.db.measurements.find((x) => x.id === input.targetId);
  const d = ctx.db.derived.find((x) => x.id === input.targetId);
  let times: number[] = m?.series?.t ?? d?.data?.epochs ?? (d?.data?.events as TimingEvent[] | undefined)?.map((e) => e.t) ?? [];
  const label = m?.series?.label ?? d?.title ?? 'events';
  times = [...times].sort((a, b) => a - b);
  if (times.length < 4) return { error: 'Need at least 4 events.' };
  // Phase-coherence scan over trial periods (Rayleigh statistic)
  const span = times[times.length - 1] - times[0];
  let bestP = 0, bestZ = 0;
  for (let P = 1 * DAY; P < Math.min(120 * DAY, span / 2); P *= 1.002) {
    let c = 0, s = 0;
    for (const t of times) { c += Math.cos((2 * Math.PI * t) / P); s += Math.sin((2 * Math.PI * t) / P); }
    const Z = (c * c + s * s) / times.length;
    if (Z > bestZ) { bestZ = Z; bestP = P; }
  }
  const sig = bestZ > 0.6 * times.length * 0.5;
  return derived(ctx, 'periodogram', `Periodogram: ${label}`, [input.targetId!], {
    period: { value: bestP / DAY, sigma: (bestP / DAY) * 0.01, unit: 'd' },
    power: { value: bestZ, sigma: 0, unit: '' },
  }, `${times.length} events. Strongest recurrence ${(bestP / DAY).toFixed(2)} days (Rayleigh Z = ${bestZ.toFixed(1)}${sig ? ', highly significant' : ''}).`, { flags: sig ? ['periodic'] : [], data: { epochs: times, period: bestP / DAY, observer: m?.observerPos, observerName: label, source: m?.tags?.[0] } });
}

function traceback(ctx: AnalysisContext, input: AnalysisInput): Derived | { error: string } {
  const id = input.targetId!;
  const rv = ctx.db.measurements.find((m) => m.targetId === id && m.quantity === 'radial velocity');
  const sys = ctx.galaxy.getSystem(id);
  if (!rv) return { error: 'Measure the star’s radial velocity first (spectrometer).' };
  // Proper motion is known from the astrometric catalogue; RV completes the 3D velocity.
  const vel = stellarVelocity(ctx.galaxy.seed, sys.id, sys.pos, sys.velocity);
  const loc = [...ctx.db.derived].reverse().find((d) => d.analysis === 'localize');
  const target: V3 = loc?.data.pos ?? [0, 2, -280];
  const tb = tracebackYears(sys.pos, vel, target);
  const speed = len(vel);
  const ok = tb.missLy < 4 && tb.years > 0;
  return derived(ctx, 'traceback', `Kinematic traceback of ${sys.name}`, [rv.id], {
    speed: { value: speed, sigma: 5, unit: 'km/s' },
    years: { value: tb.years, sigma: tb.years * 0.03, unit: 'yr' },
    miss: { value: tb.missLy, sigma: 0.5, unit: 'ly' },
  }, ok
    ? `${sys.name} is moving at ${speed.toFixed(0)} km/s (${(speed / 2998).toFixed(2)}% of c). Traced back, it passed within ${tb.missLy.toFixed(1)} ly of the localised source ${tb.years.toFixed(0)} years ago. Only a gravitational slingshot by a massive binary can eject a star this fast.`
    : `${sys.name} moves at ${speed.toFixed(0)} km/s; its path does not pass near the localised source (closest approach ${tb.missLy.toFixed(0)} ly).`, { flags: ok ? ['ejected'] : [], targetId: id, data: tb });
}

function ringdown(ctx: AnalysisContext, input: AnalysisInput): Derived | { error: string } {
  const rec = ctx.db.measurements.find((m) => m.tags?.includes('merger-strain'));
  if (!rec?.extra) return { error: 'No merger strain record available.' };
  const f = rec.extra.fRing; // Hz
  const Q = rec.extra.Q;
  // Berti et al. fits for the fundamental l=m=2 mode
  // Q = 0.7 + 1.4187 (1-a)^-0.4990  ->  a
  const a = 1 - Math.pow((Q - 0.7) / 1.4187, -1 / 0.499);
  const F = 1.5251 - 1.1568 * Math.pow(1 - a, 0.1292);
  const M = (F * C ** 3) / (2 * Math.PI * G * f) / M_SUN;
  return derived(ctx, 'ringdown', 'Ringdown of the Choir remnant', [rec.id], {
    remnantMass: { value: M, sigma: M * 0.02, unit: 'M☉' },
    spin: { value: a, sigma: 0.02, unit: '' },
    radiated: { value: (1.8e6 - M) , sigma: M * 0.03, unit: 'M☉ c²' },
  }, `Quasi-normal ringing at ${(f * 1000).toPrecision(3)} mHz with quality factor ${Q.toFixed(2)}: a Kerr black hole of ${fmtSci(M, 3)} M☉ spinning at a = ${a.toFixed(2)}. About ${fmtSci(1.8e6 - M, 2)} solar masses were converted to gravitational waves.`, { flags: ['ringdown'] });
}

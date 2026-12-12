/**
 * Pulsar timing simulation. Produces time-of-arrival residuals (ns) for a
 * pulsar watched from a given position, containing:
 *  - gravitational-wave burst-with-memory events (Earth term, common to every
 *    pulsar seen by the same observer, sign set by the antenna pattern);
 *  - the pulsar term (the same bursts passing the pulsar itself);
 *  - intrinsic glitches (young pulsars, magnetars);
 *  - chromatic dispersion-measure wander (∝ ν⁻²);
 *  - observatory clock faults (achromatic, same sign for every pulsar);
 *  - white measurement noise.
 * After generation a quadratic spin-down model is fitted and removed, exactly
 * as a real timing pipeline would, leaving the broken-line structure that
 * observatories have been reporting as "changes in rotational behaviour".
 */
import { RNG, hash } from '../core/rng';
import { DAY, YEAR } from '../core/units';
import { V3, dist, norm, sub } from '../core/vec';
import { AnomalyClock, antennaPattern, burstStrain, burstsBetween, sourceDistanceLy, tauObs } from '../astro/anomaly';
import { CHOIR } from '../astro/anchors';

export interface TimingTarget {
  id: string;
  pos: V3;
  period: number;
  glitchy: boolean;
  magnetar: boolean;
  dm: number;
}

/** Clock faults recorded in observatory archives (system id -> list of {t, offset ns}). */
export const CLOCK_FAULTS: Record<string, { t: number; offsetNs: number }[]> = {
  // Meridian's hydrogen maser had a cavity fault in mid-2477; it is in the archive.
  'anchor:ostrava': [{ t: -1.55 * YEAR, offsetNs: 340 }],
  'anchor:pells-rest': [{ t: -6.2 * YEAR, offsetNs: -120 }],
};

const MEMORY_FRACTION = 0.6;

/** Burst-with-memory events seen at the observer (Earth term) with fractional frequency steps. */
export function earthTermEvents(clock: AnomalyClock, obs: V3, psr: V3, t0: number, t1: number): { t: number; dnu: number }[] {
  const prop = norm(sub(obs, CHOIR.pos));
  const F = antennaPattern(sub(psr, obs), prop);
  const d = sourceDistanceLy(obs);
  return burstsBetween(clock, obs, t0, t1).map((t) => ({ t, dnu: F * MEMORY_FRACTION * burstStrain(d, tauObs(clock, obs, t)) }));
}

/** Pulsar-term events: the wave passing the pulsar, delayed by pulsar→observer light time. */
export function pulsarTermEvents(clock: AnomalyClock, obs: V3, psr: V3, t0: number, t1: number): { t: number; dnu: number }[] {
  const L = dist(obs, psr) * YEAR; // seconds of light travel
  const prop = norm(sub(psr, CHOIR.pos));
  const F = antennaPattern(sub(psr, obs), prop);
  const d = sourceDistanceLy(psr);
  return burstsBetween(clock, psr, t0 - L, t1 - L).map((te) => ({ t: te + L, dnu: -F * MEMORY_FRACTION * burstStrain(d, tauObs(clock, psr, te)) }));
}

export function intrinsicGlitches(psr: TimingTarget, t0: number, t1: number): { t: number; dnu: number }[] {
  if (!psr.glitchy && !psr.magnetar) return [];
  const rng = new RNG(hash('glitch', psr.id));
  const out: { t: number; dnu: number }[] = [];
  const rate = psr.magnetar ? 1.5 / YEAR : 0.3 / YEAR;
  // Fixed realisation over a long span so archives and live data agree.
  let t = -100 * YEAR;
  while (t < 20 * YEAR) {
    t += -Math.log(1 - rng.next()) / rate;
    const dnu = (psr.magnetar ? rng.logUniform(1e-7, 5e-6) : rng.logUniform(1e-10, 3e-9)) * (psr.magnetar && rng.chance(0.3) ? -1 : 1);
    if (t >= t0 && t <= t1) out.push({ t, dnu });
  }
  return out;
}

/** Dispersion-measure wander: deterministic smooth random walk (pc cm^-3). */
export function dmOffset(psrId: string, t: number): number {
  let v = 0;
  for (let k = 1; k <= 6; k++) {
    const r = new RNG(hash('dm', psrId, k));
    const period = r.float(0.5, 8) * YEAR;
    v += r.gauss(0, 1.5e-4) * Math.sin((2 * Math.PI * t) / period + r.float(0, 6.28));
  }
  return v;
}

export interface TimingOptions {
  freqMHz: number;
  precisionNs: number;
  observerSystemId: string;
  /** Fit window used for spin-down model removal (defaults to the series span). */
  fitWindow?: [number, number];
}

/**
 * Generate residuals (ns) at the given times. Deterministic for identical
 * inputs so the database stays consistent if the same epoch is re-observed.
 */
export function timingResiduals(clock: AnomalyClock, psr: TimingTarget, obs: V3, times: number[], opt: TimingOptions): number[] {
  if (!times.length) return [];
  const t0 = Math.min(...times) - DAY;
  const t1 = Math.max(...times) + DAY;
  const events = [
    ...earthTermEvents(clock, obs, psr.pos, t0, t1),
    ...pulsarTermEvents(clock, obs, psr.pos, t0, t1),
    ...intrinsicGlitches(psr, t0, t1),
  ];
  const faults = CLOCK_FAULTS[opt.observerSystemId] ?? [];
  const raw = times.map((t) => {
    let r = 0;
    for (const e of events) if (t > e.t) r -= e.dnu * (t - e.t); // frequency up -> pulses early
    for (const f of faults) if (t > f.t) r += f.offsetNs * 1e-9;
    r += (4.149e3 * dmOffset(psr.id, t)) / (opt.freqMHz * opt.freqMHz);
    return r * 1e9;
  });
  // Remove quadratic spin-down model (least squares over the fit window).
  const w = opt.fitWindow ?? [t0, t1];
  const idx = times.map((t, i) => [t, i] as const).filter(([t]) => t >= w[0] && t <= w[1]);
  const fit = polyfit(idx.map(([t]) => (t - w[0]) / YEAR), idx.map(([, i]) => raw[i]), 2);
  return times.map((t, i) => {
    const x = (t - w[0]) / YEAR;
    const model = fit[0] + fit[1] * x + fit[2] * x * x;
    const n = new RNG(hash('toa', psr.id, opt.observerSystemId, Math.round(t / 60), opt.freqMHz)).gauss(0, opt.precisionNs);
    return raw[i] - model + n;
  });
}

/** Least-squares polynomial fit (normal equations; fine for degree ≤ 3). */
export function polyfit(x: number[], y: number[], deg: number): number[] {
  const n = deg + 1;
  if (x.length < n) return new Array(n).fill(0);
  const A: number[][] = Array.from({ length: n }, () => new Array(n + 1).fill(0));
  for (let k = 0; k < x.length; k++) {
    const pw: number[] = [1];
    for (let j = 1; j < 2 * n; j++) pw.push(pw[j - 1] * x[k]);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) A[i][j] += pw[i + j];
      A[i][n] += pw[i] * y[k];
    }
  }
  // Gaussian elimination with partial pivoting
  for (let i = 0; i < n; i++) {
    let max = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[max][i])) max = r;
    [A[i], A[max]] = [A[max], A[i]];
    if (Math.abs(A[i][i]) < 1e-30) continue;
    for (let r = i + 1; r < n; r++) {
      const f = A[r][i] / A[i][i];
      for (let c = i; c <= n; c++) A[r][c] -= f * A[i][c];
    }
  }
  const sol = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = A[i][n];
    for (let j = i + 1; j < n; j++) s -= A[i][j] * sol[j];
    sol[i] = Math.abs(A[i][i]) < 1e-30 ? 0 : s / A[i][i];
  }
  return sol;
}

/** Typical single-TOA precision (ns) for a pulsar observed with a dish of given diameter. */
export function toaPrecision(period: number, apertureM: number, integrationS: number, quality: number): number {
  const base = period < 0.03 ? 8 : 150 * Math.sqrt(period / 0.5);
  return (base * (30 / Math.max(apertureM, 1)) * Math.sqrt(3600 / Math.max(integrationS, 60))) / (0.4 + quality);
}

/**
 * The central mystery, modelled physically.
 *
 * A highly eccentric binary of supermassive black holes (the "Choir") sits
 * inside the Veil molecular cloud. Each periapsis passage emits a short
 * gravitational-wave burst with memory. When a burst wavefront passes an
 * observer it shifts the apparent arrival times of every pulsar they watch
 * simultaneously (the "Earth term"), with a sign and size set by the
 * quadrupolar antenna pattern. When it passes a pulsar, that pulsar's own
 * signal is shifted for every observer (the "pulsar term").
 *
 * The orbital period shrinks as the binary radiates, following
 * P(τ) = P0 (τ/τ0)^(3/8) where τ is the source-frame time to merger. An
 * observer at distance d (ly) at game time t (yr) sees the source as it was
 * d years earlier, so their local τ_obs = T_m − t + d. Observers closer to the
 * source see shorter burst intervals. Because P ∝ τ^(3/8), measuring P and
 * dP/dt anywhere yields the local time-to-merger τ_obs = (3/8)·P/|dP/dt|, and the
 * differences between τ_obs at several observatories are distance
 * differences to the source, which localises it.
 */
import { C, DAY, G, LY, M_SUN, YEAR, clamp } from '../core/units';
import { V3, dist, dot, cross, norm, sub, len } from '../core/vec';
import { CHOIR } from './anchors';

const P0_YR = CHOIR.burstPeriodAtTau0 / 365.25;
const K = ((8 / 5) * Math.pow(CHOIR.tau0, 3 / 8)) / P0_YR; // bursts per (yr^{5/8})

export interface AnomalyClock {
  /** Source-frame merger time expressed in game years since epoch. */
  mergerYear: number;
}

/**
 * Nominal source-frame merger time: three game years after the campaign starts.
 * When the player first reaches the Choir the campaign pulls it to 30–120 days
 * ahead (see story/campaign.ts mergerPacing); time-to-merger *differences*
 * between observatories, which localise the source, are unaffected by the shift.
 */
export function defaultAnomalyClock(): AnomalyClock {
  return { mergerYear: 3.0 };
}

export function sourceDistanceLy(posLy: V3): number {
  return dist(posLy, CHOIR.pos);
}

/** Time to merger (yr) as seen by an observer at posLy at game time tSec. Negative after the merger has been seen. */
export function tauObs(clock: AnomalyClock, posLy: V3, tSec: number): number {
  return clock.mergerYear - tSec / YEAR + sourceDistanceLy(posLy);
}

export function burstPeriodDays(tau: number): number {
  if (tau <= 0) return 0;
  return CHOIR.burstPeriodAtTau0 * Math.pow(tau / CHOIR.tau0, 3 / 8);
}

/** Cumulative burst count since the eccentric phase began. */
export function burstIndex(tau: number): number {
  const t = clamp(tau, 0, CHOIR.tauMax);
  return K * (Math.pow(CHOIR.tauMax, 5 / 8) - Math.pow(t, 5 / 8));
}

/** τ at which burst number n occurs. */
export function tauOfBurst(n: number): number {
  const x = Math.pow(CHOIR.tauMax, 5 / 8) - n / K;
  return x <= 0 ? 0 : Math.pow(x, 8 / 5);
}

/** Game times (s) of bursts seen at a fixed position between t0 and t1 (s). */
export function burstsBetween(clock: AnomalyClock, posLy: V3, t0: number, t1: number, max = 2000): number[] {
  const tauA = tauObs(clock, posLy, t0); // larger
  const tauB = tauObs(clock, posLy, t1); // smaller
  if (tauA <= 0) return [];
  const n0 = Math.ceil(burstIndex(tauA));
  const n1 = Math.floor(burstIndex(Math.max(tauB, 0)));
  const out: number[] = [];
  for (let n = n0; n <= n1 && out.length < max; n++) {
    const tau = tauOfBurst(n);
    const tYr = clock.mergerYear + sourceDistanceLy(posLy) - tau;
    out.push(tYr * YEAR);
  }
  return out;
}

/** Reduced and total mass in kg. */
const M1 = CHOIR.m1 * M_SUN;
const M2 = CHOIR.m2 * M_SUN;
const MTOT = M1 + M2;
const MU = (M1 * M2) / MTOT;
export const CHIRP_MASS_SUN = Math.pow(CHOIR.m1 * CHOIR.m2, 3 / 5) / Math.pow(CHOIR.m1 + CHOIR.m2, 1 / 5);

/** Semi-major axis (m) for a given burst period (days). */
export function semiMajorAxis(periodDays: number): number {
  const P = periodDays * DAY;
  return Math.cbrt((G * MTOT * P * P) / (4 * Math.PI * Math.PI));
}

/**
 * Peak strain of a periapsis burst at distance dLy (order-of-magnitude
 * quadrupole estimate h ≈ 4Gμ v_p² / (c⁴ D)).
 */
export function burstStrain(dLy: number, tau: number): number {
  const P = burstPeriodDays(Math.max(tau, 1e-4));
  const a = semiMajorAxis(P);
  const rp = a * (1 - CHOIR.eccentricity);
  const vp2 = (G * MTOT * (1 + CHOIR.eccentricity)) / rp;
  const D = Math.max(dLy * LY, 1e12);
  return (4 * G * MU * vp2) / (C ** 4 * D);
}

/** Burst duration (s): periapsis passage timescale r_p / v_p. */
export function burstDuration(tau: number): number {
  const P = burstPeriodDays(Math.max(tau, 1e-4));
  const a = semiMajorAxis(P);
  const rp = a * (1 - CHOIR.eccentricity);
  const vp = Math.sqrt((G * MTOT * (1 + CHOIR.eccentricity)) / rp);
  return rp / vp;
}

/** Peak strain of the final merger at distance dLy (h ≈ 0.1·GM/(c²D) near the peak). */
export function mergerStrain(dLy: number): number {
  return (0.1 * G * MTOT) / (C * C * Math.max(dLy * LY, 1e9));
}

/**
 * Quadrupolar antenna pattern for a pulsar in direction p̂ seen by an observer,
 * for a wave propagating along Ω̂ with polarisation angle ψ.
 * F = ½ · [(m·p)² − (n·p)²] / (1 + Ω·p) for the + polarisation (rotated by ψ).
 */
export function antennaPattern(pulsarDir: V3, propDir: V3, psi = 0.4): number {
  const W = norm(propDir);
  const p = norm(pulsarDir);
  // Build transverse basis (m, n) perpendicular to W.
  const ref: V3 = Math.abs(W[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let m = norm(cross(ref, W));
  let n = norm(cross(W, m));
  const c = Math.cos(psi), s = Math.sin(psi);
  const m2: V3 = [m[0] * c + n[0] * s, m[1] * c + n[1] * s, m[2] * c + n[2] * s];
  const n2: V3 = [n[0] * c - m[0] * s, n[1] * c - m[1] * s, n[2] * c - m[2] * s];
  m = m2;
  n = n2;
  const denom = 1 + dot(W, p);
  if (denom < 1e-3) return 0; // pulsar exactly behind the source direction: no response
  return (0.5 * (dot(m, p) ** 2 - dot(n, p) ** 2)) / denom;
}

/**
 * Timing step (s) produced in pulsar psrPos by a burst at the observer obsPos.
 * The memory step in redshift integrates into a residual ramp; we report the
 * size of the apparent step in arrival time accumulated over one burst
 * duration, which is what an observatory flags as an apparent "glitch".
 */
export function earthTermStep(obsLy: V3, psrLy: V3, tau: number): number {
  const d = sourceDistanceLy(obsLy);
  const h = burstStrain(d, tau);
  const prop = norm(sub(obsLy, CHOIR.pos)); // direction the wave travels at the observer
  const F = antennaPattern(sub(psrLy, obsLy), prop);
  return F * h * burstDuration(tau);
}

/** Frequency dependence of a delay: GW effects are achromatic, plasma effects scale as ν^-2. */
export function plasmaDelay(dm: number, freqMHz: number): number {
  return 4.149e3 * dm / (freqMHz * freqMHz); // seconds (dispersion constant 4.149 ms GHz^2 / (pc cm^-3))
}

/** Strain experienced by the ship at its current position (for ELIAS' lattice and the drive). */
export function localStrain(clock: AnomalyClock, posLy: V3, tSec: number): { tau: number; burst: number; merger: number } {
  const tau = tauObs(clock, posLy, tSec);
  const d = sourceDistanceLy(posLy);
  return { tau, burst: burstStrain(d, tau), merger: mergerStrain(d) };
}

/** Light-travel time (yr) between two positions (ly). */
export function lightYears(a: V3, b: V3): number {
  return len(sub(a, b));
}

/** Expected time-to-merger estimate from a measured period and its derivative (both in days, days/day). */
export function tauFromChirp(periodDays: number, pdot: number): number {
  return ((3 / 8) * periodDays) / Math.abs(pdot) / 365.25;
}

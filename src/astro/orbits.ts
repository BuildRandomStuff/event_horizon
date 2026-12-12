/** Keplerian orbital mechanics: elements, Kepler's equation, transfers. */
import type { V3 } from '../core/vec';

export interface Orbit {
  a: number; // semi-major axis, m
  e: number; // eccentricity
  i: number; // inclination, rad
  lan: number; // longitude of ascending node, rad
  argp: number; // argument of periapsis, rad
  m0: number; // mean anomaly at t = 0, rad
  mu: number; // gravitational parameter of the parent, m^3/s^2
}

export function orbitalPeriod(o: Pick<Orbit, 'a' | 'mu'>): number {
  return 2 * Math.PI * Math.sqrt((o.a * o.a * o.a) / o.mu);
}

/** Solve M = E - e sin E for E with Newton–Raphson (robust for e < 1). */
export function solveKepler(M: number, e: number): number {
  M = ((M % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  let E = e < 0.8 ? M : Math.PI;
  for (let k = 0; k < 30; k++) {
    const f = E - e * Math.sin(E) - M;
    const d = 1 - e * Math.cos(E);
    const dE = f / d;
    E -= dE;
    if (Math.abs(dE) < 1e-12) break;
  }
  return E;
}

export function trueAnomaly(E: number, e: number): number {
  return 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
}

/**
 * Position (m) relative to the parent at time t (s).
 * Uses a y-up frame: the reference plane is x–z (matching the renderer).
 */
export function orbitPosition(o: Orbit, t: number): V3 {
  const n = (2 * Math.PI) / orbitalPeriod(o);
  const E = solveKepler(o.m0 + n * t, o.e);
  const nu = trueAnomaly(E, o.e);
  const r = o.a * (1 - o.e * Math.cos(E));
  // Perifocal coordinates
  const xp = r * Math.cos(nu);
  const yp = r * Math.sin(nu);
  const cO = Math.cos(o.lan), sO = Math.sin(o.lan);
  const cw = Math.cos(o.argp), sw = Math.sin(o.argp);
  const ci = Math.cos(o.i), si = Math.sin(o.i);
  // Standard rotation (z-up), then swap to y-up.
  const x = (cO * cw - sO * sw * ci) * xp + (-cO * sw - sO * cw * ci) * yp;
  const y = (sO * cw + cO * sw * ci) * xp + (-sO * sw + cO * cw * ci) * yp;
  const z = sw * si * xp + cw * si * yp;
  return [x, z, -y];
}

/** Sample the orbit path (for drawing). */
export function orbitPath(o: Orbit, samples = 128): V3[] {
  const out: V3[] = [];
  const T = orbitalPeriod(o);
  // Sample uniformly in eccentric anomaly for even spacing.
  for (let k = 0; k <= samples; k++) {
    const E = (k / samples) * 2 * Math.PI;
    const M = E - o.e * Math.sin(E);
    const t = ((M - o.m0) / (2 * Math.PI)) * T;
    out.push(orbitPosition(o, t));
  }
  return out;
}

export function circularVelocity(mu: number, r: number): number {
  return Math.sqrt(mu / r);
}

export function escapeVelocity(mu: number, r: number): number {
  return Math.sqrt((2 * mu) / r);
}

/** Vis-viva speed at radius r on an orbit with semi-major axis a. */
export function visViva(mu: number, r: number, a: number): number {
  return Math.sqrt(mu * (2 / r - 1 / a));
}

/** Hohmann transfer between circular orbits r1 -> r2 around mu. */
export function hohmann(mu: number, r1: number, r2: number): { dv1: number; dv2: number; dv: number; time: number } {
  const at = (r1 + r2) / 2;
  const dv1 = Math.abs(visViva(mu, r1, at) - circularVelocity(mu, r1));
  const dv2 = Math.abs(circularVelocity(mu, r2) - visViva(mu, r2, at));
  const time = Math.PI * Math.sqrt((at * at * at) / mu);
  return { dv1, dv2, dv: dv1 + dv2, time };
}

/**
 * Constant-acceleration "brachistochrone" transfer (accelerate to midpoint, flip, decelerate).
 * Returns time and delta-v for a straight-line distance d at acceleration acc.
 */
export function brachistochrone(d: number, acc: number): { time: number; dv: number } {
  const time = 2 * Math.sqrt(d / acc);
  return { time, dv: acc * time };
}

/** Laplace sphere of influence. */
export function soiRadius(a: number, m: number, M: number): number {
  return a * Math.pow(m / M, 0.4);
}

export function hillRadius(a: number, e: number, m: number, M: number): number {
  return a * (1 - e) * Math.cbrt(m / (3 * M));
}

/** Fluid Roche limit for a satellite of density rhoS around a primary of radius R, density rhoP. */
export function rocheLimit(R: number, rhoP: number, rhoS: number): number {
  return 2.44 * R * Math.cbrt(rhoP / rhoS);
}

/** Kepler's third law inverted: central mass (kg) from period (s) and semi-major axis (m). */
export function keplerMass(period: number, a: number): number {
  const G = 6.674e-11;
  return (4 * Math.PI * Math.PI * a * a * a) / (G * period * period);
}

/** Time for tidal locking (s), Gladman et al. 1996 order-of-magnitude form. */
export function tidalLockTime(a: number, mSat: number, rSat: number, mPrim: number, w0 = 2 * Math.PI / (12 * 3600)): number {
  const G = 6.674e-11;
  const I = 0.4 * mSat * rSat * rSat;
  const Q = 100;
  const k2 = 0.3;
  return (w0 * Math.pow(a, 6) * I * Q) / (3 * G * mPrim * mPrim * k2 * Math.pow(rSat, 5));
}

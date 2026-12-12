/**
 * Stellar kinematics. Every star has a peculiar velocity drawn from the local
 * disk velocity dispersion; stars within the Choir's sphere of influence also
 * orbit the hidden binary, which is how its mass can be weighed — the same
 * technique that revealed the black hole at the centre of the Milky Way.
 */
import { RNG, hash } from '../core/rng';
import { G, LY, M_SUN } from '../core/units';
import { V3, cross, dist, norm, sub, len, dot } from '../core/vec';
import { CHOIR } from './anchors';

export const DISPERSION_KMS = 18;
export const CHOIR_INFLUENCE_LY = 60;

/** Velocity (km/s) of a star at pos (ly) relative to the local standard of rest. */
export function stellarVelocity(seed: number, id: string, pos: V3, fixed?: V3): V3 {
  if (fixed) return fixed;
  const rng = new RNG(hash(seed, 'vel', id));
  const v: V3 = [rng.gauss(0, DISPERSION_KMS), rng.gauss(0, DISPERSION_KMS * 0.6), rng.gauss(0, DISPERSION_KMS)];
  const r = dist(pos, CHOIR.pos);
  if (r < CHOIR_INFLUENCE_LY && r > 0.01) {
    const vc = Math.sqrt((G * (CHOIR.m1 + CHOIR.m2) * M_SUN) / (r * LY)) / 1000; // km/s circular
    const radial = norm(sub(pos, CHOIR.pos));
    // random orbital plane through the radial vector
    const rnd = norm([rng.gauss(), rng.gauss(), rng.gauss()]);
    const tangential = norm(cross(radial, rnd));
    const k = vc * Math.exp(-Math.pow(r / CHOIR_INFLUENCE_LY, 4));
    v[0] += tangential[0] * k;
    v[1] += tangential[1] * k;
    v[2] += tangential[2] * k;
  }
  return v;
}

/** Line-of-sight velocity (km/s, positive = receding) of a star seen from an observer. */
export function radialVelocity(starPos: V3, starVel: V3, observer: V3, observerVel: V3 = [0, 0, 0]): number {
  const los = norm(sub(starPos, observer));
  return dot(sub(starVel, observerVel), los);
}

/** Time (years) to trace a star back to a point, assuming straight-line motion. */
export function tracebackYears(pos: V3, vel: V3, target: V3): { years: number; missLy: number } {
  const v = vel.map((x) => (x * 1000 * 3.15576e7) / LY) as V3; // ly per year
  const speed = len(v);
  if (speed === 0) return { years: Infinity, missLy: Infinity };
  const d = sub(target, pos);
  // Closest approach at time τ (years, negative = in the past) along p(τ) = pos + v·τ
  const tau = dot(d, v) / (speed * speed);
  const closest: V3 = [pos[0] + v[0] * tau, pos[1] + v[1] * tau, pos[2] + v[2] * tau];
  return { years: -tau, missLy: dist(closest, target) };
}

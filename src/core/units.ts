/** Physical constants (SI) and formatting helpers. */

export const G = 6.674e-11; // m^3 kg^-1 s^-2
export const C = 2.99792458e8; // m/s
export const SIGMA_SB = 5.670374e-8; // W m^-2 K^-4
export const K_B = 1.380649e-23; // J/K
export const AMU = 1.66053907e-27; // kg
export const G0 = 9.80665; // m/s^2 standard gravity
export const H_PLANCK = 6.62607015e-34;
export const WIEN_B = 2.897771955e-3; // m K

export const AU = 1.495978707e11; // m
export const LY = 9.4607304725808e15; // m
export const PC = 3.0856775814913673e16; // m

export const M_SUN = 1.98847e30; // kg
export const R_SUN = 6.957e8; // m
export const L_SUN = 3.828e26; // W
export const T_SUN = 5772; // K
export const M_EARTH = 5.9722e24;
export const R_EARTH = 6.371e6;
export const M_JUP = 1.89813e27;
export const R_JUP = 6.9911e7;
export const B_EARTH_UT = 45; // typical surface field µT

export const SECOND = 1;
export const MINUTE = 60;
export const HOUR = 3600;
export const DAY = 86400;
export const YEAR = 365.25 * DAY;

/** Game calendar epoch: 2479-01-01 00:00 UTC. Game time is seconds since then. */
export const EPOCH_YEAR = 2479;

export function clamp(x: number, a: number, b: number): number {
  return x < a ? a : x > b ? b : x;
}
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
export function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

const SI_PREFIX: [number, string][] = [
  [1e24, 'Y'], [1e21, 'Z'], [1e18, 'E'], [1e15, 'P'], [1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k'],
  [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f'],
];

/** Format with SI prefix: fmtSI(1.5e6,'W') -> "1.50 MW". */
export function fmtSI(v: number, unit = '', digits = 3): string {
  if (!isFinite(v)) return `— ${unit}`;
  if (v === 0) return `0 ${unit}`;
  const a = Math.abs(v);
  for (const [scale, p] of SI_PREFIX) {
    if (a >= scale * 0.9995) return `${(v / scale).toPrecision(digits)} ${p}${unit}`;
  }
  return `${v.toExponential(digits - 1)} ${unit}`;
}

/** Scientific notation with a fixed number of significant digits. */
export function fmtSci(v: number, digits = 3): string {
  if (!isFinite(v)) return '—';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e-3 && a < 1e5) return Number(v.toPrecision(digits)).toString();
  const [m, e] = v.toExponential(digits - 1).split('e');
  return `${m}×10${superscript(e.replace('+', ''))}`;
}

const SUP: Record<string, string> = { '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
function superscript(s: string): string {
  return s.split('').map((c) => SUP[c] ?? c).join('');
}

export function fmtDistance(m: number): string {
  const a = Math.abs(m);
  if (a >= 0.05 * LY) return `${(m / LY).toPrecision(3)} ly`;
  if (a >= 0.01 * AU) return `${(m / AU).toPrecision(3)} AU`;
  if (a >= 1000) return `${fmtSci(m / 1000, 3)} km`;
  return `${m.toPrecision(3)} m`;
}

export function fmtMass(kg: number): string {
  if (kg >= 0.01 * M_SUN) return `${fmtSci(kg / M_SUN, 3)} M☉`;
  if (kg >= 0.05 * M_JUP) return `${(kg / M_JUP).toPrecision(3)} M♃`;
  if (kg >= 1e-4 * M_EARTH) return `${(kg / M_EARTH).toPrecision(3)} M⊕`;
  if (kg >= 1e6) return `${fmtSci(kg / 1000, 3)} t`;
  return `${kg.toPrecision(3)} kg`;
}

export function fmtDuration(s: number): string {
  const a = Math.abs(s);
  if (a < 1e-6) return `${(s * 1e9).toPrecision(3)} ns`;
  if (a < 1e-3) return `${(s * 1e6).toPrecision(3)} µs`;
  if (a < 1) return `${(s * 1e3).toPrecision(3)} ms`;
  if (a < 120) return `${s.toPrecision(3)} s`;
  if (a < 2 * HOUR) return `${(s / MINUTE).toFixed(1)} min`;
  if (a < 2 * DAY) return `${(s / HOUR).toFixed(1)} h`;
  if (a < 2 * YEAR) return `${(s / DAY).toFixed(1)} d`;
  if (a < 1e6 * YEAR) return `${fmtSci(s / YEAR, 3)} yr`;
  return `${fmtSci(s / YEAR / 1e9, 3)} Gyr`;
}

export function fmtTemp(k: number): string {
  return `${Math.round(k)} K`;
}

/** Game time (s since epoch) to calendar string "2479-03-14 06:22". */
export function fmtDate(t: number, withTime = true): string {
  const d = new Date(Date.UTC(EPOCH_YEAR - 2000 + 2000, 0, 1) + t * 1000);
  // JS Date handles year 2479 fine.
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  if (!withTime) return `${y}-${mo}-${da}`;
  const h = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return `${y}-${mo}-${da} ${h}:${mi}`;
}

/** Game time to fractional calendar year, e.g. 2479.53. */
export function gameYear(t: number): number {
  return EPOCH_YEAR + t / YEAR;
}

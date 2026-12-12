/**
 * Scientific instruments. `observe` turns a request (instrument, target,
 * integration time) into measurements with realistic uncertainties derived
 * from instrument quality, aperture, distance, signal-to-noise, integration
 * time and calibration state. Miscalibrated instruments introduce hidden
 * systematic bias, so conclusions drawn from them can be wrong until the
 * instrument is recalibrated and the target re-measured.
 */
import { RNG, hash, uid } from '../core/rng';
import { AU, DAY, G, LY, M_SUN, R_SUN, YEAR, clamp, fmtSI } from '../core/units';
import { V3, dist, len, sub } from '../core/vec';
import { AnomalyClock, burstsBetween, sourceDistanceLy, tauObs, burstStrain } from '../astro/anomaly';
import { CHOIR } from '../astro/anchors';
import { Galaxy, StarSystem } from '../astro/galaxy';
import { radialVelocity, stellarVelocity } from '../astro/kinematics';
import { Body, allBodies, describeBody } from '../astro/planets';
import { Star, apparentMagnitude, describeStar } from '../astro/stellar';
import type { InstrumentType } from '../ship/components';
import { Measurement, ScienceDB } from './types';
import { CLOCK_FAULTS, TimingTarget, timingResiduals, toaPrecision } from './timing';

export type TargetKind = 'star' | 'body' | 'remote' | 'nebula' | 'local' | 'elias';
export interface TargetRef {
  kind: TargetKind;
  id: string;
}

export interface InstrumentInfo {
  quality: number;
  aperture: number;
  partUid: string;
}

export interface ObsContext {
  t: number;
  galaxy: Galaxy;
  clock: AnomalyClock;
  system: StarSystem;
  shipLy: V3;
  shipPos: V3; // m relative to primary
  orbitingBodyId?: string;
  altitude?: number;
  landedBodyId?: string;
  bodyPos: (id: string) => V3;
  instruments: Map<InstrumentType, InstrumentInfo>;
  db: ScienceDB;
  eliasSync?: { t: number; mag: number }[];
  source?: Measurement['source'];
}

export interface ObserveRequest {
  instrument: InstrumentType;
  target: TargetRef;
  integration: number; // s
  freqMHz?: number;
  dual?: boolean;
}

export interface ObserveResult {
  ok: boolean;
  reason?: string;
  measurements: Measurement[];
  duration: number;
  summary: string;
}

export const INSTRUMENT_NAMES: Record<InstrumentType, string> = {
  spectrometer: 'Spectrometer',
  magnetometer: 'Magnetometer',
  radiation: 'Radiation detector',
  radio: 'Radio telescope',
  gravimeter: 'Gravimeter',
  atmosphere: 'Atmospheric analyzer',
  seismic: 'Seismic sensors',
  imaging: 'Imaging system',
  xray: 'X-ray telescope',
  photometer: 'Photometer',
};

export const DEFAULT_INTEGRATION: Record<InstrumentType, number> = {
  spectrometer: 600, magnetometer: 120, radiation: 120, radio: 3600, gravimeter: 6 * 3600, atmosphere: 900, seismic: 3 * DAY,
  imaging: 600, xray: 3000, photometer: 300,
};

/** Systematic bias fraction from calibration drift (about 0.4 % per month, fixed sign per instrument). */
export function calibrationBias(db: ScienceDB, instrument: string, t: number): number {
  const c = (db.calibration[instrument] ??= { drift: 0, lastCal: Math.min(t, 0) - 40 * DAY });
  const months = Math.max(0, t - c.lastCal) / (30 * DAY);
  const sign = hash('calsign', instrument) % 2 === 0 ? 1 : -1;
  return sign * Math.min(0.12, 0.004 * months + c.drift);
}

export function calibrate(db: ScienceDB, instrument: string, t: number): void {
  db.calibration[instrument] = { drift: 0, lastCal: t };
}

/** Resolve a target to a display name, kind and object. */
export function resolveTarget(ctx: ObsContext, ref: TargetRef):
  | { name: string; kind: string; star?: Star; body?: Body; system?: StarSystem; pos?: V3 }
  | undefined {
  if (ref.kind === 'star') {
    const s = ctx.system.stars.find((x) => x.id === ref.id);
    return s ? { name: s.name, kind: s.kind, star: s, system: ctx.system } : undefined;
  }
  if (ref.kind === 'body') {
    const b = allBodies(ctx.system.bodies).find((x) => x.id === ref.id);
    return b ? { name: b.name, kind: describeBody(b), body: b, system: ctx.system } : undefined;
  }
  if (ref.kind === 'remote') {
    const sys = ctx.galaxy.getSystem(ref.id);
    const s = sys.stars[0];
    return { name: sys.special === 'choir' ? 'Veil core (Choir)' : s?.name ?? sys.name, kind: s?.kind ?? 'unknown', star: s, system: sys, pos: sys.pos };
  }
  if (ref.kind === 'nebula') {
    const n = ctx.galaxy.nebulae.find((x) => x.id === ref.id);
    return n ? { name: n.name, kind: `${n.kind} nebula`, pos: n.pos } : undefined;
  }
  if (ref.kind === 'local') return { name: 'Local environment', kind: 'environment' };
  if (ref.kind === 'elias') return { name: 'ELIAS lattice diagnostics', kind: 'diagnostics' };
  return undefined;
}

export function observe(ctx: ObsContext, req: ObserveRequest): ObserveResult {
  const ins = ctx.instruments.get(req.instrument);
  const fail = (reason: string): ObserveResult => ({ ok: false, reason, measurements: [], duration: 0, summary: reason });
  if (!ins && req.target.kind !== 'elias') return fail(`No working ${INSTRUMENT_NAMES[req.instrument].toLowerCase()} aboard.`);
  const tgt = resolveTarget(ctx, req.target);
  if (!tgt) return fail('Unknown target.');
  const q = ins?.quality ?? 0.6;
  const T = Math.max(1, req.integration);
  const rng = new RNG(hash('obs', req.instrument, req.target.id, Math.floor(ctx.t / 7)));
  const bias = calibrationBias(ctx.db, req.instrument, ctx.t);
  const out: Measurement[] = [];
  const slew = req.instrument === 'radio' || req.instrument === 'spectrometer' || req.instrument === 'photometer' || req.instrument === 'xray' || req.instrument === 'imaging' ? 90 : 5;
  const m = (quantity: string, value: number, sigma: number, unit: string, extra?: Partial<Measurement>): Measurement => ({
    id: uid('m'),
    t: ctx.t + slew + T,
    targetId: req.target.id,
    targetName: tgt.name,
    targetKind: tgt.kind,
    quantity,
    value,
    sigma,
    unit,
    instrument: req.instrument,
    systemId: ctx.system.id,
    observerPos: ctx.shipLy,
    source: ctx.source ?? 'player',
    ...extra,
  });
  const noisy = (truth: number, relSigma: number, applyBias = true) => {
    const s = Math.abs(truth) * relSigma;
    return { v: truth * (1 + (applyBias ? bias : 0)) + rng.gauss(0, s), s };
  };
  const sqrtT = (ref: number) => Math.sqrt(ref / T);

  // Distance from ship to target (m)
  const shipToBody = (b: Body) => dist(ctx.shipPos, ctx.bodyPos(b.id));
  const remoteLy = tgt.pos ? dist(tgt.pos, ctx.shipLy) : 0;

  // ELIAS' lattice diagnostics are read out directly, whatever instrument console is used.
  if (req.target.kind === 'elias') {
    const log = (ctx.eliasSync ?? []).filter((e) => e.mag > 0);
    out.push(m('lattice sync faults', log.length, 0, 'count', { instrument: 'diagnostics', series: { t: log.map((e) => e.t), v: log.map((e) => e.mag), label: 'ELIAS lattice desynchronisation events' }, tags: ['elias-sync'] }));
    return { ok: true, measurements: out, duration: 60, summary: `ELIAS diagnostics: ${log.length} lattice desynchronisation events logged.` };
  }

  switch (req.instrument) {
    case 'photometer': {
      if (tgt.star) {
        const dLy = req.target.kind === 'star' ? Math.max(len(ctx.shipPos), 1e6) / LY : remoteLy;
        const ext = req.target.kind === 'remote' ? ctx.galaxy.extinction(ctx.shipLy, tgt.pos!) : 0;
        if (tgt.star.kind === 'blackHole' || tgt.star.luminosity <= 0) return fail(`${tgt.name}: no optical source detected.`);
        const mag = apparentMagnitude(tgt.star.absMag, dLy) + ext;
        const limit = 26 + 5 * Math.log10(ins!.aperture / 2.4) + 1.25 * Math.log10(T / 300);
        if (mag > limit) return fail(`${tgt.name} is fainter than the detection limit (m ≈ ${limit.toFixed(1)}). Extinction ${ext.toFixed(1)} mag along this line of sight.`);
        const sig = (0.004 / q) * Math.max(1, Math.pow(10, (mag - 18) / 5)) * sqrtT(300);
        out.push(m('apparent magnitude', mag + rng.gauss(0, sig) + bias * 2, sig, 'mag'));
        if (req.target.kind === 'remote') {
          const dErr = Math.max(1e-4, 2e-5 * dLy);
          out.push(m('distance (parallax)', dLy * (1 + rng.gauss(0, dErr)), dLy * dErr, 'ly'));
          if (ext > 0.3) out.push(m('extinction (colour excess)', ext + rng.gauss(0, 0.05 + 0.02 * ext), 0.05 + 0.02 * ext, 'mag'));
        } else out.push(m('distance', dLy * LY, dLy * LY * 1e-7, 'm'));
      } else if (tgt.body) {
        const b = tgt.body;
        const n = noisy(b.albedo, 0.03 / q);
        out.push(m('Bond albedo', n.v, n.s, ''));
      } else return fail('Photometry needs a star or body.');
      break;
    }
    case 'spectrometer': {
      if (tgt.star) {
        const s = tgt.star;
        const dLy = req.target.kind === 'star' ? len(ctx.shipPos) / LY : remoteLy;
        const ext = req.target.kind === 'remote' ? ctx.galaxy.extinction(ctx.shipLy, tgt.pos!) : 0;
        if (s.kind === 'blackHole') {
          if (tgt.system?.special === 'xrb' && tgt.system.stars[1]) {
            // Spectroscopy of the donor star gives the mass function.
            const donor = tgt.system.stars[1];
            const P = donor.companionOrbit!.period;
            const K = (2 * Math.PI * donor.companionOrbit!.a * (s.mass / (s.mass + donor.mass)) * Math.sin(1.1)) / P / 1000;
            out.push(m('donor orbital period', P * (1 + rng.gauss(0, 1e-4)), P * 1e-4, 's'));
            out.push(m('donor RV semi-amplitude', K * (1 + rng.gauss(0, 0.01)), K * 0.01, 'km/s'));
            out.push(m('spectral classification', 0, 0, '', { text: `Donor: ${donor.spectral}. Broad He II 468.6 nm emission from an accretion disk. No light from the compact object.` }));
            break;
          }
          return fail(`${tgt.name}: no spectrum — nothing is emitting light.`);
        }
        const mag = apparentMagnitude(s.absMag, Math.max(dLy, 1e-9)) + ext;
        if (mag > 22 + 5 * Math.log10((ins?.aperture ?? 2.4) / 2.4)) return fail(`${tgt.name} is too faint for spectroscopy (m = ${mag.toFixed(1)}).`);
        const snr = Math.max(0.2, Math.pow(10, (16 - mag) / 5)) * Math.sqrt(T / 600) * q;
        const tRel = clamp(0.01 / snr, 0.002, 0.2);
        const tv = noisy(s.temperature, tRel);
        out.push(m('effective temperature', tv.v, tv.s, 'K'));
        const vel = stellarVelocity(ctx.galaxy.seed, tgt.system!.id, tgt.system!.pos, tgt.system!.velocity);
        const rv = req.target.kind === 'star' ? 0 : radialVelocity(tgt.system!.pos, vel, ctx.shipLy);
        const rvSig = clamp(0.002 / snr, 0.001, 2);
        out.push(m('radial velocity', rv + rng.gauss(0, rvSig) + bias * 3, rvSig, 'km/s'));
        const logg = Math.log10((G * s.mass * M_SUN) / Math.pow(s.radius * R_SUN, 2) * 100);
        out.push(m('surface gravity log g', logg + rng.gauss(0, 0.08 / q), 0.08 / q, 'dex(cgs)'));
        out.push(m('metallicity [Fe/H]', s.metallicity + rng.gauss(0, 0.05 / q), 0.05 / q, 'dex'));
        // Misclassification is possible at low signal-to-noise.
        const cls = snr < 2 && rng.chance(0.4) ? s.spectral.replace(/(V|IV|III|Ib)$/, (x) => (x === 'V' ? 'III' : 'V')) : s.spectral;
        out.push(m('spectral classification', 0, 0, '', { text: `${cls} — ${describeStar(s)}${s.flareActivity > 0.4 ? '; strong chromospheric emission (flare star)' : ''}` }));
      } else if (tgt.body) {
        const b = tgt.body;
        const d = shipToBody(b);
        if (d > 5 * AU) return fail('Target too distant for a useful reflectance spectrum (< 5 AU).');
        const comp = Object.entries(b.geology.composition).sort((a, c) => c[1] - a[1]).slice(0, 4);
        out.push(m('surface mineralogy', 0, 0, '', { text: comp.map(([k, v]) => `${k} ${(v * 100).toFixed(0)}%`).join(', ') + (b.iceFraction > 0.2 ? '; water-ice absorption at 1.5/2.0 µm' : '') }));
        if (b.atmosphere) {
          const gases = Object.entries(b.atmosphere.composition).filter(([, f]) => f > 0.005).sort((a, c) => c[1] - a[1]);
          out.push(m('atmospheric absorbers', 0, 0, '', { text: gases.map(([g]) => g).join(', ') + ' (column absorption; abundances need in-situ or LIDAR data)' }));
          const pv = noisy(b.atmosphere.pressure, 0.3);
          out.push(m('surface pressure (spectral)', pv.v, pv.s, 'bar'));
        }
      } else if (req.target.kind === 'nebula') {
        const n = ctx.galaxy.nebulae.find((x) => x.id === req.target.id)!;
        const tv = noisy(n.temperature, 0.05 / q);
        out.push(m(n.kind === 'dark' ? 'dust temperature' : 'electron temperature', tv.v, tv.s, 'K'));
        const nv = noisy(n.density, 0.15);
        out.push(m('density', nv.v, nv.s, 'cm⁻³'));
        out.push(m('emission/absorption lines', 0, 0, '', { text: Object.keys(n.composition).join(', ') }));
      } else return fail('Nothing to take a spectrum of.');
      break;
    }
    case 'radio': {
      const s = tgt.star;
      if (s && s.pulsar) {
        const target: TimingTarget = { id: tgt.system!.id, pos: tgt.system!.pos, period: s.pulsar.period, glitchy: s.pulsar.glitchy, magnetar: s.pulsar.magnetar, dm: s.pulsar.dm };
        const freqs = req.dual ? [400, 1400] : [req.freqMHz ?? 1400];
        const prec = toaPrecision(s.pulsar.period, ins!.aperture, T, q);
        const tObs = ctx.t + slew + T;
        for (const f of freqs) {
          // Live timing references the campaign-start spin model (fit window = previous 3 years).
          const [r] = timingResiduals(ctx.clock, target, ctx.shipLy, [tObs], { freqMHz: f, precisionNs: prec, observerSystemId: 'ship', fitWindow: [-3 * YEAR, 0] });
          out.push(m('TOA residual', r + bias * 500, prec, 'ns', { freqMHz: f, tags: ['timing'] }));
        }
        out.push(m('pulse period', s.pulsar.period * (1 + rng.gauss(0, 1e-13)), s.pulsar.period * 1e-13, 's'));
        if (req.dual) out.push(m('dispersion measure', s.pulsar.dm + rng.gauss(0, 0.002), 0.002, 'pc cm⁻³'));
        break;
      }
      if (tgt.system?.special === 'choir' || req.target.id === 'veil') {
        const d = sourceDistanceLy(ctx.shipLy);
        out.push(m('CO line velocity dispersion', 4.5 + 60 / Math.max(1, d) + rng.gauss(0, 0.3), 0.3, 'km/s'));
        out.push(m('molecular gas temperature', 14 + rng.gauss(0, 1), 1, 'K'));
        if (d < 12) out.push(m('compact radio core flux', 0.8 * Math.pow(100 / Math.max(d, 0.05), 2) * (1 + rng.gauss(0, 0.05)), 0.05, 'Jy', { text: 'Unresolved, flat-spectrum synchrotron source at the cloud centre.' }));
        break;
      }
      if (tgt.body && (tgt.body.type === 'gasGiant' || tgt.body.type === 'iceGiant')) {
        const B = tgt.body.magneticField * 1e-2; // µT -> gauss
        const fc = 2.8 * B; // MHz cyclotron cutoff
        out.push(m('decametric cutoff frequency', fc * (1 + rng.gauss(0, 0.02)), fc * 0.02, 'MHz', { text: 'Electron-cyclotron maser emission; cutoff gives the maximum polar field (f = 2.8 MHz/G).' }));
        break;
      }
      if (s && s.flareActivity > 0.3) {
        out.push(m('radio flare rate', s.flareActivity * 12 * (1 + rng.gauss(0, 0.2)), s.flareActivity * 2.4, 'per day'));
        break;
      }
      return fail(`${tgt.name}: no significant radio emission.`);
    }
    case 'xray': {
      const s = tgt.star;
      if (tgt.system?.special === 'choir') {
        // EM counterpart: periapsis flares as the black holes plough through their circumbinary gas.
        const d = sourceDistanceLy(ctx.shipLy);
        if (d > 160) return fail('Hard X-ray flux from the Veil is below sensitivity at this distance.');
        const flares = burstsBetween(ctx.clock, ctx.shipLy, ctx.t - 400 * DAY, ctx.t);
        out.push(m('X-ray flare epochs', flares.length, 0, 'count', {
          series: { t: flares.map((x) => x + rng.gauss(0, 1800)), v: flares.map(() => 1), label: 'hard X-ray flare peaks (archival all-sky monitor + this pointing)' },
          text: 'Recurrent hard X-ray flares from the cloud centre, ~3 h long.',
          tags: ['xray-flares'],
        }));
        break;
      }
      if (s?.blackHole && s.blackHole.accretionLum > 0) {
        const L = s.blackHole.accretionLum;
        out.push(m('X-ray luminosity', L * (1 + rng.gauss(0, 0.05)), L * 0.05, 'W'));
        const kT = 1.2 * Math.pow(s.mass / 10, -0.25);
        out.push(m('inner disk temperature', kT * (1 + rng.gauss(0, 0.03 / q)), kT * 0.03 / q, 'keV'));
        const fq = (931 / s.mass) * (1 + 0.6 * s.blackHole.spin);
        out.push(m('high-frequency QPO', fq * (1 + rng.gauss(0, 0.01)), fq * 0.01, 'Hz', { text: 'Twin-peak QPOs in 3:2 ratio; frequency scales inversely with black-hole mass.' }));
        break;
      }
      if (s && (s.kind === 'whiteDwarf' || s.kind === 'neutronStar')) {
        const tv = noisy(s.temperature, 0.04);
        out.push(m('thermal X-ray temperature', tv.v, tv.s, 'K'));
        break;
      }
      if (s && s.kind !== 'blackHole') {
        out.push(m('coronal X-ray luminosity', s.luminosity * 3.8e26 * 1e-6 * (1 + 30 * s.flareActivity) * (1 + rng.gauss(0, 0.1)), 0.1, 'W'));
        break;
      }
      return fail('No X-ray source detected.');
    }
    case 'magnetometer': {
      if (req.target.kind !== 'local' && req.target.kind !== 'body') return fail('The magnetometer measures the field where the ship is.');
      const body = ctx.landedBodyId ?? ctx.orbitingBodyId;
      const b = body ? allBodies(ctx.system.bodies).find((x) => x.id === body) : undefined;
      const rStar = Math.max(len(ctx.shipPos), 1e9);
      const imf = 5 * (AU / rStar); // nT Parker-spiral scaling
      let field = imf;
      let r = 0;
      if (b) {
        r = b.radius + (ctx.landedBodyId ? 0 : ctx.altitude ?? b.radius);
        field += b.magneticField * 1000 * Math.pow(b.radius / r, 3);
      }
      const n = noisy(field, 0.01 / q);
      out.push(m('magnetic field', n.v + rng.gauss(0, 0.1), n.s + 0.1, 'nT', { extra: { r, bodyRadius: b?.radius ?? 0 }, targetId: b?.id ?? 'local', targetName: b?.name ?? 'Local environment', targetKind: b ? describeBody(b) : 'environment' }));
      break;
    }
    case 'radiation': {
      const body = ctx.landedBodyId ?? ctx.orbitingBodyId;
      const b = body ? allBodies(ctx.system.bodies).find((x) => x.id === body) : undefined;
      const star = ctx.system.stars[0];
      const rStar = Math.max(len(ctx.shipPos), 1e9);
      let dose = 660 + (star ? 400 * (1 + 8 * star.flareActivity) * (star.luminosity / Math.pow(rStar / AU, 2)) : 0);
      if (b) dose = ctx.landedBodyId ? b.radiation : b.orbitRadiation;
      const n = noisy(dose, 0.02 / q);
      out.push(m('dose-equivalent rate', n.v, n.s, 'mSv/yr', { targetId: b?.id ?? 'local', targetName: b?.name ?? 'Local environment', targetKind: b ? describeBody(b) : 'environment' }));
      out.push(m('particle spectrum', 0, 0, '', { text: b && b.orbitRadiation > 1e4 && !ctx.landedBodyId ? 'Trapped relativistic electrons and protons (radiation belts)' : 'Galactic cosmic rays (protons, He, HZE ions) with stellar-wind protons' }));
      break;
    }
    case 'gravimeter': {
      const body = ctx.landedBodyId ?? ctx.orbitingBodyId;
      const b = body ? allBodies(ctx.system.bodies).find((x) => x.id === body) : undefined;
      if (!b || (req.target.kind === 'body' && req.target.id !== b.id)) return fail('The gravimeter needs to orbit or stand on the target body.');
      const GM = G * b.mass;
      const rel = (2e-6 / q) * Math.sqrt((6 * 3600) / T);
      const n = noisy(GM, rel);
      out.push(m('gravitational parameter GM', n.v, n.s, 'm³/s²', { targetId: b.id, targetName: b.name, targetKind: describeBody(b) }));
      out.push(m('mass', n.v / G, n.s / G, 'kg', { targetId: b.id, targetName: b.name, targetKind: describeBody(b) }));
      if (ctx.landedBodyId) out.push(m('surface gravity', b.gravity * (1 + bias + rng.gauss(0, 1e-6)), b.gravity * 1e-6, 'm/s²', { targetId: b.id, targetName: b.name }));
      break;
    }
    case 'atmosphere': {
      const body = ctx.landedBodyId ?? ctx.orbitingBodyId;
      const b = body ? allBodies(ctx.system.bodies).find((x) => x.id === body) : undefined;
      if (!b) return fail('Atmospheric analysis needs orbit (LIDAR) or a landing (in situ).');
      if (!b.atmosphere) {
        out.push(m('surface pressure', 0, 1e-9, 'bar', { targetId: b.id, targetName: b.name, text: 'No detectable atmosphere (exosphere only).' }));
        break;
      }
      const a = b.atmosphere;
      const insitu = ctx.landedBodyId === b.id;
      const pr = noisy(a.pressure, insitu ? 0.001 : 0.05 / q);
      out.push(m('surface pressure', pr.v, pr.s, 'bar', { targetId: b.id, targetName: b.name }));
      const hs = noisy(a.scaleHeight, insitu ? 0.005 : 0.03);
      out.push(m('scale height', hs.v, hs.s, 'm', { targetId: b.id, targetName: b.name }));
      const ts = noisy(b.tSurface, insitu ? 0.0005 : 0.02);
      out.push(m(insitu ? 'surface temperature' : 'brightness temperature', ts.v, ts.s, 'K', { targetId: b.id, targetName: b.name }));
      const cut = insitu ? 1e-7 : 0.003;
      const gases = Object.entries(a.composition).filter(([, f]) => f > cut).sort((x, y) => y[1] - x[1]);
      out.push(m('composition', 0, 0, '', {
        targetId: b.id, targetName: b.name,
        text: gases.map(([g, f]) => `${g} ${f >= 0.01 ? (f * 100).toPrecision(3) + '%' : (f * 1e6).toPrecision(2) + ' ppm'}`).join(', '),
        extra: Object.fromEntries(gases.map(([g, f]) => [g, f * (1 + rng.gauss(0, insitu ? 0.002 : 0.05))])),
      }));
      if (insitu) out.push(m('wind speed', a.windSpeed * (0.5 + rng.next()), a.windSpeed * 0.1, 'm/s', { targetId: b.id, targetName: b.name }));
      break;
    }
    case 'seismic': {
      if (!ctx.landedBodyId) return fail('Seismometers must be deployed on a surface.');
      const b = allBodies(ctx.system.bodies).find((x) => x.id === ctx.landedBodyId)!;
      const days = T / DAY;
      const quakes = Math.round(b.geology.quakeRate * days + rng.gauss(0, Math.sqrt(b.geology.quakeRate * days + 1)));
      out.push(m('quake rate', Math.max(0, quakes) / days, Math.sqrt(quakes + 1) / days, 'per day', { targetId: b.id, targetName: b.name }));
      if (quakes >= 3) {
        const cf = b.geology.coreFraction + rng.gauss(0, 0.06 / Math.sqrt(quakes));
        out.push(m('core radius fraction', cf, 0.06 / Math.sqrt(quakes), '', { targetId: b.id, targetName: b.name }));
        out.push(m('core state', 0, 0, '', { targetId: b.id, targetName: b.name, text: b.geology.coreState === 'molten' ? 'S-wave shadow zone: liquid outer core' : b.geology.coreState === 'partially molten' ? 'Strong S-wave attenuation: partially molten' : 'S-waves transmitted through the core: solid' }));
      } else out.push(m('core state', 0, 0, '', { targetId: b.id, targetName: b.name, text: 'Too few quakes to probe the interior. Integrate longer.' }));
      break;
    }
    case 'imaging': {
      if (tgt.body) {
        const b = tgt.body;
        const d = Math.max(shipToBody(b), b.radius * 1.01);
        const theta = (2 * b.radius) / d;
        const res = (1.22 * 550e-9) / Math.max(ins!.aperture || 0.5, 0.3);
        const rel = clamp(res / theta, 2e-4, 0.4);
        const rv = noisy(b.radius, rel / q);
        out.push(m('radius', rv.v, rv.s, 'm'));
        if (rel < 0.01) out.push(m('surface features', 0, 0, '', { text: b.geology.features.join('; ') + (b.oceanFraction > 0 ? `; liquid ocean (${Math.round(b.oceanFraction * 100)}% cover)` : '') + (b.iceFraction > 0.2 ? '; ice' : '') }));
        if (T > 0.2 * Math.abs(b.rotationPeriod) && rel < 0.05) out.push(m('rotation period', Math.abs(b.rotationPeriod) * (1 + rng.gauss(0, 0.002)), Math.abs(b.rotationPeriod) * 0.002, 's'));
        const P = 2 * Math.PI * Math.sqrt(b.orbit.a ** 3 / b.orbit.mu);
        const cover = T / P;
        if (cover > 0.02 && b.orbit.mu > 1) {
          const e = 0.02 * Math.sqrt(0.02 / Math.min(cover, 1));
          out.push(m('orbital period', P * (1 + rng.gauss(0, e)), P * e, 's'));
          out.push(m('semi-major axis', b.orbit.a * (1 + rng.gauss(0, e * 0.6)), b.orbit.a * e * 0.6, 'm', { text: `about ${b.parentId === ctx.system.stars[0]?.id ? ctx.system.stars[0].name : b.parentId}` }));
        } else if (b.orbit.mu > 1) out.push(m('orbit determination', 0, 0, '', { text: `Track for at least ${fmtSI(0.02 * P / 3600, 'h')} to fit the orbit.` }));
      } else if (tgt.star && req.target.kind === 'star') {
        const d = len(ctx.shipPos);
        const R = tgt.star.radius * R_SUN;
        const rv = noisy(R, clamp((1.22 * 550e-9) / (ins?.aperture || 1) / ((2 * R) / d), 1e-4, 0.3));
        out.push(m('radius', rv.v, rv.s, 'm'));
      } else return fail('Imaging needs a body or the local star in view.');
      break;
    }
  }
  const duration = slew + T;
  return { ok: true, measurements: out, duration, summary: `${INSTRUMENT_NAMES[req.instrument]}: ${out.length} measurement${out.length === 1 ? '' : 's'} of ${tgt.name}.` };
}

/** Download an observatory's timing archive (as deterministic, regenerable series). */
export function archiveMeasurements(galaxy: Galaxy, stationSystem: StarSystem, monitors: string[], t: number, years: number): Measurement[] {
  const out: Measurement[] = [];
  for (const psrAnchor of monitors) {
    const psrSys = galaxy.getSystem(`anchor:${psrAnchor}`);
    const s = psrSys.stars[0];
    if (!s?.pulsar) continue;
    const recent = Math.min(years, 10);
    const segments = [
      ...(years > 10 ? [{ t0: t - years * YEAR, t1: t - 10 * YEAR, cadenceDays: 5 }] : []),
      { t0: t - recent * YEAR, t1: t, cadenceDays: 3 },
    ];
    out.push({
      id: uid('m'),
      t,
      targetId: psrSys.id,
      targetName: s.name,
      targetKind: 'neutronStar',
      quantity: 'TOA residual series',
      value: 0,
      sigma: 0,
      unit: 'ns',
      instrument: 'radio',
      systemId: stationSystem.id,
      observerPos: stationSystem.pos,
      source: 'archive',
      tags: ['timing', 'archive'],
      freqMHz: 1400,
      text: `${stationSystem.station?.name ?? stationSystem.name} timing archive, ${years} years`,
      archive: { psrId: psrSys.id, observerSystemId: stationSystem.id, segments, freqMHz: 1400, precisionNs: toaPrecision(s.pulsar.period, 100, 14400, 0.8) },
    });
    // Archives include a second band for the slow pulsars (dispersion correction)
    if (years >= 8)
      out.push({
        ...out[out.length - 1],
        id: uid('m'),
        freqMHz: 400,
        archive: { psrId: psrSys.id, observerSystemId: stationSystem.id, segments: [{ t0: t - 8 * YEAR, t1: t, cadenceDays: 7 }], freqMHz: 400, precisionNs: toaPrecision(s.pulsar.period, 100, 14400, 0.8) * 2 },
      });
  }
  // Stations with a hydrogen-maser reference keep a monthly clock-comparison log.
  const faults = CLOCK_FAULTS[stationSystem.id];
  if (faults && years >= 3) {
    const tt: number[] = [], vv: number[] = [];
    const rng = new RNG(hash('clocklog', stationSystem.id));
    for (let x = t - years * YEAR; x <= t; x += 30 * DAY) {
      tt.push(x);
      vv.push(faults.reduce((a, f) => a + (x > f.t ? f.offsetNs : 0), 0) + rng.gauss(0, 3));
    }
    out.push({
      id: uid('m'), t, targetId: stationSystem.id, targetName: `${stationSystem.station?.name ?? stationSystem.name} clock`, targetKind: 'clock', quantity: 'clock comparison', value: vv[vv.length - 1], sigma: 3, unit: 'ns',
      instrument: 'clock', systemId: stationSystem.id, observerPos: stationSystem.pos, source: 'archive', tags: ['clock-log', 'archive'],
      series: { t: tt, v: vv, label: 'station maser minus Survey time standard' }, text: `${stationSystem.station?.name ?? stationSystem.name} clock-comparison log`,
    });
  }
  return out;
}

/** Expand a timing measurement (single TOA or archive) into (t, residual ns, sigma) arrays. */
export function expandTiming(galaxy: Galaxy, clock: AnomalyClock, m: Measurement): { t: number[]; v: number[]; s: number[]; freq: number } {
  if (m.archive) {
    const sys = galaxy.getSystem(m.archive.psrId);
    const st = sys.stars[0];
    const times: number[] = [];
    for (const seg of m.archive.segments) for (let x = seg.t0; x <= seg.t1; x += seg.cadenceDays * DAY) times.push(x);
    const target: TimingTarget = { id: sys.id, pos: sys.pos, period: st.pulsar!.period, glitchy: st.pulsar!.glitchy, magnetar: st.pulsar!.magnetar, dm: st.pulsar!.dm };
    const v = timingResiduals(clock, target, m.observerPos, times, { freqMHz: m.archive.freqMHz, precisionNs: m.archive.precisionNs, observerSystemId: m.archive.observerSystemId });
    return { t: times, v, s: times.map(() => m.archive!.precisionNs), freq: m.archive.freqMHz };
  }
  return { t: [m.t], v: [m.value], s: [m.sigma], freq: m.freqMHz ?? 1400 };
}

/** Peak strain at a location — used for ELIAS' lattice and campaign checks. */
export function strainHere(clock: AnomalyClock, posLy: V3, t: number): number {
  return burstStrain(sourceDistanceLy(posLy), tauObs(clock, posLy, t));
}

export { CHOIR };

/**
 * Hypotheses: claims the player (or ELIAS, or an observatory director)
 * proposes about the universe. Each template knows which evidence would
 * support or contradict it and how strongly (log-likelihood weights).
 * Confidence is re-evaluated whenever the database changes, so a
 * hypothesis that once looked confirmed can become contested — or refuted —
 * when better data arrive.
 */
import { uid } from '../core/rng';
import { Derived, HypStatus, Hypothesis, Measurement, ScienceDB } from './types';

export interface HypTemplate {
  id: string;
  title: string;
  subject: 'pulsar' | 'observatory' | 'body' | 'star' | 'global';
  claim: (subjectName: string) => string;
  evaluate: (db: ScienceDB, subjectId: string) => { id: string; weight: number; note: string }[];
  prior?: number;
  campaign?: boolean;
}

const der = (db: ScienceDB, analysis: string) => db.derived.filter((d) => d.analysis === analysis);
const has = (d: Derived, flag: string) => d.flags?.includes(flag) ?? false;
const meas = (db: ScienceDB, q: string, target?: string) => db.measurements.filter((m) => m.quantity === q && (!target || m.targetId === target));
const timingFor = (db: ScienceDB, psrId: string) => der(db, 'timing').filter((d) => d.data?.psrId === psrId);
const coincWith = (db: ScienceDB, psrId: string) => der(db, 'coincidence').filter((d) => (d.data?.pulsars as string[] | undefined)?.includes(psrId));

export const TEMPLATES: HypTemplate[] = [
  // ---------------- Campaign: the anomaly ----------------
  {
    id: 'intrinsic', title: 'Intrinsic glitches', subject: 'pulsar', campaign: true,
    claim: (n) => `The timing anomalies of ${n} are intrinsic spin glitches of the neutron star itself.`,
    evaluate: (db, s) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      for (const d of timingFor(db, s)) if (has(d, 'events')) ev.push({ id: d.id, weight: 1, note: 'Apparent spin-frequency steps are present.' });
      for (const c of coincWith(db, s)) {
        if (has(c, 'simultaneous')) ev.push({ id: c.id, weight: -5, note: 'The same events appear simultaneously in other pulsars light-years apart. Independent neutron stars cannot glitch in sync.' });
      }
      const mag = db.measurements.find((m) => m.targetId === s && m.quantity === 'pulse period' && m.value > 2);
      if (mag) ev.push({ id: mag.id, weight: 1.5, note: 'Long spin period typical of a magnetar, which do glitch.' });
      return ev;
    },
  },
  {
    id: 'clock', title: 'Observatory clock error', subject: 'observatory', campaign: true,
    claim: (n) => `The anomalies seen from ${n} are caused by errors in the observatory's reference clock.`,
    evaluate: (db, s) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      for (const c of der(db, 'coincidence').filter((c) => c.data?.observerName === s)) {
        if (has(c, 'simultaneous')) ev.push({ id: c.id, weight: 1, note: 'Events are common to all pulsars at this location, as a clock error would be.' });
        if (has(c, 'quadrupolar')) ev.push({ id: c.id, weight: -4, note: 'Shared events have opposite signs in different pulsars. A clock error shifts every pulsar the same way.' });
        if (has(c, 'clock-jump')) ev.push({ id: c.id, weight: -1.5, note: 'The one genuine clock fault here is a same-sign phase jump in every pulsar at once. The recurring events look nothing like it: they are slope breaks with mixed signs.' });
      }
      for (const c of der(db, 'clockcheck')) {
        if (c.data?.observerName === s && has(c, 'events-persist')) ev.push({ id: c.id, weight: -3.5, note: 'After the station clock log is applied as a correction, the recurring events remain. They are not clock errors.' });
        else if (has(c, 'events-persist')) ev.push({ id: c.id, weight: -1, note: 'At another observatory the events survive clock corrections.' });
      }
      for (const l of der(db, 'localize')) ev.push({ id: l.id, weight: -2, note: 'Different observatories see the events at different times, consistent with a wavefront crossing space at c.' });
      return ev;
    },
  },
  {
    id: 'plasma', title: 'Interstellar plasma', subject: 'pulsar', campaign: true,
    claim: (n) => `The anomalies of ${n} are caused by dispersion-measure changes in interstellar plasma.`,
    evaluate: (db, s) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      for (const d of der(db, 'chromatic').filter((d) => d.targetId?.startsWith(s))) {
        if (has(d, 'achromatic')) ev.push({ id: d.id, weight: -4, note: 'Events have the same amplitude at 400 MHz and 1.4 GHz; plasma delays would differ by a factor of 12.' });
        if (has(d, 'chromatic')) ev.push({ id: d.id, weight: 2.5, note: 'Event amplitudes scale with frequency.' });
      }
      for (const c of coincWith(db, s)) if (has(c, 'simultaneous')) ev.push({ id: c.id, weight: -1.5, note: 'Plasma along different sightlines would not change simultaneously.' });
      return ev;
    },
  },
  {
    id: 'gw', title: 'Gravitational-wave bursts', subject: 'global', campaign: true,
    claim: () => 'The anomalies are bursts of gravitational waves passing through the observers and pulsars.',
    evaluate: (db) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      for (const c of der(db, 'coincidence')) {
        if (has(c, 'simultaneous')) ev.push({ id: c.id, weight: 1, note: 'Events are simultaneous across pulsars at one location (the Earth term).' });
        if (has(c, 'quadrupolar')) ev.push({ id: c.id, weight: 2, note: 'Signs follow a fixed per-pulsar pattern, as expected from the quadrupolar antenna response.' });
      }
      for (const d of der(db, 'chromatic')) if (has(d, 'achromatic')) ev.push({ id: d.id, weight: 1.5, note: 'Achromatic, as spacetime strain must be.' });
      for (const l of der(db, 'localize')) ev.push({ id: l.id, weight: 1.5, note: 'Arrival times at several observatories are consistent with a single source and propagation at c.' });
      for (const x of db.measurements.filter((m) => m.tags?.includes('xray-flares'))) ev.push({ id: x.id, weight: 1, note: 'X-ray flares from the Veil core recur with the same rhythm (electromagnetic counterpart).' });
      return ev;
    },
  },
  {
    id: 'source-corwin', title: 'Source: Corwin X-1', subject: 'global', campaign: true,
    claim: () => 'The burst source is the black-hole X-ray binary Corwin X-1.',
    evaluate: (db) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      const qpo = db.measurements.find((m) => m.quantity === 'high-frequency QPO');
      if (qpo) ev.push({ id: qpo.id, weight: 0.8, note: 'Corwin X-1 is the nearest known black hole and it is variable.' });
      for (const l of der(db, 'localize')) ev.push({ id: l.id, weight: has(l, 'corwin') ? 3 : -4, note: has(l, 'corwin') ? 'Localisation includes Corwin X-1.' : `Localisation points to ${l.data?.nearest}, not Corwin X-1.` });
      const k = der(db, 'kepler').concat(der(db, 'kinematic'));
      for (const d of k) if (has(d, 'smbh')) ev.push({ id: d.id, weight: -1, note: 'A ~10 M☉ binary could not produce bursts this strong at this distance.' });
      return ev;
    },
  },
  {
    id: 'source-veil', title: 'Source: inside the Veil', subject: 'global', campaign: true,
    claim: () => 'The burst source lies inside the Veil molecular cloud.',
    evaluate: (db) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      for (const l of der(db, 'localize')) ev.push({ id: l.id, weight: has(l, 'veil') ? 3.5 : -2, note: has(l, 'veil') ? 'Localisation falls inside the Veil.' : 'Localisation is outside the Veil.' });
      for (const x of db.measurements.filter((m) => m.tags?.includes('xray-flares'))) ev.push({ id: x.id, weight: 1.5, note: 'Periodic hard X-ray flares originate at the Veil core.' });
      const r = db.measurements.find((m) => m.quantity === 'compact radio core flux');
      if (r) ev.push({ id: r.id, weight: 1, note: 'A compact radio core sits at the cloud centre.' });
      return ev;
    },
  },
  {
    id: 'smbh', title: 'Hidden supermassive black hole', subject: 'global', campaign: true,
    claim: () => 'The Veil hides a supermassive black hole of more than 10⁵ solar masses.',
    evaluate: (db) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      for (const d of der(db, 'kinematic')) ev.push({ id: d.id, weight: has(d, 'smbh') ? 4 : -2, note: d.text });
      const r = db.measurements.find((m) => m.quantity === 'compact radio core flux');
      if (r) ev.push({ id: r.id, weight: 0.8, note: 'Compact flat-spectrum radio core, like Sgr A*.' });
      return ev;
    },
  },
  {
    id: 'binary', title: 'Inspiralling SMBH binary', subject: 'global', campaign: true,
    claim: () => 'The source is a highly eccentric binary of supermassive black holes heading for merger; each burst is a periapsis passage.',
    evaluate: (db) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      for (const c of der(db, 'chirp')) if (has(c, 'chirping')) ev.push({ id: c.id, weight: 2, note: 'The burst interval is shrinking as expected for an orbit losing energy to gravitational radiation.' });
      for (const p of der(db, 'periodogram')) if (has(p, 'periodic')) ev.push({ id: p.id, weight: 0.7, note: 'Strictly periodic recurrence: orbital, not stochastic.' });
      for (const d of der(db, 'kinematic')) if (has(d, 'smbh')) ev.push({ id: d.id, weight: 1, note: 'Enough mass for a supermassive binary.' });
      for (const x of db.measurements.filter((m) => m.tags?.includes('xray-flares'))) ev.push({ id: x.id, weight: 1, note: 'Flares at each periapsis as the black holes stir the gas.' });
      return ev;
    },
  },
  {
    id: 'third-body', title: 'Third-body encounter', subject: 'global', campaign: true,
    claim: () => 'A third body disrupted the binary ~2,900 years ago, driving it to high eccentricity and ejecting Kestrel.',
    evaluate: (db) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      for (const d of der(db, 'traceback')) if (has(d, 'ejected')) ev.push({ id: d.id, weight: 3, note: d.text });
      for (const c of der(db, 'chirp')) if (has(c, 'chirping') && c.data.tau < 500) ev.push({ id: c.id, weight: 0.8, note: 'The inspiral is far too fast for an isolated circular binary; it must be highly eccentric.' });
      return ev;
    },
  },
  {
    id: 'elias-detector', title: 'ELIAS as a detector', subject: 'global', campaign: true,
    claim: () => 'ELIAS’ lattice synchronisation faults are caused by the passing gravitational-wave bursts.',
    evaluate: (db) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      const pg = der(db, 'periodogram');
      const elias = pg.filter((p) => p.data?.source === 'elias-sync' && has(p, 'periodic'));
      const others = pg.filter((p) => p.data?.source !== 'elias-sync' && has(p, 'periodic')).concat(der(db, 'chirp'));
      for (const e of elias) {
        const match = others.find((o) => Math.abs((o.results.period?.value ?? 0) - e.results.period.value) / e.results.period.value < 0.08);
        ev.push({ id: e.id, weight: match ? 4 : 1, note: match ? `Fault period ${e.results.period.value.toFixed(1)} d matches the burst period ${match.results.period.value.toFixed(1)} d.` : 'ELIAS’ faults recur periodically.' });
      }
      return ev;
    },
  },
  // ---------------- General science ----------------
  {
    id: 'molten-core', title: 'Molten metallic core', subject: 'body',
    claim: (n) => `${n} has a molten, convecting metallic core.`,
    evaluate: (db, s) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      for (const d of der(db, 'dipole').filter((d) => d.targetId === s)) ev.push({ id: d.id, weight: has(d, 'dynamo') ? 2.5 : -2, note: d.text });
      for (const d of der(db, 'density').filter((d) => d.targetId === s)) ev.push({ id: d.id, weight: has(d, 'dense') ? 1 : -0.5, note: d.text });
      for (const m of meas(db, 'core state', s)) ev.push({ id: m.id, weight: /liquid|molten/.test(m.text ?? '') ? 3 : /solid/.test(m.text ?? '') ? -3 : 0, note: m.text ?? '' });
      return ev;
    },
  },
  {
    id: 'active', title: 'Geologically active', subject: 'body',
    claim: (n) => `${n} is geologically active today.`,
    evaluate: (db, s) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      for (const m of meas(db, 'quake rate', s)) ev.push({ id: m.id, weight: m.value > 1 ? 2.5 : -1.5, note: `Quake rate ${m.value.toFixed(2)} per day.` });
      for (const m of meas(db, 'surface features', s)) if (/volcan|lava|plume|cryovolcan/.test(m.text ?? '')) ev.push({ id: m.id, weight: 1, note: 'Volcanic landforms imaged.' });
      return ev;
    },
  },
  {
    id: 'liquid-water', title: 'Surface liquid water', subject: 'body',
    claim: (n) => `${n} has liquid water on its surface.`,
    evaluate: (db, s) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      for (const m of meas(db, 'surface features', s)) ev.push({ id: m.id, weight: /ocean/.test(m.text ?? '') ? 3 : -0.5, note: m.text ?? '' });
      const T = meas(db, 'surface temperature', s)[0] ?? meas(db, 'brightness temperature', s)[0];
      const P = meas(db, 'surface pressure', s)[0];
      if (T && P) ev.push({ id: T.id, weight: T.value > 273 && T.value < 373 && P.value > 0.006 ? 1.5 : -2.5, note: `T = ${T.value.toFixed(0)} K at P = ${P.value.toPrecision(2)} bar.` });
      return ev;
    },
  },
  {
    id: 'disequilibrium', title: 'Atmospheric disequilibrium', subject: 'body',
    claim: (n) => `${n}'s atmosphere contains O₂ and CH₄ together — a chemical disequilibrium that demands a continuous source.`,
    evaluate: (db, s) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      for (const m of meas(db, 'composition', s)) {
        const o2 = m.extra?.O2 ?? 0;
        const ch4 = m.extra?.CH4 ?? 0;
        ev.push({ id: m.id, weight: o2 > 0.01 && ch4 > 1e-7 ? 3 : o2 > 0.01 ? 0.5 : -2, note: m.text ?? '' });
      }
      return ev;
    },
  },
  {
    id: 'tidally-locked', title: 'Tidally locked', subject: 'body',
    claim: (n) => `${n} is tidally locked to its primary.`,
    evaluate: (db, s) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      const rot = meas(db, 'rotation period', s)[0];
      const orb = meas(db, 'orbital period', s)[0];
      if (rot && orb) ev.push({ id: rot.id, weight: Math.abs(rot.value - orb.value) / orb.value < 0.01 ? 3.5 : -3.5, note: `Rotation ${(rot.value / 86400).toFixed(2)} d vs orbit ${(orb.value / 86400).toFixed(2)} d.` });
      return ev;
    },
  },
  {
    id: 'white-dwarf', title: 'Compact star', subject: 'star',
    claim: (n) => `${n} is a white dwarf.`,
    evaluate: (db, s) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      for (const d of der(db, 'stellar-radius').filter((d) => d.targetId === s)) ev.push({ id: d.id, weight: d.results.radius.value < 0.03 ? 3.5 : -3.5, note: d.text });
      for (const m of meas(db, 'surface gravity log g', s)) ev.push({ id: m.id, weight: m.value > 7 ? 2 : -2, note: `log g = ${m.value.toFixed(2)}.` });
      return ev;
    },
  },
  {
    id: 'stellar-bh', title: 'Stellar black hole', subject: 'star',
    claim: (n) => `${n} contains a black hole.`,
    evaluate: (db, s) => {
      const ev: { id: string; weight: number; note: string }[] = [];
      const K = meas(db, 'donor RV semi-amplitude', s)[0];
      const P = meas(db, 'donor orbital period', s)[0];
      if (K && P) {
        const f = (P.value * Math.pow(K.value * 1000, 3)) / (2 * Math.PI * 6.674e-11) / 1.989e30;
        ev.push({ id: K.id, weight: f > 3 ? 3.5 : 0, note: `Mass function f(M) = ${f.toFixed(1)} M☉ — a firm lower limit on the compact object's mass, above the neutron-star maximum.` });
      }
      const q = meas(db, 'high-frequency QPO', s)[0];
      if (q) ev.push({ id: q.id, weight: 1, note: 'QPO frequency implies ~10 M☉.' });
      return ev;
    },
  },
];

export const TEMPLATE_BY_ID = new Map(TEMPLATES.map((t) => [t.id, t]));

export function proposeHypothesis(db: ScienceDB, templateId: string, subjectId: string, subjectName: string, t: number): Hypothesis {
  const existing = db.hypotheses.find((h) => h.templateId === templateId && h.subjectId === subjectId);
  if (existing) return existing;
  const tpl = TEMPLATE_BY_ID.get(templateId)!;
  const h: Hypothesis = {
    id: uid('h'), templateId, subjectId, subjectName, claim: tpl.claim(subjectName), status: 'proposed', confidence: 0.5,
    evidence: [], created: t, updated: t, history: [{ t, status: 'proposed', confidence: 0.5 }],
  };
  db.hypotheses.push(h);
  evaluateHypothesis(db, h, t);
  return h;
}

/** Re-evaluate one hypothesis; returns the previous status if it changed. */
export function evaluateHypothesis(db: ScienceDB, h: Hypothesis, t: number): HypStatus | null {
  const tpl = TEMPLATE_BY_ID.get(h.templateId);
  if (!tpl) return null;
  const ev = tpl.evaluate(db, h.subjectId).filter((e) => e.weight !== 0);
  const score = ev.reduce((a, e) => a + e.weight, 0) + (tpl.prior ?? 0);
  const conf = 1 / (1 + Math.exp(-score));
  const support = ev.filter((e) => e.weight > 0).length;
  let status: HypStatus = 'proposed';
  if (conf >= 0.95 && support >= 2) status = 'confirmed';
  else if (conf >= 0.7) status = 'supported';
  else if (conf <= 0.06 && ev.length) status = 'refuted';
  else if (ev.length) status = 'proposed';
  if ((h.status === 'confirmed' || h.status === 'supported') && status !== 'confirmed' && status !== 'supported' && status !== 'refuted') status = 'contested';
  const prev = h.status;
  h.evidence = ev;
  h.confidence = conf;
  if (status !== prev) {
    h.status = status;
    h.updated = t;
    h.history.push({ t, status, confidence: conf });
    return prev;
  }
  return null;
}

export function evaluateAll(db: ScienceDB, t: number): { h: Hypothesis; prev: HypStatus }[] {
  const changes: { h: Hypothesis; prev: HypStatus }[] = [];
  for (const h of db.hypotheses) {
    const prev = evaluateHypothesis(db, h, t);
    if (prev) changes.push({ h, prev });
  }
  return changes;
}

export function addMeasurements(db: ScienceDB, ms: Measurement[]): void {
  db.measurements.push(...ms);
}

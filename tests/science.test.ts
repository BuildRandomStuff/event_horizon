import { describe, expect, it } from 'vitest';
import { YEAR } from '../src/core/units';
import { Galaxy } from '../src/astro/galaxy';
import { defaultAnomalyClock } from '../src/astro/anomaly';
import { ANCHOR_BY_ID } from '../src/astro/anchors';
import { archiveMeasurements } from '../src/science/instruments';
import { runAnalysis } from '../src/science/analysis';
import { newScienceDB, Derived } from '../src/science/types';
import { evaluateAll, proposeHypothesis } from '../src/science/hypotheses';

const galaxy = new Galaxy(2479);
const clock = defaultAnomalyClock();

function ingestArchive(db: ReturnType<typeof newScienceDB>, anchorId: string, years: number) {
  const sys = galaxy.getSystem(`anchor:${anchorId}`);
  db.measurements.push(...archiveMeasurements(galaxy, sys, ANCHOR_BY_ID.get(anchorId)!.station!.monitors!, 0, years));
}

function analyseObservatory(db: ReturnType<typeof newScienceDB>, anchorId: string) {
  const ctx = { db, galaxy, clock, t: 0 };
  const sys = galaxy.getSystem(`anchor:${anchorId}`);
  const ids: string[] = [];
  for (const psr of ANCHOR_BY_ID.get(anchorId)!.station!.monitors!) {
    const groups = db.measurements.filter((m) => m.targetId === `anchor:${psr}` && m.systemId === sys.id);
    expect(groups.length).toBeGreaterThan(0);
    const key = `anchor:${psr}|${sys.pos.map((v) => Math.round(v * 2)).join(',')}`;
    const d = runAnalysis(ctx, 'timing', { targetId: key });
    if ('error' in d) throw new Error(d.error);
    db.derived.push(d);
    ids.push(d.id);
  }
  const c = runAnalysis(ctx, 'coincidence', { inputs: ids });
  if ('error' in c) throw new Error(c.error);
  db.derived.push(c);
  return c as Derived;
}

describe('the anomaly can be solved from data', () => {
  const db = newScienceDB();
  ingestArchive(db, 'ilmari', 12);
  ingestArchive(db, 'pells-rest', 20);
  ingestArchive(db, 'mirren', 40);
  ingestArchive(db, 'ostrava', 25);
  ingestArchive(db, 'corvane', 15);
  ingestArchive(db, 'brightwater', 11);
  ingestArchive(db, 'ashfall', 30);

  it('timing analysis finds monthly events and coincidences with mixed signs', () => {
    const c = analyseObservatory(db, 'ilmari');
    expect(c.results.commonEvents.value).toBeGreaterThan(50);
    expect(c.flags).toContain('simultaneous');
    expect(c.flags).toContain('quadrupolar');
  });

  it('chirp fits give a time to merger and localisation finds the Veil', () => {
    const chirps: string[] = [];
    for (const id of ['ilmari', 'pells-rest', 'mirren', 'ostrava', 'corvane', 'brightwater', 'ashfall']) {
      const c = id === 'ilmari' ? db.derived.find((d) => d.analysis === 'coincidence')! : analyseObservatory(db, id);
      const ch = runAnalysis({ db, galaxy, clock, t: 0 }, 'chirp', { inputs: [c.id] });
      if ('error' in ch) throw new Error(ch.error);
      db.derived.push(ch);
      if (ch.flags?.includes('chirping')) chirps.push(ch.id);
      // eslint-disable-next-line no-console
      console.log(id, ch.text);
      if (id !== 'corvane') expect(ch.flags).toContain('chirping');
    }
    const loc = runAnalysis({ db, galaxy, clock, t: 0 }, 'localize', { inputs: chirps });
    if ('error' in loc) throw new Error(loc.error);
    // eslint-disable-next-line no-console
    console.log(loc.text);
    db.derived.push(loc);
    expect(loc.flags).toContain('veil');
  });

  it('hypotheses respond to evidence', () => {
    const h1 = proposeHypothesis(db, 'intrinsic', 'anchor:psr-k0731', 'PSR K0731−12', 0);
    const h2 = proposeHypothesis(db, 'gw', 'global', 'the anomaly', 0);
    const h3 = proposeHypothesis(db, 'source-corwin', 'global', 'Corwin', 0);
    evaluateAll(db, 1);
    expect(h1.status).toBe('refuted');
    expect(['supported', 'confirmed']).toContain(h2.status);
    expect(h3.status).toBe('refuted');
  });
});

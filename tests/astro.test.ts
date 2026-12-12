import { describe, expect, it } from 'vitest';
import { RNG } from '../src/core/rng';
import { AU, G, M_SUN, YEAR } from '../src/core/units';
import { evolveStar, mainSequence, sampleIMF, spectralClass, whiteDwarfRadius, iscoRadius, schwarzschildRadius } from '../src/astro/stellar';
import { hohmann, orbitPosition, orbitalPeriod, solveKepler } from '../src/astro/orbits';
import { Galaxy } from '../src/astro/galaxy';
import { allBodies } from '../src/astro/planets';
import { burstIndex, burstPeriodDays, burstsBetween, defaultAnomalyClock, tauOfBurst, tauObs, burstStrain, antennaPattern, mergerStrain } from '../src/astro/anomaly';
import { CHOIR } from '../src/astro/anchors';

describe('stellar physics', () => {
  it('reproduces the Sun', () => {
    const ms = mainSequence(1);
    expect(ms.L).toBeCloseTo(1, 5);
    expect(ms.R).toBeCloseTo(1, 5);
    expect(ms.T).toBeCloseTo(5772, 0);
    expect(ms.lifetime).toBeCloseTo(10, 1);
    const sun = evolveStar('sun', 'Sun', 1, 4.6, new RNG(1));
    expect(sun.kind).toBe('main');
    expect(sun.luminosity).toBeGreaterThan(0.9);
    expect(sun.luminosity).toBeLessThan(1.1);
    expect(sun.spectral.startsWith('G')).toBe(true);
  });

  it('classifies by temperature', () => {
    expect(spectralClass(35000, 'main')[0]).toBe('O');
    expect(spectralClass(3300, 'main')[0]).toBe('M');
    expect(spectralClass(1500, 'brownDwarf')[0]).toBe('L');
  });

  it('produces remnants for old massive stars', () => {
    const rng = new RNG(5);
    expect(evolveStar('a', 'a', 3, 5, rng).kind).toBe('whiteDwarf');
    expect(evolveStar('b', 'b', 12, 1, rng).kind).toBe('neutronStar');
    expect(evolveStar('c', 'c', 35, 1, rng).kind).toBe('blackHole');
    expect(evolveStar('d', 'd', 0.05, 2, rng).kind).toBe('brownDwarf');
  });

  it('white dwarfs are Earth-sized', () => {
    const r = whiteDwarfRadius(0.6) * 6.957e8;
    expect(r).toBeGreaterThan(6e6);
    expect(r).toBeLessThan(1.2e7);
  });

  it('ISCO is 3 rs for a non-spinning hole', () => {
    const rs = schwarzschildRadius(10);
    expect(iscoRadius(rs, 0) / rs).toBeCloseTo(3, 3);
    expect(iscoRadius(rs, 0.998) / rs).toBeLessThan(1);
  });

  it('IMF is dominated by red dwarfs', () => {
    const rng = new RNG(3);
    let low = 0;
    for (let i = 0; i < 5000; i++) if (sampleIMF(rng) < 0.5) low++;
    expect(low / 5000).toBeGreaterThan(0.6);
  });
});

describe('orbital mechanics', () => {
  it('solves Kepler’s equation', () => {
    for (const e of [0, 0.3, 0.9]) {
      const E = solveKepler(1.234, e);
      expect(E - e * Math.sin(E)).toBeCloseTo(1.234, 9);
    }
  });
  it('Earth year and Hohmann to Mars', () => {
    const mu = G * M_SUN;
    expect(orbitalPeriod({ a: AU, mu }) / YEAR).toBeCloseTo(1, 2);
    const h = hohmann(mu, AU, 1.524 * AU);
    expect(h.dv / 1000).toBeGreaterThan(5.4);
    expect(h.dv / 1000).toBeLessThan(5.8);
    expect(h.time / 86400).toBeGreaterThan(250);
    expect(h.time / 86400).toBeLessThan(265);
  });
  it('positions lie at the right radius', () => {
    const o = { a: AU, e: 0.2, i: 0.1, lan: 1, argp: 2, m0: 0.5, mu: G * M_SUN };
    const p = orbitPosition(o, 1e6);
    const r = Math.hypot(...p);
    expect(r).toBeGreaterThan(0.8 * AU - 1);
    expect(r).toBeLessThan(1.2 * AU + 1);
  });
});

describe('galaxy', () => {
  const g = new Galaxy(2479);
  it('is deterministic', () => {
    const a = new Galaxy(7).cell(1, 0, -2).map((s) => s.id + s.mass);
    const b = new Galaxy(7).cell(1, 0, -2).map((s) => s.id + s.mass);
    expect(a).toEqual(b);
  });
  it('has a realistic local density', () => {
    const stars = g.starsNear([0, 0, 0], 30).filter((s) => !s.anchor);
    const expected = (4 / 3) * Math.PI * 30 ** 3 * 0.0048;
    expect(stars.length).toBeGreaterThan(expected * 0.6);
    expect(stars.length).toBeLessThan(expected * 1.5);
  });
  it('builds the Halcyon start system with a station and a landable world', () => {
    const sys = g.getSystem('anchor:halcyon');
    expect(sys.station?.name).toBe('Halcyon Station');
    expect(sys.bodies.filter((b) => b.kind === 'planet').length).toBeGreaterThanOrEqual(4);
    expect(allBodies(sys.bodies).some((b) => b.landable)).toBe(true);
    expect(sys.stars[0].spectral.startsWith('K')).toBe(true);
  });
  it('pulsar anchors are active neutron stars', () => {
    const p = g.getSystem('anchor:psr-k0731').stars[0];
    expect(p.kind).toBe('neutronStar');
    expect(p.pulsar?.period).toBeCloseTo(0.0053, 6);
  });
  it('the Veil hides stars', () => {
    expect(g.extinction([0, 0, 0], [0, 2, -300])).toBeGreaterThan(10);
    expect(g.extinction([0, 0, 0], [0, 0, 300])).toBe(0);
  });
  it('planet physics is self-consistent', () => {
    for (const id of ['anchor:halcyon', 'anchor:ostrava', 'anchor:corvane']) {
      for (const b of allBodies(g.getSystem(id).bodies)) {
        if (b.kind === 'belt') continue;
        expect(b.density).toBeGreaterThan(100);
        expect(b.density).toBeLessThan(20000);
        expect(b.gravity).toBeCloseTo((G * b.mass) / b.radius ** 2, 5);
        expect(b.tSurface).toBeGreaterThan(0);
      }
    }
  });
});

describe('gravitational-wave anomaly', () => {
  const clock = defaultAnomalyClock();
  it('burst index and inverse agree', () => {
    for (const tau of [1, 50, 281, 1000]) expect(tauOfBurst(burstIndex(tau))).toBeCloseTo(tau, 6);
  });
  it('burst period at Halcyon is about a month and shrinks towards the source', () => {
    const tauH = tauObs(clock, [0, 0, 0], 0);
    expect(tauH).toBeGreaterThan(250);
    expect(burstPeriodDays(tauH)).toBeGreaterThan(25);
    expect(burstPeriodDays(tauH)).toBeLessThan(35);
    expect(burstPeriodDays(tauObs(clock, [0, 2, -270], 0))).toBeLessThan(10);
  });
  it('bursts arrive monthly at Halcyon', () => {
    const b = burstsBetween(clock, [0, 0, 0], 0, YEAR);
    expect(b.length).toBeGreaterThanOrEqual(11);
    expect(b.length).toBeLessThanOrEqual(15);
  });
  it('strain falls with distance and is detectable', () => {
    const h = burstStrain(281, 281);
    expect(h).toBeGreaterThan(1e-12);
    expect(h).toBeLessThan(1e-10);
    expect(mergerStrain(0.04)).toBeGreaterThan(1e-7);
  });
  it('antenna pattern is quadrupolar (mixed signs)', () => {
    const W: [number, number, number] = [0, 0, 1];
    const signs = new Set<number>();
    for (const p of [[1, 0, 0], [0, 1, 0], [0.7, 0.7, 0], [0.5, 0, 0.5]] as [number, number, number][]) signs.add(Math.sign(antennaPattern(p, W, 0)));
    expect(signs.has(1) && signs.has(-1)).toBe(true);
  });
  it('choir masses', () => {
    expect(CHOIR.m1 + CHOIR.m2).toBe(1.8e6);
  });
});

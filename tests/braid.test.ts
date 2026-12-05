import { Braid, fitLambda, lambdaForPct, meetings, sliceByDist } from '../src/routing/braid';
import { dur, dist } from '../src/geo';
import { lineTrack } from './mock';
import { concatTracks } from '../src/geo';
import type { LatLng, RoadClass, Track } from '../src/types';

const seg = (pts: LatLng[], kmh: number, cls: RoadClass) => lineTrack(pts, kmh, cls, cls === 'interstate' ? 'I 40' : 'US 66');
const A: LatLng = [35, -100];
const B: LatLng = [35, -99];
const C: LatLng = [35, -98];
const D: LatLng = [35, -97];
const bow = (p: LatLng, q: LatLng): LatLng[] => [p, [p[0] + 0.15, (p[1] + q[1]) / 2], q];

// Freeway A→D, and a route that leaves it between B and C for a slower bowed backroad.
const freeway = seg([A, D], 110, 'interstate');
const mixed = concatTracks(seg([A, B], 110, 'interstate'), seg(bow(B, C), 85, 'us'), seg([C, D], 110, 'interstate'));
const allBack = concatTracks(seg(bow(A, B), 85, 'us'), seg(bow(B, C), 85, 'us'), seg(bow(C, D), 85, 'us'));

describe('sliceByDist', () => {
  it('cuts with interpolated ends and rebased time', () => {
    const tr = seg([A, D], 100, 'interstate');
    const s = sliceByDist(tr, 10_000, 50_000);
    expect(dist(s)).toBeCloseTo(40_000, -1);
    expect(dur(s)).toBeCloseTo(40_000 / (100 / 3.6), 0);
    expect(s.d[0]).toBe(0);
  });
});

describe('meetings', () => {
  it('finds where two routes share road, at both ends of each shared stretch', () => {
    const m = meetings(freeway, mixed);
    expect(m).toHaveLength(4); // A..B shared, C..D shared
    const kmB = dist(seg([A, B], 1, 'us'));
    expect(m[1].da).toBeGreaterThan(kmB - 1000);
    expect(m[1].da).toBeLessThan(kmB + 1000);
  });
  it('ignores a parallel road of another kind (frontage road beside the interstate)', () => {
    const frontage = seg([[A[0] + 0.0002, A[1]], [D[0] + 0.0002, D[1]]], 80, 'us'); // ~20 m away
    expect(meetings(freeway, frontage)).toHaveLength(0);
  });
});

describe('Braid', () => {
  const br = new Braid([freeway, mixed, allBack]);
  it('is the fastest route at λ = 0 and avoids freeways as λ grows', () => {
    const p0 = br.solve(0);
    expect(p0.timeS).toBeCloseTo(dur(freeway), -1);
    const big = br.solve(50);
    expect(big.interS).toBeLessThan(5);
    let last = 0;
    for (const l of [0, 0.1, 0.3, 0.5, 1, 5, 50]) {
      const t = br.solve(l).timeS;
      expect(t).toBeGreaterThanOrEqual(last - 1e-6);
      last = t;
    }
  });
  it('switches routes stretch by stretch', () => {
    // The backroad stretches are ~35% slower: taken at λ = 0.5, not at λ = 0.2.
    expect(br.solve(0.2).pieces.every((p) => p.alt === 0)).toBe(true);
    const p = br.solve(0.5);
    const tr: Track = br.build(p);
    expect(tr.cls.filter((c) => c === 'interstate').length).toBeLessThan(5);
    expect(dur(tr)).toBeCloseTo(p.timeS, -1);
  });
  it('joins partial routes to the route they branch from', () => {
    const kmB = dist(seg([A, B], 1, 'us'));
    const kmC = dist(seg([A, C], 1, 'us'));
    const local = seg(bow(B, C), 95, 'us');
    const b = new Braid([freeway], [{ tr: local, on: 0, d0: kmB, d1: kmC }]);
    const p = b.solve(0.5);
    expect(p.pieces.map((x) => x.alt)).toEqual([0, 1, 0]);
  });
});

describe('fitLambda', () => {
  it('keeps the wanted tolerance when it fits and bisects otherwise', () => {
    const total = (l: number) => 100 + 50 * Math.min(1, l);
    expect(fitLambda(total, 0.6, 200)).toBe(0.6);
    expect(fitLambda(total, 0.6, 120)).toBeCloseTo(0.4, 3);
    expect(fitLambda(total, 0.6, 50)).toBe(0);
  });
  it('maps the slider to a tolerance', () => {
    expect(lambdaForPct(0)).toBe(0);
    expect(lambdaForPct(60)).toBeCloseTo(0.6);
    expect(lambdaForPct(100)).toBeGreaterThan(10);
    expect(lambdaForPct(90)).toBeGreaterThan(lambdaForPct(80));
  });
});

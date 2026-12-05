import { chooseBreakpoints, composeChunks, fitToBudget, smartAvoid, chunkDur, routeVia } from '../src/routing/smartAvoid';
import { dur } from '../src/geo';
import { lineTrack, mockRouter } from './mock';
import type { LatLng } from '../src/types';

const CHI: LatLng = [41.88, -87.63];
const STL: LatLng = [38.63, -90.2];

describe('chooseBreakpoints', () => {
  it('splits a ~450 km route into ~100 mi stretches', () => {
    const F = lineTrack([CHI, STL], 110, 'interstate', 'I 55');
    const b = chooseBreakpoints(F, 160_000);
    expect(b[0]).toBe(0);
    expect(b[b.length - 1]).toBe(F.pts.length - 1);
    expect(b.length).toBe(4);
  });
  it('prefers an exit near the target', () => {
    const a = lineTrack([CHI, [40.5, -89]], 110, 'interstate', 'I 55');
    const b = lineTrack([[40.5, -89], STL], 60, 'us', 'US 66');
    const F = { ...a, pts: [...a.pts, ...b.pts.slice(1)], d: [...a.d, ...b.d.slice(1).map((x) => x + a.d[a.d.length - 1])], t: [...a.t, ...b.t.slice(1).map((x) => x + a.t[a.t.length - 1])], cls: [...a.cls, ...b.cls.slice(1)], lbl: [...a.lbl, ...b.lbl.slice(1)], mode: [...a.mode, ...b.mode.slice(1)] };
    const bps = chooseBreakpoints(F, F.d[F.d.length - 1] / 2);
    expect(F.cls[bps[1] - 1]).toBe('interstate');
    expect(F.cls[bps[1]]).toBe('us');
  });
});

describe('smartAvoid', () => {
  it('takes backroads when they cost less than the tolerance', async () => {
    const r = mockRouter(() => 95); // 110 → 95 km/h ≈ +16%
    const F = await r.route([CHI, STL], false);
    const chunks = await smartAvoid(r, F, { tolerancePct: 25 });
    expect(chunks.every((c) => c.useAlt)).toBe(true);
    expect(composeChunks(chunks).mode.every((m) => m === 'backroads')).toBe(true);
  });

  it('keeps the freeway where backroads are much slower, and only there', async () => {
    // Slow in the southern half (below 40.2°N).
    const r = mockRouter((mid) => (mid[0] < 40.2 ? 55 : 95));
    const F = await r.route([CHI, STL], false);
    const chunks = await smartAvoid(r, F, { tolerancePct: 25 });
    const north = chunks.filter((c) => c.fast.pts[0][0] > 40.4);
    const south = chunks.filter((c) => c.fast.pts[0][0] < 40.1); // stretches entirely in the slow south
    expect(north.some((c) => c.useAlt)).toBe(true);
    expect(south.every((c) => !c.useAlt)).toBe(true);
  });

  it('gives roads with character a small bonus', async () => {
    const r = mockRouter(() => 89); // ≈ +23.6% on US 66: inside 15% + 10% bonus
    const F = await r.route([CHI, STL], false);
    const chunks = await smartAvoid(r, F, { tolerancePct: 15 });
    expect(chunks.every((c) => c.useAlt)).toBe(true);
    expect(chunks[0].allowPct).toBeCloseTo(25, 0);
  });

  it('zero tolerance means fastest, with no extra calls', async () => {
    const r = mockRouter();
    const F = await r.route([CHI, STL], false);
    const chunks = await smartAvoid(r, F, { tolerancePct: 0 });
    expect(chunks).toHaveLength(1);
    expect(r.calls).toBe(1);
  });

  it('splits a rejected stretch and keeps a half that qualifies', async () => {
    // One stretch: northern half fine, southern half very slow.
    const r = mockRouter((mid) => (mid[0] > 41.05 ? 100 : 70));
    const F = await r.route([CHI, [40.7, -88.5]], false);
    const chunks = await smartAvoid(r, F, { tolerancePct: 20 });
    expect(chunks.some((c) => c.split && c.useAlt)).toBe(true);
    expect(chunks.some((c) => c.split && !c.useAlt)).toBe(true);
  });
});

describe('fitToBudget', () => {
  it('reverts the costliest backroads first until the plan fits', async () => {
    const r = mockRouter((mid) => (mid[0] > 40.2 ? 100 : 90));
    const F = await r.route([CHI, STL], false);
    const chunks = await smartAvoid(r, F, { tolerancePct: 30 });
    const all = chunks.reduce((a, c) => a + chunkDur(c), 0);
    const budget = dur(F) + (all - dur(F)) * 0.4;
    const n = fitToBudget(chunks, budget);
    expect(n).toBeGreaterThan(0);
    expect(chunks.reduce((a, c) => a + chunkDur(c), 0)).toBeLessThanOrEqual(budget);
    // The northern (cheaper) stretches should be the ones kept.
    const kept = chunks.filter((c) => c.useAlt);
    expect(kept.every((c) => c.penaltyPct <= Math.min(...chunks.filter((x) => !x.useAlt && x.alt).map((x) => x.penaltyPct)))).toBe(true);
  });
});

describe('routeVia', () => {
  it('groups long via lists into requests under the limit', async () => {
    const r = mockRouter();
    const via: LatLng[] = [CHI, [41.5, -88.1], [40.9, -88.6], [40.5, -89], [39.8, -89.65], STL];
    await routeVia(r, via, true, 200_000);
    expect(r.calls).toBeGreaterThanOrEqual(3);
  });
});

import { vi } from 'vitest';
import { fitBudget, markCorridor, planTrip, routeVia } from '../src/routing/planner';
import { newTrip } from '../src/state';
import { lineTrack, mockEngine } from './mock';
import type { LatLng, Trip } from '../src/types';

const sights = {
  elements: [
    { type: 'node', id: 1, lat: 35.19, lon: -101.99, tags: { name: 'Cadillac Ranch', tourism: 'attraction', wikidata: 'Q1' } },
    { type: 'node', id: 2, lat: 36.4, lon: -105.0, tags: { name: 'Far Away Falls', natural: 'waterfall' } },
  ],
};

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => sights })));
});

// Chicago → Santa Monica along the I-55/I-44/I-40 corridor.
const CORRIDOR: LatLng[] = [[41.8781, -87.6298], [38.63, -90.2], [37.21, -93.29], [35.47, -97.52], [35.22, -101.83], [35.08, -106.65], [35.2, -111.65], [34.9, -117.02], [34.0195, -118.4912]];

function trip(days: number): Trip {
  const t = newTrip();
  t.stops = [
    { id: 'a', name: 'Chicago, IL', lat: 41.8781, lng: -87.6298 },
    { id: 'b', name: 'Santa Monica, CA', lat: 34.0195, lng: -118.4912 },
  ];
  t.settings.days = days;
  t.settings.hoursPerDay = 6;
  return t;
}

/** Mock engine whose 2-point routes follow the real interstate corridor. */
const corridorEngine = (slow = 80) => {
  const e = mockEngine(slow);
  const inner = e.route.bind(e);
  e.route = async (req) => {
    if (req.pts.length === 2 && Math.abs(req.pts[0][1] - req.pts[1][1]) > 25) return inner({ ...req, pts: CORRIDOR });
    return inner(req);
  };
  return e;
};

describe('fitBudget', () => {
  const evaluate = async (h: number) => 100 - 50 * h; // 100 s at h=0, 50 s at h=1
  it('keeps the wanted preference when it fits', async () => {
    const r = await fitBudget(evaluate, 0.2, 95);
    expect(r.highways).toBe(0.2);
    expect(r.explored).toHaveLength(1);
  });
  it('bisects towards the most avoidance that fits', async () => {
    const r = await fitBudget(evaluate, 0, 70); // exact answer h = 0.6
    expect(r.highways).toBeGreaterThanOrEqual(0.6);
    expect(r.highways).toBeLessThan(0.7);
    expect(r.explored.every((e) => e.fits === e.driveS <= 70)).toBe(true);
  });
});

describe('routeVia', () => {
  it('splits long via lists by the engine location limit', async () => {
    const e = mockEngine(80, { maxLocations: 5 });
    const via: LatLng[] = Array.from({ length: 12 }, (_, k) => [41 - k * 0.2, -88 - k * 0.3]);
    const tr = await routeVia(e, via, 0.2);
    expect(e.calls.map((c) => c.pts.length)).toEqual([5, 5, 4]);
    expect(e.calls.every((c) => c.through)).toBe(true);
    expect(tr.pts[0]).toEqual(via[0]);
  });
});

describe('markCorridor', () => {
  it('flags non-interstate points near the line as historic', () => {
    const tr = lineTrack([[35.2, -101.8], [35.2, -100]], 90, 'us', 'US 66');
    tr.cls[5] = 'interstate';
    const m = markCorridor(tr, [[35.25, -101.8], [35.25, -101.0]], 12_000);
    const k = tr.pts.findIndex((p) => p[1] > -101.4);
    expect(m.cls[k]).toBe('historic');
    expect(m.cls[5]).toBe('interstate');
    expect(m.cls[m.cls.length - 1]).toBe('us'); // past the corridor's end
  });
});

describe('planTrip', () => {
  it('routes each leg once with the wanted freeway preference when there is no budget', async () => {
    const e = corridorEngine();
    const p = await planTrip(trip(0), { engine: e });
    expect(e.calls.map((c) => c.highways)).toEqual([1, 0.4]);
    expect(p.legs[0].highways).toBe(0.4);
    expect(p.legs[0].historic).toHaveLength(0);
    expect(p.pois.map((x) => x.name)).toContain('Cadillac Ranch');
  });

  it('eases avoidance to fit a tight budget and reports what it tried', async () => {
    const e = corridorEngine(60);
    const t = trip(6); // 36 h: fastest ≈ 31 h, full avoidance ≈ 48 h
    t.settings.autoFill = false;
    const p = await planTrip(t, { engine: e });
    expect(p.highways).toBeGreaterThan(p.wantedHighways);
    expect(p.driveS).toBeLessThanOrEqual(p.budgetS!);
    expect(p.explored.length).toBeGreaterThan(1);
    expect(p.notes.join(' ')).toMatch(/eased/);
  });

  it('fills a generous budget with Route 66 through its towns', async () => {
    const p = await planTrip(trip(10), { engine: corridorEngine() });
    expect(p.legs[0].historic.map((h) => h.id)).toContain('route66');
    expect(p.legs[0].track.mode).toContain('historic');
    expect(p.driveS + p.dwellS).toBeLessThanOrEqual(p.budgetS!);
  });

  it('uses a corridor preference on engines that support it', async () => {
    const e = corridorEngine();
    e.supportsCorridors = true;
    const p = await planTrip(trip(10), { engine: e });
    const withCorr = e.calls.filter((c) => c.corridors?.length);
    expect(withCorr.length).toBeGreaterThan(0);
    // Whole leg in one search, from the first stop to the last.
    expect(withCorr[0].pts[0]).toEqual([41.8781, -87.6298]);
    expect(withCorr[0].pts[withCorr[0].pts.length - 1]).toEqual([34.0195, -118.4912]);
    expect(p.legs[0].historic[0]?.id).toBe('route66');
  });

  it('falls back to the fastest route and warns when the budget is too tight', async () => {
    const p = await planTrip(trip(2), { engine: corridorEngine() });
    expect(p.warnings[0]).toMatch(/fastest route needs/);
    expect(p.driveS).toBeCloseTo(p.fastestS, 0);
  });

  it('honours per-leg styles', async () => {
    const t = trip(0);
    t.legStyles['a>b'] = 'backroads';
    const e = corridorEngine();
    const p = await planTrip(t, { engine: e });
    expect(p.legs[0].highways).toBe(0);
  });

  it('can be cancelled', async () => {
    const c = new AbortController();
    c.abort();
    await expect(planTrip(trip(7), { engine: corridorEngine(), signal: c.signal })).rejects.toThrow(/Cancelled/);
  });
});

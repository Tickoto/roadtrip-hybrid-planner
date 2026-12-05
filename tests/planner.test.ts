import { vi } from 'vitest';
import { markCorridor, planTrip, routeLong, routeVia } from '../src/routing/planner';
import { lambdaForPct } from '../src/routing/braid';
import { freewayShare } from '../src/routing/classify';
import { RouteError } from '../src/api/engine';
import { vehicleById } from '../src/vehicles';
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
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => sights, text: async () => JSON.stringify(sights) })));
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

describe('routeLong', () => {
  it('splits a leg the service says is too long', async () => {
    const e = mockEngine();
    const inner = e.route.bind(e);
    e.route = async (req) => {
      if (Math.abs(req.pts[0][1] - req.pts[1][1]) > 12) throw new RouteError('too far', 400, 'too-long');
      return inner(req);
    };
    const tr = await routeLong(e, [40, -100], [40, -80], 1);
    expect(tr.pts[0]).toEqual([40, -100]);
    expect(tr.pts.at(-1)).toEqual([40, -80]);
    expect(e.calls.filter((c) => Math.abs(c.pts[0][1] - c.pts[1][1]) <= 12)).toHaveLength(2);
  });
});

describe('routeVia', () => {
  it('splits long via lists by the engine location limit', async () => {
    const e = mockEngine(80, { maxLocations: 5 });
    const via: LatLng[] = Array.from({ length: 12 }, (_, k) => [41 - k * 0.2, -88 - k * 0.3]);
    const tr = await routeVia(e, via, 1);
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
  const avoid = (t: Trip) => lambdaForPct(t.settings.avoidPct + vehicleById(t.settings.vehicleId).avoidBias);

  it('mixes freeway and backroad stretches from several routes when there is no budget', async () => {
    const e = corridorEngine();
    const t = trip(0);
    const p = await planTrip(t, { engine: e });
    // Fastest first, then one route per avoid level, then local refinements (if any).
    expect(e.calls.slice(0, 4).map((c) => c.highways)).toEqual([1, 0.6, 0.3, 0]);
    const leg = p.legs[0];
    expect(leg.alternatives).toBeGreaterThanOrEqual(4);
    expect(leg.junctions).toBeGreaterThan(4);
    expect(p.tolerance).toBeCloseTo(avoid(t));
    const share = freewayShare(leg.track);
    expect(share).toBeGreaterThan(0.05); // still a hybrid…
    expect(share).toBeLessThan(freewayShare(leg.fastest) - 0.2); // …with real backroads
    expect(leg.track.cls).toContain('interstate');
    expect(leg.track.cls).toContain('us');
    expect(leg.historic).toHaveLength(0);
    expect(p.pois.map((x) => x.name)).toContain('Cadillac Ranch');
  });

  it('only takes backroads that cost less than the tolerance', async () => {
    // Backroads at 40 km/h are 175% slower than the 110 km/h freeway: never worth it at +60%.
    const p = await planTrip(trip(0), { engine: corridorEngine(40) });
    expect(freewayShare(p.legs[0].track)).toBeGreaterThan(0.99);
    const all = trip(0);
    all.settings.avoidPct = 100;
    const q = await planTrip(all, { engine: corridorEngine(40) });
    expect(freewayShare(q.legs[0].track)).toBeLessThan(0.1);
  });

  it('eases the tolerance locally to fit a budget and reports what it tried', async () => {
    const t = trip(0);
    t.settings.autoFill = false;
    t.settings.avoidPct = 100;
    const free = await planTrip(t, { engine: corridorEngine(60) });
    t.settings.days = 1;
    t.settings.hoursPerDay = Math.ceil(((free.fastestS + free.driveS) / 2 / 3600) * 10) / 10; // halfway
    const e = corridorEngine(60);
    const p = await planTrip(t, { engine: e });
    expect(p.tolerance).toBeLessThan(p.wantedTolerance);
    expect(p.driveS).toBeLessThanOrEqual(p.budgetS!);
    expect(p.driveS).toBeGreaterThan(p.fastestS);
    expect(p.explored.some((x) => x.used)).toBe(true);
    expect(p.explored.some((x) => !x.fits)).toBe(true);
    expect(p.notes.join(' ')).toMatch(/eased/);
    // Fitting is local: no more requests than planning without a budget.
    expect(e.calls.length).toBeLessThanOrEqual(free.legs.reduce((a, l) => a + l.alternatives, 0) + 1);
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
    const e = corridorEngine();
    const p = await planTrip(trip(2), { engine: e });
    expect(p.warnings[0]).toMatch(/fastest route needs/);
    expect(p.driveS).toBeCloseTo(p.fastestS, 0);
    expect(e.calls.filter((c) => c.highways < 1)).toHaveLength(0);
  });

  it('honours per-leg styles', async () => {
    const t = trip(0);
    t.legStyles['a>b'] = 'backroads';
    const p = await planTrip(t, { engine: corridorEngine() });
    expect(p.legs[0].highways).toBe(0);
    expect(freewayShare(p.legs[0].track)).toBeLessThan(0.05);
    t.legStyles['a>b'] = 'interstate';
    const e = corridorEngine();
    const q = await planTrip(t, { engine: e });
    expect(e.calls.map((c) => c.highways)).toEqual([1]);
    expect(q.legs[0].track).toBe(q.legs[0].fastest);
  });

  it('can be cancelled', async () => {
    const c = new AbortController();
    c.abort();
    await expect(planTrip(trip(7), { engine: corridorEngine(), signal: c.signal })).rejects.toThrow(/Cancelled/);
  });
});

import { vi } from 'vitest';
import { planTrip } from '../src/routing/planner';
import { newTrip } from '../src/state';
import { mockRouter } from './mock';
import type { Trip } from '../src/types';

const sights = {
  elements: [
    { type: 'node', id: 1, lat: 35.19, lon: -101.99, tags: { name: 'Cadillac Ranch', tourism: 'attraction', wikidata: 'Q1' } },
    { type: 'node', id: 2, lat: 36.4, lon: -105.0, tags: { name: 'Far Away Falls', natural: 'waterfall' } },
  ],
};

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => sights })));
});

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

describe('planTrip', () => {
  it('fills a generous budget with Route 66 and stays within it', async () => {
    const p = await planTrip(trip(9), { router: mockRouter(() => 80) });
    const leg = p.legs[0];
    expect(leg.historic.map((h) => h.id)).toContain('route66');
    expect(p.driveS + p.dwellS).toBeLessThanOrEqual(p.budgetS!);
    expect(p.driveS).toBeGreaterThan(p.fastestS);
    expect(leg.track.mode).toContain('historic');
  });

  it('falls back to the fastest route and warns when the budget is too tight', async () => {
    const p = await planTrip(trip(2), { router: mockRouter() });
    expect(p.warnings[0]).toMatch(/fastest route needs/);
    expect(p.driveS).toBeCloseTo(p.fastestS, 0);
  });

  it('with no budget, routes smartly but adds no automatic detours', async () => {
    const p = await planTrip(trip(0), { router: mockRouter(() => 95) });
    expect(p.legs[0].historic).toHaveLength(0);
    expect(p.legs[0].pois).toHaveLength(0);
    expect(p.legs[0].track.mode).toContain('backroads');
    expect(p.pois.map((x) => x.name)).toContain('Cadillac Ranch');
  });

  it('honours a must-drive route even without a budget', async () => {
    const t = trip(0);
    t.settings.mustRoutes = ['route66'];
    const p = await planTrip(t, { router: mockRouter() });
    expect(p.legs[0].historic[0]?.id).toBe('route66');
  });

  it('can be cancelled', async () => {
    const c = new AbortController();
    c.abort();
    await expect(planTrip(trip(7), { router: mockRouter(), signal: c.signal })).rejects.toThrow(/Cancelled/);
  });
});

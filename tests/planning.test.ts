import { findCandidate, routeById } from '../src/routing/historic';
import { buildDays, timeBreaks } from '../src/routing/itinerary';
import { scoreEl } from '../src/routing/pois';
import { chargesForDay, energyCost } from '../src/cost';
import { decodeTrip, encodeTrip, toGpx, gmapsLink } from '../src/export';
import { newTrip, DEFAULT_SETTINGS } from '../src/state';
import { dur } from '../src/geo';
import { lineTrack } from './mock';
import type { LatLng } from '../src/types';

const route66 = routeById('route66')!;
const r66pts = route66.pts.map(([, a, b]) => [a, b] as LatLng);

describe('historic candidates', () => {
  it('finds Route 66 along a Chicago → LA trip, in travel order', () => {
    const tr = lineTrack(r66pts.filter((_, k) => k % 6 === 0).concat([r66pts[r66pts.length - 1]]), 110, 'interstate', 'I 40');
    const c = findCandidate(route66, tr, 64_000)!;
    expect(c).not.toBeNull();
    expect(c.towns[0]).toBe('Chicago');
    expect(c.towns[c.towns.length - 1]).toBe('Santa Monica');
    expect(c.spanM).toBeGreaterThan(3_000_000);
  });
  it('orients the run when travelling west to east', () => {
    const tr = lineTrack([[35.2, -101.8], [35.47, -97.5]], 110, 'interstate', 'I 40'); // Amarillo → OKC
    const c = findCandidate(route66, tr, 40_000)!;
    expect(c.towns[0]).toBe('Amarillo');
    expect(c.towns[c.towns.length - 1]).toBe('Oklahoma City');
  });
  it('ignores routes far from the trip', () => {
    const tr = lineTrack([[47.6, -122.3], [45.5, -122.7]], 110, 'interstate', 'I 5'); // Seattle → Portland
    expect(findCandidate(route66, tr, 64_000)).toBeNull();
  });
});

describe('itinerary', () => {
  it('splits driving time evenly over the days', () => {
    const tr = lineTrack([[41.88, -87.63], [34.02, -118.49]], 100, 'interstate', 'I 40');
    const breaks = timeBreaks(tr, 5);
    expect(breaks).toHaveLength(4);
    const days = buildDays(tr, breaks, [
      { name: 'Chicago', kind: 'stop', at: 0, dwellS: 0 },
      { name: 'Santa Monica', kind: 'stop', at: tr.pts.length - 1, dwellS: 0 },
    ]);
    expect(days).toHaveLength(5);
    for (const d of days) expect(d.driveS / dur(tr)).toBeCloseTo(0.2, 1);
    expect(days[0].from).toBe('Chicago');
    expect(days[4].to).toBe('Santa Monica');
  });
});

describe('pois', () => {
  it('scores national parks above viewpoints', () => {
    expect(scoreEl({ boundary: 'national_park' })!.score).toBeGreaterThan(scoreEl({ tourism: 'viewpoint' })!.score);
    expect(scoreEl({ amenity: 'restaurant', cuisine: 'diner' })!.cat).toBe('americana');
    expect(scoreEl({ shop: 'bakery' })).toBeNull();
  });
});

describe('cost', () => {
  it('computes fuel and EV energy', () => {
    expect(energyCost(300, { ...DEFAULT_SETTINGS, mpg: 30, fuelPrice: 3 }).dollars).toBeCloseTo(30);
    expect(energyCost(100, { ...DEFAULT_SETTINGS, vehicleId: 'ev', kwhPer100Mi: 30, elecPrice: 0.5 }).dollars).toBeCloseTo(15);
    expect(chargesForDay(200, 270)).toBe(0);
    expect(chargesForDay(400, 270)).toBe(1);
  });
});

describe('export', () => {
  it('round-trips a trip through a share link', () => {
    const t = newTrip();
    t.stops.push({ id: 'a', name: 'Tulsa & <Co>', lat: 36.15, lng: -95.99 });
    expect(decodeTrip(encodeTrip(t))).toEqual(t);
    expect(decodeTrip('garbage')).toBeNull();
  });
  it('writes valid-looking GPX and a Google Maps link', () => {
    const tr = lineTrack([[41.88, -87.63], [38.63, -90.2]], 100, 'us', 'US 66');
    const g = toGpx('A & B', tr, [{ name: '<Start>', lat: 41.88, lng: -87.63 }]);
    expect(g).toContain('<trkpt');
    expect(g).toContain('A &amp; B');
    expect(g).toContain('&lt;Start&gt;');
    const u = new URL(gmapsLink(tr));
    expect(u.searchParams.get('waypoints')!.split('|')).toHaveLength(8);
  });
});

describe('historic direction check', () => {
  it('does not pick a route that crosses the trip', () => {
    const grr = routeById('greatriver')!;
    // Westbound across Iowa/Illinois near Davenport–Burlington.
    const tr = lineTrack([[41.0, -87.0], [41.0, -95.0]], 110, 'interstate', 'I 80');
    expect(findCandidate(grr, tr, 64_000)).toBeNull();
  });
});

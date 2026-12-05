import type { LatLng } from '../types';
import { cacheGet, cachePut } from './cache';

export interface Place { name: string; lat: number; lng: number }

/**
 * Place search. Uses Stadia's geocoder when a key is set, otherwise Photon (komoot, free, no key).
 */
export async function geocode(text: string, stadiaKey: string): Promise<Place[]> {
  const q = text.trim();
  if (q.length < 3) return [];
  const ck = `geo:${stadiaKey ? 's' : 'p'}:${q.toLowerCase()}`;
  const hit = await cacheGet<Place[]>(ck);
  if (hit) return hit;
  let out: Place[];
  if (stadiaKey) {
    const u = new URL('https://api.stadiamaps.com/geocoding/v1/autocomplete');
    u.searchParams.set('text', q);
    u.searchParams.set('boundary.country', 'US');
    u.searchParams.set('size', '6');
    u.searchParams.set('api_key', stadiaKey);
    const j = await (await fetch(u)).json();
    out = (j.features ?? []).map((f: any) => ({ name: f.properties.label, lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
  } else {
    const u = new URL('https://photon.komoot.io/api/');
    u.searchParams.set('q', q);
    u.searchParams.set('limit', '6');
    u.searchParams.set('bbox', '-170,15,-60,72'); // US incl. Alaska & Hawaii
    const j = await (await fetch(u)).json();
    out = (j.features ?? []).map((f: any) => {
      const p = f.properties;
      const name = [p.name, p.city !== p.name ? p.city : '', p.state].filter(Boolean).join(', ');
      return { name, lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] };
    });
  }
  await cachePut(ck, out);
  return out;
}

export async function reverseGeocode(p: LatLng, stadiaKey: string): Promise<string | null> {
  try {
    if (stadiaKey) {
      const u = new URL('https://api.stadiamaps.com/geocoding/v1/reverse');
      u.searchParams.set('point.lat', String(p[0]));
      u.searchParams.set('point.lon', String(p[1]));
      u.searchParams.set('size', '1');
      u.searchParams.set('api_key', stadiaKey);
      const j = await (await fetch(u)).json();
      return j.features?.[0]?.properties?.label ?? null;
    }
    const j = await (await fetch(`https://photon.komoot.io/reverse?lat=${p[0]}&lon=${p[1]}&limit=1`)).json();
    const pr = j.features?.[0]?.properties;
    return pr ? [pr.name ?? pr.street, pr.city, pr.state].filter(Boolean).join(', ') : null;
  } catch {
    return null;
  }
}

/** Fallback stop ordering when the engine has no optimiser: nearest-insertion + 2-opt on straight lines. */
export function approxOrder(pts: LatLng[]): number[] {
  const n = pts.length;
  if (n < 4) return pts.map((_, i) => i);
  const d = (i: number, j: number) => Math.hypot(pts[i][0] - pts[j][0], (pts[i][1] - pts[j][1]) * Math.cos((pts[i][0] * Math.PI) / 180));
  const order = [0, n - 1];
  for (let k = 1; k < n - 1; k++) {
    let best = 1;
    let cost = Infinity;
    for (let p = 1; p < order.length; p++) {
      const c = d(order[p - 1], k) + d(k, order[p]) - d(order[p - 1], order[p]);
      if (c < cost) {
        cost = c;
        best = p;
      }
    }
    order.splice(best, 0, k);
  }
  for (let improved = true; improved; ) {
    improved = false;
    for (let i = 1; i < n - 2; i++)
      for (let j = i + 1; j < n - 1; j++) {
        const before = d(order[i - 1], order[i]) + d(order[j], order[j + 1]);
        const after = d(order[i - 1], order[j]) + d(order[i], order[j + 1]);
        if (after < before - 1e-12) {
          order.splice(i, j - i + 1, ...order.slice(i, j + 1).reverse());
          improved = true;
        }
      }
  }
  return order;
}

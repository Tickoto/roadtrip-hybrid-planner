import type { LatLng } from '../types';
import { cacheGet, cachePut } from './cache';

const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

export interface OsmEl {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

export async function overpass(query: string): Promise<OsmEl[]> {
  const ck = `ovp:${query}`;
  const hit = await cacheGet<OsmEl[]>(ck);
  if (hit) return hit;
  let lastErr: unknown;
  for (const url of ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
      });
      if (!res.ok) throw new Error(`Overpass ${res.status}`);
      const json = await res.json();
      const els = (json.elements ?? []) as OsmEl[];
      await cachePut(ck, els);
      return els;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

export const elPos = (e: OsmEl): LatLng | null =>
  e.lat != null && e.lon != null ? [e.lat, e.lon] : e.center ? [e.center.lat, e.center.lon] : null;

export const polyArg = (pts: LatLng[]) => pts.map(([a, b]) => `${a.toFixed(4)},${b.toFixed(4)}`).join(',');

import type { LatLng } from '../types';
import { cacheGet, cachePut } from './cache';

// Public Overpass mirrors. Any one of them can be down, overloaded or rate-limiting,
// so each query tries them in turn and remembers which ones just failed.
export const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

export interface OsmEl {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

export class OverpassHeavy extends Error {}

const badUntil = new Map<string, number>();

/** Overpass reports query timeouts and memory errors as HTTP 200 with a `remark` and no elements. */
export function overpassFailure(json: { remark?: string }): string | null {
  const r = json.remark ?? '';
  return /error|timed out|out of memory|too many/i.test(r) ? r : null;
}

/** Run an Overpass query. Never caches a failed or partial answer. `timeoutMs` bounds each mirror attempt. */
export async function overpass(query: string, timeoutMs = 40_000): Promise<OsmEl[]> {
  const ck = `ovp:${query}`;
  const hit = await cacheGet<OsmEl[]>(ck);
  if (hit) return hit;
  const now = Date.now();
  const order = [...ENDPOINTS].sort((a, b) => Number((badUntil.get(a) ?? 0) > now) - Number((badUntil.get(b) ?? 0) > now));
  let lastErr: unknown = new Error('No Overpass server answered');
  for (const url of order) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
        signal: ctl.signal,
      });
      if (!res.ok) throw new Error(`Overpass ${res.status}`);
      const text = await res.text();
      let json: { elements?: OsmEl[]; remark?: string };
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error('Overpass returned an error page');
      }
      const fail = overpassFailure(json);
      // A query that timed out will time out on the other mirrors too: let the caller split it.
      if (fail) throw /timed out|out of memory/i.test(fail) ? new OverpassHeavy(fail) : new Error(fail);
      const els = json.elements ?? [];
      await cachePut(ck, els);
      return els;
    } catch (e) {
      if (e instanceof OverpassHeavy) throw e;
      lastErr = e;
      badUntil.set(url, Date.now() + 5 * 60_000);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

export const elPos = (e: OsmEl): LatLng | null =>
  e.lat != null && e.lon != null ? [e.lat, e.lon] : e.center ? [e.center.lat, e.center.lon] : null;

export const polyArg = (pts: LatLng[]) => pts.map(([a, b]) => `${a.toFixed(4)},${b.toFixed(4)}`).join(',');

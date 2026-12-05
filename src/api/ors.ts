import type { LatLng, Router, Track } from '../types';
import { trackFromOrs } from '../routing/classify';
import { cacheGet, cachePut } from './cache';

const BASE = 'https://api.openrouteservice.org';
const MIN_GAP_MS = 1600; // free plan: 40 directions requests / minute

export class OrsError extends Error {
  constructor(message: string, public status = 0, public code = 0) {
    super(message);
  }
}

export interface OrsOptions {
  getKey: () => string;
  profile: () => 'driving-car' | 'driving-hgv';
  hgv?: () => { height: number; weight: number; length: number } | null;
  onStatus?: (msg: string) => void;
}

const QUOTA_KEY = 'rt-ors-quota';
export function quotaUsed(): number {
  try {
    const q = JSON.parse(localStorage.getItem(QUOTA_KEY) || '{}');
    return q.day === new Date().toDateString() ? q.n : 0;
  } catch {
    return 0;
  }
}
function bumpQuota() {
  try {
    localStorage.setItem(QUOTA_KEY, JSON.stringify({ day: new Date().toDateString(), n: quotaUsed() + 1 }));
  } catch {
    /* ignore */
  }
}

const round = (p: LatLng): [number, number] => [Math.round(p[1] * 1e5) / 1e5, Math.round(p[0] * 1e5) / 1e5];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class OrsClient implements Router {
  private chain: Promise<unknown> = Promise.resolve();
  private last = 0;
  constructor(private o: OrsOptions) {}

  /** Serialise network calls and keep under the per-minute limit. */
  private throttle<T>(fn: () => Promise<T>): Promise<T> {
    const run = async () => {
      const wait = this.last + MIN_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      this.last = Date.now();
      return fn();
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => undefined);
    return p;
  }

  private async post(path: string, body: unknown, attempt = 0): Promise<any> {
    const key = this.o.getKey();
    if (!key) throw new OrsError('Add your free OpenRouteService API key in Settings first.', 401);
    const res = await fetch(BASE + path, {
      method: 'POST',
      headers: { Authorization: key, 'Content-Type': 'application/json', Accept: 'application/json, application/geo+json' },
      body: JSON.stringify(body),
    });
    bumpQuota();
    if (res.status === 429 && attempt < 3) {
      this.o.onStatus?.('OpenRouteService rate limit reached: waiting a minute…');
      await sleep(61000);
      return this.post(path, body, attempt + 1);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = json?.error?.message || json?.error || res.statusText || 'Request failed';
      if (res.status === 401 || res.status === 403) throw new OrsError('OpenRouteService rejected the API key. Check it in Settings.', res.status);
      throw new OrsError(String(msg), res.status, json?.error?.code ?? 0);
    }
    return json;
  }

  async route(pts: LatLng[], avoidHighways: boolean): Promise<Track> {
    const profile = this.o.profile();
    const options: Record<string, unknown> = {};
    if (avoidHighways) options.avoid_features = ['highways'];
    const hgv = profile === 'driving-hgv' ? this.o.hgv?.() : null;
    if (hgv) {
      options.vehicle_type = 'hgv';
      options.profile_params = { restrictions: hgv };
    }
    const body = {
      coordinates: pts.map(round),
      instructions: true,
      extra_info: ['waycategory'],
      radiuses: pts.map(() => -1), // -1 = largest snapping radius the server allows
      ...(Object.keys(options).length ? { options } : {}),
    };
    const ck = `dir:${profile}:${JSON.stringify(body)}`;
    let json = await cacheGet<any>(ck);
    if (!json) {
      json = await this.throttle(() => this.post(`/v2/directions/${profile}/geojson`, body));
      await cachePut(ck, json);
    }
    const f = json?.features?.[0];
    if (!f) throw new OrsError('No route found.');
    return trackFromOrs(f);
  }

  async geocode(text: string): Promise<{ name: string; lat: number; lng: number }[]> {
    const key = this.o.getKey();
    if (!key || text.trim().length < 3) return [];
    const ck = `geo:${text.trim().toLowerCase()}`;
    let json = await cacheGet<any>(ck);
    if (!json) {
      const u = new URL(BASE + '/geocode/autocomplete');
      u.searchParams.set('api_key', key);
      u.searchParams.set('text', text);
      u.searchParams.set('boundary.country', 'US');
      u.searchParams.set('size', '6');
      const res = await fetch(u);
      if (!res.ok) throw new OrsError('Place search failed', res.status);
      json = await res.json();
      await cachePut(ck, json);
    }
    return (json.features ?? []).map((f: any) => ({
      name: f.properties.label as string,
      lng: f.geometry.coordinates[0] as number,
      lat: f.geometry.coordinates[1] as number,
    }));
  }

  async reverse(p: LatLng): Promise<string | null> {
    const key = this.o.getKey();
    if (!key) return null;
    const u = new URL(BASE + '/geocode/reverse');
    u.searchParams.set('api_key', key);
    u.searchParams.set('point.lat', String(p[0]));
    u.searchParams.set('point.lon', String(p[1]));
    u.searchParams.set('size', '1');
    u.searchParams.set('layers', 'locality,neighbourhood,venue,street');
    try {
      const res = await fetch(u);
      if (!res.ok) return null;
      const j = await res.json();
      return (j.features?.[0]?.properties?.label as string) ?? null;
    } catch {
      return null;
    }
  }

  /** Best visiting order for the middle stops; first and last stay put. Returns indices of the input. */
  async optimizeOrder(pts: LatLng[]): Promise<number[]> {
    if (pts.length < 4) return pts.map((_, i) => i);
    const body = {
      jobs: pts.slice(1, -1).map((p, i) => ({ id: i + 1, location: round(p) })),
      vehicles: [{ id: 1, profile: this.o.profile(), start: round(pts[0]), end: round(pts[pts.length - 1]) }],
    };
    const json = await this.throttle(() => this.post('/optimization', body));
    const order: number[] = (json.routes?.[0]?.steps ?? []).filter((s: any) => s.type === 'job').map((s: any) => s.job as number);
    if (order.length !== pts.length - 2) throw new OrsError('Could not optimise this trip.');
    return [0, ...order, pts.length - 1];
  }
}

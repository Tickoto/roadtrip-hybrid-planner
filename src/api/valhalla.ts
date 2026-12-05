import type { LatLng, Track } from '../types';
import { concatTracks } from '../geo';
import { trackFromSteps, type Step } from '../routing/classify';
import { decodePolyline } from './polyline';
import { cacheGet, cachePut } from './cache';
import { bumpQuota, r5, RouteError, sleep, Throttle, type Engine, type RouteReq } from './engine';

const BASE = 'https://api.stadiamaps.com';

export interface ValhallaVehicle {
  costing: 'auto' | 'truck' | 'motorcycle';
  truck?: { height: number; width: number; length: number; weight: number };
}

interface VManeuver { begin_shape_index: number; end_shape_index: number; time: number; street_names?: string[] }
interface VLeg { shape: string; maneuvers: VManeuver[] }

/** Parse a Valhalla /route response into a single Track. */
export function trackFromValhalla(json: { trip: { legs: VLeg[] } }): Track {
  return concatTracks(
    ...json.trip.legs.map((leg) => {
      const pts = decodePolyline(leg.shape, 6);
      const steps: Step[] = leg.maneuvers.map((m) => ({
        a: m.begin_shape_index,
        b: m.end_shape_index,
        time: m.time,
        name: (m.street_names ?? []).join(', '),
      }));
      return trackFromSteps(pts, steps);
    }),
  );
}

export function valhallaBody(req: RouteReq, v: ValhallaVehicle) {
  const n = req.pts.length;
  const opts: Record<string, unknown> = { use_highways: Math.round(Math.min(1, Math.max(0, req.highways)) * 100) / 100 };
  if (v.costing === 'truck' && v.truck) Object.assign(opts, v.truck);
  return {
    locations: req.pts.map((p, k) => ({ lat: r5(p[0]), lon: r5(p[1]), type: k === 0 || k === n - 1 || !req.through ? 'break' : 'through' })),
    costing: v.costing,
    costing_options: { [v.costing]: opts },
    directions_options: { units: 'kilometers' },
  };
}

export class ValhallaEngine implements Engine {
  id = 'valhalla' as const;
  label = 'Valhalla (Stadia Maps)';
  maxLocations = 20;
  supportsCorridors = false;
  // use_highways is nearly all-or-nothing: ≥0.38 keeps the freeway, ≤0.23 drops it entirely. The
  // levels in between give partial mixes whose exact split depends on the route.
  avoidLevels = [0.36, 0.3, 0.2];
  private throttle = new Throttle(250);

  constructor(private key: () => string, private vehicle: () => ValhallaVehicle, private onStatus?: (m: string) => void) {}

  private async post(path: string, body: unknown, attempt = 0): Promise<any> {
    const key = this.key();
    if (!key) throw new RouteError('Add your free Stadia Maps API key in Settings first.', 401);
    const res = await fetch(`${BASE}${path}?api_key=${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    bumpQuota();
    if (res.status === 429 && attempt < 3) {
      this.onStatus?.('Stadia rate limit reached: waiting a few seconds…');
      await sleep(5000 * (attempt + 1));
      return this.post(path, body, attempt + 1);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) throw new RouteError('Stadia Maps rejected the API key. Check it in Settings.', res.status);
      const msg = String(json?.error ?? res.statusText ?? 'Routing failed');
      if (/distance/i.test(msg)) throw new RouteError('That leg is longer than the routing service allows. Add a stop in between.', res.status, 'too-long');
      throw new RouteError(msg, res.status);
    }
    return json;
  }

  async route(req: RouteReq): Promise<Track> {
    const body = valhallaBody(req, this.vehicle());
    const ck = `vh:${JSON.stringify(body)}`;
    let json = await cacheGet<any>(ck);
    if (!json) {
      json = await this.throttle.run(() => this.post('/route/v1', body));
      await cachePut(ck, json);
    }
    if (!json?.trip?.legs?.length) throw new RouteError('No route found.');
    return trackFromValhalla(json);
  }

  async optimizeOrder(pts: LatLng[]): Promise<number[]> {
    const v = this.vehicle();
    const json = await this.throttle.run(() =>
      this.post('/optimized_route/v1', { locations: pts.map((p) => ({ lat: r5(p[0]), lon: r5(p[1]) })), costing: v.costing }),
    );
    const order: number[] = (json.trip?.locations ?? []).map((l: { original_index: number }) => l.original_index);
    if (order.length !== pts.length) throw new RouteError('Could not optimise this trip.');
    return order;
  }
}

import type { LatLng, Track } from '../types';
import { trackFromSteps, type Step } from '../routing/classify';
import { cacheGet, cachePut } from './cache';
import { bumpQuota, r5, RouteError, sleep, Throttle, type Engine, type RouteReq } from './engine';

/** Freeway preference 0..1 → GraphHopper priority multiplier for motorways. */
export const motorwayFactor = (highways: number) => Math.max(0.03, Math.min(1, highways) ** 2);

/**
 * Rectangles around each segment of a polyline, `halfW` metres either side and overlapping at the
 * joints. Separate features keep every polygon simple and valid, whatever the polyline does.
 */
export function corridorFeatures(line: LatLng[], halfW: number, prefix: string) {
  const feats: { type: 'Feature'; id: string; properties: Record<string, never>; geometry: { type: 'Polygon'; coordinates: number[][][] } }[] = [];
  for (let k = 0; k < line.length - 1; k++) {
    const [a, b] = [line[k], line[k + 1]];
    const lat0 = ((a[0] + b[0]) / 2) * (Math.PI / 180);
    const mx = 111_320 * Math.cos(lat0); // metres per degree of longitude
    const my = 110_540;
    const dx = (b[1] - a[1]) * mx;
    const dy = (b[0] - a[0]) * my;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    // Extend each end by halfW so neighbours overlap, then offset sideways.
    const ax = -ux * halfW, ay = -uy * halfW, bx = ux * halfW, by = uy * halfW;
    const nx = -uy * halfW, ny = ux * halfW;
    const pt = (base: LatLng, ex: number, ey: number, sx: number, sy: number) => [
      Math.round((base[1] + (ex + sx) / mx) * 1e5) / 1e5,
      Math.round((base[0] + (ey + sy) / my) * 1e5) / 1e5,
    ];
    const ring = [pt(a, ax, ay, nx, ny), pt(b, bx, by, nx, ny), pt(b, bx, by, -nx, -ny), pt(a, ax, ay, -nx, -ny)];
    ring.push(ring[0]);
    feats.push({ type: 'Feature', id: `${prefix}${k}`, properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } });
  }
  return feats;
}

export function customModel(req: RouteReq, curvy: boolean) {
  const priority: { if?: string; else_if?: string; multiply_by: string }[] = [];
  const feats = (req.corridors ?? []).flatMap((line, c) => corridorFeatures(line, 12_000, `h${c}_`));
  if (feats.length) {
    const inside = feats.map((f) => `in_${f.id}`).join(' || ');
    // Inside a historic corridor: take the old road, not the interstate that replaced it.
    priority.push({ if: `(${inside}) && road_class == MOTORWAY`, multiply_by: '0.1' });
    priority.push({ if: `!(${inside})`, multiply_by: '0.6' });
  }
  priority.push({ if: 'road_class == MOTORWAY', multiply_by: motorwayFactor(req.highways).toFixed(3) });
  if (req.highways < 0.8) priority.push({ if: 'road_class == TRUNK', multiply_by: Math.max(0.3, req.highways).toFixed(2) });
  if (curvy) priority.push({ if: 'curvature > 0.95', multiply_by: '0.8' });
  const model: Record<string, unknown> = { priority };
  if (feats.length) model.areas = { type: 'FeatureCollection', features: feats };
  return model;
}

interface GhInstr { interval: [number, number]; time: number; street_name?: string; street_ref?: string }
interface GhPath {
  points: { coordinates: [number, number][] };
  instructions: GhInstr[];
  details?: { road_class?: [number, number, string][]; street_ref?: [number, number, string][] };
}

export function trackFromGraphHopper(path: GhPath): Track {
  const pts: LatLng[] = path.points.coordinates.map(([lng, lat]) => [lat, lng]);
  const motor = new Array(pts.length).fill(false);
  for (const [a, b, v] of path.details?.road_class ?? []) if (v === 'motorway') for (let k = a; k < b; k++) motor[k] = true;
  const refAt = new Array<string>(pts.length).fill('');
  for (const [a, b, v] of path.details?.street_ref ?? []) if (v) for (let k = a; k < b; k++) refAt[k] = v;
  const steps: Step[] = path.instructions.map((i) => ({
    a: i.interval[0],
    b: i.interval[1],
    time: i.time / 1000,
    name: [i.street_ref || refAt[i.interval[0]], i.street_name].filter(Boolean).join(', '),
  }));
  return trackFromSteps(pts, steps, motor);
}

export class GraphHopperEngine implements Engine {
  id = 'graphhopper' as const;
  label = 'GraphHopper';
  maxLocations = 5;
  supportsCorridors = true;
  avoidLevels = [0.6, 0.35, 0.1];
  private throttle = new Throttle(300);
  private curvyOk = true;

  constructor(
    private cfg: () => { url: string; key: string; profile: string; curvy: boolean },
    private onStatus?: (m: string) => void,
  ) {}

  private async post(body: unknown, attempt = 0): Promise<any> {
    const c = this.cfg();
    const url = `${c.url.replace(/\/$/, '')}/route${c.key ? `?key=${encodeURIComponent(c.key)}` : ''}`;
    let res: Response;
    try {
      res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      throw new RouteError(`Can't reach GraphHopper at ${c.url}. Is it running, with CORS enabled?`);
    }
    bumpQuota();
    if (res.status === 429 && attempt < 3) {
      this.onStatus?.('GraphHopper rate limit reached: waiting…');
      await sleep(10000 * (attempt + 1));
      return this.post(body, attempt + 1);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) throw new RouteError('GraphHopper rejected the API key. Check it in Settings.', 401);
      throw new RouteError(String(json?.message ?? res.statusText ?? 'Routing failed'), res.status);
    }
    return json;
  }

  async route(req: RouteReq): Promise<Track> {
    const c = this.cfg();
    const build = (curvy: boolean) => ({
      points: req.pts.map((p) => [r5(p[1]), r5(p[0])]),
      profile: c.profile || 'car',
      points_encoded: false,
      instructions: true,
      details: ['road_class', 'street_ref'],
      'ch.disable': true,
      custom_model: customModel(req, curvy),
    });
    let body = build(c.curvy && this.curvyOk);
    const ck = `gh:${c.url}:${JSON.stringify(body)}`;
    let json = await cacheGet<any>(ck);
    if (!json) {
      try {
        json = await this.throttle.run(() => this.post(body));
      } catch (e) {
        // Servers without the curvature value reject the model: retry once without it.
        if (!/curvature/i.test((e as Error).message) || !this.curvyOk) throw e;
        this.curvyOk = false;
        body = build(false);
        json = await this.throttle.run(() => this.post(body));
      }
      await cachePut(ck, json);
    }
    const path = json?.paths?.[0];
    if (!path) throw new RouteError('No route found.');
    return trackFromGraphHopper(path);
  }
}

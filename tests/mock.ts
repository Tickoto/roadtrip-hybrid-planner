import type { LatLng, RoadClass, Track } from '../src/types';
import type { Engine, RouteReq } from '../src/api/engine';
import { buildTrack, hav } from '../src/geo';

/** Straight-line track between points, densified every ~2 km, at a fixed speed. */
export function lineTrack(pts: LatLng[], kmh: number, cls: RoadClass, lbl: string): Track {
  const dense: LatLng[] = [pts[0]];
  for (let k = 1; k < pts.length; k++) {
    const n = Math.max(1, Math.round(hav(pts[k - 1], pts[k]) / 2000));
    for (let s = 1; s <= n; s++) {
      dense.push([pts[k - 1][0] + ((pts[k][0] - pts[k - 1][0]) * s) / n, pts[k - 1][1] + ((pts[k][1] - pts[k - 1][1]) * s) / n]);
    }
  }
  const segDur = dense.slice(1).map((p, k) => hav(dense[k], p) / (kmh / 3.6));
  return buildTrack(dense, segDur, dense.map(() => cls), dense.map(() => lbl));
}

/**
 * A fake engine where the freeway preference h sets the share of each route on the interstate
 * (110 km/h); the rest runs on US 66 at `slowKmh`. Time therefore falls steadily as h rises.
 */
export function mockEngine(slowKmh = 80, extra: Partial<Engine> = {}): Engine & { calls: RouteReq[] } {
  const e = {
    id: 'valhalla' as const,
    label: 'Mock',
    maxLocations: 20,
    supportsCorridors: false,
    calls: [] as RouteReq[],
    async route(req: RouteReq) {
      e.calls.push(req);
      const h = Math.max(0, Math.min(1, req.highways));
      const tr = lineTrack(req.pts, 1 / (h / 110 + (1 - h) / slowKmh), 'us', 'US 66');
      const cut = Math.round(tr.pts.length * h);
      for (let k = 0; k < cut; k++) {
        tr.cls[k] = 'interstate';
        tr.lbl[k] = 'I 40';
      }
      return tr;
    },
    ...extra,
  };
  return e;
}

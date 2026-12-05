import type { LatLng, RoadClass, Router, Track } from '../src/types';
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
 * Fast routes are interstate at 110 km/h; avoid-highway routes run at `slowKmh(midpoint)` on US 66.
 */
export function mockRouter(slowKmh: (mid: LatLng) => number = () => 85): Router & { calls: number } {
  const r = {
    calls: 0,
    async route(pts: LatLng[], avoid: boolean) {
      r.calls++;
      if (!avoid) return lineTrack(pts, 110, 'interstate', 'I 55');
      const mid: LatLng = [(pts[0][0] + pts[pts.length - 1][0]) / 2, (pts[0][1] + pts[pts.length - 1][1]) / 2];
      return lineTrack(pts, slowKmh(mid), 'us', 'US 66');
    },
  };
  return r;
}

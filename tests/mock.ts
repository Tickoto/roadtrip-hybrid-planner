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

/** Deterministic per-block value in [0, 1). */
const blockU = (b: number) => {
  const x = Math.sin(b * 12.9898 + 4.1) * 43758.5453;
  return x - Math.floor(x);
};

/**
 * A fake engine shaped like a real one. Routes follow the straight line between the points,
 * cut into ~100 km blocks. With freeway preference h, a block stays on the interstate (110 km/h)
 * unless blockU(block) < 1 − h; then it bows 3–50 km north (fixed per block) on US 66 at `slowKmh`, rejoining the
 * interstate at the block's ends. So different h give different routes that share road, as real
 * alternatives do, and lower h means more (nested) backroad blocks.
 */
export function mockEngine(slowKmh = 80, extra: Partial<Engine> = {}): Engine & { calls: RouteReq[] } {
  const e = {
    id: 'valhalla' as const,
    label: 'Mock',
    maxLocations: 20,
    supportsCorridors: false,
    avoidLevels: [0.6, 0.3, 0],
    calls: [] as RouteReq[],
    async route(req: RouteReq) {
      e.calls.push(req);
      const h = Math.max(0, Math.min(1, req.highways));
      const base = lineTrack(req.pts, 110, 'interstate', 'I 40');
      const BLOCK = 100_000;
      const pts: LatLng[] = [];
      const segDur: number[] = [];
      const cls: RoadClass[] = [];
      const lbl: string[] = [];
      for (let k = 0; k < base.pts.length; k++) {
        // Blocks are anchored to absolute position so overlapping requests agree.
        const [la, ln] = base.pts[k];
        const along = ln * 85_000; // east-west metres, roughly
        const b = Math.floor(along / BLOCK);
        const f = along / BLOCK - b;
        const back = blockU(b) < 1 - h;
        pts.push(back ? [la + (0.03 + 0.4 * blockU(b + 1000)) * Math.sin(Math.PI * f), ln] : [la, ln]);
        cls.push(back ? 'us' : 'interstate');
        lbl.push(back ? 'US 66' : 'I 40');
      }
      for (let k = 1; k < pts.length; k++) segDur.push(hav(pts[k - 1], pts[k]) / ((cls[k - 1] === 'interstate' ? 110 : slowKmh) / 3.6));
      return buildTrack(pts, segDur, cls, lbl);
    },
    ...extra,
  };
  return e;
}

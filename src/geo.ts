import type { LatLng, PieceMode, RoadClass, Track } from './types';

const R = 6371008.8;
const rad = (x: number) => (x * Math.PI) / 180;

export function hav(a: LatLng, b: LatLng): number {
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export const M_PER_MI = 1609.344;
export const mi = (m: number) => m / M_PER_MI;
export const hrs = (s: number) => s / 3600;

export function emptyTrack(): Track {
  return { pts: [], d: [], t: [], cls: [], lbl: [], mode: [] };
}

export const dist = (tr: Track) => (tr.d.length ? tr.d[tr.d.length - 1] : 0);
export const dur = (tr: Track) => (tr.t.length ? tr.t[tr.t.length - 1] : 0);

/** Points i..j inclusive, with cumulative values rebased to zero. */
export function sliceTrack(tr: Track, i: number, j: number): Track {
  const d0 = tr.d[i];
  const t0 = tr.t[i];
  return {
    pts: tr.pts.slice(i, j + 1),
    d: tr.d.slice(i, j + 1).map((x) => x - d0),
    t: tr.t.slice(i, j + 1).map((x) => x - t0),
    cls: tr.cls.slice(i, j + 1),
    lbl: tr.lbl.slice(i, j + 1),
    mode: tr.mode.slice(i, j + 1),
  };
}

/** Join tracks end to end. Small gaps (snapping offsets) are bridged at 50 km/h. */
export function concatTracks(...parts: Track[]): Track {
  const out = emptyTrack();
  for (const p of parts) {
    if (!p.pts.length) continue;
    let start = 0;
    let dOff = 0;
    let tOff = 0;
    if (out.pts.length) {
      const last = out.pts[out.pts.length - 1];
      const gap = hav(last, p.pts[0]);
      dOff = dist(out) + gap;
      tOff = dur(out) + gap / (50 / 3.6);
      if (gap < 1) {
        // Shared joint: the segment leaving it belongs to the new part.
        start = 1;
        const L = out.pts.length - 1;
        out.cls[L] = p.cls[0];
        out.lbl[L] = p.lbl[0];
        out.mode[L] = p.mode[0];
      }
    }
    for (let k = start; k < p.pts.length; k++) {
      out.pts.push(p.pts[k]);
      out.d.push(p.d[k] + dOff);
      out.t.push(p.t[k] + tOff);
      out.cls.push(p.cls[k]);
      out.lbl.push(p.lbl[k]);
      out.mode.push(p.mode[k]);
    }
  }
  return out;
}

/** Replace points i..j of `tr` with `mid` (whose ends should sit near tr[i] and tr[j]). */
export function spliceTrack(tr: Track, i: number, j: number, mid: Track): Track {
  return concatTracks(sliceTrack(tr, 0, i), mid, sliceTrack(tr, j, tr.pts.length - 1));
}

export function withMode(tr: Track, mode: PieceMode): Track {
  return { ...tr, mode: tr.mode.map(() => mode) };
}

function bsearch(arr: number[], v: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (arr[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}
export const indexAtDist = (tr: Track, m: number) => bsearch(tr.d, m);
export const indexAtTime = (tr: Track, s: number) => bsearch(tr.t, s);

export function nearestIndex(tr: Track, p: LatLng): { idx: number; m: number } {
  let best = 0;
  let bestM = Infinity;
  for (let k = 0; k < tr.pts.length; k++) {
    const m = hav(tr.pts[k], p);
    if (m < bestM) {
      bestM = m;
      best = k;
    }
  }
  return { idx: best, m: bestM };
}

/** Seconds and metres spent on each road class. */
export function mixByClass(tr: Track, i = 0, j = tr.pts.length - 1) {
  const t: Record<RoadClass, number> = { interstate: 0, us: 0, state: 0, historic: 0, local: 0 };
  const d: Record<RoadClass, number> = { interstate: 0, us: 0, state: 0, historic: 0, local: 0 };
  for (let k = i; k < j; k++) {
    t[tr.cls[k]] += tr.t[k + 1] - tr.t[k];
    d[tr.cls[k]] += tr.d[k + 1] - tr.d[k];
  }
  return { t, d };
}

/** Keep a point every `stepM` metres (plus ends). */
export function samplePts(tr: Track, stepM: number): LatLng[] {
  if (!tr.pts.length) return [];
  const out: LatLng[] = [tr.pts[0]];
  let next = stepM;
  for (let k = 1; k < tr.pts.length - 1; k++) {
    if (tr.d[k] >= next) {
      out.push(tr.pts[k]);
      next = tr.d[k] + stepM;
    }
  }
  out.push(tr.pts[tr.pts.length - 1]);
  return out;
}

/** Contiguous runs of identical class+mode, for drawing. */
export function runs(tr: Track): { cls: RoadClass; mode: PieceMode; pts: LatLng[]; i: number; j: number }[] {
  const out: { cls: RoadClass; mode: PieceMode; pts: LatLng[]; i: number; j: number }[] = [];
  let s = 0;
  for (let k = 1; k <= tr.pts.length - 1; k++) {
    const end = k === tr.pts.length - 1;
    if (end || tr.cls[k] !== tr.cls[s] || tr.mode[k] !== tr.mode[s]) {
      out.push({ cls: tr.cls[s], mode: tr.mode[s], pts: tr.pts.slice(s, k + 1), i: s, j: k });
      s = k;
    }
  }
  return out;
}

/** Build a Track from points and per-point segment info, with times from given segment durations. */
export function buildTrack(
  pts: LatLng[],
  segDur: number[],
  cls: RoadClass[],
  lbl: string[],
  mode: PieceMode = 'freeway',
): Track {
  const d = [0];
  const t = [0];
  for (let k = 1; k < pts.length; k++) {
    d.push(d[k - 1] + hav(pts[k - 1], pts[k]));
    t.push(t[k - 1] + segDur[k - 1]);
  }
  return { pts, d, t, cls, lbl, mode: pts.map(() => mode) };
}

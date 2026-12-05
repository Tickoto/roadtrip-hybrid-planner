import type { LatLng, Track } from '../types';
import { concatTracks, dur, emptyTrack } from '../geo';

/**
 * Hybrid routing by "braiding" whole-route alternatives.
 *
 * Valhalla's freeway preference is a cliff, not a dial: a whole route is either all freeway
 * or all backroads. So instead of trusting one setting, each leg is routed several times
 * (fastest + a few freeway-avoiding versions). Where those routes run along the same road
 * they "meet", and a car can switch from one to another there. The best hybrid is the cheapest
 * path through that braid, where a second on the interstate costs (1 + λ) seconds: a backroad
 * stretch wins whenever it is at most λ (e.g. 60%) slower than the freeway stretch it replaces.
 */

export interface Piece { alt: number; d0: number; d1: number }
export interface BraidPath { pieces: Piece[]; timeS: number; interS: number }

interface Node { alt: number; d: number }
interface Edge { to: number; alt: number; d0: number; d1: number; t: number; i: number }

const RAD = Math.PI / 180;

/** Cumulative seconds spent on interstates, per point. */
export function interstateCum(tr: Track): number[] {
  const out = [0];
  for (let k = 1; k < tr.pts.length; k++) out.push(out[k - 1] + (tr.cls[k - 1] === 'interstate' ? tr.t[k] - tr.t[k - 1] : 0));
  return out;
}

/** Linear interpolation of a per-point array at distance `m` along the track. */
export function valueAt(tr: Track, arr: number[], m: number): number {
  const d = tr.d;
  if (m <= 0 || d.length < 2) return arr[0] ?? 0;
  if (m >= d[d.length - 1]) return arr[arr.length - 1];
  let lo = 0;
  let hi = d.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (d[mid] <= m) lo = mid;
    else hi = mid;
  }
  const f = d[hi] === d[lo] ? 0 : (m - d[lo]) / (d[hi] - d[lo]);
  return arr[lo] + (arr[hi] - arr[lo]) * f;
}

function pointAt(tr: Track, m: number): { p: LatLng; k: number } {
  const d = tr.d;
  let lo = 0;
  let hi = d.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (d[mid] <= m) lo = mid;
    else hi = mid;
  }
  const f = d[hi] === d[lo] ? 0 : Math.max(0, Math.min(1, (m - d[lo]) / (d[hi] - d[lo])));
  const a = tr.pts[lo];
  const b = tr.pts[hi];
  return { p: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], k: lo };
}

/** The part of a track between two distances, with interpolated ends, rebased to zero. */
export function sliceByDist(tr: Track, d0: number, d1: number): Track {
  const out = emptyTrack();
  if (tr.pts.length < 2 || d1 <= d0) return out;
  const total = tr.d[tr.d.length - 1];
  d0 = Math.max(0, d0);
  d1 = Math.min(total, d1);
  const push = (p: LatLng, d: number, k: number) => {
    out.pts.push(p);
    out.d.push(d - d0);
    out.t.push(valueAt(tr, tr.t, d) - valueAt(tr, tr.t, d0));
    out.cls.push(tr.cls[k]);
    out.lbl.push(tr.lbl[k]);
    out.mode.push(tr.mode[k]);
  };
  const s = pointAt(tr, d0);
  push(s.p, d0, s.k);
  for (let k = s.k + 1; k < tr.pts.length && tr.d[k] < d1; k++) if (tr.d[k] > d0) push(tr.pts[k], tr.d[k], k);
  const e = pointAt(tr, d1);
  push(e.p, d1, Math.min(e.k, tr.pts.length - 2));
  return out;
}

// ---- finding where two routes share road ----

interface Seg { a: LatLng; b: LatLng; d: number; len: number; inter: boolean }

function segments(tr: Track): Seg[] {
  const out: Seg[] = [];
  for (let k = 0; k < tr.pts.length - 1; k++) {
    const len = tr.d[k + 1] - tr.d[k];
    if (len > 0) out.push({ a: tr.pts[k], b: tr.pts[k + 1], d: tr.d[k], len, inter: tr.cls[k] === 'interstate' });
  }
  return out;
}

const CELL = 0.01; // ~1 km

function segGrid(segs: Seg[]): Map<string, Seg[]> {
  const g = new Map<string, Seg[]>();
  for (const s of segs) {
    const la0 = Math.floor(Math.min(s.a[0], s.b[0]) / CELL);
    const la1 = Math.floor(Math.max(s.a[0], s.b[0]) / CELL);
    const ln0 = Math.floor(Math.min(s.a[1], s.b[1]) / CELL);
    const ln1 = Math.floor(Math.max(s.a[1], s.b[1]) / CELL);
    if ((la1 - la0 + 1) * (ln1 - ln0 + 1) > 400) continue; // absurdly long straight segment
    for (let i = la0; i <= la1; i++)
      for (let j = ln0; j <= ln1; j++) {
        const k = `${i},${j}`;
        (g.get(k) ?? g.set(k, []).get(k)!).push(s);
      }
  }
  return g;
}

/** Distance (m) from p to segment s, and the distance along the route of the closest point. */
function project(p: LatLng, s: Seg): { m: number; d: number } {
  const kx = 111_320 * Math.cos(p[0] * RAD);
  const ky = 110_540;
  const ax = (s.a[1] - p[1]) * kx;
  const ay = (s.a[0] - p[0]) * ky;
  const bx = (s.b[1] - p[1]) * kx;
  const by = (s.b[0] - p[0]) * ky;
  const vx = bx - ax;
  const vy = by - ay;
  const vv = vx * vx + vy * vy;
  const f = vv ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / vv)) : 0;
  const x = ax + vx * f;
  const y = ay + vy * f;
  return { m: Math.hypot(x, y), d: s.d + s.len * f };
}

/**
 * Places where routes a and b run along the same road: the start and end of every shared
 * stretch, as distances along each. A shared stretch must be the same kind of road on both
 * (so a frontage road beside an interstate never counts) and at least `minRunM` long.
 */
export function meetings(a: Track, b: Track, opts: { step?: number; tol?: number; minRunM?: number } = {}): { da: number; db: number }[] {
  const step = opts.step ?? 200;
  const tol = opts.tol ?? 45;
  const minRun = opts.minRunM ?? 500;
  const grid = segGrid(segments(b));
  const total = a.d[a.d.length - 1] ?? 0;
  const out: { da: number; db: number }[] = [];
  let run: { da0: number; db0: number; da1: number; db1: number } | null = null;
  const close = () => {
    if (run && run.da1 - run.da0 >= minRun) {
      out.push({ da: run.da0, db: run.db0 });
      out.push({ da: run.da1, db: run.db1 });
    }
    run = null;
  };
  for (let m = 0; m <= total + 1; m += step) {
    const dm = Math.min(m, total);
    const { p, k } = pointAt(a, dm);
    const inter = a.cls[k] === 'interstate';
    let best: { m: number; d: number } | null = null;
    const ci = Math.floor(p[0] / CELL);
    const cj = Math.floor(p[1] / CELL);
    for (let i = ci - 1; i <= ci + 1; i++)
      for (let j = cj - 1; j <= cj + 1; j++)
        for (const s of grid.get(`${i},${j}`) ?? []) {
          if (s.inter !== inter) continue;
          const pr = project(p, s);
          if (pr.m > tol) continue;
          // Prefer the match that continues the current run (a route can pass the same place twice).
          const score = (x: { m: number; d: number }) => x.m + (run ? 0.2 * Math.abs(x.d - (run.db1 + step)) : 0);
          if (!best || score(pr) < score(best)) best = pr;
        }
    if (best && run && best.d >= run.db1 - 50 && best.d - run.db1 <= step * 3) {
      run.da1 = dm;
      run.db1 = best.d;
    } else {
      close();
      if (best) run = { da0: dm, db0: best.d, da1: dm, db1: best.d };
    }
    if (dm === total) break;
  }
  close();
  return out;
}

// ---- the braid graph ----

export class Braid {
  private nodes: Node[] = [];
  private edges: Edge[][] = [];
  private start = 0;
  private end = 0;

  public alts: Track[];

  /**
   * `full` routes all run from the leg's start to its end. Each `partial` route covers a stretch
   * of full route `on` between distances d0 and d1, and is joined to it at both ends.
   */
  constructor(full: Track[], partial: { tr: Track; on: number; d0: number; d1: number }[] = []) {
    const alts = (this.alts = [...full, ...partial.map((p) => p.tr)]);
    const n = alts.length;
    const nFull = full.length;
    const inter = alts.map(interstateCum);
    // Positions along each alternative, each tied to a union-find id.
    const pos: { d: number; id: number }[][] = alts.map(() => []);
    const parent: number[] = [];
    const mk = (alt: number, d: number) => {
      const id = parent.length;
      parent.push(id);
      this.nodes.push({ alt, d });
      pos[alt].push({ d, id });
      return id;
    };
    const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
    const union = (x: number, y: number) => {
      parent[find(x)] = find(y);
    };
    const starts = alts.map((_, a) => mk(a, 0));
    const ends = alts.map((tr, a) => mk(a, tr.d[tr.d.length - 1] ?? 0));
    for (let a = 1; a < nFull; a++) {
      union(starts[a], starts[0]);
      union(ends[a], ends[0]);
    }
    partial.forEach((p, k) => {
      union(starts[nFull + k], mk(p.on, p.d0));
      union(ends[nFull + k], mk(p.on, p.d1));
    });
    for (let a = 0; a < n; a++)
      for (let b = a + 1; b < n; b++) {
        if (alts[a].pts.length < 2 || alts[b].pts.length < 2) continue;
        for (const m of meetings(alts[a], alts[b])) union(mk(a, m.da), mk(b, m.db));
      }
    // Compact union-find roots into graph vertices.
    const vid = new Map<number, number>();
    const v = (id: number) => {
      const r = find(id);
      if (!vid.has(r)) {
        vid.set(r, vid.size);
        this.edges.push([]);
      }
      return vid.get(r)!;
    };
    for (let a = 0; a < n; a++) {
      const ps = pos[a].sort((x, y) => x.d - y.d);
      const tr = alts[a];
      for (let k = 0; k < ps.length - 1; k++) {
        const p = ps[k];
        const q = ps[k + 1];
        const from = v(p.id);
        const to = v(q.id);
        if (from === to) continue; // same place (or merged with it): nothing to drive
        this.edges[from].push({
          to, alt: a, d0: p.d, d1: q.d,
          t: valueAt(tr, tr.t, q.d) - valueAt(tr, tr.t, p.d),
          i: valueAt(tr, inter[a], q.d) - valueAt(tr, inter[a], p.d),
        });
      }
    }
    this.start = v(starts[0]);
    this.end = v(ends[0]);
  }

  /** Number of switching points found (beyond the shared start and end). */
  get junctions(): number {
    return Math.max(0, this.edges.length - 2);
  }

  /** Cheapest path where interstate seconds cost (1 + λ). */
  solve(lambda: number): BraidPath {
    const N = this.edges.length;
    const cost = new Array<number>(N).fill(Infinity);
    const prev = new Array<Edge | null>(N).fill(null);
    const from = new Array<number>(N).fill(-1);
    const done = new Array<boolean>(N).fill(false);
    cost[this.start] = 0;
    for (;;) {
      let u = -1;
      for (let k = 0; k < N; k++) if (!done[k] && cost[k] < Infinity && (u < 0 || cost[k] < cost[u])) u = k;
      if (u < 0 || u === this.end) break;
      done[u] = true;
      for (const e of this.edges[u]) {
        const c = cost[u] + e.t + lambda * e.i + 1e-6 * (e.d1 - e.d0); // tiny distance tiebreak
        if (c < cost[e.to]) {
          cost[e.to] = c;
          prev[e.to] = e;
          from[e.to] = u;
        }
      }
    }
    const pieces: Piece[] = [];
    let timeS = 0;
    let interS = 0;
    if (cost[this.end] === Infinity) {
      // Should not happen (every alternative joins start to end), but fall back to the first one.
      const tr = this.alts[0];
      return { pieces: [{ alt: 0, d0: 0, d1: tr.d[tr.d.length - 1] }], timeS: dur(tr), interS: interstateCum(tr).at(-1) ?? 0 };
    }
    for (let x = this.end; x !== this.start; x = from[x]) {
      const e = prev[x]!;
      pieces.push({ alt: e.alt, d0: e.d0, d1: e.d1 });
      timeS += e.t;
      interS += e.i;
    }
    pieces.reverse();
    // Merge consecutive pieces on the same alternative.
    const merged: Piece[] = [];
    for (const p of pieces) {
      const last = merged[merged.length - 1];
      if (last && last.alt === p.alt && Math.abs(last.d1 - p.d0) < 1) last.d1 = p.d1;
      else merged.push({ ...p });
    }
    return { pieces: merged, timeS, interS };
  }

  build(path: BraidPath): Track {
    return concatTracks(...path.pieces.map((p) => sliceByDist(this.alts[p.alt], p.d0, p.d1)));
  }
}

/**
 * Smallest-change budget fit: the largest λ ≤ `wanted` whose total time fits `budgetS`.
 * `total(λ)` must not decrease as λ grows (true for braids: λ only trades time for fewer freeway seconds).
 */
export function fitLambda(total: (l: number) => number, wanted: number, budgetS: number): number {
  if (total(wanted) <= budgetS) return wanted;
  let lo = 0;
  let hi = wanted;
  if (total(lo) > budgetS) return 0;
  for (let k = 0; k < 30; k++) {
    const mid = (lo + hi) / 2;
    if (total(mid) <= budgetS) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** λ for the fastest↔scenic slider: 0% → 0 (fastest), 50% → +50% time accepted, 100% → avoid at almost any cost. */
export function lambdaForPct(pct: number): number {
  const p = Math.max(0, Math.min(100, pct));
  if (p >= 99) return 50;
  return p <= 80 ? p / 100 : 0.8 + ((p - 80) / 19) ** 2 * 4.2; // steeper near the top
}

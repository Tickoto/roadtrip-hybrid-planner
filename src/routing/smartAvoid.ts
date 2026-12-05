import type { LatLng, Router, Track } from '../types';
import { concatTracks, dist, dur, hav, indexAtDist, sliceTrack, withMode } from '../geo';
import { characterShare, freewayShare } from './classify';

export interface Chunk {
  i: number; // start index on the fastest track
  j: number; // end index
  fast: Track; // fastest-route slice
  alt?: Track; // freeway-free alternative
  penaltyPct: number; // extra time of alt vs fast, in %
  allowPct: number; // tolerance used for this chunk (incl. character bonus)
  useAlt: boolean;
  reason: string;
  split?: boolean; // produced by the refinement pass
}

export interface SmartOpts {
  tolerancePct: number; // 0..100 slider; 100 means "avoid at almost any cost"
  onStep?: (msg: string) => void;
  signal?: AbortSignal;
}

/** Slider value → allowed extra-time percentage. 100 on the slider is effectively unlimited. */
export const allowedPct = (slider: number) => (slider >= 100 ? 1000 : slider);

/** Target chunk length: ~100 mi, but never above 190 km (ORS avoid-route limit) and coarser on long legs. */
export function chunkTargetM(totalM: number): number {
  return Math.min(190_000, Math.max(80_000, totalM / 24));
}

/**
 * Break points along the fastest route, nudged to an interchange (a change of road) near each target
 * so backroad alternatives start and end where you'd actually leave the freeway.
 */
export function chooseBreakpoints(tr: Track, targetM: number): number[] {
  const n = tr.pts.length;
  const total = dist(tr);
  if (total <= targetM * 1.3 || n < 3) return [0, n - 1];
  const count = Math.max(1, Math.round(total / targetM));
  const step = total / count;
  const out = [0];
  for (let c = 1; c < count; c++) {
    const want = indexAtDist(tr, step * c);
    const lo = indexAtDist(tr, step * c - step * 0.25);
    const hi = indexAtDist(tr, step * c + step * 0.25);
    let best = want;
    let bestScore = -1;
    for (let k = Math.max(lo, out[out.length - 1] + 1); k <= Math.min(hi, n - 2); k++) {
      let score = 0;
      if (tr.lbl[k] !== tr.lbl[k - 1]) score = 1;
      if (tr.cls[k - 1] === 'interstate' && tr.cls[k] !== 'interstate') score = 3; // an exit
      if (tr.cls[k - 1] !== 'interstate' && tr.cls[k] === 'interstate') score = 2; // an on-ramp
      if (score === 0) continue;
      score -= Math.abs(tr.d[k] - tr.d[want]) / step; // prefer close to target
      if (score > bestScore) {
        bestScore = score;
        best = k;
      }
    }
    if (best > out[out.length - 1]) out.push(best);
  }
  if (out[out.length - 1] !== n - 1) out.push(n - 1);
  return out;
}

/** Decide one stretch: compare the fastest slice with the no-freeway route between the same ends. */
async function decide(router: Router, F: Track, i: number, j: number, tol: number): Promise<Chunk> {
  const fast = sliceTrack(F, i, j);
  if (freewayShare(fast) < 0.15) {
    return { i, j, fast, penaltyPct: 0, allowPct: tol, useAlt: false, reason: 'Already off the freeway' };
  }
  let alt: Track;
  try {
    alt = await router.route([F.pts[i], F.pts[j]], true);
  } catch {
    return { i, j, fast, penaltyPct: Infinity, allowPct: tol, useAlt: false, reason: 'No freeway-free road here' };
  }
  const fd = Math.max(1, dur(fast));
  const penaltyPct = ((dur(alt) - fd) / fd) * 100;
  // Smarter than a fixed cut-off: roads with character (old US routes, historic routes) earn up to +10%.
  const allowPct = tol + 10 * characterShare(alt);
  const useAlt = penaltyPct <= allowPct;
  const extra = Math.round((dur(alt) - fd) / 60);
  return {
    i,
    j,
    fast,
    alt,
    penaltyPct,
    allowPct,
    useAlt,
    reason: useAlt ? `Backroads add ${extra} min (+${Math.round(penaltyPct)}%)` : `Freeway kept: backroads add ${extra} min (+${Math.round(penaltyPct)}%)`,
  };
}

/** Smart avoid-freeways for one leg, given its fastest route F. */
export async function smartAvoid(router: Router, F: Track, o: SmartOpts): Promise<Chunk[]> {
  const tol = allowedPct(o.tolerancePct);
  if (tol <= 0) {
    return [{ i: 0, j: F.pts.length - 1, fast: F, penaltyPct: 0, allowPct: 0, useAlt: false, reason: 'Fastest route' }];
  }
  const target = chunkTargetM(dist(F));
  const bps = chooseBreakpoints(F, target);
  const out: Chunk[] = [];
  for (let b = 0; b < bps.length - 1; b++) {
    if (o.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    o.onStep?.(`Testing stretch ${b + 1} of ${bps.length - 1}`);
    const c = await decide(router, F, bps[b], bps[b + 1], tol);
    // Refinement: a rejected long stretch may still have a good half. Split once and retest.
    if (!c.useAlt && c.alt && dist(c.fast) > 60_000 && c.penaltyPct < tol * 3) {
      const mids = chooseBreakpoints(c.fast, dist(c.fast) / 2);
      const m = mids.length >= 3 ? c.i + mids[1] : indexAtDist(F, F.d[c.i] + dist(c.fast) / 2);
      if (m > c.i && m < c.j) {
        o.onStep?.(`Refining stretch ${b + 1}`);
        const a = await decide(router, F, c.i, m, tol);
        const z = await decide(router, F, m, c.j, tol);
        if (a.useAlt || z.useAlt) {
          out.push({ ...a, split: true }, { ...z, split: true });
          continue;
        }
      }
    }
    out.push(c);
  }
  return out;
}

export function composeChunks(chunks: Chunk[]): Track {
  return concatTracks(...chunks.map((c) => (c.useAlt && c.alt ? withMode(c.alt, 'backroads') : withMode(c.fast, 'freeway'))));
}

export const chunkDur = (c: Chunk) => (c.useAlt && c.alt ? dur(c.alt) : dur(c.fast));

/**
 * Keep the plan inside a time budget: turn the most expensive backroad stretches back into freeway
 * until it fits. Returns how many were reverted.
 */
export function fitToBudget(all: Chunk[], budgetS: number, fixedS = 0): number {
  let total = fixedS + all.reduce((a, c) => a + chunkDur(c), 0);
  const candidates = all.filter((c) => c.useAlt && c.alt).sort((a, b) => b.penaltyPct - a.penaltyPct);
  let n = 0;
  for (const c of candidates) {
    if (total <= budgetS) break;
    total -= dur(c.alt!) - dur(c.fast);
    c.useAlt = false;
    c.reason = `Freeway kept to fit your time budget (backroads +${Math.round(c.penaltyPct)}%)`;
    n++;
  }
  return n;
}

/** Route that avoids freeways for a whole leg, chunked to stay under ORS limits. */
export async function allBackroads(router: Router, F: Track, o: SmartOpts): Promise<Chunk[]> {
  return smartAvoid(router, F, { ...o, tolerancePct: 100 });
}

/** Route through many waypoints avoiding freeways, grouping requests to stay under ~200 km each. */
export async function routeVia(router: Router, pts: LatLng[], avoid: boolean, maxM = 200_000): Promise<Track> {
  const parts: Track[] = [];
  const go = async (g: LatLng[]) => {
    try {
      return await router.route(g, avoid);
    } catch (e) {
      if (!avoid) throw e;
      return router.route(g, false); // too long or no freeway-free road: fall back for this group
    }
  };
  let group: LatLng[] = [pts[0]];
  let acc = 0;
  for (let k = 1; k < pts.length; k++) {
    const seg = hav(pts[k - 1], pts[k]);
    if (group.length > 1 && acc + seg > maxM) {
      parts.push(await go(group));
      group = [pts[k - 1]];
      acc = 0;
    }
    group.push(pts[k]);
    acc += seg;
  }
  if (group.length > 1) parts.push(await go(group));
  return concatTracks(...parts);
}

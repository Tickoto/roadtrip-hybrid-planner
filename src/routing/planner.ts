import type { LatLng, LegStyle, Router, Stop, Track, Trip } from '../types';
import { concatTracks, dur, hav, indexAtDist, nearestIndex, spliceTrack, withMode } from '../geo';
import { allBackroads, composeChunks, fitToBudget, routeVia, smartAvoid, type Chunk } from './smartAvoid';
import { findCandidate, HISTORIC_ROUTES, routeById, type HistoricCandidate } from './historic';
import { fetchPois, type Poi } from './pois';
import { vehicleById } from '../vehicles';

export interface AppliedHistoric { id: string; name: string; towns: string[]; addedS: number; auto: boolean }
export interface AppliedPoi { poi: Poi; addedS: number; dwellS: number }

export interface LegPlan {
  key: string;
  from: Stop;
  to: Stop;
  style: LegStyle;
  fastest: Track;
  chunks: Chunk[];
  track: Track;
  historic: AppliedHistoric[];
  pois: AppliedPoi[];
}

export interface TripPlan {
  legs: LegPlan[];
  fastestS: number;
  driveS: number;
  dwellS: number;
  budgetS: number | null;
  warnings: string[];
  notes: string[];
  pois: Poi[];
}

export interface PlanCtx {
  router: Router;
  onProgress?: (msg: string) => void;
  signal?: AbortSignal;
}

export const legKey = (a: Stop, b: Stop) => `${a.id}>${b.id}`;
const P = (s: Stop): LatLng => [s.lat, s.lng];
const POI_DWELL_S = 40 * 60;
const check = (sig?: AbortSignal) => {
  if (sig?.aborted) throw new DOMException('Cancelled', 'AbortError');
};

/** Follow a historic route between entry and exit on the leg track. */
async function applyHistoric(router: Router, tr: Track, c: HistoricCandidate): Promise<{ track: Track; addedS: number }> {
  let piece = await routeVia(router, [tr.pts[c.entry], ...c.via, tr.pts[c.exit]], true);
  piece = withMode(piece, 'historic');
  piece.cls = piece.cls.map((k) => (k === 'interstate' ? k : 'historic'));
  const addedS = dur(piece) - (tr.t[c.exit] - tr.t[c.entry]);
  return { track: spliceTrack(tr, c.entry, c.exit, piece), addedS };
}

export async function planTrip(trip: Trip, ctx: PlanCtx): Promise<TripPlan> {
  const { router, signal } = ctx;
  const s = trip.settings;
  const v = vehicleById(s.vehicleId);
  const say = (m: string) => ctx.onProgress?.(m);
  const warnings: string[] = [];
  const notes: string[] = [];
  const stops = trip.stops;
  if (stops.length < 2) throw new Error('Add at least a start and a destination.');

  // 1. Fastest route for every leg: this is the floor for any time budget.
  const legs: LegPlan[] = [];
  for (let k = 0; k < stops.length - 1; k++) {
    check(signal);
    const from = stops[k];
    const to = stops[k + 1];
    say(`Finding the fastest route: ${from.name.split(',')[0]} → ${to.name.split(',')[0]}`);
    const fastest = withMode(await router.route([P(from), P(to)], false), 'freeway');
    const key = legKey(from, to);
    legs.push({ key, from, to, style: trip.legStyles[key] ?? 'smart', fastest, chunks: [], track: fastest, historic: [], pois: [] });
  }
  const fastestS = legs.reduce((a, l) => a + dur(l.fastest), 0);
  const budgetS = s.days > 0 ? s.days * s.hoursPerDay * 3600 : null;
  if (budgetS != null && fastestS > budgetS) {
    warnings.push(
      `Even the fastest route needs ${(fastestS / 3600).toFixed(1)} h of driving, more than ${s.days} days × ${s.hoursPerDay} h. ` +
        `Showing the fastest route: add a day or more hours per day for backroads.`,
    );
  }
  const tight = budgetS != null && fastestS > budgetS;

  // 2. Per-leg road style.
  const tol = Math.max(0, Math.min(100, s.tolerancePct + v.toleranceBias));
  for (const [n, leg] of legs.entries()) {
    check(signal);
    const onStep = (m: string) => say(`Leg ${n + 1}/${legs.length}: ${m}`);
    if (tight || leg.style === 'interstate') {
      leg.chunks = [{ i: 0, j: leg.fastest.pts.length - 1, fast: leg.fastest, penaltyPct: 0, allowPct: 0, useAlt: false, reason: tight ? 'Fastest route (time budget)' : 'Interstate by choice' }];
    } else if (leg.style === 'backroads') {
      leg.chunks = await allBackroads(router, leg.fastest, { tolerancePct: 100, onStep, signal });
      leg.chunks.forEach((c) => c.alt && (c.reason = c.reason.replace('Freeway kept: ', 'Backroads by choice: ')));
      leg.chunks.forEach((c) => c.alt && (c.useAlt = true));
    } else {
      leg.chunks = await smartAvoid(router, leg.fastest, { tolerancePct: tol, onStep, signal });
    }
  }

  // 3. Respect the time budget: hand the costliest backroad stretches back to the interstate.
  if (budgetS != null && !tight) {
    const flexible = legs.filter((l) => l.style === 'smart').flatMap((l) => l.chunks);
    const fixedS = legs.filter((l) => l.style !== 'smart').reduce((a, l) => a + l.chunks.reduce((b, c) => b + (c.useAlt && c.alt ? dur(c.alt) : dur(c.fast)), 0), 0);
    const n = fitToBudget(flexible, budgetS, fixedS);
    if (n) notes.push(`${n} backroad stretch${n > 1 ? 'es' : ''} switched back to the interstate to fit ${s.days} days.`);
  }
  for (const leg of legs) leg.track = composeChunks(leg.chunks);

  const driveTotal = () => legs.reduce((a, l) => a + dur(l.track), 0);
  const dwellTotal = () => legs.reduce((a, l) => a + l.pois.reduce((b, p) => b + p.dwellS, 0), 0);
  const slack = () => (budgetS == null ? 0 : budgetS - driveTotal() - dwellTotal());
  const maxDetourM = s.maxDetourMi * 1609.344;

  // 4. Historic routes: forced ones (leg style or must-drive list), then auto-fill with spare time.
  if (!tight) {
    for (const leg of legs) {
      const forced = new Set<string>(s.mustRoutes);
      if (leg.style.startsWith('historic:')) forced.add(leg.style.slice(9));
      const auto = s.autoFill && budgetS != null && s.interests.includes('historic');
      const tried = new Set<string>();
      for (;;) {
        check(signal);
        const cands = HISTORIC_ROUTES.filter((r) => !tried.has(r.id) && (forced.has(r.id) || auto))
          .map((r) => findCandidate(r, leg.track, forced.has(r.id) ? maxDetourM * 2 : maxDetourM))
          .filter((c): c is HistoricCandidate => !!c)
          .filter((c) => !leg.track.mode.slice(c.entry, c.exit + 1).includes('historic'))
          .sort((a, b) => Number(forced.has(b.route.id)) - Number(forced.has(a.route.id)) || b.score - a.score);
        const c = cands[0];
        if (!c) break;
        tried.add(c.route.id);
        say(`Following ${c.route.name} through ${c.towns.slice(0, 3).join(', ')}${c.towns.length > 3 ? '…' : ''}`);
        try {
          const { track, addedS } = await applyHistoric(router, leg.track, c);
          const isForced = forced.has(c.route.id);
          if (!isForced && addedS > slack()) {
            notes.push(`${c.route.name} skipped: it adds ${(addedS / 3600).toFixed(1)} h and only ${(Math.max(0, slack()) / 3600).toFixed(1)} h are spare.`);
            continue;
          }
          leg.track = track;
          leg.historic.push({ id: c.route.id, name: c.route.name, towns: c.towns, addedS, auto: !isForced });
        } catch (e) {
          notes.push(`${c.route.name} could not be routed (${(e as Error).message}).`);
        }
      }
      if (leg.style.startsWith('historic:') && !leg.historic.some((h) => h.id === leg.style.slice(9))) {
        warnings.push(`${routeById(leg.style.slice(9))?.name ?? 'That route'} doesn't pass near ${leg.from.name.split(',')[0]} → ${leg.to.name.split(',')[0]}.`);
      }
    }
  }

  // 5. Interesting stops along the way, and auto-suggested detours to the best of them.
  let pois: Poi[] = [];
  const all = concatTracks(...legs.map((l) => l.track));
  if (s.interests.some((i) => i !== 'food')) {
    check(signal);
    say('Looking for sights along the route');
    try {
      pois = await fetchPois(all, s.interests, Math.min(maxDetourM, 30_000));
    } catch {
      warnings.push('Sights lookup (OpenStreetMap Overpass) is busy right now; try planning again in a minute.');
    }
  }
  if (!tight && s.autoFill && budgetS != null && pois.length) {
    const maxN = Math.min(10, Math.max(2, s.days * 2));
    const ranked = pois
      .filter((p) => !trip.dismissed.includes(p.id))
      .map((p) => ({ p, ratio: p.score / ((2 * p.offM) / 16.7 + POI_DWELL_S + 600) }))
      .sort((a, b) => b.ratio - a.ratio);
    const picked: LatLng[] = [];
    let added = 0;
    for (const { p } of ranked) {
      if (added >= maxN || slack() < POI_DWELL_S) break;
      const pp: LatLng = [p.lat, p.lng];
      if (picked.some((q) => hav(q, pp) < 80_000)) continue;
      // Which leg is it beside?
      let best = { leg: legs[0], idx: 0, m: Infinity };
      for (const leg of legs) {
        const n = nearestIndex(leg.track, pp);
        if (n.m < best.m) best = { leg, ...n };
      }
      const tr = best.leg.track;
      if (best.idx < 2 || best.idx > tr.pts.length - 3) continue;
      check(signal);
      say(`Checking a detour to ${p.name}`);
      let addedS = POI_DWELL_S;
      let next = tr;
      if (best.m > 400) {
        const a = indexAtDist(tr, tr.d[best.idx] - 8000);
        const b = Math.min(tr.pts.length - 1, indexAtDist(tr, tr.d[best.idx] + 8000));
        if (a >= b) continue;
        try {
          const det = withMode(await router.route([tr.pts[a], pp, tr.pts[b]], false), 'detour');
          addedS += dur(det) - (tr.t[b] - tr.t[a]);
          next = spliceTrack(tr, a, b, det);
        } catch {
          continue;
        }
      }
      if (addedS > slack()) continue;
      best.leg.track = next;
      best.leg.pois.push({ poi: p, addedS, dwellS: POI_DWELL_S });
      picked.push(pp);
      added++;
    }
  }

  const driveS = driveTotal();
  if (budgetS != null && !tight && s.autoFill && slack() > 3600 * 2) {
    notes.push(`${(slack() / 3600).toFixed(1)} h of your budget is still free: raise the detour distance, add interests, or relax the freeway tolerance.`);
  }
  return { legs, fastestS, driveS, dwellS: dwellTotal(), budgetS, warnings, notes, pois };
}

import type { LatLng, LegStyle, Stop, Track, Trip } from '../types';
import { concatTracks, dur, hav, indexAtDist, nearestIndex, spliceTrack, withMode } from '../geo';
import type { Engine } from '../api/engine';
import { findCandidate, HISTORIC_ROUTES, routeById, type HistoricCandidate } from './historic';
import { fetchPois, type Poi } from './pois';
import { vehicleById } from '../vehicles';

export interface AppliedHistoric { id: string; name: string; towns: string[]; addedS: number; auto: boolean }
export interface AppliedPoi { poi: Poi; addedS: number; dwellS: number }
export interface Explored { highways: number; driveS: number; fits: boolean }

export interface LegPlan {
  key: string;
  from: Stop;
  to: Stop;
  style: LegStyle;
  fastest: Track;
  track: Track;
  highways: number; // freeway preference used for this leg (0 avoid … 1 fastest)
  historic: AppliedHistoric[];
  pois: AppliedPoi[];
}

export interface TripPlan {
  engine: string;
  legs: LegPlan[];
  fastestS: number;
  driveS: number;
  dwellS: number;
  budgetS: number | null;
  highways: number; // trip-wide freeway preference after fitting the budget
  wantedHighways: number; // what the slider asked for
  explored: Explored[];
  warnings: string[];
  notes: string[];
  pois: Poi[];
}

export interface PlanCtx {
  engine: Engine;
  onProgress?: (msg: string) => void;
  signal?: AbortSignal;
}

export const legKey = (a: Stop, b: Stop) => `${a.id}>${b.id}`;
const P = (s: Stop): LatLng => [s.lat, s.lng];
const POI_DWELL_S = 40 * 60;
const HIST_HIGHWAYS = 0.15;
const check = (sig?: AbortSignal) => {
  if (sig?.aborted) throw new DOMException('Cancelled', 'AbortError');
};

/** Freeway preference for a leg given the trip-wide value. */
export function legHighways(style: LegStyle, trip: number): number {
  if (style === 'interstate') return 1;
  if (style === 'backroads') return 0;
  return trip;
}

/** Points flagged as freeway/backroad by road class, for map styling. */
export const modeByClass = (tr: Track): Track => ({ ...tr, mode: tr.cls.map((c) => (c === 'interstate' ? 'freeway' : 'backroads')) });

/** Route through many points, split into requests the engine accepts. */
export async function routeVia(engine: Engine, pts: LatLng[], highways: number, through = true): Promise<Track> {
  const max = Math.max(2, engine.maxLocations);
  const parts: Track[] = [];
  for (let s = 0; s < pts.length - 1; s += max - 1) {
    const group = pts.slice(s, Math.min(pts.length, s + max));
    if (group.length >= 2) parts.push(await engine.route({ pts: group, highways, through }));
  }
  return concatTracks(...parts);
}

/** Flag the points of `tr` that run inside a corridor around `line` as historic (except interstates). */
export function markCorridor(tr: Track, line: LatLng[], halfW = 12_000): Track {
  // Densify the line and bucket it into a coarse grid for quick nearest checks.
  const samples: LatLng[] = [];
  for (let k = 0; k < line.length - 1; k++) {
    const n = Math.max(1, Math.ceil(hav(line[k], line[k + 1]) / 4000));
    for (let s = 0; s < n; s++) samples.push([line[k][0] + ((line[k + 1][0] - line[k][0]) * s) / n, line[k][1] + ((line[k + 1][1] - line[k][1]) * s) / n]);
  }
  samples.push(line[line.length - 1]);
  const cell = 0.25;
  const grid = new Map<string, LatLng[]>();
  for (const p of samples) {
    const key = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`;
    (grid.get(key) ?? grid.set(key, []).get(key)!).push(p);
  }
  const near = (p: LatLng) => {
    const ci = Math.floor(p[0] / cell);
    const cj = Math.floor(p[1] / cell);
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++) for (const q of grid.get(`${ci + a},${cj + b}`) ?? []) if (hav(p, q) <= halfW) return true;
    return false;
  };
  const cls = tr.cls.slice();
  const mode = tr.mode.slice();
  for (let k = 0; k < tr.pts.length; k++) {
    if (cls[k] !== 'interstate' && near(tr.pts[k])) {
      cls[k] = 'historic';
      mode[k] = 'historic';
    }
  }
  return { ...tr, cls, mode };
}

/**
 * Find the most freeway-avoiding preference whose total time fits the budget.
 * `evaluate(h)` returns total seconds for preference h; time falls as h rises towards 1.
 */
export async function fitBudget(
  evaluate: (h: number) => Promise<number>,
  wanted: number,
  budgetS: number,
  steps = 4,
): Promise<{ highways: number; explored: Explored[] }> {
  const explored: Explored[] = [];
  const probe = async (h: number) => {
    const t = await evaluate(h);
    explored.push({ highways: h, driveS: t, fits: t <= budgetS });
    return t;
  };
  if ((await probe(wanted)) <= budgetS) return { highways: wanted, explored };
  let lo = wanted;
  let hi = 1;
  let best = 1;
  for (let k = 0; k < steps; k++) {
    const mid = Math.round(((lo + hi) / 2) * 100) / 100;
    if (mid <= lo || mid >= hi) break;
    if ((await probe(mid)) <= budgetS) {
      hi = mid;
      best = mid;
    } else lo = mid;
  }
  return { highways: best, explored };
}

export async function planTrip(trip: Trip, ctx: PlanCtx): Promise<TripPlan> {
  const { engine, signal } = ctx;
  const s = trip.settings;
  const v = vehicleById(s.vehicleId);
  const say = (m: string) => ctx.onProgress?.(m);
  const warnings: string[] = [];
  const notes: string[] = [];
  const stops = trip.stops;
  if (stops.length < 2) throw new Error('Add at least a start and a destination.');

  // 1. Fastest route for every leg: the floor for any time budget.
  const legs: LegPlan[] = [];
  for (let k = 0; k < stops.length - 1; k++) {
    check(signal);
    const from = stops[k];
    const to = stops[k + 1];
    say(`Fastest route: ${from.name.split(',')[0]} → ${to.name.split(',')[0]}`);
    const fastest = modeByClass(await engine.route({ pts: [P(from), P(to)], highways: 1 }));
    const key = legKey(from, to);
    const style = trip.legStyles[key] ?? 'smart';
    legs.push({ key, from, to, style, fastest, track: fastest, highways: 1, historic: [], pois: [] });
  }
  const fastestS = legs.reduce((a, l) => a + dur(l.fastest), 0);
  const budgetS = s.days > 0 ? s.days * s.hoursPerDay * 3600 : null;
  const tight = budgetS != null && fastestS > budgetS;
  if (tight) {
    warnings.push(
      `Even the fastest route needs ${(fastestS / 3600).toFixed(1)} h of driving, more than ${s.days} days × ${s.hoursPerDay} h. ` +
        `Showing the fastest route: add a day or more hours per day for backroads.`,
    );
  }

  // 2. One routing pass per leg with a graded freeway preference: the engine finds the best mix itself.
  const wanted = Math.round((1 - Math.max(0, Math.min(100, s.avoidPct + v.avoidBias)) / 100) * 100) / 100;
  const tried = new Map<string, Track>();
  const routeLeg = async (leg: LegPlan, h: number) => {
    if (h >= 1) return leg.fastest;
    const ck = `${leg.key}@${h}`;
    if (!tried.has(ck)) {
      check(signal);
      tried.set(ck, modeByClass(await engine.route({ pts: [P(leg.from), P(leg.to)], highways: h })));
    }
    return tried.get(ck)!;
  };
  const evaluate = async (h: number) => {
    say(`Routing with freeway avoidance at ${Math.round((1 - h) * 100)}%`);
    let total = 0;
    for (const leg of legs) total += dur(await routeLeg(leg, legHighways(leg.style, h)));
    return total;
  };

  let tripH = wanted;
  let explored: Explored[] = [];
  if (tight) tripH = 1;
  else if (budgetS != null) {
    // 3. Fit the time budget with a single trip-wide preference. One value everywhere spends the
    // spare hours where they buy the most backroad, so the engine decides which legs keep the freeway.
    const r = await fitBudget(evaluate, wanted, budgetS);
    tripH = r.highways;
    explored = r.explored;
    if (tripH > wanted) {
      notes.push(`Freeway avoidance eased from ${Math.round((1 - wanted) * 100)}% to ${Math.round((1 - tripH) * 100)}% to fit ${s.days} days × ${s.hoursPerDay} h.`);
    }
  }
  for (const leg of legs) {
    leg.highways = tight ? 1 : legHighways(leg.style, tripH);
    leg.track = await routeLeg(leg, leg.highways);
  }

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
      const done = new Set<string>();
      const corridors: LatLng[][] = [];
      for (;;) {
        check(signal);
        const canAuto = auto && slack() > 1800; // don't spend requests when there's no spare half hour
        const cands = HISTORIC_ROUTES.filter((r) => !done.has(r.id) && (forced.has(r.id) || canAuto))
          .map((r) => findCandidate(r, leg.track, forced.has(r.id) ? maxDetourM * 2 : maxDetourM))
          .filter((c): c is HistoricCandidate => !!c)
          .filter((c) => !leg.track.mode.slice(c.entry, c.exit + 1).includes('historic'))
          .sort((a, b) => Number(forced.has(b.route.id)) - Number(forced.has(a.route.id)) || b.score - a.score);
        const c = cands[0];
        if (!c) break;
        done.add(c.route.id);
        say(`Following ${c.route.name} through ${c.towns.slice(0, 3).join(', ')}${c.towns.length > 3 ? '…' : ''}`);
        try {
          let next: Track;
          if (engine.supportsCorridors) {
            // Prefer roads inside the historic corridor for the whole leg, in one search.
            const lines = [...corridors, c.via];
            next = await engine.route({ pts: [P(leg.from), P(leg.to)], highways: leg.highways, corridors: lines });
            next = modeByClass(next);
            for (const line of lines) next = markCorridor(next, line);
          } else {
            // Valhalla: pass through the route's towns with freeways strongly avoided.
            let piece = await routeVia(engine, [leg.track.pts[c.entry], ...c.via, leg.track.pts[c.exit]], HIST_HIGHWAYS, true);
            piece = withMode(piece, 'historic');
            piece.cls = piece.cls.map((k) => (k === 'interstate' ? k : 'historic'));
            next = spliceTrack(leg.track, c.entry, c.exit, piece);
          }
          const addedS = dur(next) - dur(leg.track);
          const isForced = forced.has(c.route.id);
          if (!isForced && addedS > slack()) {
            notes.push(`${c.route.name} skipped: it adds ${(addedS / 3600).toFixed(1)} h and only ${(Math.max(0, slack()) / 3600).toFixed(1)} h are spare.`);
            continue;
          }
          leg.track = next;
          corridors.push(c.via);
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
    for (const { p } of ranked) {
      if (picked.length >= maxN || slack() < POI_DWELL_S) break;
      const pp: LatLng = [p.lat, p.lng];
      if (picked.some((q) => hav(q, pp) < 80_000)) continue;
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
          const det = withMode(await engine.route({ pts: [tr.pts[a], pp, tr.pts[b]], highways: best.leg.highways }), 'detour');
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
    }
  }

  if (budgetS != null && !tight && s.autoFill && slack() > 3600 * 2) {
    notes.push(`${(slack() / 3600).toFixed(1)} h of your budget is still free: raise the detour distance, add interests, or push freeway avoidance higher.`);
  }
  return {
    engine: engine.label,
    legs,
    fastestS,
    driveS: driveTotal(),
    dwellS: dwellTotal(),
    budgetS,
    highways: tight ? 1 : tripH,
    wantedHighways: wanted,
    explored,
    warnings,
    notes,
    pois,
  };
}

import type { LatLng, LegStyle, Stop, Track, Trip } from '../types';
import { concatTracks, dur, hav, indexAtDist, nearestIndex, spliceTrack, withMode } from '../geo';
import { RouteError, type Engine } from '../api/engine';
import { Braid, fitLambda, lambdaForPct, sliceByDist, type BraidPath } from './braid';
import { freewayShare } from './classify';
import { findCandidate, HISTORIC_ROUTES, routeById, type HistoricCandidate } from './historic';
import { fetchPois, type Poi } from './pois';
import { vehicleById } from '../vehicles';

export interface AppliedHistoric { id: string; name: string; towns: string[]; addedS: number; auto: boolean }
export interface AppliedPoi { poi: Poi; addedS: number; dwellS: number }
export interface Explored { tolerance: number; driveS: number; freewayS: number; fits: boolean; used: boolean }

export interface LegPlan {
  key: string;
  from: Stop;
  to: Stop;
  style: LegStyle;
  fastest: Track;
  track: Track;
  highways: number; // freeway preference for side trips on this leg (0 avoid … 1 fastest)
  alternatives: number; // routes in this leg's braid
  junctions: number; // places where they meet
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
  tolerance: number; // λ used: backroads accepted when at most this fraction slower than the freeway they replace
  wantedTolerance: number; // what the slider asked for
  explored: Explored[];
  warnings: string[];
  notes: string[];
  pois: Poi[];
  sightsNote: string;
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

/** Great-circle-ish midpoint, good enough to split a long leg. */
const mid = (a: LatLng, b: LatLng): LatLng => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

/** Route a→b, splitting the request in two when the service says the leg is too long. */
export async function routeLong(engine: Engine, a: LatLng, b: LatLng, highways: number, depth = 0): Promise<Track> {
  try {
    return await engine.route({ pts: [a, b], highways });
  } catch (e) {
    if (!(e instanceof RouteError && e.code === 'too-long') || depth >= 3) throw e;
    const m = mid(a, b);
    return concatTracks(await routeLong(engine, a, m, highways, depth + 1), await routeLong(engine, m, b, highways, depth + 1));
  }
}

const REFINE_MIN_M = 50_000; // freeway stretches shorter than this aren't worth a request
const REFINE_CHUNK_M = 140_000;
const MAX_REFINE_REQUESTS = 24;

/**
 * Stretches where the chosen path still runs on the interstate for a long way, as
 * (alternative, from, to) distances: places worth asking for a local backroad version.
 */
export function freewayStretches(br: Braid, path: BraidPath, minM = REFINE_MIN_M): { alt: number; d0: number; d1: number }[] {
  const out: { alt: number; d0: number; d1: number }[] = [];
  for (const p of path.pieces) {
    const tr = br.alts[p.alt];
    let start = -1;
    for (let k = 0; k < tr.pts.length - 1; k++) {
      const inside = tr.d[k + 1] > p.d0 && tr.d[k] < p.d1;
      const fw = inside && tr.cls[k] === 'interstate';
      if (fw && start < 0) start = Math.max(p.d0, tr.d[k]);
      if (!fw && start >= 0) {
        const end = Math.min(p.d1, tr.d[k]);
        if (end - start >= minM) out.push({ alt: p.alt, d0: start, d1: end });
        start = -1;
      }
    }
    if (start >= 0 && Math.min(p.d1, tr.d[tr.d.length - 1]) - start >= minM) out.push({ alt: p.alt, d0: start, d1: Math.min(p.d1, tr.d[tr.d.length - 1]) });
  }
  return out;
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
  const short = (st: Stop) => st.name.split(',')[0];

  // 1. Fastest route for every leg: the floor for any time budget.
  const legs: LegPlan[] = [];
  for (let k = 0; k < stops.length - 1; k++) {
    check(signal);
    const from = stops[k];
    const to = stops[k + 1];
    say(`Fastest route: ${short(from)} → ${short(to)}`);
    const fastest = modeByClass(await routeLong(engine, P(from), P(to), 1));
    const key = legKey(from, to);
    const style = trip.legStyles[key] ?? 'smart';
    legs.push({ key, from, to, style, fastest, track: fastest, highways: 1, historic: [], pois: [], alternatives: 1, junctions: 0 });
  }
  const fastestS = legs.reduce((a, l) => a + dur(l.fastest), 0);
  const budgetS = s.days > 0 ? s.days * s.hoursPerDay * 3600 : null;
  const tight = budgetS != null && fastestS > budgetS;
  if (tight) {
    warnings.push(
      `Even the fastest route needs ${(fastestS / 3600).toFixed(1)} h of driving, more than ${s.days} day${s.days === 1 ? '' : 's'} × ${s.hoursPerDay} h. ` +
        `Showing the fastest route: add a day or more hours per day for backroads.`,
    );
  }

  // 2. A braid of real alternatives per leg: the fastest route plus freeway-avoiding versions.
  //    Where they share road the car can switch, so the planner can mix them stretch by stretch.
  const wantedPct = Math.max(0, Math.min(100, s.avoidPct + v.avoidBias));
  const wanted = lambdaForPct(wantedPct);
  const braids = new Map<string, Braid>();
  const levelOf = new Map<Track, number>();
  let refineLeft = MAX_REFINE_REQUESTS;
  if (!tight) {
    for (const leg of legs) {
      if (leg.style === 'interstate') continue;
      const levels = leg.style === 'backroads' ? [0] : wanted > 0 ? engine.avoidLevels : [];
      if (!levels.length) continue;
      const alts: Track[] = leg.style === 'backroads' ? [] : [leg.fastest];
      levelOf.set(leg.fastest, 1);
      for (const h of levels) {
        check(signal);
        say(`Backroad options: ${short(leg.from)} → ${short(leg.to)} (${alts.length + 1}/${levels.length + (leg.style === 'backroads' ? 0 : 1)})`);
        try {
          const tr = modeByClass(await routeLong(engine, P(leg.from), P(leg.to), h));
          levelOf.set(tr, h);
          alts.push(tr);
        } catch (e) {
          if ((e as Error).name === 'AbortError') throw e;
          notes.push(`A backroad option for ${short(leg.from)} → ${short(leg.to)} failed: ${(e as Error).message}`);
        }
      }
      if (!alts.length) continue;
      let br = new Braid(alts);
      // 3. Refine: where the preferred mix still sits on a long freeway stretch, ask for a local
      //    backroad version of just that stretch. It joins the braid only where it meets real road.
      if (leg.style === 'smart' || leg.style.startsWith('historic:')) {
        const stretches = freewayStretches(br, br.solve(Math.max(wanted, 0.25)));
        const extra: { tr: Track; alt: number; d0: number; d1: number }[] = [];
        const low = Math.min(...engine.avoidLevels);
        for (const st of stretches) {
          const n = Math.max(1, Math.round((st.d1 - st.d0) / REFINE_CHUNK_M));
          for (let c = 0; c < n && refineLeft > 0; c++) {
            const d0 = st.d0 + ((st.d1 - st.d0) * c) / n;
            const d1 = st.d0 + ((st.d1 - st.d0) * (c + 1)) / n;
            const base = br.alts[st.alt];
            const a = sliceByDist(base, d0, d0 + 1).pts[0];
            const b = sliceByDist(base, d1 - 1, d1).pts.at(-1)!;
            check(signal);
            say(`Looking for backroads beside the freeway near ${leg.fastest.lbl[Math.min(leg.fastest.lbl.length - 1, indexAtDist(leg.fastest, d0))] || 'the interstate'}`);
            refineLeft--;
            try {
              const tr = modeByClass(await engine.route({ pts: [a, b], highways: low }));
              levelOf.set(tr, low);
              extra.push({ tr, alt: st.alt, d0, d1 });
            } catch (e) {
              if ((e as Error).name === 'AbortError') throw e;
            }
          }
        }
        if (extra.length) br = new Braid(alts, extra.map((x) => ({ tr: x.tr, on: x.alt, d0: x.d0, d1: x.d1 })));
      }
      braids.set(leg.key, br);
      leg.alternatives = br.alts.length;
      leg.junctions = br.junctions;
    }
  }

  // 4. Pick the path through each braid. With a day budget, ease the tolerance (λ) just enough
  //    to fit: a pure local calculation, no further requests.
  const legTime = (leg: LegPlan, l: number) => {
    const br = braids.get(leg.key);
    return br ? br.solve(l).timeS : dur(leg.fastest);
  };
  const total = (l: number) => legs.reduce((a, leg) => a + legTime(leg, l), 0);
  let lambda = tight ? 0 : wanted;
  const explored: Explored[] = [];
  if (!tight && budgetS != null && braids.size) {
    lambda = fitLambda(total, wanted, budgetS);
    if (lambda < wanted) {
      notes.push(`Backroad tolerance eased from +${Math.round(wanted * 100)}% to +${Math.round(lambda * 100)}% so the drive fits ${s.days} day${s.days === 1 ? '' : 's'} × ${s.hoursPerDay} h.`);
    }
  }
  if (braids.size) {
    const pts = [...new Set([0, 0.15, 0.3, 0.5, 0.8, 1.5, 4, wanted, lambda].map((x) => Math.round(x * 100) / 100))].sort((a, b) => a - b);
    for (const l of pts) {
      let t = 0;
      let fw = 0;
      for (const leg of legs) {
        const br = braids.get(leg.key);
        const p = br?.solve(l);
        t += p ? p.timeS : dur(leg.fastest);
        fw += p ? p.interS : freewayShare(leg.fastest) * dur(leg.fastest);
      }
      if (!explored.some((e) => Math.abs(e.driveS - t) < 60)) {
        explored.push({ tolerance: l, driveS: t, freewayS: fw, fits: budgetS == null || t <= budgetS, used: Math.abs(l - lambda) < 0.005 });
      } else if (Math.abs(l - lambda) < 0.005) explored.find((e) => Math.abs(e.driveS - t) < 60)!.used = true;
    }
  }
  for (const leg of legs) {
    const br = braids.get(leg.key);
    if (!br) continue;
    const path = br.solve(lambda);
    leg.track = modeByClass(br.build(path));
    // Freeway preference for short side trips on this leg: the most avoiding level it actually uses.
    leg.highways = Math.min(...path.pieces.map((p) => levelOf.get(br.alts[p.alt]) ?? 1));
  }

  const driveTotal = () => legs.reduce((a, l) => a + dur(l.track), 0);
  const dwellTotal = () => legs.reduce((a, l) => a + l.pois.reduce((b, p) => b + p.dwellS, 0), 0);
  const slack = () => (budgetS == null ? 0 : budgetS - driveTotal() - dwellTotal());
  const maxDetourM = s.maxDetourMi * 1609.344;

  // 5. Historic routes: forced ones (leg style or must-drive list), then auto-fill with spare time.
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

  // 6. Interesting stops along the way, and auto-suggested detours to the best of them.
  let pois: Poi[] = [];
  let sightsNote = '';
  const all = concatTracks(...legs.map((l) => l.track));
  if (s.interests.some((i) => i !== 'food')) {
    check(signal);
    say('Looking for sights along the route');
    try {
      const r = await fetchPois(all, s.interests, Math.min(maxDetourM, 20_000), (d, n) => say(`Looking for sights along the route (${d}/${n})`));
      pois = r.pois;
      sightsNote = r.failed === r.chunks
        ? 'The sights servers (OpenStreetMap Overpass and Wikipedia) did not answer. Plan again in a minute to retry.'
        : r.failed
          ? `Sights could not be loaded for ${r.failed} of ${r.chunks} stretches of the route (servers busy). Plan again to retry those.`
          : r.source !== 'osm' ? 'OpenStreetMap was busy, so some sights come from Wikipedia instead.' : '';
      if (r.failed) warnings.push(sightsNote);
    } catch (e) {
      sightsNote = `Sights lookup failed: ${(e as Error).message}`;
      warnings.push(sightsNote);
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
    tolerance: lambda,
    wantedTolerance: wanted,
    explored,
    warnings,
    notes,
    pois,
    sightsNote,
  };
}

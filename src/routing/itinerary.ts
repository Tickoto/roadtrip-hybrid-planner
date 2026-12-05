import type { LatLng, Settings, Track } from '../types';
import { concatTracks, dist, dur, hav, indexAtDist, indexAtTime, mixByClass, nearestIndex, sliceTrack } from '../geo';
import { topShields, type Shield } from './classify';
import type { TripPlan } from './planner';
import { elPos, overpass } from '../api/overpass';
import { vehicleById } from '../vehicles';
import { chargesForDay } from '../cost';

export interface DayStop { name: string; kind: 'stop' | 'sight'; at: number; dwellS: number; poiId?: string }
export interface Place { name: string; lat: number; lng: number; kind: string }

export interface Day {
  n: number;
  i: number;
  j: number;
  from: string;
  to: string;
  driveS: number;
  distM: number;
  dwellS: number;
  stops: DayStop[];
  shields: Shield[];
  mix: Record<string, number>;
  lodging: Place[];
  food: Place[];
  charge: Place[];
}

export interface Itinerary { track: Track; days: Day[]; stopsAt: DayStop[] }

/** Where along the combined trip each stop and sight falls. */
function tripStops(plan: TripPlan, all: Track): DayStop[] {
  const out: DayStop[] = [];
  let offset = 0;
  plan.legs.forEach((leg, k) => {
    if (k === 0) out.push({ name: leg.from.name, kind: 'stop', at: 0, dwellS: 0 });
    for (const p of leg.pois) {
      const n = nearestIndex(leg.track, [p.poi.lat, p.poi.lng]);
      out.push({ name: p.poi.name, kind: 'sight', at: indexAtDist(all, offset + leg.track.d[n.idx]), dwellS: p.dwellS, poiId: p.poi.id });
    }
    offset += dist(leg.track);
    out.push({ name: leg.to.name, kind: 'stop', at: indexAtDist(all, offset), dwellS: 0 });
  });
  return out.sort((a, b) => a.at - b.at);
}

export function dayCount(plan: TripPlan, s: Settings): number {
  if (s.days > 0) return s.days;
  return Math.max(1, Math.ceil((plan.driveS + plan.dwellS) / (s.hoursPerDay * 3600)));
}

/** Evenly split drive time across days; returns the break indices (excluding the ends). */
export function timeBreaks(all: Track, days: number): number[] {
  const out: number[] = [];
  for (let d = 1; d < days; d++) out.push(indexAtTime(all, (dur(all) * d) / days));
  return out;
}

export function buildDays(all: Track, breaks: number[], stops: DayStop[], names: string[] = []): Day[] {
  const ends = [0, ...breaks, all.pts.length - 1];
  const days: Day[] = [];
  for (let d = 0; d < ends.length - 1; d++) {
    const i = ends[d];
    const j = ends[d + 1];
    const inDay = stops.filter((s) => s.at > i && s.at <= j);
    const { t } = mixByClass(all, i, j);
    const firstName = d === 0 ? stops[0]?.name ?? 'Start' : names[d - 1] ?? `Night ${d}`;
    const lastName = d === ends.length - 2 ? stops[stops.length - 1]?.name ?? 'Finish' : names[d] ?? `Night ${d + 1}`;
    days.push({
      n: d + 1, i, j,
      from: firstName.split(',')[0],
      to: lastName.split(',')[0],
      driveS: all.t[j] - all.t[i],
      distM: all.d[j] - all.d[i],
      dwellS: inDay.reduce((a, s) => a + s.dwellS, 0),
      stops: inDay,
      shields: topShields(all, i, j, 5),
      mix: t,
      lodging: [], food: [], charge: [],
    });
  }
  return days;
}

export function makeItinerary(plan: TripPlan, s: Settings): Itinerary {
  const track = concatTracks(...plan.legs.map((l) => l.track));
  const stopsAt = tripStops(plan, track);
  const days = buildDays(track, timeBreaks(track, dayCount(plan, s)), stopsAt);
  return { track, days, stopsAt };
}

/**
 * Snap each overnight to a real town near the time-based break, then look up places to sleep, eat
 * and (for EVs) charge. Uses one Overpass request for towns and one for the rest.
 */
export async function enrichItinerary(it: Itinerary, s: Settings): Promise<Itinerary> {
  const { track } = it;
  const breaks = it.days.slice(0, -1).map((d) => d.j);
  const names: string[] = [];
  const newBreaks: number[] = [];
  if (breaks.length) {
    const q = `[out:json][timeout:25];(${breaks
      .map((b) => `node["place"~"^(city|town)$"]["name"](around:40000,${track.pts[b][0].toFixed(4)},${track.pts[b][1].toFixed(4)});`)
      .join('')});out tags 400;`;
    // If the town lookup fails the plan still works: overnights keep their time-based spots.
    const towns = (await overpass(q, 30_000).catch(() => [])).filter((e) => e.tags?.name && elPos(e)).map((e) => ({ name: e.tags!.name, p: elPos(e)! }));
    breaks.forEach((b, k) => {
      const lo = k === 0 ? 0 : newBreaks[k - 1] + 1;
      let best: { name: string; idx: number; score: number } | null = null;
      for (const t of towns) {
        const n = nearestIndex(track, t.p);
        if (n.m > 8000 || n.idx <= lo || n.idx >= track.pts.length - 1) continue;
        const score = Math.abs(track.t[n.idx] - track.t[b]) + n.m; // seconds off schedule + metres off route
        if (Math.abs(track.t[n.idx] - track.t[b]) > 5400) continue; // within 90 minutes of plan
        if (!best || score < best.score) best = { name: t.name, idx: n.idx, score };
      }
      if (best) {
        newBreaks.push(best.idx);
        names.push(best.name);
        return;
      }
      // No town right on the route near this time: keep the break, name it after the closest town.
      const near = towns.map((t) => ({ t, m: hav(t.p, track.pts[b]) })).sort((x, y) => x.m - y.m)[0];
      newBreaks.push(Math.max(b, lo));
      names.push(near && near.m < 40_000 ? `near ${near.t.name}` : nearestLabel(track, b));
    });
  }
  const days = buildDays(track, newBreaks, it.stopsAt, names);

  const v = vehicleById(s.vehicleId);
  const wantFood = s.interests.includes('food');
  const nights = days.slice(0, -1).map((d) => track.pts[d.j]);
  const chargePts: { day: number; p: LatLng }[] = [];
  if (v.ev) {
    days.forEach((d, k) => {
      const usable = s.evRangeMi * 0.8 * 1609.344;
      const n = chargesForDay(d.distM / 1609.344, s.evRangeMi);
      for (let c = 1; c <= n; c++) chargePts.push({ day: k, p: track.pts[indexAtDist(track, track.d[d.i] + usable * c * 0.95)] });
    });
  }
  const parts: string[] = [];
  for (const p of nights) {
    const a = `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
    parts.push(`nwr["tourism"~"^(motel|hotel|camp_site|guest_house)$"]["name"](around:10000,${a});`);
    if (wantFood) parts.push(`nwr["amenity"~"^(restaurant|cafe)$"]["name"](around:6000,${a});`);
  }
  for (const c of chargePts) parts.push(`node["amenity"="charging_station"](around:20000,${c.p[0].toFixed(4)},${c.p[1].toFixed(4)});`);
  if (parts.length) {
    const els = await overpass(`[out:json][timeout:25];(${parts.join('')});out center tags 800;`, 30_000).catch(() => []);
    const places = els
      .map((e) => ({ e, p: elPos(e) }))
      .filter((x): x is { e: (typeof els)[number]; p: LatLng } => !!x.p);
    days.slice(0, -1).forEach((d, k) => {
      const night = nights[k];
      const near = places.filter((x) => hav(x.p, night) < 12_000).sort((a, b) => hav(a.p, night) - hav(b.p, night));
      const tag = (x: (typeof near)[number]) => x.e.tags ?? {};
      d.lodging = near.filter((x) => tag(x).tourism).slice(0, 4).map((x) => place(x.p, tag(x).name, tag(x).tourism.replace('_', ' ')));
      if (wantFood) {
        const food = near.filter((x) => tag(x).amenity && tag(x).name);
        food.sort((a, b) => Number(/diner|american|bbq|barbecue/.test(tag(b).cuisine ?? '')) - Number(/diner|american|bbq|barbecue/.test(tag(a).cuisine ?? '')));
        d.food = food.slice(0, 4).map((x) => place(x.p, tag(x).name, (tag(x).cuisine ?? tag(x).amenity).split(';')[0].replace('_', ' ')));
      }
    });
    for (const c of chargePts) {
      const st = places
        .filter((x) => x.e.tags?.amenity === 'charging_station' && hav(x.p, c.p) < 22_000)
        .sort((a, b) => hav(a.p, c.p) - hav(b.p, c.p))[0];
      if (st) days[c.day].charge.push(place(st.p, st.e.tags?.name ?? st.e.tags?.operator ?? 'Charging station', st.e.tags?.['socket:type1_combo'] ? 'CCS' : 'charger'));
    }
  }
  return { ...it, days };
}

const place = (p: LatLng, name: string, kind: string): Place => ({ name, lat: p[0], lng: p[1], kind });

function nearestLabel(tr: Track, idx: number): string {
  for (let k = idx; k >= 0 && k > idx - 500; k--) if (tr.lbl[k]) return `on ${tr.lbl[k].split(',')[0]}`;
  return `Night stop`;
}

export const dayTrack = (it: Itinerary, d: Day) => sliceTrack(it.track, d.i, d.j);

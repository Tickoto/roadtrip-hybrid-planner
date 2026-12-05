import type { Interest, LatLng, Track } from '../types';
import { dist, nearestIndex, samplePts } from '../geo';
import { elPos, overpass, polyArg, type OsmEl } from '../api/overpass';

export interface Poi {
  id: string;
  name: string;
  lat: number;
  lng: number;
  cat: Interest;
  kind: string; // human label, e.g. "Waterfall"
  score: number;
  offM: number; // distance from the route
  wikipedia?: string;
  website?: string;
}

const NICE: Record<string, string> = {
  national_park: 'National park', nature_reserve: 'Nature reserve', viewpoint: 'Viewpoint', waterfall: 'Waterfall', peak: 'Peak',
  arch: 'Natural arch', hot_spring: 'Hot spring', geyser: 'Geyser', cave_entrance: 'Cave', museum: 'Museum', attraction: 'Attraction',
  artwork: 'Roadside art', diner: 'Classic diner', monument: 'Monument', memorial: 'Memorial', fort: 'Historic fort',
  battlefield: 'Battlefield', ruins: 'Ruins', archaeological_site: 'Archaeological site', castle: 'Castle', ship: 'Historic ship',
  locomotive: 'Old locomotive', building: 'Historic building', mine: 'Historic mine', ghost_town: 'Ghost town',
};

/** Classify an OSM element into an interest category with a base score. */
export function scoreEl(tags: Record<string, string>): { cat: Interest; kind: string; score: number } | null {
  const wiki = tags.wikipedia || tags.wikidata ? 1 : 0;
  if (tags.boundary === 'national_park' || tags.protect_class === '2') return { cat: 'nature', kind: NICE.national_park, score: 6 + wiki };
  if (tags.natural && ['waterfall', 'arch', 'hot_spring', 'geyser', 'cave_entrance'].includes(tags.natural))
    return { cat: 'nature', kind: NICE[tags.natural], score: 3.5 + wiki };
  if (tags.natural === 'peak') return { cat: 'nature', kind: NICE.peak, score: 1.5 + wiki };
  if (tags.tourism === 'viewpoint') return { cat: 'nature', kind: NICE.viewpoint, score: 2 + wiki };
  if (tags.leisure === 'nature_reserve') return { cat: 'nature', kind: NICE.nature_reserve, score: 2.5 + wiki };
  if (tags.place === 'locality' && tags.abandoned === 'yes') return { cat: 'historic', kind: NICE.ghost_town, score: 3 + wiki };
  if (tags.historic === 'ghost_town') return { cat: 'historic', kind: NICE.ghost_town, score: 3.5 + wiki };
  if (tags.tourism === 'museum') return { cat: 'historic', kind: NICE.museum, score: 2.5 + wiki };
  if (tags.historic) {
    const k = NICE[tags.historic] ?? 'Historic site';
    return { cat: 'historic', kind: k, score: (['fort', 'battlefield', 'castle'].includes(tags.historic) ? 3 : 2.2) + wiki };
  }
  if (tags.amenity && /diner/.test(tags.cuisine ?? '')) return { cat: 'americana', kind: NICE.diner, score: 1.6 + wiki };
  if (tags.tourism === 'artwork') return { cat: 'americana', kind: NICE.artwork, score: 2 + wiki };
  if (tags.tourism === 'attraction') return { cat: 'americana', kind: NICE.attraction, score: 2 + 1.5 * wiki };
  return null;
}

export function poiQuery(poly: string, r: number, interests: Interest[]): string {
  const near = (sel: string, rr = r) => `${sel}(around:${Math.round(rr)},${poly});`;
  const q: string[] = [];
  if (interests.includes('nature')) {
    q.push(near('nwr["boundary"="national_park"]["name"]'));
    q.push(near('node["natural"~"^(waterfall|arch|hot_spring|geyser|cave_entrance)$"]["name"]'));
    q.push(near('node["natural"="peak"]["wikipedia"]', r / 2));
    q.push(near('node["tourism"="viewpoint"]["name"]', r / 3));
    q.push(near('nwr["leisure"="nature_reserve"]["wikidata"]'));
  }
  if (interests.includes('historic')) {
    q.push(near('nwr["historic"]["name"]["wikidata"]'));
    q.push(near('nwr["tourism"="museum"]["wikidata"]'));
    q.push(near('node["historic"="ghost_town"]'));
  }
  if (interests.includes('americana')) {
    q.push(near('nwr["tourism"="attraction"]["wikidata"]'));
    q.push(near('nwr["tourism"="artwork"]["wikidata"]', r / 2));
    q.push(near('node["amenity"~"^(restaurant|fast_food|cafe)$"]["cuisine"~"diner"]["name"]', r / 4));
  }
  return `[out:json][timeout:90];(${q.join('')});out center tags 600;`;
}

/** Interesting places within `radiusM` of the route. */
export async function fetchPois(tr: Track, interests: Interest[], radiusM: number): Promise<Poi[]> {
  const want = interests.filter((i) => i !== 'food');
  if (!want.length || tr.pts.length < 2) return [];
  const pts = samplePts(tr, Math.max(20_000, dist(tr) / 150));
  const els = await overpass(poiQuery(polyArg(pts), radiusM, want));
  return toPois(els, tr);
}

export function toPois(els: OsmEl[], tr: Track): Poi[] {
  const seen = new Set<string>();
  const out: Poi[] = [];
  for (const e of els) {
    const tags = e.tags ?? {};
    const p = elPos(e);
    const name = tags.name;
    if (!p || !name) continue;
    const sc = scoreEl(tags);
    if (!sc) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: `${e.type}/${e.id}`, name, lat: p[0], lng: p[1], ...sc,
      offM: nearestIndex(tr, p as LatLng).m, wikipedia: tags.wikipedia, website: tags.website,
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

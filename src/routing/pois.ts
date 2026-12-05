import type { Interest, LatLng, Track } from '../types';
import { dist, indexAtDist, nearestIndex, samplePts, sliceTrack } from '../geo';
import { elPos, overpass, OverpassHeavy, polyArg, type OsmEl } from '../api/overpass';
import { wikiNearby } from '../api/wiki';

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

export function poiQuery(poly: string, r: number, interests: Interest[], timeoutS = 25): string {
  const near = (sel: string, rr = r) => `${sel}(around:${Math.round(rr)},${poly});`;
  const q: string[] = [];
  if (interests.includes('nature')) {
    q.push(near('wr["boundary"="national_park"]["name"]'));
    q.push(near('node["natural"~"^(waterfall|arch|hot_spring|geyser|cave_entrance)$"]["name"]'));
    q.push(near('node["natural"="peak"]["wikipedia"]', r / 2));
    q.push(near('node["tourism"="viewpoint"]["name"]', r / 3));
    q.push(near('wr["leisure"="nature_reserve"]["wikidata"]', r / 2));
  }
  if (interests.includes('historic')) {
    q.push(near('nwr["historic"]["name"]["wikidata"]'));
    q.push(near('nwr["tourism"="museum"]["name"]', r / 2));
    q.push(near('node["historic"="ghost_town"]'));
  }
  if (interests.includes('americana')) {
    q.push(near('nwr["tourism"="attraction"]["name"]', r / 2));
    q.push(near('nwr["tourism"="artwork"]["wikidata"]', r / 2));
    q.push(near('node["amenity"~"^(restaurant|fast_food|cafe)$"]["cuisine"~"diner"]["name"]', r / 4));
  }
  return `[out:json][timeout:${timeoutS}];(${q.join('')});out center tags 250;`;
}

/** Cut a track into pieces of about `lenM` (by distance), returned as index ranges. */
export function chunkRanges(tr: Track, lenM: number): [number, number][] {
  const out: [number, number][] = [];
  const total = dist(tr);
  const n = Math.max(1, Math.round(total / lenM));
  let i = 0;
  for (let k = 1; k <= n; k++) {
    const j = k === n ? tr.pts.length - 1 : Math.max(i + 1, indexAtDist(tr, (total * k) / n));
    if (j > i) out.push([i, j]);
    i = j;
  }
  return out;
}

const CHUNK_M = 220_000;

export interface PoiResult { pois: Poi[]; failed: number; chunks: number; source: 'osm' | 'wikipedia' | 'mixed' }

/**
 * Interesting places within `radiusM` of the route. The route is queried in ~220 km pieces
 * (one long `around` query times out on the public servers). A piece that is too heavy is split
 * in two; a piece Overpass can't answer falls back to Wikipedia's geosearch.
 */
export async function fetchPois(
  tr: Track, interests: Interest[], radiusM: number, onProgress?: (done: number, total: number) => void,
): Promise<PoiResult> {
  const want = interests.filter((i) => i !== 'food');
  if (!want.length || tr.pts.length < 2) return { pois: [], failed: 0, chunks: 0, source: 'osm' };
  const ranges = chunkRanges(tr, CHUNK_M);
  const els: OsmEl[] = [];
  const wiki: Poi[] = [];
  let failed = 0;
  let wikiUsed = 0;
  let osmDown = false;
  let done = 0;

  const osmPiece = async (i: number, j: number, depth: number): Promise<void> => {
    const piece = sliceTrack(tr, i, j);
    const pts = samplePts(piece, Math.max(8_000, radiusM / 2));
    try {
      els.push(...(await overpass(poiQuery(polyArg(pts), radiusM, want), 35_000)));
    } catch (e) {
      if (e instanceof OverpassHeavy && depth < 2 && j - i > 4) {
        const m = indexAtDist(tr, (tr.d[i] + tr.d[j]) / 2);
        await osmPiece(i, m, depth + 1);
        await osmPiece(m, j, depth + 1);
        return;
      }
      if (!(e instanceof OverpassHeavy)) osmDown = true;
      throw e;
    }
  };

  const run = async ([i, j]: [number, number]) => {
    try {
      if (osmDown) throw new Error('Overpass unavailable');
      await osmPiece(i, j, 0);
    } catch {
      try {
        wiki.push(...(await wikiPiece(tr, i, j, radiusM, want)));
        wikiUsed++;
      } catch {
        failed++;
      }
    }
    onProgress?.(++done, ranges.length);
  };

  // Two at a time: public Overpass servers give each client two query slots.
  const queue = [...ranges];
  await Promise.all([0, 1].map(async () => {
    while (queue.length) await run(queue.shift()!);
  }));

  const osm = toPois(els, tr);
  const names = new Set(osm.map((p) => p.name.toLowerCase()));
  const merged = [...osm, ...wiki.filter((p) => !names.has(p.name.toLowerCase()))].sort((a, b) => b.score - a.score);
  const source = wikiUsed === 0 ? 'osm' : wikiUsed === ranges.length - failed && !els.length ? 'wikipedia' : 'mixed';
  return { pois: dedupe(merged), failed, chunks: ranges.length, source };
}

function dedupe(ps: Poi[]): Poi[] {
  const seen = new Set<string>();
  return ps.filter((p) => !seen.has(p.name.toLowerCase()) && seen.add(p.name.toLowerCase()));
}

const SETTLEMENT = /^(former |defunct )?(city|town|village|hamlet|borough|county|township|unincorporated|census[- ]designated|human settlement|community|neighborhood|suburb|place in|school|high school|elementary|university|college|church|radio|television|tv |airport|railway|railroad|train station|company|newspaper|highway|road|street|interstate|u\.s\. route|state route|state highway|county seat|census|american politician|american|person|species|river|creek|lake|reservoir|mountain range|census tract)/i;

/** Classify a Wikipedia article by its short description (falling back to the title). */
export function scoreWiki(desc: string, title: string): { cat: Interest; kind: string; score: number } | null {
  const d = desc || title;
  if (/\bghost town\b/i.test(d)) return { cat: 'historic', kind: 'Ghost town', score: 4 };
  if (SETTLEMENT.test(desc)) return null;
  if (/national park/i.test(d)) return { cat: 'nature', kind: 'National park', score: 6 };
  if (/\b(waterfall|falls)\b/i.test(d)) return { cat: 'nature', kind: 'Waterfall', score: 4 };
  if (/\b(cave|cavern)s?\b/i.test(d)) return { cat: 'nature', kind: 'Cave', score: 4 };
  if (/\b(hot spring|geyser|natural arch|canyon|gorge|butte|mesa|rock formation|sand dunes?)\b/i.test(d)) return { cat: 'nature', kind: 'Natural wonder', score: 4 };
  if (/\b(state park|national (forest|monument|wildlife refuge|recreation area|grassland|preserve)|nature (reserve|preserve)|wildlife refuge)\b/i.test(d)) return { cat: 'nature', kind: 'Park', score: 3 };
  if (/\b(battlefield|battle site|historic site|national historic|historic landmark|fort)\b/i.test(d)) return { cat: 'historic', kind: 'Historic site', score: 3.2 };
  if (/\bmuseum\b/i.test(d)) return { cat: 'historic', kind: 'Museum', score: 3 };
  if (/\b(roadside attraction|diner|drive-in|motel|gas station|filling station|service station|neon sign|statue|sculpture|art installation|route 66|tourist attraction|amusement park)\b/i.test(d)) return { cat: 'americana', kind: 'Roadside Americana', score: 3 };
  if (/\b(bridge|lighthouse|mill|courthouse|historic (house|building|district)|house in|mansion|plantation|monument|memorial|nrhp|national register)\b/i.test(d)) return { cat: 'historic', kind: 'Historic building', score: 2.2 };
  return null;
}

async function wikiPiece(tr: Track, i: number, j: number, radiusM: number, want: Interest[]): Promise<Poi[]> {
  const piece = sliceTrack(tr, i, j);
  const r = Math.min(10_000, radiusM);
  const pts = samplePts(piece, Math.max(12_000, r * 1.6));
  const out: Poi[] = [];
  for (let k = 0; k < pts.length; k += 4) {
    const batch = await Promise.all(pts.slice(k, k + 4).map((p) => wikiNearby(p, r)));
    for (const w of batch.flat()) {
      const sc = scoreWiki(w.desc, w.title);
      if (!sc || !want.includes(sc.cat)) continue;
      const p: LatLng = [w.lat, w.lng];
      out.push({
        id: `wiki/${w.title}`, name: w.title, lat: w.lat, lng: w.lng, ...sc, kind: w.desc ? cap(w.desc) : sc.kind,
        offM: nearestIndex(tr, p).m, wikipedia: `en:${w.title}`,
      });
    }
  }
  return out;
}

const cap = (s: string) => (s.length > 48 ? s.slice(0, 46) + '…' : s.charAt(0).toUpperCase() + s.slice(1));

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

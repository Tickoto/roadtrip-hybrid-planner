import { cacheGet, cachePut } from './cache';

export interface WikiSummary { title: string; extract: string; url: string; thumb?: string }

/** Summary for an OSM `wikipedia` tag such as "en:Cadillac Ranch". English only. */
export async function wikiSummary(tag: string): Promise<WikiSummary | null> {
  const m = /^en:(.+)$/.exec(tag);
  if (!m) return null;
  const title = m[1];
  const ck = `wiki:${title}`;
  const hit = await cacheGet<WikiSummary>(ck);
  if (hit) return hit;
  const res = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`);
  if (!res.ok) return null;
  const j = await res.json();
  const out: WikiSummary = {
    title: j.title,
    extract: j.extract ?? '',
    url: j.content_urls?.desktop?.page ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    thumb: j.thumbnail?.source,
  };
  await cachePut(ck, out);
  return out;
}

export interface WikiPlace { title: string; lat: number; lng: number; desc: string }

/** Wikipedia articles within `radiusM` (max 10 km) of a point. Used when Overpass is unavailable. */
export async function wikiNearby(p: [number, number], radiusM: number): Promise<WikiPlace[]> {
  const r = Math.min(10_000, Math.max(100, Math.round(radiusM)));
  const ck = `wikinear:${p[0].toFixed(3)},${p[1].toFixed(3)},${r}`;
  const hit = await cacheGet<WikiPlace[]>(ck);
  if (hit) return hit;
  const qs = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', origin: '*',
    generator: 'geosearch', ggscoord: `${p[0]}|${p[1]}`, ggsradius: String(r), ggslimit: '50',
    prop: 'coordinates|description',
  });
  const res = await fetch(`https://en.wikipedia.org/w/api.php?${qs}`);
  if (!res.ok) throw new Error(`Wikipedia ${res.status}`);
  const j = await res.json();
  const out: WikiPlace[] = [];
  for (const pg of j.query?.pages ?? []) {
    const c = pg.coordinates?.[0];
    if (c) out.push({ title: pg.title, lat: c.lat, lng: c.lon, desc: pg.description ?? '' });
  }
  await cachePut(ck, out);
  return out;
}

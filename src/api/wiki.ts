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

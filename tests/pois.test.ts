import { vi } from 'vitest';
import { chunkRanges, fetchPois, scoreWiki } from '../src/routing/pois';
import { overpass, overpassFailure } from '../src/api/overpass';
import { lineTrack } from './mock';

const tr = lineTrack([[35.2, -101.8], [35.08, -106.65]], 110, 'interstate', 'I 40'); // ~440 km
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async (): Promise<string> => JSON.stringify(body) });

afterEach(() => vi.unstubAllGlobals());

describe('overpass client', () => {
  it('treats a timeout remark as a failure and does not cache it', async () => {
    expect(overpassFailure({ remark: 'runtime error: Query timed out in "query" at line 1 after 91 seconds.' })).toMatch(/timed out/);
    expect(overpassFailure({})).toBeNull();
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async () => (n++ === 0 ? ok({ elements: [], remark: 'runtime error: Query timed out' }) : ok({ elements: [{ type: 'node', id: 1 }] }))));
    const q = '[out:json];node(1);out;';
    await expect(overpass(q)).rejects.toThrow(/timed out/);
    expect(await overpass(q)).toHaveLength(1);
  });
  it('moves on to another server after an error page', async () => {
    const f = vi.fn().mockResolvedValueOnce({ ok: true, status: 200, text: async () => '<html>Error: runtime error</html>' }).mockResolvedValue(ok({ elements: [{ type: 'node', id: 2 }] }));
    vi.stubGlobal('fetch', f);
    expect(await overpass('[out:json];node(2);out;')).toHaveLength(1);
    expect(f.mock.calls[0][0]).not.toBe(f.mock.calls[1][0]);
  });
});

describe('fetchPois', () => {
  it('queries the route in pieces', async () => {
    expect(chunkRanges(tr, 220_000)).toHaveLength(2);
    const f = vi.fn(async () => ok({ elements: [{ type: 'node', id: 9, lat: 35.19, lon: -101.99, tags: { name: 'Cadillac Ranch', tourism: 'attraction' } }] }));
    vi.stubGlobal('fetch', f);
    const r = await fetchPois(tr, ['americana'], 15_000);
    expect(f).toHaveBeenCalledTimes(2);
    expect(r.pois.map((p) => p.name)).toEqual(['Cadillac Ranch']);
    expect(r.failed).toBe(0);
  });
  it('falls back to Wikipedia when Overpass is down', async () => {
    const wiki = { query: { pages: [
      { title: 'Blue Hole (Santa Rosa)', description: 'Artesian well and diving spot', coordinates: [{ lat: 34.94, lon: -104.67 }] },
      { title: 'Tucumcari, New Mexico', description: 'City in New Mexico, United States', coordinates: [{ lat: 35.17, lon: -103.72 }] },
      { title: 'Route 66 Auto Museum', description: 'Museum in Santa Rosa, New Mexico', coordinates: [{ lat: 34.93, lon: -104.68 }] },
    ] } };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (/wikipedia/.test(url) ? ok(wiki) : { ok: false, status: 504, text: async (): Promise<string> => '' })));
    const r = await fetchPois(tr, ['historic', 'nature'], 15_000);
    expect(r.source).toBe('wikipedia');
    expect(r.pois.map((p) => p.name)).toEqual(['Route 66 Auto Museum']);
  });
  it('reports pieces that could not be loaded at all', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    const other = lineTrack([[40, -90], [40, -86]], 110, 'interstate', 'I 70'); // nothing cached here
    const r = await fetchPois(other, ['nature'], 15_000);
    expect(r.failed).toBe(r.chunks);
    expect(r.pois).toHaveLength(0);
  });
});

describe('scoreWiki', () => {
  it('keeps sights and drops towns, roads and people', () => {
    expect(scoreWiki('Waterfall in Oregon', 'Multnomah Falls')?.cat).toBe('nature');
    expect(scoreWiki('Ghost town in Arizona', 'Two Guns')?.kind).toBe('Ghost town');
    expect(scoreWiki('City in Arkansas, United States', 'Fort Smith, Arkansas')).toBeNull();
    expect(scoreWiki('Highway in Texas', 'U.S. Route 66 in Texas')).toBeNull();
    expect(scoreWiki('Art museum in Kansas City, Missouri', 'Nelson-Atkins Museum of Art')?.kind).toBe('Museum');
  });
});

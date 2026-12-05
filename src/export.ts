import LZString from 'lz-string';
import type { LatLng, Track, Trip } from './types';
import { samplePts } from './geo';

const esc = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);

export function toGpx(name: string, tr: Track, waypoints: { name: string; lat: number; lng: number }[]): string {
  const pts = samplePts(tr, 60); // GPX apps choke on 100k points; 60 m spacing keeps every turn
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Hybrid Road Trip Planner" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><name>${esc(name)}</name></metadata>
${waypoints.map((w) => `<wpt lat="${w.lat.toFixed(6)}" lon="${w.lng.toFixed(6)}"><name>${esc(w.name)}</name></wpt>`).join('\n')}
<trk><name>${esc(name)}</name><trkseg>
${pts.map(([a, b]) => `<trkpt lat="${a.toFixed(6)}" lon="${b.toFixed(6)}"/>`).join('\n')}
</trkseg></trk>
</gpx>
`;
}

/** Google Maps directions link that keeps our road choices by pinning up to 8 via points. */
export function gmapsLink(tr: Track): string {
  const n = tr.pts.length;
  if (n < 2) return '';
  const f = (p: LatLng) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`;
  const via: LatLng[] = [];
  const total = tr.d[n - 1];
  for (let k = 1; k <= 8; k++) {
    const target = (total * k) / 9;
    let lo = 0;
    while (lo < n - 1 && tr.d[lo] < target) lo++;
    via.push(tr.pts[lo]);
  }
  const u = new URL('https://www.google.com/maps/dir/');
  u.searchParams.set('api', '1');
  u.searchParams.set('origin', f(tr.pts[0]));
  u.searchParams.set('destination', f(tr.pts[n - 1]));
  u.searchParams.set('waypoints', via.map(f).join('|'));
  u.searchParams.set('travelmode', 'driving');
  return u.toString();
}

export function download(filename: string, text: string, type = 'application/gpx+xml') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function encodeTrip(t: Trip): string {
  return LZString.compressToEncodedURIComponent(JSON.stringify(t));
}

export function decodeTrip(s: string): Trip | null {
  try {
    const json = LZString.decompressFromEncodedURIComponent(s);
    const t = json ? (JSON.parse(json) as Trip) : null;
    return t && Array.isArray(t.stops) && t.settings ? t : null;
  } catch {
    return null;
  }
}

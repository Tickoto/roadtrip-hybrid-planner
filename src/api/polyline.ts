import type { LatLng } from '../types';

/** Decode a Google-style encoded polyline (Valhalla uses precision 6). */
export function decodePolyline(str: string, precision = 6): LatLng[] {
  const f = 10 ** precision;
  const out: LatLng[] = [];
  let i = 0;
  let lat = 0;
  let lng = 0;
  while (i < str.length) {
    for (const which of [0, 1]) {
      let shift = 0;
      let result = 0;
      let b: number;
      do {
        b = str.charCodeAt(i++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += d;
      else lng += d;
    }
    out.push([lat / f, lng / f]);
  }
  return out;
}

export function encodePolyline(pts: LatLng[], precision = 6): string {
  const f = 10 ** precision;
  let out = '';
  let pl = 0;
  let pg = 0;
  const enc = (v: number) => {
    let x = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (x >= 0x20) {
      s += String.fromCharCode((0x20 | (x & 0x1f)) + 63);
      x >>= 5;
    }
    return s + String.fromCharCode(x + 63);
  };
  for (const [a, b] of pts) {
    const la = Math.round(a * f);
    const lo = Math.round(b * f);
    out += enc(la - pl) + enc(lo - pg);
    pl = la;
    pg = lo;
  }
  return out;
}

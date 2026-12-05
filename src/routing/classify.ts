import type { LatLng, RoadClass, Track } from '../types';
import { buildTrack, hav, mixByClass } from '../geo';

const HISTORIC = /historic|route 66|\bold (us |u\.s\. )?(route|highway|hwy)\b|lincoln highway|national old trails|dixie highway|blue ridge parkway|natchez trace|skyline drive|overseas highway/i;
const INTERSTATE = /\b(I|Interstate|IH)[ -]?\d{1,3}\b/i;
const US = /\b(US|U\.S\.)[ -]?(Highway |Hwy |Route |Rte )?\d{1,3}\b|United States Highway|U\.S\. Route/i;
const STATE = /\b(SR|State Route|State Road|State Highway|State Hwy|Route|Highway|Hwy|Rte|[A-Z]{2})[ -]?\d{1,4}\b|Parkway|Trail\b|Pike\b/;

/** Classify one road name. `motorway` = ORS waycategory says this is a motorway. */
export function classifyName(name: string, motorway = false): RoadClass {
  const n = name || '';
  if (HISTORIC.test(n)) return 'historic';
  if (motorway || INTERSTATE.test(n)) return 'interstate';
  if (US.test(n)) return 'us';
  if (STATE.test(n)) return 'state';
  return 'local';
}

export type Shield = { kind: 'interstate' | 'us' | 'state' | 'historic'; num: string; state?: string };

/** Extract highway shields from a road name like "Stevenson Expressway, I 55" or "US 66;IL 53". */
export function shieldsIn(name: string): Shield[] {
  const out: Shield[] = [];
  if (!name) return out;
  const n = name;
  if (/route 66|historic.*66/i.test(n)) out.push({ kind: 'historic', num: '66' });
  for (const m of n.matchAll(/\b(?:I|Interstate|IH)[ -]?(\d{1,3}[A-Z]?)\b/gi)) out.push({ kind: 'interstate', num: m[1] });
  for (const m of n.matchAll(/\b(?:US|U\.S\.)[ -]?(?:Highway |Hwy |Route )?(\d{1,3}[A-Z]?)\b/gi)) out.push({ kind: 'us', num: m[1] });
  for (const m of n.matchAll(/\b([A-Z]{2})[ -](\d{1,4}[A-Z]?)\b/g)) {
    if (m[1] !== 'US' && m[1] !== 'IH') out.push({ kind: 'state', num: m[2], state: m[1] });
  }
  for (const m of n.matchAll(/\b(?:SR|State Route|State Highway)[ -]?(\d{1,4})\b/gi)) out.push({ kind: 'state', num: m[1] });
  return out;
}

export const shieldKey = (s: Shield) => `${s.kind}:${s.state ?? ''}:${s.num}`;

/** The main highways of a stretch, ranked by time spent on them. */
export function topShields(tr: Track, i = 0, j = tr.pts.length - 1, max = 6): Shield[] {
  const time = new Map<string, { s: Shield; t: number }>();
  let k = i;
  while (k < j) {
    let e = k + 1;
    while (e < j && tr.lbl[e] === tr.lbl[k]) e++;
    const t = tr.t[e] - tr.t[k];
    for (const s of shieldsIn(tr.lbl[k])) {
      const key = shieldKey(s);
      const cur = time.get(key);
      if (cur) cur.t += t;
      else time.set(key, { s, t });
    }
    k = e;
  }
  return [...time.values()]
    .filter((x) => x.t > 300)
    .sort((a, b) => b.t - a.t)
    .slice(0, max)
    .map((x) => x.s);
}

export function freewayShare(tr: Track): number {
  const { t } = mixByClass(tr);
  const total = Object.values(t).reduce((a, b) => a + b, 0);
  return total ? t.interstate / total : 0;
}

/** Share of a track on roads that make a trip interesting (old US routes, historic routes). */
export function characterShare(tr: Track): number {
  const { t } = mixByClass(tr);
  const total = Object.values(t).reduce((a, b) => a + b, 0);
  return total ? (t.historic + t.us) / total : 0;
}

interface OrsStep { distance: number; duration: number; name: string; way_points: [number, number] }
interface OrsFeature {
  geometry: { coordinates: [number, number][] };
  properties: {
    segments: { steps: OrsStep[] }[];
    extras?: { waycategory?: { values: [number, number, number][] } };
  };
}

/** Convert an ORS directions GeoJSON feature to a Track. */
export function trackFromOrs(f: OrsFeature): Track {
  const pts: LatLng[] = f.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
  const n = pts.length;
  const segDur = new Array(Math.max(0, n - 1)).fill(0);
  const lbl: string[] = new Array(n).fill('');
  const motor: boolean[] = new Array(n).fill(false);
  for (const [a, b, v] of f.properties.extras?.waycategory?.values ?? []) {
    if (v & 1) for (let k = a; k < b && k < n; k++) motor[k] = true;
  }
  for (const seg of f.properties.segments ?? []) {
    for (const st of seg.steps ?? []) {
      const [a, b] = st.way_points;
      const name = st.name && st.name !== '-' ? st.name : '';
      let len = 0;
      for (let k = a; k < b; k++) len += hav(pts[k], pts[k + 1]);
      for (let k = a; k < b; k++) {
        lbl[k] = name;
        const share = len > 0 ? hav(pts[k], pts[k + 1]) / len : 1 / (b - a);
        segDur[k] += st.duration * share;
      }
    }
  }
  if (n > 1) lbl[n - 1] = lbl[n - 2];
  const cls = lbl.map((l, k) => classifyName(l, motor[k]));
  return buildTrack(pts, segDur, cls, lbl);
}

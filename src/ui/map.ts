import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { LatLng, Stop, Track } from '../types';
import { runs, sliceTrack } from '../geo';
import type { Poi } from '../routing/pois';
import type { Day } from '../routing/itinerary';
import { esc } from './util';

export const ROAD_COLORS: Record<string, string> = {
  interstate: '#1d4f91',
  us: '#d2552a',
  state: '#c99300',
  historic: '#7a4a21',
  local: '#2f8a4e',
};
const CAT_COLORS: Record<string, string> = { historic: '#7a4a21', nature: '#2f8a4e', americana: '#c8102e', food: '#c99300' };

export const letter = (k: number) => (k < 26 ? String.fromCharCode(65 + k) : String(k + 1));

export class MapView {
  map: L.Map;
  private route = L.layerGroup();
  private marks = L.layerGroup();
  private poiLayer = L.layerGroup();
  private hi = L.layerGroup();
  private tiles: L.TileLayer;

  private dark = matchMedia('(prefers-color-scheme: dark)');
  private stadiaKey = '';

  constructor(el: HTMLElement, stadiaKey = '') {
    this.stadiaKey = stadiaKey;
    this.map = L.map(el, { zoomControl: true, preferCanvas: true }).setView([39.5, -98.35], 4);
    this.map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
    this.tiles = this.makeTiles().addTo(this.map);
    this.dark.addEventListener('change', () => this.resetTiles());
    for (const g of [this.route, this.poiLayer, this.marks, this.hi]) g.addTo(this.map);
  }

  /** Stadia tiles when we have a key (road-atlas style by day, dark at night), else OpenStreetMap's own. */
  private makeTiles(): L.TileLayer {
    const osm = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
    if (this.stadiaKey) {
      const style = this.dark.matches ? 'alidade_smooth_dark' : 'stamen_terrain';
      return L.tileLayer(`https://tiles.stadiamaps.com/tiles/${style}/{z}/{x}/{y}{r}.png?api_key=${encodeURIComponent(this.stadiaKey)}`, {
        maxZoom: 18,
        attribution: `&copy; <a href="https://stadiamaps.com/">Stadia</a>${style.startsWith('stamen') ? ' &copy; <a href="https://stamen.com/">Stamen</a>' : ''} &copy; <a href="https://openmaptiles.org/">OMT</a> ${osm}`,
      });
    }
    return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: osm });
  }

  setStadiaKey(key: string) {
    if (key === this.stadiaKey) return;
    this.stadiaKey = key;
    this.resetTiles();
  }

  private resetTiles() {
    this.tiles.remove();
    this.tiles = this.makeTiles().addTo(this.map);
    this.tiles.bringToBack();
  }

  drawStops(stops: Stop[], onRemove?: (id: string) => void) {
    this.marks.clearLayers();
    stops.forEach((s, k) => {
      const end = k === 0 || k === stops.length - 1;
      const m = L.marker([s.lat, s.lng], {
        icon: L.divIcon({ className: '', html: `<div class="pin ${end ? 'pin-end' : ''}">${letter(k)}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] }),
        keyboard: true,
        title: s.name,
      }).addTo(this.marks);
      m.bindPopup(`<b>${esc(s.name)}</b>${onRemove ? `<br><button class="linkbtn" data-rm="${esc(s.id)}">Remove stop</button>` : ''}`);
      m.on('popupopen', (e) => {
        const b = (e.popup.getElement() as HTMLElement).querySelector('[data-rm]');
        b?.addEventListener('click', () => onRemove?.(s.id));
      });
    });
  }

  drawRoute(tracks: Track[]) {
    this.route.clearLayers();
    for (const tr of tracks) {
      if (tr.pts.length < 2) continue;
      L.polyline(tr.pts, { color: '#fff', weight: 8, opacity: 0.9, interactive: false }).addTo(this.route);
    }
    for (const tr of tracks) {
      for (const r of runs(tr)) {
        L.polyline(r.pts, {
          color: ROAD_COLORS[r.cls],
          weight: r.cls === 'interstate' ? 5 : 4.5,
          opacity: 0.95,
          dashArray: r.mode === 'detour' ? '2 7' : undefined,
          lineCap: 'round',
        }).addTo(this.route);
      }
    }
  }

  drawNights(track: Track, days: Day[]) {
    days.slice(0, -1).forEach((d) => {
      const p = track.pts[d.j];
      L.marker(p, {
        icon: L.divIcon({ className: '', html: `<div class="night">N${d.n}</div>`, iconSize: [30, 20], iconAnchor: [15, 10] }),
        title: `Night ${d.n}: ${d.to}`,
      })
        .bindPopup(`<b>Night ${d.n}</b><br>${esc(d.to)}`)
        .addTo(this.route);
    });
  }

  drawPois(pois: Poi[], suggested: Set<string>, onPick: (p: Poi) => void) {
    this.poiLayer.clearLayers();
    for (const p of pois) {
      const sug = suggested.has(p.id);
      L.circleMarker([p.lat, p.lng], {
        radius: sug ? 8 : 4.5,
        color: sug ? '#111' : '#fff',
        weight: sug ? 2.5 : 1.5,
        fillColor: CAT_COLORS[p.cat],
        fillOpacity: sug ? 1 : 0.85,
      })
        .bindTooltip(`${esc(p.name)} · ${esc(p.kind)}`)
        .on('click', () => onPick(p))
        .addTo(this.poiLayer);
    }
  }

  highlight(tr: Track | null, alt?: Track) {
    this.hi.clearLayers();
    if (!tr || tr.pts.length < 2) return;
    L.polyline(tr.pts, { color: '#ffd400', weight: 12, opacity: 0.55, interactive: false }).addTo(this.hi);
    if (alt) L.polyline(alt.pts, { color: '#111', weight: 3, dashArray: '6 6', interactive: false }).addTo(this.hi);
    this.map.fitBounds(L.latLngBounds(tr.pts.concat(alt?.pts ?? [])), { padding: [40, 40] });
  }

  focus(p: LatLng, zoom = 11) {
    this.map.setView(p, zoom);
  }

  fit(tracks: Track[], stops: Stop[]) {
    const pts: LatLng[] = stops.map((s) => [s.lat, s.lng]);
    for (const t of tracks) pts.push(...t.pts.filter((_, k) => k % 20 === 0));
    if (pts.length) this.map.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 11 });
  }

  fitTrack(tr: Track, i: number, j: number) {
    const s = sliceTrack(tr, i, j);
    if (s.pts.length > 1) this.map.fitBounds(L.latLngBounds(s.pts), { padding: [30, 30] });
  }

  invalidate() {
    setTimeout(() => this.map.invalidateSize(), 50);
  }
}

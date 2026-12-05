import './styles.css';
import Sortable from 'sortablejs';
import type { Interest, LatLng, LegStyle, Stop, Trip } from './types';
import { engineReady, quotaUsed, type Engine } from './api/engine';
import { ValhallaEngine } from './api/valhalla';
import { GraphHopperEngine } from './api/graphhopper';
import { approxOrder, geocode, reverseGeocode } from './api/geocode';
import { cacheClear } from './api/cache';
import { wikiSummary } from './api/wiki';
import { MapView, letter } from './ui/map';
import { $, esc, fmtDur, fmtMi, mixBar, short } from './ui/util';
import { routeSign, shieldRow } from './ui/shields';
import { planTrip, type TripPlan } from './routing/planner';
import { enrichItinerary, makeItinerary, dayTrack, type Itinerary } from './routing/itinerary';
import { HISTORIC_ROUTES } from './routing/historic';
import { freewayShare, topShields } from './routing/classify';
import { lambdaForPct } from './routing/braid';
import type { Poi } from './routing/pois';
import { dist, dur, mixByClass } from './geo';
import { VEHICLES, vehicleById } from './vehicles';
import { energyCost, money } from './cost';
import { decodeTrip, download, encodeTrip, gmapsLink, toGpx } from './export';
import { DEMO_STOPS, History, loadConfig, loadCurrent, loadSaved, newTrip, normalizeTrip, saveConfig, saveCurrent, saveSaved, uid } from './state';

type Tab = 'trip' | 'legs' | 'days' | 'sights' | 'export' | 'settings';

const INTERESTS: { id: Interest; label: string }[] = [
  { id: 'historic', label: 'Historic highways & towns' },
  { id: 'nature', label: 'Nature & scenic' },
  { id: 'americana', label: 'Roadside Americana' },
  { id: 'food', label: 'Food & lodging' },
];
const CAT_LABEL: Record<string, string> = { historic: 'Historic', nature: 'Nature', americana: 'Americana' };

// ---------- state ----------
let cfg = loadConfig();
const ready = () => engineReady(cfg);
let trip: Trip = loadCurrent() ?? newTrip();
let plan: TripPlan | null = null;
let itin: Itinerary | null = null;
let planSig = ''; // trip snapshot the current plan was made from
let tab: Tab = 'trip';
let busy: { msg: string; ctrl: AbortController } | null = null;
let pickOnMap = false;
let locating = false;
const MY_LOC = 'my-location';
let sightFilter: string = 'all';
const undoStack = new History();

const valhalla = new ValhallaEngine(
  () => cfg.stadiaKey,
  () => {
    const v = vehicleById(trip.settings.vehicleId);
    return { costing: v.costing, truck: v.truck };
  },
  (m) => setBusyMsg(m),
);
const graphhopper = new GraphHopperEngine(
  () => ({ url: cfg.ghUrl, key: cfg.ghKey, profile: cfg.ghProfile, curvy: cfg.ghCurvy && trip.settings.vehicleId === 'moto' }),
  (m) => setBusyMsg(m),
);
const engine = (): Engine => (cfg.engine === 'graphhopper' ? graphhopper : valhalla);

const mapView = new MapView($('#map'), cfg.stadiaKey);
mapView.addLocateControl(() => locate(false));
mapView.map.on('click', async (e) => {
  if (!pickOnMap) return;
  const p: LatLng = [e.latlng.lat, e.latlng.lng];
  pickOnMap = false;
  showMapNote('');
  const name = (await reverseGeocode(p, cfg.stadiaKey)) ?? `Pin ${p[0].toFixed(3)}, ${p[1].toFixed(3)}`;
  addStop({ id: uid(), name, lat: p[0], lng: p[1] });
});

// Shared trip in the URL wins over local state.
{
  const m = /[#&]trip=([^&]+)/.exec(location.hash);
  const shared = m ? decodeTrip(m[1]) : null;
  if (shared) {
    trip = normalizeTrip({ ...shared, id: uid() });
    saveCurrent(trip);
    setTimeout(() => toast('Loaded a shared trip'), 300);
  }
  if (m) window.history.replaceState(null, '', location.pathname);
}

// ---------- helpers ----------
function toast(msg: string) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout((toast as any).h);
  (toast as any).h = setTimeout(() => t.classList.remove('show'), 3200);
}
function showMapNote(msg: string) {
  const n = $('#mapnote');
  n.textContent = msg;
  n.hidden = !msg;
}
const sig = (t: Trip) => JSON.stringify({ s: t.stops, l: t.legStyles, st: t.settings, d: t.dismissed });
const stale = () => !!plan && sig(trip) !== planSig;

/** Mutate the trip with undo + persistence. */
function change(fn: (t: Trip) => void, rerender = true) {
  undoStack.push(trip);
  const next = structuredClone(trip);
  fn(next);
  trip = next;
  saveCurrent(trip);
  ($('#undo') as HTMLButtonElement).disabled = !undoStack.size;
  mapView.drawStops(trip.stops, removeStop);
  if (rerender) render();
}

function addStop(s: Stop) {
  change((t) => t.stops.push(s));
  if (trip.stops.length === 1) mapView.focus([s.lat, s.lng], 7);
  else if (!plan) mapView.fit([], trip.stops);
}
function removeStop(id: string) {
  change((t) => (t.stops = t.stops.filter((s) => s.id !== id)));
}

/**
 * Precise current position (GPS where available). With `asStart`, it becomes the trip's first stop,
 * replacing an earlier "my location" start.
 */
function locate(asStart: boolean) {
  if (!('geolocation' in navigator)) return toast("This browser can't share your location");
  if (locating) return;
  locating = true;
  if (tab === 'trip') render();
  toast('Finding your location…');
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const p: LatLng = [pos.coords.latitude, pos.coords.longitude];
      const acc = Math.round(pos.coords.accuracy);
      mapView.showMe(p, acc);
      if (asStart) {
        const place = await reverseGeocode(p, cfg.stadiaKey);
        const name = `My location${place ? ` (${place})` : ''}`;
        change((t) => {
          const stop = { id: MY_LOC, name, lat: p[0], lng: p[1] };
          t.stops = [stop, ...t.stops.filter((x) => x.id !== MY_LOC)];
        }, false);
      }
      locating = false;
      render();
      const ft = Math.round(acc * 3.281);
      toast(`${asStart ? 'Start set to your location' : 'Found you'} (accurate to ${ft < 1000 ? `${ft} ft` : `${(acc / 1609).toFixed(1)} mi`})`);
    },
    (err) => {
      locating = false;
      render();
      toast(
        err.code === err.PERMISSION_DENIED
          ? 'Location is blocked. Allow it for this site in your browser settings, then try again.'
          : err.code === err.TIMEOUT
            ? "Couldn't get a precise fix in time. Try again, ideally outdoors or with Wi-Fi on."
            : "Your location isn't available right now.",
      );
    },
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
  );
}

function setBusyMsg(m: string) {
  if (!busy) return;
  busy.msg = m;
  const el = document.querySelector('.progress .msg');
  if (el) el.textContent = m;
  const q = document.querySelector('.progress .q');
  if (q) q.textContent = `${quotaUsed()} API calls today`;
}

// ---------- planning ----------
async function runPlan() {
  if (!ready()) {
    tab = 'settings';
    render();
    return toast(cfg.engine === 'valhalla' ? 'Add your free Stadia Maps key first' : 'Set up GraphHopper in Settings first');
  }
  if (trip.stops.length < 2) return toast('Add a start and a destination');
  busy?.ctrl.abort();
  const ctrl = new AbortController();
  busy = { msg: 'Starting…', ctrl };
  render();
  const snapshot = structuredClone(trip);
  try {
    const p = await planTrip(snapshot, { engine: engine(), signal: ctrl.signal, onProgress: setBusyMsg });
    plan = p;
    planSig = sig(snapshot);
    itin = makeItinerary(p, snapshot.settings);
    drawPlan();
    busy = null;
    render();
    document.querySelector('.summary')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    mapView.fit(plan.legs.map((l) => l.track), trip.stops);
    try {
      itin = await enrichItinerary(itin, snapshot.settings);
      drawPlan();
      render();
    } catch {
      toast('Could not look up overnight towns right now');
    }
  } catch (e) {
    busy = null;
    if ((e as Error).name === 'AbortError') toast('Planning cancelled');
    else {
      const msg = (e as Error).message;
      toast(msg);
      console.error(e);
    }
    render();
  }
}

function drawPlan() {
  if (!plan) return;
  mapView.drawRoute(plan.legs.map((l) => l.track));
  if (itin) mapView.drawNights(itin.track, itin.days);
  const sugg = new Set(plan.legs.flatMap((l) => l.pois.map((p) => p.poi.id)));
  mapView.drawPois(plan.pois, sugg, (p) => {
    tab = 'sights';
    sightFilter = 'all';
    render();
    openSight(p);
  });
}

// ---------- rendering ----------
function render() {
  mapView.setStadiaKey(cfg.stadiaKey);
  document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    const n = b.dataset.tab === 'sights' && plan ? plan.pois.length : b.dataset.tab === 'days' && itin ? itin.days.length : 0;
    b.innerHTML = `${b.dataset.tab![0].toUpperCase()}${b.dataset.tab!.slice(1)}${n ? `<span class="count">${n}</span>` : ''}`;
  });
  const kb = $('#keyBadge');
  kb.textContent = ready() ? (innerWidth < 480 ? 'Routing ✓' : cfg.engine === 'valhalla' ? 'Valhalla ✓' : 'GraphHopper ✓') : innerWidth < 480 ? 'Set up' : 'Set up routing';
  kb.classList.toggle('warn', !ready());
  const view = $('#view');
  view.innerHTML = { trip: tripView, legs: legsView, days: daysView, sights: sightsView, export: exportView, settings: settingsView }[tab]();
  bind[tab]?.(view);
  renderOnboard();
}

const slider = (id: string, label: string, val: string, min: number, max: number, step: number, v: number, lo: string, hi: string) => `
  <div class="slider"><label class="lbl" for="${id}"><span>${label}</span><span class="val" id="${id}-v">${val}</span></label>
  <input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${v}"><div class="ends"><span>${lo}</span><span>${hi}</span></div></div>`;

const tolText = (v: number) => {
  if (v === 0) return 'Off: fastest route';
  const l = lambdaForPct(v);
  return l >= 10 ? 'Maximum: backroads at almost any cost' : `${v}%: backroads if ≤ +${Math.round(l * 100)}% time`;
};

function tripView(): string {
  const s = trip.settings;
  const v = vehicleById(s.vehicleId);
  const stops = trip.stops.length
    ? `<ol class="stops" id="stops">${trip.stops
        .map((st, k) => `<li data-id="${esc(st.id)}"><span class="handle" aria-hidden="true" title="Drag to reorder">⠿</span><span class="badge ${k === 0 || k === trip.stops.length - 1 ? 'end' : ''}">${letter(k)}</span><span class="nm" title="${esc(st.name)}">${esc(st.name)}</span><button class="x" data-rm="${esc(st.id)}" aria-label="Remove ${esc(short(st.name))}">×</button></li>`)
        .join('')}</ol>`
    : `<div class="empty">Add where you're starting, any stops, and where you're headed.</div>`;
  const fastestNote = plan
    ? `<p class="hint">Fastest possible: <b>${fmtDur(plan.fastestS)}</b> of driving, about ${Math.max(1, Math.ceil(plan.fastestS / 3600 / s.hoursPerDay))} days at ${s.hoursPerDay} h/day. Days beyond that become backroads and detours.</p>`
    : `<p class="hint">Set 0 days to just route smartly. With days set, the fastest route is the minimum and spare time is filled with old highways and sights.</p>`;
  return `
  <h2>Stops</h2>${stops}
  <div class="add"><input type="search" id="addInput" placeholder="Add a town, address or place" autocomplete="off" aria-label="Add a stop"><div class="drop" id="drop" hidden></div></div>
  <div class="row">
    <button class="btn" id="useLoc" ${locating ? 'disabled' : ''}>${locating ? 'Locating…' : 'Use my location'}</button>
    <button class="btn ${pickOnMap ? 'on' : ''}" id="pickMap">${pickOnMap ? 'Click the map…' : 'Pick on map'}</button>
    <button class="btn" id="optimize" ${trip.stops.length < 4 ? 'disabled' : ''} title="Reorder the middle stops for the shortest trip">Optimize order</button>
    <button class="btn" id="reverse" ${trip.stops.length < 2 ? 'disabled' : ''}>Reverse</button>
  </div>

  <h2>Time budget</h2>
  <div class="grid2">
    <label class="f">Days<input type="number" id="days" min="0" max="60" value="${s.days}"></label>
    <label class="f">Driving hours per day<input type="number" id="hpd" min="1" max="16" step="0.5" value="${s.hoursPerDay}"></label>
  </div>
  ${fastestNote}
  <label class="check"><input type="checkbox" id="autofill" ${s.autoFill ? 'checked' : ''}> Fill spare time with old highways and sights</label>

  <h2>Road character</h2>
  ${slider('tol', 'Avoid freeways', tolText(s.avoidPct), 0, 100, 5, s.avoidPct, 'Fastest', 'Avoid hard')}
  <p class="hint">Each leg is routed several ways, from fastest to no freeways at all. Wherever those routes share road the planner can switch between them, so every stretch is decided on its own: a backroad is used when it costs at most the shown extra time over the freeway it replaces, and the interstate stays where leaving it would cost more. With days set, this is eased automatically if needed to fit.</p>
  ${slider('det', 'Max distance off route for detours', `${s.maxDetourMi} mi`, 5, 150, 5, s.maxDetourMi, '5 mi', '150 mi')}
  <h2>Must-drive historic routes</h2>
  <div class="chips">${HISTORIC_ROUTES.map((r) => `<button class="chip" data-route="${r.id}" aria-pressed="${s.mustRoutes.includes(r.id)}" title="${esc(r.blurb)}">${routeSign(r.shield)}${esc(r.name)}</button>`).join('')}</div>
  <p class="hint">Picked routes are followed wherever they pass near your trip, even past the budget. Others are added automatically when there's spare time.</p>

  <h2>What you like</h2>
  <div class="chips">${INTERESTS.map((i) => `<button class="chip" data-int="${i.id}" aria-pressed="${s.interests.includes(i.id)}">${i.label}</button>`).join('')}</div>

  <h2>Vehicle</h2>
  <label class="f">Type<select id="veh">${VEHICLES.map((x) => `<option value="${x.id}" ${x.id === v.id ? 'selected' : ''}>${x.name}</option>`).join('')}</select></label>
  <div class="grid2" style="margin-top:10px">${
    v.ev
      ? `<label class="f">Range (mi)<input type="number" id="range" min="50" max="600" value="${s.evRangeMi}"></label>
         <label class="f">kWh per 100 mi<input type="number" id="kwh" min="10" max="80" value="${s.kwhPer100Mi}"></label>
         <label class="f">Charging $/kWh<input type="number" id="eprice" min="0" max="2" step="0.01" value="${s.elecPrice}"></label>`
      : `<label class="f">MPG<input type="number" id="mpg" min="3" max="80" value="${s.mpg}"></label>
         <label class="f">Fuel $/gal<input type="number" id="fprice" min="1" max="10" step="0.05" value="${s.fuelPrice}"></label>`
  }</div>
  ${v.truck ? `<p class="hint">Routed as a large vehicle (height ${v.truck.height} m, ${v.truck.weight} t, ${v.truck.length} m), so low bridges and tight roads are avoided${cfg.engine === 'graphhopper' ? ` (GraphHopper profile "${esc(cfg.ghProfile)}" is used: pick a truck profile in Settings)` : ''}.</p>` : ''}
  ${v.id === 'moto' ? `<p class="hint">Motorcycle: freeway avoidance is raised by 15%${cfg.engine === 'graphhopper' && cfg.ghCurvy ? ' and curvy roads are preferred' : ''}.</p>` : ''}

  <button class="primary ${stale() ? 'stale' : ''}" id="plan" ${busy ? 'disabled' : ''}>${plan ? (stale() ? 'Re-plan with changes' : 'Re-plan trip') : 'Plan my trip'}</button>
  ${busy ? `<div class="progress"><span class="spin"></span><span class="msg">${esc(busy.msg)}</span><button class="linkbtn" id="cancel">Cancel</button></div><p class="hint q">${quotaUsed()} routing calls today</p>` : ''}
  ${summaryCard()}`;
}

function summaryCard(): string {
  if (!plan || !itin) return '';
  const s = trip.settings;
  const all = itin.track;
  const miles = dist(all) / 1609.344;
  const cost = energyCost(miles, s);
  const { t } = mixByClass(all);
  const hist = plan.legs.flatMap((l) => l.historic);
  const sights = plan.legs.flatMap((l) => l.pois);
  return `<div class="summary">
    <div class="big">
      <div><b>${Math.round(miles).toLocaleString('en-US')}</b><span>miles</span></div>
      <div><b>${(plan.driveS / 3600).toFixed(1)} h</b><span>driving</span></div>
      <div><b>${itin.days.length}</b><span>${itin.days.length === 1 ? 'day' : 'days'}</span></div>
      <div><b>${money(cost.dollars)}</b><span>${vehicleById(s.vehicleId).ev ? 'charging' : 'fuel'}</span></div>
    </div>
    ${mixBar(t)}
    <p class="hint">${fmtDur(plan.driveS - plan.fastestS)} longer than the fastest route${sights.length ? `, plus ${fmtDur(plan.dwellS)} at ${sights.length} sights` : ''}. ${esc(cost.detail)}.</p>
    ${hist.length ? `<p class="hint">Following: ${hist.map((h) => `<b>${esc(h.name)}</b> (${esc(h.towns[0])} → ${esc(h.towns[h.towns.length - 1])})`).join(', ')}</p>` : ''}
    ${plan.warnings.map((w) => `<p class="note warn">${esc(w)}</p>`).join('')}
    ${plan.notes.map((w) => `<p class="note">${esc(w)}</p>`).join('')}
    ${stale() ? `<p class="note">You've changed the trip since this plan. Press Re-plan to update it.</p>` : ''}
  </div>`;
}

function legsView(): string {
  if (!plan) return noPlan('Plan the trip to see each leg and the road choices made for it.');
  const styleOpts = (cur: LegStyle) =>
    [
      ['smart', 'Smart: avoid freeways when it’s cheap'],
      ['interstate', 'Interstate: fastest'],
      ['backroads', 'Backroads: no freeways'],
      ...HISTORIC_ROUTES.map((r) => [`historic:${r.id}`, `Historic: ${r.name}`]),
    ]
      .map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`)
      .join('');
  const pct = (l: number) => (l >= 10 ? 'any' : `+${Math.round(l * 100)}%`);
  const ex = plan.explored.length
    ? `<div class="card"><h3>How the hybrid was chosen</h3><p class="meta">Each leg was routed several ways: fastest, freeway-avoiding, and local backroad options beside long freeway stretches (${plan.legs.reduce((a, l) => a + l.alternatives, 0)} routes in all). Where those routes share road they can be swapped, so a backroad stretch is used whenever it is at most <b>${pct(plan.tolerance)}</b> slower than the freeway it replaces${plan.budgetS != null ? `, within your ${fmtDur(plan.budgetS)} of driving` : ''}. Other tolerances:</p><ul class="list">${plan.explored
        .map((e) => `<li><b class="dot c-${e.used ? 'interstate' : e.fits ? 'local' : 'us'}"></b><span>${pct(e.tolerance)} → ${fmtDur(e.driveS)}, ${Math.round((100 * e.freewayS) / Math.max(1, e.driveS))}% freeway</span><span class="k">${e.used ? 'used' : plan!.budgetS == null ? '' : e.fits ? 'fits' : 'over budget'}</span></li>`)
        .join('')}</ul></div>`
    : '';
  return ex + plan.legs
    .map((leg, n) => {
      const { t } = mixByClass(leg.track);
      const fw = (tr: typeof leg.track) => Math.round(freewayShare(tr) * 100);
      return `<div class="card">
        <h3>${letter(n)} → ${letter(n + 1)} · ${esc(short(leg.from.name))} to ${esc(short(leg.to.name))}</h3>
        <p class="meta"><b>${fmtMi(dist(leg.track))}</b> · <b>${fmtDur(dur(leg.track))}</b> driving · fastest ${fmtDur(dur(leg.fastest))}</p>
        ${shieldRow(topShields(leg.track))}
        <label class="f" style="margin-top:10px">Road style for this leg<select data-leg="${esc(leg.key)}">${styleOpts(leg.style)}</select></label>
        ${mixBar(t)}
        ${leg.historic.map((h) => `<p class="note">${routeSign(HISTORIC_ROUTES.find((r) => r.id === h.id)?.shield ?? '')} <b>${esc(h.name)}</b> via ${esc(h.towns.length > 6 ? `${h.towns.slice(0, 3).join(', ')} … ${h.towns.slice(-2).join(', ')} (${h.towns.length} towns)` : h.towns.join(', '))}: ${h.addedS >= 0 ? '+' : ''}${fmtDur(Math.abs(h.addedS))}${h.auto ? ' (added to use spare time)' : ''}</p>`).join('')}
        ${leg.pois.length ? `<p class="note">Sight detours: ${leg.pois.map((p) => `<b>${esc(p.poi.name)}</b>`).join(', ')}</p>` : ''}
        <p class="meta">Freeway share <b>${fw(leg.track)}%</b> (fastest route: ${fw(leg.fastest)}%)${leg.alternatives > 1 ? ` · mixed from ${leg.alternatives} routes meeting at ${leg.junctions} points` : ''}</p>
        <div class="row"><button class="btn" data-compare="${n}">Compare with fastest route</button></div>
      </div>`;
    })
    .join('');
}

function daysView(): string {
  if (!plan || !itin) return noPlan('Plan the trip to get a day-by-day itinerary.');
  const s = trip.settings;
  return itin.days
    .map((d) => {
      const tr = dayTrack(itin!, d);
      const cost = energyCost(d.distM / 1609.344, s);
      const placeList = (title: string, list: { name: string; kind: string }[]) =>
        list.length ? `<h2 style="margin-top:12px">${title}</h2><ul class="list">${list.map((p) => `<li><span>${esc(p.name)}</span><span class="k">${esc(p.kind)}</span></li>`).join('')}</ul>` : '';
      return `<div class="card">
        <div class="dayhead" data-day="${d.n}" role="button" tabindex="0"><span class="daynum">${d.n}</span><div><h3>${esc(d.from)} → ${esc(d.to)}</h3>
        <p class="meta"><b>${fmtMi(d.distM)}</b> · <b>${fmtDur(d.driveS)}</b> driving${d.dwellS ? ` + ${fmtDur(d.dwellS)} at sights` : ''} · ${money(cost.dollars)}</p></div></div>
        ${shieldRow(d.shields)}
        ${mixBar(d.mix)}
        ${d.stops.length ? `<ul class="list">${d.stops.map((st) => `<li><b class="dot c-${st.kind === 'sight' ? 'us' : 'interstate'}"></b><span>${esc(short(st.name))}</span><span class="k">${st.kind === 'sight' ? `sight · ${fmtDur(st.dwellS)}` : 'stop'}</span></li>`).join('')}</ul>` : ''}
        ${placeList('Charging', d.charge)}
        ${placeList(`Sleep near ${esc(d.to)}`, d.lodging)}
        ${placeList('Eat', d.food)}
        <div class="row"><a class="btn" href="${esc(gmapsLink(tr))}" target="_blank" rel="noopener">Open day in Google Maps</a><button class="btn" data-gpx="${d.n}">GPX</button></div>
      </div>`;
    })
    .join('');
}

function sightsView(): string {
  if (!plan) return noPlan('Plan the trip to find sights along the way.');
  if (!plan.pois.length) return noPlan(plan.sightsNote || 'No sights found near this route. Turn on more interests on the Trip tab, or widen the detour distance.');
  const sugg = new Set(plan.legs.flatMap((l) => l.pois.map((p) => p.poi.id)));
  const cats = ['all', ...new Set(plan.pois.map((p) => p.cat))];
  const list = plan.pois.filter((p) => sightFilter === 'all' || p.cat === sightFilter).sort((a, b) => Number(sugg.has(b.id)) - Number(sugg.has(a.id)) || b.score - a.score);
  return `<div class="chips" style="margin-bottom:12px">${cats.map((c) => `<button class="chip" data-cat="${c}" aria-pressed="${sightFilter === c}">${c === 'all' ? 'All' : CAT_LABEL[c] ?? c}</button>`).join('')}</div>
  ${list
    .slice(0, 150)
    .map(
      (p) => `<div class="card sight" id="poi-${esc(p.id.replace('/', '-'))}"><b class="dot c-${p.cat === 'nature' ? 'local' : p.cat === 'historic' ? 'historic' : 'us'}"></b><div>
      <h3>${esc(p.name)}${sugg.has(p.id) ? '<span class="sugg">On your route</span>' : ''}</h3>
      <p class="meta">${esc(p.kind)} · ${p.offM < 1609 ? 'right on the route' : `${fmtMi(p.offM)} off route`}</p>
      <div class="wiki" data-wiki="${esc(p.id)}"></div>
      <div class="acts"><button class="btn" data-show="${esc(p.id)}">Show</button><button class="btn" data-addpoi="${esc(p.id)}">Add as stop</button>${
        sugg.has(p.id) ? `<button class="btn" data-dismiss="${esc(p.id)}">Not interested</button>` : ''
      }${p.website ? `<a class="btn" href="${esc(p.website)}" target="_blank" rel="noopener">Website</a>` : ''}</div></div></div>`,
    )
    .join('')}`;
}

function exportView(): string {
  const saved = loadSaved();
  return `<h2>Trip name</h2><input type="text" id="tname" value="${esc(trip.name)}" aria-label="Trip name">
  <h2>Take it with you</h2>
  <div class="row">
    <button class="btn" id="gpx" ${plan ? '' : 'disabled'}>Download GPX (whole trip)</button>
    <button class="btn" id="share" ${trip.stops.length ? '' : 'disabled'}>Copy share link</button>
  </div>
  <p class="hint">GPX works with Gaia, OsmAnd, Garmin and most nav apps. Each day on the Days tab also opens in Google Maps with via points that keep your road choices. Share links hold your stops and settings, never your API key.</p>
  ${plan && itin ? `<h2>Google Maps by day</h2><ul class="list">${itin.days.map((d) => `<li><a href="${esc(gmapsLink(dayTrack(itin!, d)))}" target="_blank" rel="noopener">Day ${d.n}: ${esc(d.from)} → ${esc(d.to)}</a></li>`).join('')}</ul>` : ''}
  <h2>Saved trips</h2>
  <div class="row"><button class="btn" id="save" ${trip.stops.length ? '' : 'disabled'}>Save this trip</button><button class="btn" id="newtrip">New trip</button></div>
  ${saved.length ? `<ul class="list" style="margin-top:12px">${saved.map((t) => `<li><button class="linkbtn" data-load="${esc(t.id)}">${esc(t.name)}</button><span class="k">${t.stops.length} stops</span><button class="x" data-del="${esc(t.id)}" aria-label="Delete ${esc(t.name)}">×</button></li>`).join('')}</ul>` : '<p class="hint">Trips are saved in this browser only.</p>'}`;
}

function settingsView(): string {
  const gh = cfg.engine === 'graphhopper';
  return `<h2>Routing engine</h2>
  <div class="chips"><button class="chip" data-engine="valhalla" aria-pressed="${!gh}">Valhalla (Stadia Maps)</button><button class="chip" data-engine="graphhopper" aria-pressed="${gh}">GraphHopper</button></div>
  <p class="hint">${
    gh
      ? 'GraphHopper adds true historic-corridor preference (the route hugs old Route 66 rather than hopping between towns) and, for motorcycles, curvy-road preference. Use a paid key, or your own free server.'
      : 'Valhalla routes each leg in one search with a graded freeway preference. Free for personal use with a Stadia Maps key.'
  }</p>
  ${
    gh
      ? `${ghSettings()}<h2>Stadia Maps key (optional)</h2><input type="password" id="stadiaKey" value="${esc(cfg.stadiaKey)}" placeholder="For better place search" autocomplete="off" aria-label="Stadia Maps API key"><p class="hint">Without it, place search uses Photon (free, no key).</p>`
      : `<h2>Stadia Maps API key</h2><input type="password" id="stadiaKey" value="${esc(cfg.stadiaKey)}" placeholder="Paste your key" autocomplete="off" aria-label="Stadia Maps API key">${stadiaSteps()}`
  }
  <div class="row"><button class="btn on" id="saveCfg">Save</button><button class="btn" id="testCfg">Test routing</button></div>
  <p class="hint">Keys are stored only in this browser and never go into share links.</p>
  <h2>Usage</h2><p class="hint">${quotaUsed()} routing calls made from this browser today. Results are cached, so re-planning is cheap.</p>
  <div class="row"><button class="btn" id="clearCache">Clear route cache</button></div>
  <h2>How it works</h2>
  <ul class="list" style="display:block;font-size:14px;line-height:1.5">
    <li>1. The fastest route is found first. It is the minimum for your time budget.</li>
    <li>2. Each leg is routed in one search with freeways made more expensive (your Avoid freeways setting), so the router keeps the interstate only where leaving it would cost a lot.</li>
    <li>3. With days set, a few avoidance levels are tried for the whole trip and the strongest that fits is kept. One level everywhere puts the extra time where it buys the most backroad.</li>
    <li>4. Spare time goes to historic routes near the trip (Route 66, Lincoln Highway…), then to the best-rated sights.</li>
    <li>5. Days are split evenly by driving time and snapped to real towns, with lodging and food nearby.</li>
  </ul>
  <h2>Data</h2><p class="hint">Map data © OpenStreetMap contributors. Map tiles by Stadia Maps &amp; Stamen, or OpenStreetMap. Routing by Valhalla via Stadia Maps, or GraphHopper. Place search by Stadia Maps or Photon. Sights via the Overpass API and Wikipedia.</p>`;
}

const ghSettings = () => `<h2>GraphHopper server</h2>
  <label class="f">Server URL<input type="text" id="ghUrl" value="${esc(cfg.ghUrl)}" placeholder="https://graphhopper.com/api/1 or http://localhost:8989"></label>
  <label class="f" style="margin-top:10px">API key (hosted GraphHopper only)<input type="password" id="ghKey" value="${esc(cfg.ghKey)}" autocomplete="off"></label>
  <label class="f" style="margin-top:10px">Profile<input type="text" id="ghProfile" value="${esc(cfg.ghProfile)}" placeholder="car"></label>
  <label class="check"><input type="checkbox" id="ghCurvy" ${cfg.ghCurvy ? 'checked' : ''}> Prefer curvy roads on a motorcycle (needs the curvature value on your server)</label>
  <p class="hint">Hosted: custom models need a paid plan with flexible mode. Self-hosted: run the open-source server with a US map file, a profile that allows custom models, and CORS enabled. See the README.</p>`;

const stadiaSteps = () => `<ol>
  <li>Create a free account at <a href="https://client.stadiamaps.com/signup/" target="_blank" rel="noopener">stadiamaps.com</a> (free for non-commercial use).</li>
  <li>Create a property and an API key in the dashboard.</li>
  <li>Copy the key and paste it here.</li></ol>`;

const noPlan = (msg: string) => `<div class="empty">${esc(msg)}</div><button class="primary" id="plan" ${busy || trip.stops.length < 2 ? 'disabled' : ''}>Plan my trip</button>`;

function renderOnboard() {
  const box = $('#onboard');
  if (ready()) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.innerHTML = `<div class="box"><h2>Plan road trips the old-highway way</h2>
    <p class="hint" style="font-size:15px">Mix interstates, US highways and backroads, set your days, and let the planner fill spare time with Route 66, scenic byways and roadside sights. It runs on a free Stadia Maps key:</p>
    ${stadiaSteps()}
    <input type="password" id="obKey" placeholder="Paste your Stadia Maps key" aria-label="Stadia Maps API key">
    <div class="row"><button class="btn on" id="obSave">Save and start</button><button class="btn" id="obDemo">Load Chicago → Santa Monica demo</button></div>
    <p class="hint">Using GraphHopper instead? <button class="linkbtn" id="obGh">Set it up in Settings</button></p></div>`;
  $('#obGh', box).onclick = () => {
    cfg = { ...cfg, engine: 'graphhopper' };
    saveConfig(cfg);
    tab = 'settings';
    box.hidden = true;
    render();
  };
  $('#obSave', box).onclick = () => {
    const v = ($('#obKey', box) as HTMLInputElement).value.trim();
    if (!v) return toast('Paste the key first');
    cfg = { ...cfg, engine: 'valhalla', stadiaKey: v };
    saveConfig(cfg);
    render();
    toast('Key saved');
  };
  $('#obDemo', box).onclick = loadDemo;
}

function loadDemo() {
  change((t) => {
    t.name = 'Route 66 week';
    t.stops = DEMO_STOPS.map((s) => ({ ...s, id: uid() }));
    t.settings.days = 7;
    t.settings.hoursPerDay = 6;
  });
  mapView.fit([], trip.stops);
  toast(ready() ? 'Demo loaded: press Plan my trip' : 'Demo loaded: add your key to plan it');
}

async function openSight(p: Poi) {
  mapView.focus([p.lat, p.lng], 12);
  const card = document.getElementById(`poi-${p.id.replace('/', '-')}`);
  card?.scrollIntoView({ block: 'center' });
  const w = card?.querySelector<HTMLElement>('.wiki');
  if (!w || !p.wikipedia || w.dataset.loaded) return;
  w.dataset.loaded = '1';
  const sum = await wikiSummary(p.wikipedia).catch(() => null);
  if (!sum) return;
  w.innerHTML = `${sum.thumb ? `<img src="${esc(sum.thumb)}" alt="">` : ''}${esc(sum.extract.slice(0, 360))}${sum.extract.length > 360 ? '…' : ''} <a href="${esc(sum.url)}" target="_blank" rel="noopener">Wikipedia</a>`;
}

// ---------- event binding per tab ----------
const num = (el: HTMLInputElement, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number(el.value) || 0));

const bind: Partial<Record<Tab, (v: HTMLElement) => void>> = {
  trip(v) {
    const list = v.querySelector<HTMLElement>('#stops');
    if (list)
      Sortable.create(list, {
        handle: '.handle',
        animation: 150,
        onEnd: (e) => {
          if (e.oldIndex == null || e.newIndex == null || e.oldIndex === e.newIndex) return;
          change((t) => {
            const [m] = t.stops.splice(e.oldIndex!, 1);
            t.stops.splice(e.newIndex!, 0, m);
          });
        },
      });
    v.querySelectorAll<HTMLButtonElement>('[data-rm]').forEach((b) => (b.onclick = () => removeStop(b.dataset.rm!)));
    bindSearch(v);
    $('#useLoc', v).onclick = () => locate(true);
    $('#pickMap', v).onclick = () => {
      pickOnMap = !pickOnMap;
      showMapNote(pickOnMap ? 'Click the map to drop a stop' : '');
      render();
    };
    $('#reverse', v).onclick = () => change((t) => t.stops.reverse());
    $('#optimize', v).onclick = async () => {
      try {
        const pts = trip.stops.map((s): LatLng => [s.lat, s.lng]);
        const e = engine();
        const order = e.optimizeOrder && ready() ? await e.optimizeOrder(pts) : approxOrder(pts);
        change((t) => (t.stops = order.map((i) => t.stops[i])));
        toast('Stops reordered for the shortest trip');
      } catch (e) {
        toast((e as Error).message);
      }
    };
    const onNum = (id: string, fn: (t: Trip, el: HTMLInputElement) => void) => {
      const el = $(`#${id}`, v) as HTMLInputElement | null;
      if (el) el.onchange = () => change((t) => fn(t, el));
    };
    onNum('days', (t, el) => (t.settings.days = Math.round(num(el, 0, 60))));
    onNum('hpd', (t, el) => (t.settings.hoursPerDay = num(el, 1, 16)));
    onNum('mpg', (t, el) => (t.settings.mpg = num(el, 3, 80)));
    onNum('fprice', (t, el) => (t.settings.fuelPrice = num(el, 0.5, 10)));
    onNum('range', (t, el) => (t.settings.evRangeMi = num(el, 50, 600)));
    onNum('kwh', (t, el) => (t.settings.kwhPer100Mi = num(el, 10, 80)));
    onNum('eprice', (t, el) => (t.settings.elecPrice = num(el, 0, 2)));
    ($('#autofill', v) as HTMLInputElement).onchange = (e) => change((t) => (t.settings.autoFill = (e.target as HTMLInputElement).checked));
    const tol = $('#tol', v) as HTMLInputElement;
    tol.oninput = () => ($('#tol-v', v).textContent = tolText(Number(tol.value)));
    tol.onchange = () => change((t) => (t.settings.avoidPct = Number(tol.value)));
    const det = $('#det', v) as HTMLInputElement;
    det.oninput = () => ($('#det-v', v).textContent = `${det.value} mi`);
    det.onchange = () => change((t) => (t.settings.maxDetourMi = Number(det.value)));
    v.querySelectorAll<HTMLButtonElement>('[data-route]').forEach(
      (b) =>
        (b.onclick = () =>
          change((t) => {
            const id = b.dataset.route!;
            t.settings.mustRoutes = t.settings.mustRoutes.includes(id) ? t.settings.mustRoutes.filter((x) => x !== id) : [...t.settings.mustRoutes, id];
          })),
    );
    v.querySelectorAll<HTMLButtonElement>('[data-int]').forEach(
      (b) =>
        (b.onclick = () =>
          change((t) => {
            const id = b.dataset.int as Interest;
            t.settings.interests = t.settings.interests.includes(id) ? t.settings.interests.filter((x) => x !== id) : [...t.settings.interests, id];
          })),
    );
    ($('#veh', v) as HTMLSelectElement).onchange = (e) =>
      change((t) => {
        const nv = vehicleById((e.target as HTMLSelectElement).value);
        t.settings.vehicleId = nv.id;
        if (nv.mpg) t.settings.mpg = nv.mpg;
        if (nv.ev) {
          t.settings.evRangeMi = nv.rangeMi!;
          t.settings.kwhPer100Mi = nv.kwhPer100Mi!;
        }
      });
    bindPlan(v);
    const c = v.querySelector<HTMLButtonElement>('#cancel');
    if (c) c.onclick = () => busy?.ctrl.abort();
  },
  legs(v) {
    bindPlan(v);
    v.querySelectorAll<HTMLSelectElement>('[data-leg]').forEach(
      (sel) =>
        (sel.onchange = () => {
          change((t) => (t.legStyles[sel.dataset.leg!] = sel.value as LegStyle), false);
          runPlan();
        }),
    );
    v.querySelectorAll<HTMLButtonElement>('[data-compare]').forEach(
      (b) =>
        (b.onclick = () => {
          const leg = plan!.legs[Number(b.dataset.compare)];
          mapView.highlight(leg.track, leg.fastest);
          showMapNote('Yellow: your route · dashed: fastest route');
          setTimeout(() => showMapNote(''), 5000);
        }),
    );
  },
  days(v) {
    bindPlan(v);
    v.querySelectorAll<HTMLElement>('[data-day]').forEach((h) => {
      const go = () => {
        const d = itin!.days[Number(h.dataset.day) - 1];
        mapView.highlight(null);
        mapView.fitTrack(itin!.track, d.i, d.j);
      };
      h.onclick = go;
      h.onkeydown = (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), go());
    });
    v.querySelectorAll<HTMLButtonElement>('[data-gpx]').forEach(
      (b) =>
        (b.onclick = () => {
          const d = itin!.days[Number(b.dataset.gpx) - 1];
          download(`day-${d.n}.gpx`, toGpx(`Day ${d.n}: ${d.from} to ${d.to}`, dayTrack(itin!, d), []));
        }),
    );
  },
  sights(v) {
    bindPlan(v);
    const find = (id: string) => plan!.pois.find((p) => p.id === id)!;
    v.querySelectorAll<HTMLButtonElement>('[data-cat]').forEach((b) => (b.onclick = () => ((sightFilter = b.dataset.cat!), render())));
    v.querySelectorAll<HTMLButtonElement>('[data-show]').forEach((b) => (b.onclick = () => openSight(find(b.dataset.show!))));
    v.querySelectorAll<HTMLButtonElement>('[data-addpoi]').forEach(
      (b) =>
        (b.onclick = () => {
          const p = find(b.dataset.addpoi!);
          insertStopInOrder({ id: uid(), name: p.name, lat: p.lat, lng: p.lng });
          toast(`${p.name} added as a stop. Re-plan to update the route.`);
        }),
    );
    v.querySelectorAll<HTMLButtonElement>('[data-dismiss]').forEach(
      (b) =>
        (b.onclick = () => {
          change((t) => t.dismissed.push(b.dataset.dismiss!));
          toast('Got it. Re-plan to drop it from the route.');
        }),
    );
  },
  export(v) {
    ($('#tname', v) as HTMLInputElement).onchange = (e) => change((t) => (t.name = (e.target as HTMLInputElement).value || 'My road trip'), false);
    $('#gpx', v).onclick = () => {
      if (!plan || !itin) return;
      download(`${trip.name.replace(/[^\w-]+/g, '-').toLowerCase() || 'trip'}.gpx`, toGpx(trip.name, itin.track, [...trip.stops, ...plan.legs.flatMap((l) => l.pois.map((p) => p.poi))]));
    };
    $('#share', v).onclick = async () => {
      const url = `${location.origin}${location.pathname}#trip=${encodeTrip(trip)}`;
      try {
        await navigator.clipboard.writeText(url);
        toast('Share link copied');
      } catch {
        prompt('Copy this link', url);
      }
    };
    $('#save', v).onclick = () => {
      const list = loadSaved().filter((t) => t.id !== trip.id);
      saveSaved([structuredClone(trip), ...list]);
      render();
      toast('Trip saved in this browser');
    };
    $('#newtrip', v).onclick = () => {
      undoStack.push(trip);
      trip = newTrip();
      plan = itin = null;
      saveCurrent(trip);
      mapView.drawRoute([]);
      mapView.drawPois([], new Set(), () => {});
      mapView.drawStops([], removeStop);
      tab = 'trip';
      render();
    };
    v.querySelectorAll<HTMLButtonElement>('[data-load]').forEach(
      (b) =>
        (b.onclick = () => {
          const t = loadSaved().find((x) => x.id === b.dataset.load);
          if (!t) return;
          undoStack.push(trip);
          trip = t;
          plan = itin = null;
          saveCurrent(trip);
          mapView.drawRoute([]);
          mapView.drawPois([], new Set(), () => {});
          mapView.drawStops(trip.stops, removeStop);
          mapView.fit([], trip.stops);
          tab = 'trip';
          render();
        }),
    );
    v.querySelectorAll<HTMLButtonElement>('[data-del]').forEach(
      (b) =>
        (b.onclick = () => {
          saveSaved(loadSaved().filter((x) => x.id !== b.dataset.del));
          render();
        }),
    );
  },
  settings(v) {
    const val = (id: string) => (v.querySelector<HTMLInputElement>(`#${id}`)?.value ?? '').trim();
    const readForm = () => {
      const has = (id: string) => !!v.querySelector(`#${id}`);
      cfg = {
        ...cfg,
        stadiaKey: has('stadiaKey') ? val('stadiaKey') : cfg.stadiaKey,
        ghUrl: has('ghUrl') ? val('ghUrl') || cfg.ghUrl : cfg.ghUrl,
        ghKey: has('ghKey') ? val('ghKey') : cfg.ghKey,
        ghProfile: has('ghProfile') ? val('ghProfile') || 'car' : cfg.ghProfile,
        ghCurvy: v.querySelector<HTMLInputElement>('#ghCurvy')?.checked ?? cfg.ghCurvy,
      };
      saveConfig(cfg);
    };
    v.querySelectorAll<HTMLButtonElement>('[data-engine]').forEach(
      (b) =>
        (b.onclick = () => {
          readForm();
          cfg = { ...cfg, engine: b.dataset.engine as 'valhalla' | 'graphhopper' };
          saveConfig(cfg);
          render();
        }),
    );
    $('#saveCfg', v).onclick = () => {
      readForm();
      render();
      toast(ready() ? 'Routing settings saved' : 'Saved, but routing still needs a key or server URL');
    };
    $('#testCfg', v).onclick = async () => {
      readForm();
      try {
        await engine().route({ pts: [[41.88, -87.63], [41.53, -88.08]], highways: 0.5 });
        toast(`${engine().label} works`);
      } catch (e) {
        toast((e as Error).message);
      }
    };
    $('#clearCache', v).onclick = async () => {
      await cacheClear();
      toast('Route cache cleared');
    };
  },
};

function bindPlan(v: HTMLElement) {
  const b = v.querySelector<HTMLButtonElement>('#plan');
  if (b) b.onclick = runPlan;
}

/** Put a new stop where it adds the least distance between existing stops. */
function insertStopInOrder(s: Stop) {
  change((t) => {
    if (t.stops.length < 2) return void t.stops.push(s);
    let best = 1;
    let bestCost = Infinity;
    const d = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => Math.hypot(a.lat - b.lat, (a.lng - b.lng) * Math.cos((a.lat * Math.PI) / 180));
    for (let k = 1; k < t.stops.length; k++) {
      const cost = d(t.stops[k - 1], s) + d(s, t.stops[k]) - d(t.stops[k - 1], t.stops[k]);
      if (cost < bestCost) {
        bestCost = cost;
        best = k;
      }
    }
    t.stops.splice(best, 0, s);
  });
}

function bindSearch(v: HTMLElement) {
  const input = $('#addInput', v) as HTMLInputElement;
  const drop = $('#drop', v);
  let results: { name: string; lat: number; lng: number }[] = [];
  let sel = -1;
  let timer = 0;
  let seq = 0;
  const show = () => {
    drop.hidden = !results.length;
    drop.innerHTML = results.map((r, k) => `<button type="button" data-k="${k}" class="${k === sel ? 'on' : ''}">${esc(r.name)}</button>`).join('');
    drop.querySelectorAll<HTMLButtonElement>('button').forEach((b) => (b.onmousedown = (e) => (e.preventDefault(), pick(Number(b.dataset.k)))));
  };
  const pick = (k: number) => {
    const r = results[k];
    if (!r) return;
    results = [];
    addStop({ id: uid(), name: r.name, lat: r.lat, lng: r.lng });
    requestAnimationFrame(() => ($('#addInput') as HTMLInputElement | null)?.focus());
  };
  input.oninput = () => {
    clearTimeout(timer);
    timer = window.setTimeout(async () => {
      const my = ++seq;
      try {
        const r = await geocode(input.value, cfg.stadiaKey);
        if (my !== seq) return;
        results = r;
        sel = r.length ? 0 : -1;
        show();
      } catch {
        /* ignore while typing */
      }
    }, 300);
  };
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown') sel = Math.min(results.length - 1, sel + 1);
    else if (e.key === 'ArrowUp') sel = Math.max(0, sel - 1);
    else if (e.key === 'Enter') return void (e.preventDefault(), pick(sel));
    else if (e.key === 'Escape') results = [];
    else return;
    e.preventDefault();
    show();
  };
  input.onblur = () => setTimeout(() => (drop.hidden = true), 150);
}

// ---------- global wiring ----------
document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach(
  (b) =>
    (b.onclick = () => {
      tab = b.dataset.tab as Tab;
      render();
      $('#view').scrollTop = 0;
    }),
);
$('#keyBadge').onclick = () => {
  tab = 'settings';
  render();
};
$('#undo').onclick = () => {
  const prev = undoStack.pop();
  if (!prev) return;
  trip = prev;
  saveCurrent(trip);
  ($('#undo') as HTMLButtonElement).disabled = !undoStack.size;
  mapView.drawStops(trip.stops, removeStop);
  render();
};

mapView.drawStops(trip.stops, removeStop);
if (trip.stops.length) mapView.fit([], trip.stops);
render();
mapView.invalidate();

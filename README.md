# Hybrid Road Trip Planner

Plan US road trips that mix interstates, old US highways and backroads, and fit the days you have.

- **Smart avoid-freeways, stretch by stretch.** A routing engine's "avoid highways" setting is close to all-or-nothing (Valhalla keeps the whole route on the interstate down to `use_highways` ≈ 0.38 and drops it entirely below ≈ 0.23). So each leg is routed several ways: fastest, three freeway-avoiding levels, and local backroad versions of any long freeway stretch that remains. Wherever these real routes run along the same road they "meet", and the planner can switch between them there. It then picks the cheapest path through that braid, counting each interstate second as (1 + tolerance) seconds. A backroad stretch is used whenever it is at most the tolerance slower than the freeway stretch it replaces (the *Avoid freeways* slider: 60% → up to +60% time), and the interstate stays where leaving it would cost more. Every piece is a real routed road, so nothing is forced through arbitrary waypoints.
- **Time budget.** Set days × driving hours per day. The fastest route is the minimum. If the plan runs over, the tolerance is eased (a bisection on the braid, done locally with no extra requests) until it fits, and the Legs tab shows the other tolerances with their time and freeway share. Spare time then goes to historic routes near your trip, then to the best-rated sights.
- **Historic route library.** Route 66, Lincoln Highway, US 50, Great River Road, Pacific Coast Highway, Skyline Drive & Blue Ridge Parkway, Natchez Trace, Overseas Highway and US 89. Mark any as *must-drive*, or set one as a leg's road style.
- **Per-leg road styles.** Smart, Interstate, Backroads, or a specific historic route.
- **Sights along the way** from OpenStreetMap (historic sites, museums, national parks, waterfalls, viewpoints, roadside attractions, classic diners) with Wikipedia summaries.
- **Day-by-day itinerary.** Days are split evenly and snapped to real towns, with lodging, food and, for EVs, charging stops.
- **Vehicles:** car, SUV, pickup, RV (heavy-vehicle routing), motorcycle (twistier bias), EV (range and charging).
- **Export:** GPX for the whole trip or per day, Google Maps links per day (via points keep the road choices), and share links. Trips are saved in your browser.

## Routing engines

### Valhalla via Stadia Maps (default)

1. Create a free account at <https://client.stadiamaps.com/signup/>. It's free for non-commercial use: 200,000 credits a month, and a route costs about 20.
2. Create an API key and paste it into the app. It's stored only in your browser's localStorage.

A typical cross-country plan takes 5–15 routing requests. Results are cached in IndexedDB.

### GraphHopper (optional)

GraphHopper adds what Valhalla can't do: a real **preference for historic corridors** (the route hugs old Route 66 instead of hopping between its towns), and **curvy-road preference** for motorcycles. The app sends a per-request custom model (`ch.disable: true`) with:

- motorway priority scaled by the avoid-freeways setting,
- one rectangle per segment of each historic route as `areas`: roads outside are de-prioritised, and interstates inside are strongly avoided,
- optionally, `curvature > 0.95` (straight roads) de-prioritised.

Settings → Routing engine → GraphHopper, then either:

- **Hosted:** URL `https://graphhopper.com/api/1` plus your key. Per-request custom models need a paid plan that includes flexible mode.
- **Self-hosted (free):** run the [open-source server](https://github.com/graphhopper/graphhopper) with a US (or regional) OSM file, and use `http://localhost:8989`. In `config.yml`:
  - include `road_class, road_class_link, road_environment, road_access, max_speed, curvature` in `graph.encoded_values`,
  - define a `car` profile,
  - use `profiles_lm` (landmarks) instead of CH, so per-request custom models are allowed and still fast on long routes.

  The full US needs a machine with lots of RAM (roughly 16–32 GB). A few states need far less. The browser must be allowed to call the server: if your setup doesn't send CORS headers, put it behind a small proxy that does.

Place search uses Stadia's geocoder when a Stadia key is set, otherwise [Photon](https://photon.komoot.io) (free, no key).

## Develop

```bash
npm install
npm run dev     # http://localhost:5173/roadtrip-hybrid-planner/
npm test        # unit tests (routing logic runs against a mock router)
npm run build
```

Pushing to `main` deploys to GitHub Pages via `.github/workflows/deploy.yml`. In the repo's **Settings → Pages**, set *Source* to **GitHub Actions** once.

## Code map

| Path | What |
| --- | --- |
| `src/routing/planner.ts` | Whole-trip pipeline: fastest → alternatives per leg → braid + local refinement → budget fit → historic routes → sight detours |
| `src/routing/braid.ts` | Where alternative routes share road, the junction graph, and the tolerance-weighted shortest path |
| `src/api/valhalla.ts`, `src/api/graphhopper.ts` | Routing engines behind one interface (`src/api/engine.ts`) |
| `src/api/geocode.ts` | Place search (Stadia or Photon) and a fallback stop-order optimiser |
| `src/routing/historic.ts` | Curated historic routes and corridor matching |
| `src/routing/pois.ts` | Sights along the route: Overpass queried in ~220 km pieces across several mirrors, with Wikipedia geosearch as a fallback |
| `src/routing/itinerary.ts` | Day splitting, overnight towns, lodging, food, charging |
| `src/routing/classify.ts` | Road classes and highway shields from route step names |
| `src/main.ts`, `src/ui/*` | UI |

Data © OpenStreetMap contributors · tiles © Stadia Maps, Stamen & OpenStreetMap · routing by Stadia Maps (Valhalla) or GraphHopper.

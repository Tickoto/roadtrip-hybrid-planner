# Hybrid Road Trip Planner

Plan US road trips that mix interstates, old US highways and backroads, and fit the days you have.

- **Smart avoid-freeways.** The fastest route is cut into ~100-mile stretches at interchanges. Each stretch is re-routed without freeways, and the backroad is kept when it costs less than your *freeway tolerance* (e.g. +25%). Old US highways and historic roads get an extra 10% allowance. Rejected stretches are split once and retested, so a good half can still be used.
- **Time budget.** Set days × driving hours per day. The fastest route is the minimum. If backroads overshoot, the costliest stretches go back to the interstate. Spare time is spent on historic routes near your trip, then on the best-rated sights.
- **Historic route library.** Route 66, Lincoln Highway, US 50, Great River Road, Pacific Coast Highway, Skyline Drive & Blue Ridge Parkway, Natchez Trace, Overseas Highway and US 89. Mark any as *must-drive*, or set one as a leg's road style.
- **Per-leg road styles.** Smart, Interstate, Backroads, or a specific historic route.
- **Sights along the way** from OpenStreetMap (historic sites, museums, national parks, waterfalls, viewpoints, roadside attractions, classic diners) with Wikipedia summaries.
- **Day-by-day itinerary.** Days are split evenly and snapped to real towns, with lodging, food and, for EVs, charging stops.
- **Vehicles:** car, SUV, pickup, RV (heavy-vehicle routing), motorcycle (twistier bias), EV (range and charging).
- **Export:** GPX for the whole trip or per day, Google Maps links per day (via points keep the road choices), and share links. Trips are saved in your browser.

## Setup

1. Get a free API key at <https://openrouteservice.org/dev/#/signup> (Standard plan: 2,000 routes/day, 40/minute).
2. Open the app and paste the key. It's stored only in your browser's localStorage.

Planning a cross-country trip for the first time takes one to two minutes, because of the 40-requests-per-minute limit. Results are cached in IndexedDB, so re-planning after small changes is fast.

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
| `src/routing/smartAvoid.ts` | Stretch chunking, freeway-vs-backroad decisions, budget fitting |
| `src/routing/planner.ts` | Whole-trip pipeline: fastest → smart legs → budget → historic routes → sight detours |
| `src/routing/historic.ts` | Curated historic routes and corridor matching |
| `src/routing/pois.ts` | Overpass sights query and scoring |
| `src/routing/itinerary.ts` | Day splitting, overnight towns, lodging, food, charging |
| `src/routing/classify.ts` | Road classes and highway shields from ORS step names |
| `src/api/ors.ts` | OpenRouteService client: throttle, cache, quota counter |
| `src/main.ts`, `src/ui/*` | UI |

Data © OpenStreetMap contributors · tiles © CARTO · routing by openrouteservice.

import type { LatLng, Track } from '../types';
import { hav, nearestIndex } from '../geo';

export interface HistoricRoute {
  id: string;
  name: string;
  shield: string; // short label for the brown sign
  blurb: string;
  weight: number; // how strongly to prefer it when filling spare time
  pts: [string, number, number][]; // [town, lat, lng] in signed order
}

// Towns along each route, in order. Routing through them with freeways avoided follows the old
// alignment where it survives (frontage roads, business loops, main streets).
export const HISTORIC_ROUTES: HistoricRoute[] = [
  {
    id: 'route66', name: 'Route 66', shield: '66', weight: 1.6,
    blurb: 'The Mother Road, Chicago to Santa Monica: neon motels, diners and main streets.',
    pts: [
      ['Chicago', 41.8781, -87.6298], ['Joliet', 41.525, -88.0817], ['Pontiac', 40.8809, -88.6298], ['Bloomington', 40.4842, -88.9937],
      ['Springfield, IL', 39.7817, -89.6501], ['St. Louis', 38.627, -90.1994], ['Cuba', 38.0628, -91.4035], ['Rolla', 37.9514, -91.7713],
      ['Springfield, MO', 37.209, -93.2923], ['Joplin', 37.0842, -94.5133], ['Galena', 37.0759, -94.6394], ['Miami, OK', 36.8745, -94.8775],
      ['Tulsa', 36.154, -95.9928], ['Stroud', 35.7487, -96.6584], ['Oklahoma City', 35.4676, -97.5164], ['El Reno', 35.5323, -97.955],
      ['Clinton', 35.5156, -98.9673], ['Elk City', 35.412, -99.4043], ['Shamrock', 35.2142, -100.2487], ['Amarillo', 35.222, -101.8313],
      ['Adrian', 35.2742, -102.6655], ['Tucumcari', 35.1717, -103.725], ['Santa Rosa', 34.9387, -104.6825], ['Albuquerque', 35.0844, -106.6504],
      ['Grants', 35.1473, -107.8514], ['Gallup', 35.5281, -108.7426], ['Holbrook', 34.9022, -110.1582], ['Winslow', 35.0242, -110.6974],
      ['Flagstaff', 35.1983, -111.6513], ['Williams', 35.2495, -112.191], ['Seligman', 35.3256, -112.8774], ['Peach Springs', 35.5297, -113.4247],
      ['Kingman', 35.1894, -114.053], ['Oatman', 35.0264, -114.3833], ['Needles', 34.8481, -114.6141], ['Amboy', 34.5578, -115.7447],
      ['Barstow', 34.8958, -117.0173], ['Victorville', 34.5362, -117.2928], ['San Bernardino', 34.1083, -117.2898], ['Pasadena', 34.1478, -118.1445],
      ['Santa Monica', 34.0195, -118.4912],
    ],
  },
  {
    id: 'lincoln', name: 'Lincoln Highway', shield: 'L', weight: 1.3,
    blurb: "America's first coast-to-coast highway (1913), Times Square to Lincoln Park, San Francisco.",
    pts: [
      ['New York', 40.7128, -74.006], ['Philadelphia', 39.9526, -75.1652], ['Lancaster', 40.0379, -76.3055], ['York', 39.9626, -76.7277],
      ['Gettysburg', 39.8309, -77.2311], ['Bedford', 40.0187, -78.5039], ['Pittsburgh', 40.4406, -79.9959], ['Canton', 40.799, -81.3784],
      ['Mansfield', 40.7584, -82.5154], ['Lima', 40.7426, -84.1052], ['Fort Wayne', 41.0793, -85.1394], ['Valparaiso', 41.4731, -87.0611],
      ['Joliet', 41.525, -88.0817], ['DeKalb', 41.9295, -88.7504], ['Clinton, IA', 41.8445, -90.1887], ['Cedar Rapids', 41.9779, -91.6656],
      ['Ames', 42.0308, -93.6319], ['Denison', 42.0177, -95.3553], ['Council Bluffs', 41.2619, -95.8608], ['Grand Island', 40.925, -98.342],
      ['Kearney', 40.6993, -99.0832], ['North Platte', 41.1403, -100.7601], ['Ogallala', 41.128, -101.7196], ['Sidney', 41.1428, -102.9783],
      ['Cheyenne', 41.14, -104.8202], ['Laramie', 41.3114, -105.5911], ['Rawlins', 41.7911, -107.2387], ['Rock Springs', 41.5875, -109.2029],
      ['Evanston', 41.2683, -110.9632], ['Salt Lake City', 40.7608, -111.891], ['Ely', 39.2474, -114.8886], ['Austin, NV', 39.4932, -117.0668],
      ['Fallon', 39.4735, -118.7774], ['Carson City', 39.1638, -119.7674], ['South Lake Tahoe', 38.9399, -119.9772], ['Placerville', 38.7296, -120.7985],
      ['Sacramento', 38.5816, -121.4944], ['Stockton', 37.9577, -121.2908], ['Oakland', 37.8044, -122.2712], ['San Francisco', 37.7749, -122.4194],
    ],
  },
  {
    id: 'us50', name: 'US 50 (Loneliest Road)', shield: '50', weight: 1.2,
    blurb: 'Ocean City to Sacramento through the Kansas plains, the Rockies and the Nevada basin and range.',
    pts: [
      ['Ocean City', 38.3365, -75.0849], ['Annapolis', 38.9784, -76.4922], ['Washington', 38.9072, -77.0369], ['Winchester', 39.1857, -78.1633],
      ['Clarksburg', 39.2806, -80.3445], ['Parkersburg', 39.2667, -81.5615], ['Chillicothe', 39.3331, -82.9824], ['Cincinnati', 39.1031, -84.512],
      ['Vincennes', 38.6773, -87.5286], ['St. Louis', 38.627, -90.1994], ['Jefferson City', 38.5767, -92.1735], ['Sedalia', 38.7045, -93.2283],
      ['Kansas City', 39.0997, -94.5786], ['Emporia', 38.4039, -96.1817], ['Hutchinson', 38.0608, -97.9298], ['Dodge City', 37.7528, -100.0171],
      ['Garden City', 37.9717, -100.8727], ['Lamar', 38.0872, -102.6208], ['La Junta', 37.985, -103.5438], ['Pueblo', 38.2544, -104.6091],
      ['Cañon City', 38.441, -105.2425], ['Salida', 38.5347, -105.9989], ['Gunnison', 38.5458, -106.9253], ['Montrose', 38.4783, -107.8762],
      ['Grand Junction', 39.0639, -108.5506], ['Green River', 38.9952, -110.1598], ['Delta', 39.3522, -112.5772], ['Ely', 39.2474, -114.8886],
      ['Eureka', 39.5127, -115.9608], ['Austin, NV', 39.4932, -117.0668], ['Fallon', 39.4735, -118.7774], ['Carson City', 39.1638, -119.7674],
      ['South Lake Tahoe', 38.9399, -119.9772], ['Placerville', 38.7296, -120.7985], ['Sacramento', 38.5816, -121.4944],
    ],
  },
  {
    id: 'greatriver', name: 'Great River Road', shield: 'GRR', weight: 1.3,
    blurb: 'Follows the Mississippi from its headwaters at Itasca to New Orleans.',
    pts: [
      ['Itasca', 47.2394, -95.2075], ['Bemidji', 47.4736, -94.8803], ['Brainerd', 46.358, -94.2008], ['Minneapolis', 44.9778, -93.265],
      ['Red Wing', 44.5625, -92.5338], ['Winona', 44.0499, -91.6393], ['La Crosse', 43.8014, -91.2396], ['Prairie du Chien', 43.0517, -91.1412],
      ['Dubuque', 42.5006, -90.6646], ['Davenport', 41.5236, -90.5776], ['Burlington', 40.8075, -91.1129], ['Nauvoo', 40.5506, -91.3849],
      ['Hannibal', 39.7084, -91.3585], ['Alton', 38.8906, -90.1843], ['St. Louis', 38.627, -90.1994], ['Ste. Genevieve', 37.9814, -90.0418],
      ['Cape Girardeau', 37.3059, -89.5181], ['Cairo', 37.0053, -89.1765], ['Memphis', 35.1495, -90.049], ['Helena', 34.5296, -90.5918],
      ['Greenville', 33.4101, -91.0618], ['Vicksburg', 32.3526, -90.8779], ['Natchez', 31.5604, -91.4032], ['Baton Rouge', 30.4515, -91.1871],
      ['New Orleans', 29.9511, -90.0715],
    ],
  },
  {
    id: 'pacificcoast', name: 'Pacific Coast Highway (US 101 / CA 1)', shield: '1', weight: 1.6,
    blurb: 'Olympia to San Diego along the Oregon coast, the redwoods, Big Sur and the beach towns.',
    pts: [
      ['Olympia', 47.0379, -122.9007], ['Aberdeen', 46.9754, -123.8157], ['Astoria', 46.1879, -123.8313], ['Tillamook', 45.4562, -123.8443],
      ['Lincoln City', 44.9582, -124.0179], ['Newport', 44.6368, -124.0535], ['Florence', 43.9826, -124.0998], ['Coos Bay', 43.3665, -124.2179],
      ['Gold Beach', 42.4073, -124.4218], ['Crescent City', 41.7558, -124.2026], ['Eureka, CA', 40.8021, -124.1637], ['Garberville', 40.1007, -123.7953],
      ['Leggett', 39.8655, -123.7192], ['Fort Bragg', 39.4457, -123.8053], ['Mendocino', 39.3077, -123.7995], ['Jenner', 38.4493, -123.1167],
      ['Bodega Bay', 38.3333, -123.048], ['Point Reyes Station', 38.0697, -122.8069], ['San Francisco', 37.7749, -122.4194], ['Half Moon Bay', 37.4636, -122.4286],
      ['Santa Cruz', 36.9741, -122.0308], ['Monterey', 36.6002, -121.8947], ['Big Sur', 36.2704, -121.8081], ['San Simeon', 35.6436, -121.1899],
      ['Morro Bay', 35.3658, -120.8499], ['Pismo Beach', 35.1428, -120.6413], ['Santa Barbara', 34.4208, -119.6982], ['Malibu', 34.0259, -118.7798],
      ['Santa Monica', 34.0195, -118.4912], ['Laguna Beach', 33.5427, -117.7854], ['San Diego', 32.7157, -117.1611],
    ],
  },
  {
    id: 'blueridge', name: 'Skyline Drive & Blue Ridge Parkway', shield: 'BRP', weight: 1.5,
    blurb: '570 slow, beautiful miles along the crest of the Appalachians. No trucks, no billboards.',
    pts: [
      ['Front Royal', 38.9182, -78.1944], ['Thornton Gap', 38.6626, -78.3592], ['Big Meadows', 38.5254, -78.4366], ['Rockfish Gap', 38.0317, -78.8586],
      ['Peaks of Otter', 37.4457, -79.6064], ['Roanoke', 37.271, -79.9414], ['Mabry Mill', 36.7518, -80.4042], ['Blowing Rock', 36.1354, -81.6779],
      ['Linville Falls', 35.9551, -81.9276], ['Mount Mitchell', 35.765, -82.2652], ['Asheville', 35.5951, -82.5515], ['Mount Pisgah', 35.4007, -82.7487],
      ['Waterrock Knob', 35.4605, -83.1404], ['Cherokee', 35.4743, -83.315],
    ],
  },
  {
    id: 'natchez', name: 'Natchez Trace Parkway', shield: 'NT', weight: 1.4,
    blurb: 'A 444-mile parkway on an ancient trail from Nashville to Natchez.',
    pts: [
      ['Nashville', 36.1627, -86.7816], ['Leipers Fork', 35.9578, -87.0006], ['Tupelo', 34.2576, -88.7034], ['Kosciusko', 33.0576, -89.5876],
      ['Ridgeland', 32.4285, -90.1323], ['Port Gibson', 31.9599, -90.9832], ['Natchez', 31.5604, -91.4032],
    ],
  },
  {
    id: 'overseas', name: 'Overseas Highway (US 1)', shield: '1', weight: 1.4,
    blurb: 'Island-hopping over 42 bridges from Miami to Key West.',
    pts: [
      ['Miami', 25.7617, -80.1918], ['Key Largo', 25.0865, -80.4473], ['Islamorada', 24.9243, -80.6278], ['Marathon', 24.7136, -81.0904],
      ['Big Pine Key', 24.6693, -81.3539], ['Key West', 24.5551, -81.78],
    ],
  },
  {
    id: 'us89', name: 'US 89 (National Parks Highway)', shield: '89', weight: 1.4,
    blurb: 'Flagstaff to the Canadian border past the Grand Canyon, Zion, Bryce, the Tetons, Yellowstone and Glacier.',
    pts: [
      ['Flagstaff', 35.1983, -111.6513], ['Cameron', 35.8758, -111.4135], ['Page', 36.9147, -111.4558], ['Kanab', 37.0475, -112.5263],
      ['Panguitch', 37.8228, -112.4358], ['Richfield', 38.7725, -112.0841], ['Salt Lake City', 40.7608, -111.891], ['Logan', 41.737, -111.8338],
      ['Jackson', 43.4799, -110.7624], ['Mammoth Hot Springs', 44.9766, -110.7013], ['Livingston', 45.6625, -110.561], ['Great Falls', 47.5053, -111.3008],
      ['Browning', 48.5569, -113.0134],
    ],
  },
];

export const routeById = (id: string) => HISTORIC_ROUTES.find((r) => r.id === id);

export interface HistoricCandidate {
  route: HistoricRoute;
  towns: string[];
  via: LatLng[]; // waypoints in travel order
  entry: number; // index on the track where we leave it
  exit: number; // index where we rejoin
  spanM: number; // how much of the trip it covers
  score: number;
}

/**
 * The longest run of a route's towns that lies within `maxM` of the track, oriented in travel direction.
 * Needs at least two towns and 60 km of trip covered.
 */
export function findCandidate(route: HistoricRoute, tr: Track, maxM: number): HistoricCandidate | null {
  if (tr.pts.length < 2) return null;
  // Cheap reject: bounding boxes far apart.
  const near = route.pts.map(([town, lat, lng]) => {
    const p: LatLng = [lat, lng];
    const { idx, m } = nearestIndex(tr, p);
    return { town, p, idx, ok: m <= maxM };
  });
  let best: typeof near = [];
  let cur: typeof near = [];
  for (const w of near) {
    if (w.ok) cur.push(w);
    else cur = [];
    if (cur.length > best.length) best = [...cur];
  }
  if (best.length < 2) return null;
  // Orient with the direction of travel.
  if (best[best.length - 1].idx < best[0].idx) best = best.reverse();
  // Drop any towns that would make us double back.
  const mono = [best[0]];
  for (const w of best.slice(1)) if (w.idx >= mono[mono.length - 1].idx) mono.push(w);
  if (mono.length < 2) return null;
  const entry = mono[0].idx;
  const exit = mono[mono.length - 1].idx;
  const spanM = tr.d[exit] - tr.d[entry];
  if (spanM < 60_000) return null;
  // It must run along the trip, not cross it: a north–south river road shouldn't hijack a westbound drive.
  const via = mono.map((w) => w.p);
  if (spanM < 0.6 * viaLength(via)) return null;
  return {
    route,
    towns: mono.map((w) => w.town),
    via,
    entry,
    exit,
    spanM,
    score: (spanM / 1000) * route.weight,
  };
}

/** Straight-line length of the via points (for quick sanity checks). */
export const viaLength = (via: LatLng[]) => via.slice(1).reduce((a, p, k) => a + hav(via[k], p), 0);

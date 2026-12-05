import type { Settings, Trip } from './types';
import { DEFAULT_CONFIG, type EngineConfig } from './api/engine';

export const DEFAULT_SETTINGS: Settings = {
  days: 0,
  hoursPerDay: 6,
  avoidPct: 60,
  maxDetourMi: 40,
  autoFill: true,
  interests: ['historic', 'nature', 'americana', 'food'],
  mustRoutes: [],
  vehicleId: 'car',
  mpg: 30,
  fuelPrice: 3.3,
  evRangeMi: 270,
  kwhPer100Mi: 30,
  elecPrice: 0.45,
};

export const uid = () => Math.random().toString(36).slice(2, 10);

export const newTrip = (): Trip => ({ id: uid(), name: 'My road trip', stops: [], legStyles: {}, settings: { ...DEFAULT_SETTINGS }, dismissed: [] });

export function normalizeTrip(t: Trip): Trip {
  return { ...newTrip(), ...t, settings: { ...DEFAULT_SETTINGS, ...(t.settings ?? {}) } as Settings, legStyles: t.legStyles ?? {}, dismissed: t.dismissed ?? [] };
}

const K = { cfg: 'rt-engine', cur: 'rt-current', saved: 'rt-saved' };

function get<T>(k: string, fallback: T): T {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function set(k: string, v: unknown) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* storage full or blocked */
  }
}

export const loadConfig = (): EngineConfig => ({ ...DEFAULT_CONFIG, ...get<Partial<EngineConfig>>(K.cfg, {}) });
export const saveConfig = (c: EngineConfig) => set(K.cfg, c);
export const loadCurrent = () => {
  const t = get<Trip | null>(K.cur, null);
  return t ? normalizeTrip(t) : null;
};
export const saveCurrent = (t: Trip) => set(K.cur, t);
export const loadSaved = () => get<Trip[]>(K.saved, []).map(normalizeTrip);
export const saveSaved = (list: Trip[]) => set(K.saved, list);

/** Undo history of trip snapshots. */
export class History {
  private stack: string[] = [];
  push(t: Trip) {
    this.stack.push(JSON.stringify(t));
    if (this.stack.length > 40) this.stack.shift();
  }
  pop(): Trip | null {
    const s = this.stack.pop();
    return s ? (JSON.parse(s) as Trip) : null;
  }
  get size() {
    return this.stack.length;
  }
}

export const DEMO_STOPS = [
  { name: 'Chicago, IL, USA', lat: 41.8781, lng: -87.6298 },
  { name: 'Santa Monica, CA, USA', lat: 34.0195, lng: -118.4912 },
];

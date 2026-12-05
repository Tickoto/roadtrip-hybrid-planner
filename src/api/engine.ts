import type { LatLng, Track } from '../types';

export interface RouteReq {
  pts: LatLng[];
  /** 0 = avoid freeways hard, 1 = no preference (fastest). */
  highways: number;
  /** Polylines of historic routes to prefer (only engines with supportsCorridors honour this). */
  corridors?: LatLng[][];
  /** Treat middle points as pass-through, not stops. */
  through?: boolean;
}

export interface Engine {
  id: 'valhalla' | 'graphhopper';
  label: string;
  maxLocations: number;
  supportsCorridors: boolean;
  /** Freeway preferences (below 1) that give usefully different freeway-avoiding routes on this engine. */
  avoidLevels: number[];
  route(req: RouteReq): Promise<Track>;
  optimizeOrder?(pts: LatLng[]): Promise<number[]>;
}

export class RouteError extends Error {
  constructor(message: string, public status = 0, public code: '' | 'too-long' = '') {
    super(message);
  }
}

export interface EngineConfig {
  engine: 'valhalla' | 'graphhopper';
  stadiaKey: string;
  ghUrl: string;
  ghKey: string;
  ghProfile: string;
  ghCurvy: boolean;
}

export const DEFAULT_CONFIG: EngineConfig = {
  engine: 'valhalla',
  stadiaKey: '',
  ghUrl: 'https://graphhopper.com/api/1',
  ghKey: '',
  ghProfile: 'car',
  ghCurvy: false,
};

export const engineReady = (c: EngineConfig) =>
  c.engine === 'valhalla' ? !!c.stadiaKey : !!c.ghUrl && (!!c.ghKey || !/graphhopper\.com/.test(c.ghUrl));

// ---- shared plumbing ----
const QUOTA_KEY = 'rt-quota';
export function quotaUsed(): number {
  try {
    const q = JSON.parse(localStorage.getItem(QUOTA_KEY) || '{}');
    return q.day === new Date().toDateString() ? q.n : 0;
  } catch {
    return 0;
  }
}
export function bumpQuota() {
  try {
    localStorage.setItem(QUOTA_KEY, JSON.stringify({ day: new Date().toDateString(), n: quotaUsed() + 1 }));
  } catch {
    /* ignore */
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Serialises requests with a minimum gap between them. */
export class Throttle {
  private chain: Promise<unknown> = Promise.resolve();
  private last = 0;
  constructor(private gapMs: number) {}
  run<T>(fn: () => Promise<T>): Promise<T> {
    const go = async () => {
      const wait = this.last + this.gapMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.last = Date.now();
      return fn();
    };
    const p = this.chain.then(go, go);
    this.chain = p.catch(() => undefined);
    return p;
  }
}

export const r5 = (x: number) => Math.round(x * 1e5) / 1e5;

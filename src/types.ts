export type LatLng = [number, number]; // [lat, lng]

export type RoadClass = 'interstate' | 'us' | 'state' | 'historic' | 'local';
export type PieceMode = 'freeway' | 'backroads' | 'historic' | 'detour';
export type Interest = 'historic' | 'nature' | 'americana' | 'food';
export type LegStyle = 'smart' | 'interstate' | 'backroads' | `historic:${string}`;

export interface Stop {
  id: string;
  name: string;
  lat: number;
  lng: number;
}

export interface Settings {
  days: number; // 0 = no budget (just smart-route it)
  hoursPerDay: number;
  tolerancePct: number; // freeway tolerance slider 0..100
  maxDetourMi: number;
  autoFill: boolean;
  interests: Interest[];
  mustRoutes: string[]; // curated historic route ids to always follow when near
  vehicleId: string;
  mpg: number;
  fuelPrice: number;
  evRangeMi: number;
  kwhPer100Mi: number;
  elecPrice: number;
}

export interface Trip {
  id: string;
  name: string;
  stops: Stop[];
  legStyles: Record<string, LegStyle>; // key `${fromId}>${toId}`
  settings: Settings;
  dismissed: string[]; // dismissed suggestion ids
}

/** A routed polyline with per-point cumulative distance/time and per-segment attributes. */
export interface Track {
  pts: LatLng[];
  d: number[]; // cumulative metres
  t: number[]; // cumulative seconds
  cls: RoadClass[]; // class of the segment starting at point i
  lbl: string[]; // road name of the segment starting at point i
  mode: PieceMode[];
}

export interface Router {
  route(pts: LatLng[], avoidHighways: boolean): Promise<Track>;
}

import type { Settings } from './types';
import { vehicleById } from './vehicles';

export interface Cost { dollars: number; detail: string }

export function energyCost(miles: number, s: Settings): Cost {
  const v = vehicleById(s.vehicleId);
  if (v.ev) {
    const kwh = (miles * s.kwhPer100Mi) / 100;
    const dollars = kwh * s.elecPrice;
    return { dollars, detail: `${Math.round(kwh)} kWh at $${s.elecPrice.toFixed(2)}/kWh` };
  }
  const gal = miles / Math.max(1, s.mpg);
  return { dollars: gal * s.fuelPrice, detail: `${Math.round(gal)} gal at $${s.fuelPrice.toFixed(2)} (${s.mpg} mpg)` };
}

/** Charging stops needed in one day's drive, assuming a full charge each morning and 10–90% use. */
export function chargesForDay(miles: number, rangeMi: number): number {
  const usable = rangeMi * 0.8;
  return miles <= usable ? 0 : Math.ceil((miles - usable) / usable);
}

export const money = (x: number) => `$${Math.round(x).toLocaleString('en-US')}`;

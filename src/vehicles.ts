export interface Vehicle {
  id: string;
  name: string;
  profile: 'driving-car' | 'driving-hgv';
  mpg: number; // default; 0 for EV
  ev?: boolean;
  rangeMi?: number;
  kwhPer100Mi?: number;
  toleranceBias: number; // added to the freeway tolerance slider
  hgv?: { height: number; weight: number; length: number }; // metres / tonnes
}

export const VEHICLES: Vehicle[] = [
  { id: 'car', name: 'Car', profile: 'driving-car', mpg: 30, toleranceBias: 0 },
  { id: 'suv', name: 'SUV / minivan', profile: 'driving-car', mpg: 23, toleranceBias: 0 },
  { id: 'truck', name: 'Pickup truck', profile: 'driving-car', mpg: 18, toleranceBias: 0 },
  { id: 'rv', name: 'RV / towing', profile: 'driving-hgv', mpg: 9, toleranceBias: -5, hgv: { height: 3.8, weight: 10, length: 11 } },
  { id: 'moto', name: 'Motorcycle', profile: 'driving-car', mpg: 45, toleranceBias: 15 },
  { id: 'ev', name: 'Electric vehicle', profile: 'driving-car', mpg: 0, ev: true, rangeMi: 270, kwhPer100Mi: 30, toleranceBias: 0 },
];

export const vehicleById = (id: string) => VEHICLES.find((v) => v.id === id) ?? VEHICLES[0];

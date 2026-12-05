export interface Vehicle {
  id: string;
  name: string;
  mpg: number; // default; 0 for EV
  ev?: boolean;
  rangeMi?: number;
  kwhPer100Mi?: number;
  avoidBias: number; // added to the avoid-freeways slider
  costing: 'auto' | 'truck' | 'motorcycle'; // Valhalla costing model
  ghProfile: string; // suggested GraphHopper profile
  truck?: { height: number; width: number; length: number; weight: number }; // metres / tonnes
}

export const VEHICLES: Vehicle[] = [
  { id: 'car', name: 'Car', mpg: 30, avoidBias: 0, costing: 'auto', ghProfile: 'car' },
  { id: 'suv', name: 'SUV / minivan', mpg: 23, avoidBias: 0, costing: 'auto', ghProfile: 'car' },
  { id: 'truck', name: 'Pickup truck', mpg: 18, avoidBias: 0, costing: 'auto', ghProfile: 'car' },
  { id: 'rv', name: 'RV / towing', mpg: 9, avoidBias: -10, costing: 'truck', ghProfile: 'small_truck', truck: { height: 3.8, width: 2.6, length: 11, weight: 10 } },
  { id: 'moto', name: 'Motorcycle', mpg: 45, avoidBias: 15, costing: 'motorcycle', ghProfile: 'car' },
  { id: 'ev', name: 'Electric vehicle', mpg: 0, ev: true, rangeMi: 270, kwhPer100Mi: 30, avoidBias: 0, costing: 'auto', ghProfile: 'car' },
];

export const vehicleById = (id: string) => VEHICLES.find((v) => v.id === id) ?? VEHICLES[0];

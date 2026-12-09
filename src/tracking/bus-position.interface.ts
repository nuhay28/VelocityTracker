import type { BusDirection } from '../buses/bus.interface.js';

export interface BusPosition {
  busId: string;
  plateNumber: string;
  routeCode: string;
  direction: BusDirection;
  lat: number;
  lng: number;
  speedMps: number;
  progressM: number; // meters travelled along its direction of travel
  updatedAt: string;
}
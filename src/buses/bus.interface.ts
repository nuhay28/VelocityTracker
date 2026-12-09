export type BusStatus = 'inactive' | 'active';

export interface Bus {
  id: string;
  plateNumber: string;
  routeId: string;
  driverId: string | null;
  status: BusStatus;
}
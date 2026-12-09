export type BusStatus = 'inactive' | 'active';
export type BusDirection = 'outbound' | 'inbound'; // outbound = Shiromeda -> Saris

export interface Bus {
  id: string;
  plateNumber: string;
  routeId: string;
  direction: BusDirection;
  driverId: string | null;
  status: BusStatus;
}
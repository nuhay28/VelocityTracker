export type BusStatus = 'inactive' | 'active';
export type BusDirection = 'outbound' | 'inbound';

export interface Bus {
  id: string;
  plateNumber: string;
  routeId: string;
  routeCode: string;
  routeName: string;
  direction: BusDirection;
  driverId: string | null;
  ticketerId: string | null;
  hardwareDeviceId: string | null;
  bleBeaconId: string | null;
  status: BusStatus;
}

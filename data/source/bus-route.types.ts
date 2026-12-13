export interface BusRoute {
  id: number;
  route_number: string;
  origin: string;
  waypoints: string[];
  destination: string;
  distance_km: number | null;
  status: 'active' | 'new_unmeasured';
}
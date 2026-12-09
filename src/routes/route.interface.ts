export interface Stop {
  id: string;
  name: string;
  lat: number;
  lng: number;
  order: number;
}

export interface BusRoute {
  id: string;
  code: string;
  name: string;
  stops: Stop[];
}
export interface Stop {
  id: string;
  name: string;
  lat: number;
  lng: number;
  order: number;
  isTerminal?: boolean;
  corridor?: string;
  routesServing?: string[];
  operators?: string[];
}

export interface CatalogStop {
  id: string;
  name: string;
  lat: number;
  lng: number;
  isTerminal: boolean;
  corridor: string;
  routesServing: string[];
  operators: string[];
  gtfsStopIds?: string[];
  distanceMeters?: number;
}

export interface Terminal {
  id: string;
  name: string;
  nameAm?: string;
  aliases: string[];
  lat: number;
  lng: number;
  corridor: string;
  landmarkHint: string;
  plusCode?: string;
  googleHubName?: string;
  networkRole?: string;
  primaryStopId: string;
  stopIds: string[];
  routesServing: string[];
  routeCount: number;
}

export interface RouteDirection {
  directionId: 0 | 1;
  direction: 'outbound' | 'inbound';
  headsign: string;
  origin: string;
  destination: string;
  distanceKm: number;
  shapeSource?: string;
  stops: Stop[];
  shape: [number, number][];
}

export interface ServiceWindow {
  start: string;
  end: string;
}

export interface BusRoute {
  id: string;
  code: string;
  routeNumber: string;
  operator: string;
  name: string;
  origin: string;
  destination: string;
  distanceKm: number;
  fareEtb?: number;
  headwayMinutes: number;
  serviceWindow: ServiceWindow;
  color: string;
  stops: Stop[];
  directions: {
    outbound: RouteDirection;
    inbound: RouteDirection;
  };
}

import type {
  AddisDataset,
  AddisRawStop,
  BusDirection,
  BusPosition,
  BusRoute,
  NearestBusResponse,
  RawApiRoute,
  RouteDirectionShape,
  Stop,
  TripItinerary,
} from '../types/transit';

export const ADDIS_CENTER: [number, number] = [9.015, 38.758];
export const ADDIS_BOUNDS: [[number, number], [number, number]] = [
  [8.70, 38.34],
  [9.36, 39.32],
];

export const ADDIS_MESKEL_SQ: { lat: number; lng: number; name: string } = {
  lat: 9.0105,
  lng: 38.7615,
  name: 'Meskel Square',
};

const EARTH_RADIUS_M = 6_371_000;

export function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingDegrees(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
): number {
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  const deg = (Math.atan2(y, x) * 180) / Math.PI;
  return (deg + 360) % 360;
}

export function isInsideAddis(lat: number, lng: number): boolean {
  return (
    lat >= ADDIS_BOUNDS[0][0] &&
    lat <= ADDIS_BOUNDS[1][0] &&
    lng >= ADDIS_BOUNDS[0][1] &&
    lng <= ADDIS_BOUNDS[1][1]
  );
}

export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatEta(seconds: number): string {
  if (seconds <= 45) return 'Now';
  const mins = Math.max(1, Math.round(seconds / 60));
  return `${mins} min`;
}

export function formatAgeMs(ageMs: number | null): string {
  if (ageMs === null || Number.isNaN(ageMs)) return '—';
  if (ageMs < 1500) return 'just now';
  if (ageMs < 60_000) return `${Math.round(ageMs / 1000)}s ago`;
  return `${Math.round(ageMs / 60_000)}m ago`;
}

export function normalizeRouteCodeKey(code?: string | null): string {
  if (!code) return '';
  const trimmed = code.trim().toUpperCase();
  if (/^\d+$/.test(trimmed)) {
    return trimmed.padStart(3, '0');
  }
  return trimmed.replace(/^(AB|SH)/, '');
}

export function routeCodesMatch(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  if (a.toUpperCase() === b.toUpperCase()) return true;
  return normalizeRouteCodeKey(a) === normalizeRouteCodeKey(b);
}

export function buildMergedRoutes(
  apiRoutes: RawApiRoute[],
  dataset: AddisDataset | null,
): BusRoute[] {
  const stopIndex = new Map<string, AddisRawStop>();
  if (dataset) {
    for (const s of dataset.stops) {
      stopIndex.set(s.id, s);
    }
  }

  const byCode = new Map<string, BusRoute>();

  if (dataset) {
    for (const raw of dataset.routes) {
      const dir0Raw = raw.directions[0];
      const dir1Raw = raw.directions[1] ?? raw.directions[0];

      const mapDirStops = (ids: string[]): Stop[] =>
        ids
          .map((id, idx) => {
            const s = stopIndex.get(id);
            if (!s) return null;
            const stop: Stop = {
              id: s.id,
              name: s.name,
              lat: s.lat,
              lng: s.lng,
              order: idx + 1,
              isTerminal: s.isTerminal,
              corridor: s.corridor,
            };
            return stop;
          })
          .filter((x): x is Stop => x !== null);

      const dir0: RouteDirectionShape = {
        directionId: 0,
        direction: 'outbound',
        headsign: dir0Raw?.headsign ?? raw.destination,
        origin: dir0Raw?.origin ?? raw.origin,
        destination: dir0Raw?.destination ?? raw.destination,
        distanceKm: dir0Raw?.distanceKm ?? raw.distanceKm,
        shapeSource: dir0Raw?.shapeSource,
        stops: mapDirStops(dir0Raw?.stops ?? []),
        shape: dir0Raw?.shape ?? [],
      };

      const dir1: RouteDirectionShape = {
        directionId: 1,
        direction: 'inbound',
        headsign: dir1Raw?.headsign ?? raw.origin,
        origin: dir1Raw?.origin ?? raw.destination,
        destination: dir1Raw?.destination ?? raw.origin,
        distanceKm: dir1Raw?.distanceKm ?? raw.distanceKm,
        shapeSource: dir1Raw?.shapeSource,
        stops: mapDirStops(dir1Raw?.stops ?? []),
        shape: dir1Raw?.shape ?? [],
      };

      byCode.set(raw.code.toUpperCase(), {
        id: raw.id,
        code: raw.code,
        routeNumber: raw.routeNumber,
        operator: raw.operator,
        name: raw.name,
        origin: raw.origin,
        destination: raw.destination,
        distanceKm: raw.distanceKm,
        fareEtb: raw.fareEtb,
        color:
          raw.color ||
          (raw.operator === 'Sheger'
            ? '#E11D48'
            : raw.operator === 'Green Addis'
              ? '#059669'
              : '#1779C2'),
        headwayMinutes: raw.headwayMinutes || 20,
        serviceWindow: raw.serviceWindow || { start: '05:00', end: '22:00' },
        stops: dir0.stops,
        directions: [dir0, dir1],
        apiSynced: false,
      });
    }
  }

  for (const api of apiRoutes) {
    const existing =
      byCode.get(api.code.toUpperCase()) ??
      [...byCode.values()].find((r) => routeCodesMatch(r.code, api.code));

    const apiStops: Stop[] = (api.stops ?? []).map((s, idx) => ({
      id: s.id,
      name: s.name,
      lat: s.lat,
      lng: s.lng,
      order: s.order ?? idx + 1,
      isTerminal: s.isTerminal,
    }));

    const apiDirs = api.directions
      ? Array.isArray(api.directions)
        ? { out: api.directions[0], inb: api.directions[1] }
        : { out: api.directions.outbound, inb: api.directions.inbound }
      : { out: undefined, inb: undefined };

    if (existing) {
      const mergedDirections = existing.directions
        ? ([
            {
              ...existing.directions[0],
              stops:
                apiDirs.out?.stops?.length
                  ? apiDirs.out.stops.map((s, idx) => ({
                      id: s.id,
                      name: s.name,
                      lat: s.lat,
                      lng: s.lng,
                      order: s.order ?? idx + 1,
                    }))
                  : existing.directions[0].stops,
              shape:
                apiDirs.out?.shape?.length
                  ? apiDirs.out.shape
                  : existing.directions[0].shape,
            },
            {
              ...existing.directions[1],
              stops:
                apiDirs.inb?.stops?.length
                  ? apiDirs.inb.stops.map((s, idx) => ({
                      id: s.id,
                      name: s.name,
                      lat: s.lat,
                      lng: s.lng,
                      order: s.order ?? idx + 1,
                    }))
                  : existing.directions[1].stops,
              shape:
                apiDirs.inb?.shape?.length
                  ? apiDirs.inb.shape
                  : existing.directions[1].shape,
            },
          ] as [RouteDirectionShape, RouteDirectionShape])
        : undefined;

      byCode.set(existing.code.toUpperCase(), {
        ...existing,
        id: api.id,
        code: api.code,
        stops: apiStops.length > 0 ? apiStops : existing.stops,
        directions: mergedDirections,
        apiSynced: true,
      });
    } else {
      const shapeOut: Array<[number, number]> = apiStops.map((s) => [s.lat, s.lng]);
      const reversed = [...apiStops].reverse();
      const shapeIn: Array<[number, number]> = reversed.map((s) => [s.lat, s.lng]);
      const origin = apiStops[0]?.name ?? api.name.split('-')[0]?.trim() ?? api.code;
      const dest =
        apiStops[apiStops.length - 1]?.name ?? api.name.split('-')[1]?.trim() ?? api.name;

      byCode.set(api.code.toUpperCase(), {
        id: api.id,
        code: api.code,
        routeNumber: api.routeNumber ?? api.code.replace(/^(AB|SH)/i, ''),
        operator:
          api.operator ??
          (api.code.toUpperCase().startsWith('SH')
            ? 'Sheger'
            : api.code.toUpperCase().startsWith('V-')
              ? 'Green Addis'
              : 'Anbessa'),
        name: api.name,
        origin,
        destination: dest,
        distanceKm: api.distanceKm ?? Math.round((polylineLengthMeters(shapeOut) / 1000) * 10) / 10,
        fareEtb: api.fareEtb,
        color:
          api.color ??
          (api.code.toUpperCase().startsWith('SH')
            ? '#E11D48'
            : api.code.toUpperCase().startsWith('V-')
              ? '#059669'
              : '#1779C2'),
        headwayMinutes: api.headwayMinutes ?? 15,
        serviceWindow: api.serviceWindow ?? { start: '05:00', end: '22:00' },
        stops: apiStops,
        directions: [
          {
            directionId: 0,
            direction: 'outbound',
            headsign: dest,
            origin,
            destination: dest,
            distanceKm:
              api.distanceKm ?? Math.round((polylineLengthMeters(shapeOut) / 1000) * 10) / 10,
            stops: apiStops,
            shape: apiDirs.out?.shape ?? shapeOut,
          },
          {
            directionId: 1,
            direction: 'inbound',
            headsign: origin,
            origin: dest,
            destination: origin,
            distanceKm:
              api.distanceKm ?? Math.round((polylineLengthMeters(shapeIn) / 1000) * 10) / 10,
            stops: reversed,
            shape: apiDirs.inb?.shape ?? shapeIn,
          },
        ],
        apiSynced: true,
      });
    }
  }

  return [...byCode.values()].sort((a, b) => {
    if (a.apiSynced !== b.apiSynced) return a.apiSynced ? -1 : 1;
    const numA = Number.parseInt(a.routeNumber, 10);
    const numB = Number.parseInt(b.routeNumber, 10);
    if (!Number.isNaN(numA) && !Number.isNaN(numB) && numA !== numB) return numA - numB;
    return a.code.localeCompare(b.code);
  });
}

export function getRouteShape(
  route: BusRoute,
  direction: BusDirection,
): Array<[number, number]> {
  if (route.directions) {
    const dir = direction === 'outbound' ? route.directions[0] : route.directions[1];
    if (dir.shape.length >= 2) return dir.shape;
    if (dir.stops.length >= 2) return dir.stops.map((s) => [s.lat, s.lng]);
  }
  const list = direction === 'outbound' ? route.stops : [...route.stops].reverse();
  return list.map((s) => [s.lat, s.lng]);
}

export function getRouteStopsForDirection(route: BusRoute, direction: BusDirection): Stop[] {
  if (route.directions) {
    const dir = direction === 'outbound' ? route.directions[0] : route.directions[1];
    if (dir.stops.length > 0) return dir.stops;
  }
  return direction === 'outbound' ? route.stops : [...route.stops].reverse();
}

export function polylineLengthMeters(pts: Array<[number, number]>): number {
  let sum = 0;
  for (let i = 1; i < pts.length; i += 1) {
    sum += haversineMeters(
      { lat: pts[i - 1][0], lng: pts[i - 1][1] },
      { lat: pts[i][0], lng: pts[i][1] },
    );
  }
  return sum;
}

export function samplePointAlongPolyline(
  pts: Array<[number, number]>,
  distanceM: number,
): { lat: number; lng: number; headingDeg: number; totalM: number; progressM: number } {
  if (pts.length === 0) {
    return { lat: ADDIS_CENTER[0], lng: ADDIS_CENTER[1], headingDeg: 0, totalM: 0, progressM: 0 };
  }
  if (pts.length === 1) {
    return { lat: pts[0][0], lng: pts[0][1], headingDeg: 0, totalM: 0, progressM: 0 };
  }

  const segLens: number[] = [];
  let totalM = 0;
  for (let i = 1; i < pts.length; i += 1) {
    const len = haversineMeters(
      { lat: pts[i - 1][0], lng: pts[i - 1][1] },
      { lat: pts[i][0], lng: pts[i][1] },
    );
    segLens.push(len);
    totalM += len;
  }

  if (totalM === 0) {
    return { lat: pts[0][0], lng: pts[0][1], headingDeg: 0, totalM: 0, progressM: 0 };
  }

  const target = ((distanceM % totalM) + totalM) % totalM;
  let acc = 0;
  for (let i = 0; i < segLens.length; i += 1) {
    const seg = segLens[i];
    if (acc + seg >= target || i === segLens.length - 1) {
      const t = seg > 0 ? Math.min(1, Math.max(0, (target - acc) / seg)) : 0;
      const a = pts[i];
      const b = pts[i + 1];
      const lat = a[0] + (b[0] - a[0]) * t;
      const lng = a[1] + (b[1] - a[1]) * t;
      const headingDeg = bearingDegrees({ lat: a[0], lng: a[1] }, { lat: b[0], lng: b[1] });
      return { lat, lng, headingDeg, totalM, progressM: target };
    }
    acc += seg;
  }
  const last = pts[pts.length - 1];
  return { lat: last[0], lng: last[1], headingDeg: 0, totalM, progressM: totalM };
}

export function normalizeBusPosition(raw: Partial<BusPosition> & {
  busId?: string;
  plateNumber?: string;
  routeCode?: string;
  direction?: BusDirection;
  lat?: number;
  lng?: number;
  speedMps?: number;
  progressM?: number;
  updatedAt?: string;
}): BusPosition {
  const source = raw.source ?? 'SIMULATOR';
  const isSimulated = raw.isSimulated ?? source === 'SIMULATOR';
  return {
    busId: raw.busId ?? '',
    plateNumber: raw.plateNumber ?? '',
    routeCode: raw.routeCode ?? '',
    direction: raw.direction ?? 'outbound',
    lat: raw.lat ?? ADDIS_CENTER[0],
    lng: raw.lng ?? ADDIS_CENTER[1],
    speedMps: raw.speedMps ?? 0,
    progressM: raw.progressM ?? 0,
    updatedAt: raw.updatedAt ?? new Date().toISOString(),
    source,
    isSimulated,
    connectionHealth: raw.connectionHealth ?? (isSimulated ? 'SIMULATED' : 'LIVE'),
    headingDeg: raw.headingDeg ?? null,
    smoothedSpeedMps: raw.smoothedSpeedMps ?? raw.speedMps ?? 0,
    offRouteMeters: raw.offRouteMeters ?? 0,
    deviationStatus: raw.deviationStatus ?? 'ON_ROUTE',
    geofenceStatus: raw.geofenceStatus ?? 'EN_ROUTE',
    nextStop: raw.nextStop ?? null,
    lastPingAgeMs: raw.lastPingAgeMs ?? 0,
    crowdLevel: raw.crowdLevel,
  };
}

export function normalizeNearestResponse(raw: NearestBusResponse): NearestBusResponse {
  return {
    ...raw,
    buses: (raw.buses ?? []).map((b) => ({
      ...b,
      etaSeconds: b.etaSeconds ?? b.etaMinutes * 60,
      smoothedSpeedMps: b.smoothedSpeedMps ?? 4.8,
      geofenceStatus: b.geofenceStatus ?? (b.distanceMeters <= 60 ? 'AT_STOP' : b.distanceMeters <= 350 ? 'APPROACHING' : 'EN_ROUTE'),
      source: b.source ?? 'SIMULATOR',
      isSimulated: b.isSimulated ?? (b.source ? b.source === 'SIMULATOR' : true),
      connectionHealth: b.connectionHealth ?? 'SIMULATED',
    })),
  };
}

export function computeLocalFallbackPlans(
  routes: BusRoute[],
  from: { lat: number; lng: number; name?: string },
  to: { lat: number; lng: number; name?: string },
  livePositions: BusPosition[],
  maxTransfers = 1,
): TripItinerary[] {
  const walkSpeedMps = 1.25;
  const busSpeedMps = 5.0;
  const dwellPerStopSec = 20;
  const maxWalkM = 950;

  interface CandidateBoard {
    route: BusRoute;
    direction: BusDirection;
    stops: Stop[];
    boardIdx: number;
    boardWalkM: number;
  }

  const boardings: CandidateBoard[] = [];

  for (const route of routes) {
    const dirs: BusDirection[] = ['outbound', 'inbound'];
    for (const direction of dirs) {
      const stops = getRouteStopsForDirection(route, direction);
      if (stops.length < 2) continue;
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < stops.length - 1; i += 1) {
        const d = haversineMeters(from, stops[i]);
        if (d < bestDist && d <= maxWalkM) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        boardings.push({ route, direction, stops, boardIdx: bestIdx, boardWalkM: bestDist });
      }
    }
  }

  const itineraries: TripItinerary[] = [];

  const findNextLiveBus = (routeCode: string, direction: BusDirection) => {
    const match = livePositions.find(
      (p) => routeCodesMatch(p.routeCode, routeCode) && p.direction === direction,
    );
    if (!match) return null;
    return {
      busId: match.busId,
      plateNumber: match.plateNumber,
      etaMinutes: Math.max(1, Math.round((match.nextStop?.etaSeconds ?? 180) / 60)),
      source: match.source,
      isSimulated: match.isSimulated,
    };
  };

  // Direct options
  for (const b of boardings) {
    let bestAlightIdx = -1;
    let bestAlightWalk = Infinity;
    for (let j = b.boardIdx + 1; j < b.stops.length; j += 1) {
      const d = haversineMeters(b.stops[j], to);
      if (d < bestAlightWalk && d <= maxWalkM) {
        bestAlightWalk = d;
        bestAlightIdx = j;
      }
    }
    if (bestAlightIdx > b.boardIdx) {
      let rideDist = 0;
      for (let k = b.boardIdx + 1; k <= bestAlightIdx; k += 1) {
        rideDist += haversineMeters(b.stops[k - 1], b.stops[k]);
      }
      const interStops = Math.max(0, bestAlightIdx - b.boardIdx - 1);
      const rideSec = Math.round(rideDist / busSpeedMps + interStops * dwellPerStopSec);
      const walk1Sec = Math.round((b.boardWalkM * 1.2) / walkSpeedMps);
      const walk2Sec = Math.round((bestAlightWalk * 1.2) / walkSpeedMps);
      const waitSec = Math.min(600, Math.round((b.route.headwayMinutes * 60) / 2));
      const totalSec = walk1Sec + waitSec + rideSec + walk2Sec;

      itineraries.push({
        id: `direct-${b.route.code}-${b.direction}`,
        transfers: 0,
        totalDurationSeconds: totalSec,
        totalDurationMinutes: Math.max(1, Math.round(totalSec / 60)),
        totalDistanceMeters: Math.round(b.boardWalkM + rideDist + bestAlightWalk),
        totalWalkMeters: Math.round(b.boardWalkM + bestAlightWalk),
        plannerSource: 'local-fallback',
        legs: [
          {
            type: 'WALK',
            distanceMeters: Math.round(b.boardWalkM),
            durationSeconds: walk1Sec,
            toStop: {
              id: b.stops[b.boardIdx].id,
              name: b.stops[b.boardIdx].name,
              lat: b.stops[b.boardIdx].lat,
              lng: b.stops[b.boardIdx].lng,
            },
          },
          {
            type: 'BUS',
            routeCode: b.route.code,
            routeName: b.route.name,
            direction: b.direction,
            fromStop: b.stops[b.boardIdx],
            toStop: b.stops[bestAlightIdx],
            intermediateStopsCount: interStops,
            distanceMeters: Math.round(rideDist),
            durationSeconds: rideSec,
            waitSeconds: waitSec,
            liveNextBus: findNextLiveBus(b.route.code, b.direction),
          },
          {
            type: 'WALK',
            distanceMeters: Math.round(bestAlightWalk),
            durationSeconds: walk2Sec,
            fromStop: b.stops[bestAlightIdx],
          },
        ],
      });
    }
  }

  // 1-transfer options if allowed
  if (maxTransfers >= 1) {
    const alightings: CandidateBoard[] = [];
    for (const route of routes) {
      const dirs: BusDirection[] = ['outbound', 'inbound'];
      for (const direction of dirs) {
        const stops = getRouteStopsForDirection(route, direction);
        if (stops.length < 2) continue;
        let bestIdx = -1;
        let bestDist = Infinity;
        for (let j = 1; j < stops.length; j += 1) {
          const d = haversineMeters(stops[j], to);
          if (d < bestDist && d <= maxWalkM) {
            bestDist = d;
            bestIdx = j;
          }
        }
        if (bestIdx >= 1) {
          alightings.push({ route, direction, stops, boardIdx: bestIdx, boardWalkM: bestDist });
        }
      }
    }

    const limitedBoards = boardings.slice(0, 14);
    const limitedAlights = alightings.slice(0, 14);

    for (const b of limitedBoards) {
      for (const a of limitedAlights) {
        if (b.route.code === a.route.code && b.direction === a.direction) continue;
        let bestPair: { i: number; j: number; dist: number } | null = null;
        for (let i = b.boardIdx + 1; i < b.stops.length; i += 1) {
          for (let j = 0; j < a.boardIdx; j += 1) {
            const d = haversineMeters(b.stops[i], a.stops[j]);
            if (d <= 280 && (!bestPair || d < bestPair.dist)) {
              bestPair = { i, j, dist: d };
            }
          }
        }
        if (!bestPair) continue;

        let ride1Dist = 0;
        for (let k = b.boardIdx + 1; k <= bestPair.i; k += 1) {
          ride1Dist += haversineMeters(b.stops[k - 1], b.stops[k]);
        }
        let ride2Dist = 0;
        for (let k = bestPair.j + 1; k <= a.boardIdx; k += 1) {
          ride2Dist += haversineMeters(a.stops[k - 1], a.stops[k]);
        }
        const inter1 = Math.max(0, bestPair.i - b.boardIdx - 1);
        const inter2 = Math.max(0, a.boardIdx - bestPair.j - 1);
        const ride1Sec = Math.round(ride1Dist / busSpeedMps + inter1 * dwellPerStopSec);
        const ride2Sec = Math.round(ride2Dist / busSpeedMps + inter2 * dwellPerStopSec);
        const walk1Sec = Math.round((b.boardWalkM * 1.2) / walkSpeedMps);
        const xferWalkSec = Math.round((bestPair.dist * 1.2) / walkSpeedMps);
        const walk2Sec = Math.round((a.boardWalkM * 1.2) / walkSpeedMps);
        const wait1 = Math.min(480, Math.round((b.route.headwayMinutes * 60) / 2));
        const wait2 = Math.min(480, Math.round((a.route.headwayMinutes * 60) / 2));
        const totalSec = walk1Sec + wait1 + ride1Sec + xferWalkSec + 180 + wait2 + ride2Sec + walk2Sec;

        itineraries.push({
          id: `xfer-${b.route.code}-${a.route.code}-${bestPair.i}-${bestPair.j}`,
          transfers: 1,
          totalDurationSeconds: totalSec,
          totalDurationMinutes: Math.max(1, Math.round(totalSec / 60)),
          totalDistanceMeters: Math.round(
            b.boardWalkM + ride1Dist + bestPair.dist + ride2Dist + a.boardWalkM,
          ),
          totalWalkMeters: Math.round(b.boardWalkM + bestPair.dist + a.boardWalkM),
          plannerSource: 'local-fallback',
          legs: [
            {
              type: 'WALK',
              distanceMeters: Math.round(b.boardWalkM),
              durationSeconds: walk1Sec,
              toStop: b.stops[b.boardIdx],
            },
            {
              type: 'BUS',
              routeCode: b.route.code,
              routeName: b.route.name,
              direction: b.direction,
              fromStop: b.stops[b.boardIdx],
              toStop: b.stops[bestPair.i],
              intermediateStopsCount: inter1,
              distanceMeters: Math.round(ride1Dist),
              durationSeconds: ride1Sec,
              waitSeconds: wait1,
              liveNextBus: findNextLiveBus(b.route.code, b.direction),
            },
            {
              type: 'WALK',
              distanceMeters: Math.round(bestPair.dist),
              durationSeconds: xferWalkSec,
              fromStop: b.stops[bestPair.i],
              toStop: a.stops[bestPair.j],
            },
            {
              type: 'BUS',
              routeCode: a.route.code,
              routeName: a.route.name,
              direction: a.direction,
              fromStop: a.stops[bestPair.j],
              toStop: a.stops[a.boardIdx],
              intermediateStopsCount: inter2,
              distanceMeters: Math.round(ride2Dist),
              durationSeconds: ride2Sec,
              waitSeconds: wait2,
              liveNextBus: findNextLiveBus(a.route.code, a.direction),
            },
            {
              type: 'WALK',
              distanceMeters: Math.round(a.boardWalkM),
              durationSeconds: walk2Sec,
              fromStop: a.stops[a.boardIdx],
            },
          ],
        });
      }
    }
  }

  const seenRoutes = new Set<string>();
  return itineraries
    .sort((a, b) => {
      if (a.transfers !== b.transfers && Math.abs(a.totalDurationSeconds - b.totalDurationSeconds) < 180) {
        return a.transfers - b.transfers;
      }
      return a.totalDurationSeconds - b.totalDurationSeconds;
    })
    .filter((it) => {
      const sig = it.legs
        .filter((l) => l.type === 'BUS')
        .map((l) => `${l.routeCode}:${l.direction}`)
        .join('>');
      if (seenRoutes.has(sig)) return false;
      seenRoutes.add(sig);
      return true;
    })
    .slice(0, 4);
}

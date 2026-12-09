import type { BusDirection } from '../buses/bus.interface.js';
import { haversineMeters, PathPoint } from '../common/utils/geo.util.js';
import type { Stop } from '../routes/route.interface.js';

export interface DirectionalPath {
  points: PathPoint[];
  cumulative: number[]; // meters from the start to each point
  total: number;
  stops: Array<Stop & { offsetM: number }>; // stops in travel order, with distance from the start
}

// Builds the line a bus follows. Inbound buses travel the same stops in reverse.
export function buildDirectionalPath(stops: Stop[], direction: BusDirection): DirectionalPath {
  const ordered = [...stops].sort((a, b) => a.order - b.order);
  if (direction === 'inbound') ordered.reverse();

  const cumulative: number[] = [0];
  for (let i = 1; i < ordered.length; i++) {
    cumulative.push(cumulative[i - 1] + haversineMeters(ordered[i - 1], ordered[i]));
  }
  return {
    points: ordered.map((s) => ({ lat: s.lat, lng: s.lng })),
    cumulative,
    total: cumulative[cumulative.length - 1],
    stops: ordered.map((s, i) => ({ ...s, offsetM: cumulative[i] })),
  };
}

// The GPS point that is `distanceM` meters along the path
export function pointAt(path: DirectionalPath, distanceM: number): PathPoint {
  const d = Math.min(Math.max(distanceM, 0), path.total);
  let i = 1;
  while (i < path.cumulative.length - 1 && path.cumulative[i] < d) i++;

  const segStart = path.cumulative[i - 1];
  const segLen = path.cumulative[i] - segStart;
  const t = segLen === 0 ? 0 : (d - segStart) / segLen;
  const a = path.points[i - 1];
  const b = path.points[i];
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}
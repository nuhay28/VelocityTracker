import { setWorkerUrl } from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type * as maplibregl from 'maplibre-gl';
import type { LngLat } from '../../lib/yangoRoadTracker';

let workerConfigured = false;

/** Registers the bundled MapLibre ES worker URL once before instantiating any map. */
export function ensureMapLibreWorker(): void {
  if (workerConfigured) return;
  setWorkerUrl(maplibreWorkerUrl);
  workerConfigured = true;
}

export type MapStyleKey = 'liberty' | 'bright' | 'dark' | 'satellite';

export const OPENFREEMAP_STYLES: Record<Exclude<MapStyleKey, 'satellite'>, string> = {
  liberty: 'https://tiles.openfreemap.org/styles/liberty',
  bright: 'https://tiles.openfreemap.org/styles/bright',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};

const ESRI_SATELLITE_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    'esri-world-imagery': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      attribution: 'Tiles &copy; Esri &mdash; World Imagery',
      maxzoom: 19,
    },
    'esri-world-labels': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 19,
    },
  },
  layers: [
    { id: 'esri-world-imagery-layer', type: 'raster', source: 'esri-world-imagery' },
    { id: 'esri-world-labels-layer', type: 'raster', source: 'esri-world-labels' },
  ],
};

export function resolveMapStyle(key: MapStyleKey): string | maplibregl.StyleSpecification {
  if (key === 'satellite') {
    return ESRI_SATELLITE_STYLE;
  }
  const customStyle = import.meta.env.VITE_CUSTOM_MAP_STYLE_URL?.trim();
  if (key === 'liberty' && customStyle) {
    return customStyle;
  }
  return OPENFREEMAP_STYLES[key];
}

/** Converts dataset [lat, lng] coordinates into GeoJSON / MapLibre [lon, lat]. */
export function toLngLatCoords(shapeLatLng: Array<[number, number]>): LngLat[] {
  return shapeLatLng
    .filter((pt) => Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
    .map(([lat, lng]) => [lng, lat]);
}

export function emptyFeatureCollection(): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: [],
  };
}

export function lineFeatureCollection(
  coordinates: LngLat[],
  properties: Record<string, unknown> = {},
): GeoJSON.FeatureCollection {
  if (coordinates.length < 2) return emptyFeatureCollection();
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties,
        geometry: {
          type: 'LineString',
          coordinates,
        },
      },
    ],
  };
}

export function setGeoJsonSourceData(
  map: maplibregl.Map,
  sourceId: string,
  data: GeoJSON.FeatureCollection,
): void {
  const src = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined;
  if (src) {
    src.setData(data);
  }
}

export function ensureGeoJsonSource(
  map: maplibregl.Map,
  sourceId: string,
  data: GeoJSON.FeatureCollection = emptyFeatureCollection(),
): void {
  if (!map.getSource(sourceId)) {
    map.addSource(sourceId, { type: 'geojson', data });
  }
}

export function createDirectionalPuckElement(label: string, color = '#2563EB'): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'vt-bus-marker';
  el.style.width = '42px';
  el.style.height = '42px';
  el.style.display = 'flex';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  el.innerHTML = `
    <div style="
      position:relative;
      width:36px;
      height:36px;
      border-radius:9999px;
      background:linear-gradient(135deg,#06B6D4 0%,${color} 55%,#7C3AED 100%);
      border:2.5px solid #FFFFFF;
      box-shadow:0 6px 16px rgba(15,23,42,0.28);
      display:flex;
      flex-direction:column;
      align-items:center;
      justify-content:center;
      color:#FFFFFF;
      font-family:'JetBrains Mono',monospace;
    ">
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" style="margin-bottom:-2px;">
        <path d="M6 1L10.5 10.5L6 8.1L1.5 10.5L6 1Z" fill="#22D3EE"/>
      </svg>
      <span style="font-size:9px;font-weight:800;line-height:1;">${label}</span>
    </div>
  `;
  return el;
}

/** Deterministic ±~15m perpendicular perturbation for testing road-locking on noisy phone GPS. */
export function perturbCoordinateMeters(
  lon: number,
  lat: number,
  bearingDeg: number,
  lateralMeters: number,
): { lon: number; lat: number } {
  const perpRad = ((bearingDeg + 90) * Math.PI) / 180;
  const dLat = (Math.cos(perpRad) * lateralMeters) / 111_320;
  const dLon = (Math.sin(perpRad) * lateralMeters) / (111_320 * Math.cos((lat * Math.PI) / 180));
  return {
    lon: lon + dLon,
    lat: lat + dLat,
  };
}

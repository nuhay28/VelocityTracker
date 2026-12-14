import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import {
  Activity,
  Layers,
  LocateFixed,
  Navigation,
  Play,
  Radio,
  RotateCcw,
  Square,
} from 'lucide-react';
import type {
  AddisTerminal,
  BusDirection,
  BusPosition,
  BusRoute,
  Stop,
  TripItinerary,
} from '../../types/transit';
import {
  ADDIS_CENTER,
  getRouteShape,
  getRouteStopsForDirection,
  routeCodesMatch,
} from '../../lib/geo';
import { TELEMETRY_SOURCE_META } from '../../lib/telemetryMeta';
import {
  type InterpolatedPose,
  type LngLat,
  RoutePolylineIndex,
  YangoVehicleTracker,
} from '../../lib/yangoRoadTracker';
import {
  createDirectionalPuckElement,
  emptyFeatureCollection,
  ensureGeoJsonSource,
  ensureMapLibreWorker,
  lineFeatureCollection,
  type MapStyleKey,
  perturbCoordinateMeters,
  resolveMapStyle,
  setGeoJsonSourceData,
  toLngLatCoords,
} from './mapStyles';

export type MapLayerStyle = MapStyleKey;

interface AddisMapProps {
  routes: BusRoute[];
  terminals: AddisTerminal[];
  positions: BusPosition[];
  selectedRoute: BusRoute | null;
  selectedDirection: BusDirection;
  selectedStop: Stop | null;
  selectedBusId: string | null;
  selectedItinerary: TripItinerary | null;
  detourGeometry?: LngLat[] | null;
  userLocation: { lat: number; lng: number } | null;
  hasLeftRailOffset?: boolean;
  onSelectBus?: (bus: BusPosition) => void;
  onSelectStop?: (stop: Stop) => void;
  onSelectTerminal?: (terminal: AddisTerminal) => void;
  onRequestLocate?: () => void;
}

interface FleetBusRenderState {
  busId: string;
  marker: maplibregl.Marker;
  tracker: YangoVehicleTracker | null;
  routeKey: string;
  lastFixKey: string;
  latestPos: BusPosition;
  fallbackLat: number;
  fallbackLng: number;
  fallbackHeading: number;
  visualSig: string;
}

// Source & Layer IDs preserved cleanly across OpenFreeMap style switches
const SRC_ROUTE_CASING = 'addis-route-casing-src';
const SRC_ROUTE_REMAINING = 'addis-route-remaining-src';
const SRC_ROUTE_COMPLETED = 'addis-route-completed-src';
const SRC_TRIP_WALK = 'addis-trip-walk-src';
const SRC_TRIP_BUS = 'addis-trip-bus-src';
const SRC_DETOUR = 'addis-detour-src';
const SRC_RAW_GPS = 'addis-raw-gps-src';

const DEFAULT_ADDIS_CURVE: LngLat[] = [
  [38.7613, 9.0618],
  [38.7618, 9.0542],
  [38.7634, 9.0468],
  [38.7631, 9.0394],
  [38.7637, 9.0332],
  [38.7615, 9.0265],
  [38.7616, 9.0191],
  [38.7612, 9.0105],
  [38.7582, 9.0052],
  [38.7596, 8.9978],
];

function createBusMarkerHtml(
  pos: BusPosition,
  operatorColor: string,
  shortCode: string,
  headingDeg: number,
  isSelected: boolean,
): string {
  const sourceMeta = TELEMETRY_SOURCE_META[pos.source];
  const isLive = !pos.isSimulated;
  const isFailover = pos.source === 'TICKETER_FAILOVER';
  const ringColor = isFailover ? '#F59E0B' : isLive ? '#10B981' : '#94A3B8';
  const borderColor = isSelected ? '#22D3EE' : isLive ? ringColor : '#FFFFFF';

  return `
    <div style="position:relative;width:54px;height:38px;display:flex;align-items:center;justify-content:center;cursor:pointer;">
      ${
        isLive
          ? `<span class="vt-live-pulse" style="position:absolute;width:36px;height:36px;border-radius:9999px;border:2px solid ${ringColor};"></span>`
          : ''
      }
      <div style="
        position:relative;
        display:flex;
        align-items:center;
        gap:4px;
        background:${isSelected ? '#0F172A' : operatorColor};
        color:#FFFFFF;
        border:2px solid ${borderColor};
        border-radius:9999px;
        padding:3px 7px;
        box-shadow:0 6px 16px rgba(15,23,42,0.25);
        font-family:'JetBrains Mono',monospace;
        font-size:11px;
        font-weight:700;
        line-height:1;
        white-space:nowrap;
        transform:scale(${isSelected ? 1.12 : 1});
      ">
        <span data-vt-arrow="1" style="display:inline-flex;transform:rotate(${Math.round(headingDeg)}deg);">
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
            <path d="M6 1L10.5 10.5L6 8.3L1.5 10.5L6 1Z" fill="${isSelected ? '#22D3EE' : '#FFFFFF'}"/>
          </svg>
        </span>
        <span>${shortCode}</span>
        ${
          pos.isSimulated
            ? `<span style="background:rgba(255,255,255,0.22);border-radius:4px;padding:1px 3px;font-size:8px;letter-spacing:0.03em;">SIM</span>`
            : `<span style="width:6px;height:6px;border-radius:9999px;background:${isFailover ? '#FBBF24' : '#34D399'};display:inline-block;"></span>`
        }
      </div>
      ${
        isFailover
          ? `<div style="position:absolute;top:-5px;right:2px;background:#F59E0B;color:#fff;font-size:8px;font-weight:700;padding:1px 4px;border-radius:4px;border:1px solid #fff;">${sourceMeta.shortLabel}</div>`
          : ''
      }
    </div>
  `;
}

function slicePolylineBetweenStops(
  shape: LngLat[],
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
): LngLat[] {
  if (shape.length < 2) {
    return [
      [from.lng, from.lat],
      [to.lng, to.lat],
    ];
  }
  let bestStartIdx = 0;
  let bestStartDist = Infinity;
  let bestEndIdx = shape.length - 1;
  let bestEndDist = Infinity;

  shape.forEach(([lng, lat], idx) => {
    const dStart = Math.hypot(lat - from.lat, lng - from.lng);
    if (dStart < bestStartDist) {
      bestStartDist = dStart;
      bestStartIdx = idx;
    }
    const dEnd = Math.hypot(lat - to.lat, lng - to.lng);
    if (dEnd < bestEndDist) {
      bestEndDist = dEnd;
      bestEndIdx = idx;
    }
  });

  if (bestStartIdx < bestEndIdx) {
    return [[from.lng, from.lat], ...shape.slice(bestStartIdx, bestEndIdx + 1), [to.lng, to.lat]];
  }
  return [
    [from.lng, from.lat],
    [to.lng, to.lat],
  ];
}

function attachHoverPopup(
  marker: maplibregl.Marker,
  map: maplibregl.Map,
  html: string,
): void {
  const popup = new maplibregl.Popup({
    closeButton: false,
    closeOnClick: false,
    offset: 12,
    maxWidth: '270px',
  }).setHTML(html);

  const el = marker.getElement();
  el.addEventListener('mouseenter', () => {
    popup.setLngLat(marker.getLngLat()).addTo(map);
  });
  el.addEventListener('mouseleave', () => {
    popup.remove();
  });
}

export function AddisMap({
  routes,
  terminals,
  positions,
  selectedRoute,
  selectedDirection,
  selectedStop,
  selectedBusId,
  selectedItinerary,
  detourGeometry = null,
  userLocation,
  hasLeftRailOffset = false,
  onSelectBus,
  onSelectStop,
  onSelectTerminal,
  onRequestLocate,
}: AddisMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const activePopupRef = useRef<maplibregl.Popup | null>(null);

  const terminalMarkersRef = useRef<maplibregl.Marker[]>([]);
  const stopMarkersRef = useRef<maplibregl.Marker[]>([]);
  const tripMarkersRef = useRef<maplibregl.Marker[]>([]);
  const userMarkerRef = useRef<maplibregl.Marker | null>(null);
  const busRenderMapRef = useRef<Map<string, FleetBusRenderState>>(new Map());
  const polylineCacheRef = useRef<Map<string, RoutePolylineIndex>>(new Map());

  const callbacksRef = useRef({ onSelectBus, onSelectStop, onSelectTerminal });
  callbacksRef.current = { onSelectBus, onSelectStop, onSelectTerminal };

  const [layerStyle, setLayerStyle] = useState<MapStyleKey>('liberty');
  const [layersOpen, setLayersOpen] = useState(false);
  const [zoomLevel, setZoomLevel] = useState(12.8);
  const [roadLockLabOpen, setRoadLockLabOpen] = useState(false);
  const [showRawGps, setShowRawGps] = useState(false);
  const [simulatingDrive, setSimulatingDrive] = useState(false);
  const [followSimBus, setFollowSimBus] = useState(true);
  const [simPose, setSimPose] = useState<InterpolatedPose | null>(null);

  const simMarkerRef = useRef<maplibregl.Marker | null>(null);
  const simTrackerRef = useRef<YangoVehicleTracker | null>(null);
  const rawGpsPointsRef = useRef<Array<{ lon: number; lat: number; errM: number }>>([]);
  const showRawGpsRef = useRef(showRawGps);
  showRawGpsRef.current = showRawGps;
  const followSimBusRef = useRef(followSimBus);
  followSimBusRef.current = followSimBus;
  const simulatingDriveRef = useRef(simulatingDrive);
  simulatingDriveRef.current = simulatingDrive;

  const overlaySnapshotRef = useRef<{
    casing: GeoJSON.FeatureCollection;
    remaining: GeoJSON.FeatureCollection;
    completed: GeoJSON.FeatureCollection;
    tripWalk: GeoJSON.FeatureCollection;
    tripBus: GeoJSON.FeatureCollection;
    detour: GeoJSON.FeatureCollection;
    routeColor: string;
  }>({
    casing: emptyFeatureCollection(),
    remaining: emptyFeatureCollection(),
    completed: emptyFeatureCollection(),
    tripWalk: emptyFeatureCollection(),
    tripBus: emptyFeatureCollection(),
    detour: emptyFeatureCollection(),
    routeColor: '#1779C2',
  });

  const routeByCodeMap = useMemo(() => {
    const map = new Map<string, BusRoute>();
    for (const r of routes) {
      map.set(r.code.toUpperCase(), r);
      map.set(r.routeNumber.toUpperCase(), r);
    }
    return map;
  }, [routes]);

  const findRouteByCode = useCallback(
    (code: string | undefined): BusRoute | undefined => {
      if (!code) return undefined;
      const upper = code.trim().toUpperCase();
      return (
        routeByCodeMap.get(upper) ??
        routes.find((r) => routeCodesMatch(r.code, code))
      );
    },
    [routeByCodeMap, routes],
  );

  const getPolylineIndexFor = useCallback(
    (routeCode: string, direction: BusDirection): RoutePolylineIndex | null => {
      const route = findRouteByCode(routeCode);
      if (!route) return null;
      const key = `${route.code}:${direction}`;
      const cached = polylineCacheRef.current.get(key);
      if (cached) return cached;
      const rawCoords = toLngLatCoords(getRouteShape(route, direction));
      if (rawCoords.length < 2) return null;
      const idx = new RoutePolylineIndex(rawCoords);
      polylineCacheRef.current.set(key, idx);
      return idx;
    },
    [findRouteByCode],
  );

  // Active corridor polyline for Road-Lock demo (selected route or curved Addis fallback)
  const demoCorridorCoords = useMemo<LngLat[]>(() => {
    if (selectedRoute) {
      const pts = toLngLatCoords(getRouteShape(selectedRoute, selectedDirection));
      if (pts.length >= 2) return pts;
    }
    const route56 = routes.find((r) => routeCodesMatch(r.code, 'AB056'));
    if (route56) {
      const pts = toLngLatCoords(getRouteShape(route56, 'outbound'));
      if (pts.length >= 2) return pts;
    }
    return DEFAULT_ADDIS_CURVE;
  }, [routes, selectedRoute, selectedDirection]);

  const demoPolyline = useMemo(
    () => new RoutePolylineIndex(demoCorridorCoords),
    [demoCorridorCoords],
  );

  const ensureAllOverlayLayers = useCallback((map: maplibregl.Map) => {
    const snap = overlaySnapshotRef.current;

    ensureGeoJsonSource(map, SRC_ROUTE_CASING, snap.casing);
    ensureGeoJsonSource(map, SRC_ROUTE_REMAINING, snap.remaining);
    ensureGeoJsonSource(map, SRC_ROUTE_COMPLETED, snap.completed);
    ensureGeoJsonSource(map, SRC_TRIP_WALK, snap.tripWalk);
    ensureGeoJsonSource(map, SRC_TRIP_BUS, snap.tripBus);
    ensureGeoJsonSource(map, SRC_DETOUR, snap.detour);
    ensureGeoJsonSource(map, SRC_RAW_GPS, emptyFeatureCollection());

    if (!map.getLayer('addis-route-casing')) {
      map.addLayer({
        id: 'addis-route-casing',
        type: 'line',
        source: SRC_ROUTE_CASING,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#FFFFFF', 'line-width': 8, 'line-opacity': 0.92 },
      });
    }
    if (!map.getLayer('route-completed')) {
      map.addLayer({
        id: 'route-completed',
        type: 'line',
        source: SRC_ROUTE_COMPLETED,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#64748B', 'line-width': 4.5, 'line-opacity': 0.85 },
      });
    }
    if (!map.getLayer('route-remaining')) {
      map.addLayer({
        id: 'route-remaining',
        type: 'line',
        source: SRC_ROUTE_REMAINING,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': snap.routeColor,
          'line-width': 4.5,
          'line-opacity': 0.96,
        },
      });
    } else {
      map.setPaintProperty('route-remaining', 'line-color', snap.routeColor);
    }

    if (!map.getLayer('addis-trip-walk')) {
      map.addLayer({
        id: 'addis-trip-walk',
        type: 'line',
        source: SRC_TRIP_WALK,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#0F172A',
          'line-width': 3.5,
          'line-dasharray': [2, 2],
          'line-opacity': 0.78,
        },
      });
    }
    if (!map.getLayer('addis-trip-bus-casing')) {
      map.addLayer({
        id: 'addis-trip-bus-casing',
        type: 'line',
        source: SRC_TRIP_BUS,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#FFFFFF', 'line-width': 8.5, 'line-opacity': 0.92 },
      });
    }
    if (!map.getLayer('addis-trip-bus')) {
      map.addLayer({
        id: 'addis-trip-bus',
        type: 'line',
        source: SRC_TRIP_BUS,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['coalesce', ['get', 'color'], '#1779C2'],
          'line-width': 5,
          'line-opacity': 0.96,
        },
      });
    }
    if (!map.getLayer('addis-detour-line')) {
      map.addLayer({
        id: 'addis-detour-line',
        type: 'line',
        source: SRC_DETOUR,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#F59E0B',
          'line-width': 4.5,
          'line-dasharray': [2.5, 2],
          'line-opacity': 0.92,
        },
      });
    }
    if (!map.getLayer('raw-gps-pulse')) {
      map.addLayer({
        id: 'raw-gps-pulse',
        type: 'circle',
        source: SRC_RAW_GPS,
        paint: {
          'circle-radius': 8,
          'circle-color': 'rgba(225, 29, 72, 0.25)',
          'circle-stroke-width': 2,
          'circle-stroke-color': '#E11D48',
        },
      });
    }
    if (!map.getLayer('raw-gps-dot')) {
      map.addLayer({
        id: 'raw-gps-dot',
        type: 'circle',
        source: SRC_RAW_GPS,
        paint: {
          'circle-radius': 4,
          'circle-color': '#E11D48',
          'circle-stroke-width': 1.5,
          'circle-color-transition': { duration: 0 },
          'circle-stroke-color': '#FFFFFF',
        },
      });
    }
  }, []);

  // Initialize MapLibre GL JS (OpenFreeMap zero-API-key default) once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    ensureMapLibreWorker();

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: resolveMapStyle('liberty'),
      center: [ADDIS_CENTER[1], ADDIS_CENTER[0]],
      zoom: 12.8,
      minZoom: 10.5,
      maxZoom: 18.5,
      pitch: 42,
      maxBounds: [
        [38.60, 8.79],
        [38.94, 9.14],
      ],
      attributionControl: false,
      canvasContextAttributes: { antialias: true },
    });

    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');

    map.on('zoomend', () => {
      setZoomLevel(map.getZoom());
    });

    map.on('style.load', () => {
      ensureAllOverlayLayers(map);
    });

    mapRef.current = map;

    return () => {
      activePopupRef.current?.remove();
      for (const m of terminalMarkersRef.current) m.remove();
      for (const m of stopMarkersRef.current) m.remove();
      for (const m of tripMarkersRef.current) m.remove();
      userMarkerRef.current?.remove();
      simMarkerRef.current?.remove();
      for (const item of busRenderMapRef.current.values()) item.marker.remove();
      busRenderMapRef.current.clear();
      map.remove();
      mapRef.current = null;
    };
  }, [ensureAllOverlayLayers]);

  // Style switching (Liberty 3D, Bright, Dark, Satellite) with zero API keys
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setStyle(resolveMapStyle(layerStyle));
  }, [layerStyle]);

  // Render 42 Curated Addis Terminals with Amharic + Google Maps Plus Codes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    for (const m of terminalMarkersRef.current) m.remove();
    terminalMarkersRef.current = [];

    const maxToShow = zoomLevel >= 14 ? terminals.length : zoomLevel >= 13 ? 24 : 15;
    const visible = terminals.slice(0, maxToShow);

    for (const term of visible) {
      const shortName = term.name.split('/')[0].replace(' Terminal', '').trim();
      const el = document.createElement('div');
      el.className = 'vt-stop-marker';
      el.style.cursor = 'pointer';
      el.innerHTML = `
        <div style="
          display:inline-flex;align-items:center;gap:5px;
          background:rgba(255,255,255,0.95);
          border:1px solid #E2E8F0;
          border-radius:8px;
          padding:2px 7px;
          box-shadow:0 2px 8px rgba(15,23,42,0.12);
          font-size:10px;font-weight:700;color:#0F172A;
          white-space:nowrap;
        ">
          <span style="width:7px;height:7px;border-radius:2px;background:#2563EB;border:1px solid #FFFFFF;box-shadow:0 0 0 1px #2563EB;flex-shrink:0;"></span>
          <span>${shortName}</span>
        </div>
      `;

      const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat([term.lng, term.lat])
        .addTo(map);

      el.addEventListener('click', (e) => {
        e.stopPropagation();
        callbacksRef.current.onSelectTerminal?.(term);
      });

      const plusCodePill = term.plusCode
        ? ` <span style="font-family:'JetBrains Mono',monospace;font-size:10px;background:#F4F5F7;border:1px solid #E5E7EB;border-radius:4px;padding:0 4px;color:#111318;">${term.plusCode}</span>`
        : '';
      const roleLine = term.networkRole ?? term.landmarkHint;
      attachHoverPopup(
        marker,
        map,
        `<div style="font-size:11px;max-width:255px;white-space:normal;">
          <div><strong>${term.name}</strong>${term.nameAm ? ` <span style="color:#5C6472;">(${term.nameAm})</span>` : ''}${plusCodePill}</div>
          <div style="color:#5C6472;margin-top:2px;">${term.routeCount} bus routes · ${roleLine}</div>
        </div>`,
      );

      terminalMarkersRef.current.push(marker);
    }
  }, [terminals, zoomLevel]);

  // Render Selected Route Road Polyline & Interactive Stop Pins
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    for (const m of stopMarkersRef.current) m.remove();
    stopMarkersRef.current = [];

    if (!selectedRoute || selectedItinerary) {
      if (!simulatingDrive) {
        overlaySnapshotRef.current.casing = emptyFeatureCollection();
        overlaySnapshotRef.current.remaining = emptyFeatureCollection();
        overlaySnapshotRef.current.completed = emptyFeatureCollection();
      } else {
        const line = lineFeatureCollection(demoCorridorCoords);
        overlaySnapshotRef.current.casing = line;
        overlaySnapshotRef.current.remaining = line;
        overlaySnapshotRef.current.routeColor = '#0EA5E9';
      }
      if (map.isStyleLoaded()) {
        ensureAllOverlayLayers(map);
        setGeoJsonSourceData(map, SRC_ROUTE_CASING, overlaySnapshotRef.current.casing);
        setGeoJsonSourceData(map, SRC_ROUTE_REMAINING, overlaySnapshotRef.current.remaining);
        setGeoJsonSourceData(map, SRC_ROUTE_COMPLETED, overlaySnapshotRef.current.completed);
      }
      return;
    }

    const lngLatShape = toLngLatCoords(getRouteShape(selectedRoute, selectedDirection));
    const stops = getRouteStopsForDirection(selectedRoute, selectedDirection);
    const color = selectedRoute.color || '#1779C2';
    overlaySnapshotRef.current.routeColor = color;

    if (lngLatShape.length >= 2) {
      const fullLine = lineFeatureCollection(lngLatShape);
      overlaySnapshotRef.current.casing = fullLine;
      overlaySnapshotRef.current.remaining = fullLine;
      overlaySnapshotRef.current.completed = emptyFeatureCollection();

      if (map.isStyleLoaded()) {
        ensureAllOverlayLayers(map);
        setGeoJsonSourceData(map, SRC_ROUTE_CASING, fullLine);
        setGeoJsonSourceData(map, SRC_ROUTE_REMAINING, fullLine);
        setGeoJsonSourceData(map, SRC_ROUTE_COMPLETED, emptyFeatureCollection());
      }

      let minLng = Infinity;
      let maxLng = -Infinity;
      let minLat = Infinity;
      let maxLat = -Infinity;
      for (const [lng, lat] of lngLatShape) {
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }

      const padLeft = hasLeftRailOffset ? 420 : 28;
      map.fitBounds(
        [
          [minLng, minLat],
          [maxLng, maxLat],
        ],
        {
          padding: { top: 76, left: padLeft, right: 28, bottom: 200 },
          maxZoom: 15,
          duration: 600,
        },
      );
    }

    stops.forEach((stop, idx) => {
      const isOrigin = idx === 0;
      const isDest = idx === stops.length - 1;
      const isPicked = selectedStop?.id === stop.id;
      const size = isPicked ? 16 : isOrigin || isDest ? 14 : 10;
      const fill = isPicked ? '#2563EB' : isOrigin ? '#10B981' : isDest ? '#0F172A' : color;
      const ring = isPicked ? '#22D3EE' : '#FFFFFF';

      const el = document.createElement('div');
      el.className = 'vt-stop-marker';
      el.style.width = `${size}px`;
      el.style.height = `${size}px`;
      el.style.borderRadius = '9999px';
      el.style.backgroundColor = fill;
      el.style.border = `${isPicked ? 3 : 2}px solid ${ring}`;
      el.style.boxShadow = '0 1px 4px rgba(17,19,24,0.3)';
      el.style.cursor = 'pointer';

      const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat([stop.lng, stop.lat])
        .addTo(map);

      el.addEventListener('click', (e) => {
        e.stopPropagation();
        callbacksRef.current.onSelectStop?.(stop);
      });

      attachHoverPopup(
        marker,
        map,
        `<div style="font-size:11px;"><strong>${stop.name}</strong><br/>Stop ${idx + 1} of ${stops.length} · Click for live ETAs</div>`,
      );

      stopMarkersRef.current.push(marker);
    });
  }, [
    selectedRoute,
    selectedDirection,
    selectedStop,
    selectedItinerary,
    hasLeftRailOffset,
    simulatingDrive,
    demoCorridorCoords,
    ensureAllOverlayLayers,
  ]);

  // Render Trip Plan Polyline & Transfer Hubs
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    for (const m of tripMarkersRef.current) m.remove();
    tripMarkersRef.current = [];

    if (!selectedItinerary) {
      overlaySnapshotRef.current.tripWalk = emptyFeatureCollection();
      overlaySnapshotRef.current.tripBus = emptyFeatureCollection();
      if (map.isStyleLoaded()) {
        setGeoJsonSourceData(map, SRC_TRIP_WALK, emptyFeatureCollection());
        setGeoJsonSourceData(map, SRC_TRIP_BUS, emptyFeatureCollection());
      }
      return;
    }

    const walkFeatures: GeoJSON.Feature[] = [];
    const busFeatures: GeoJSON.Feature[] = [];
    const boundsPts: LngLat[] = [];

    selectedItinerary.legs.forEach((leg, idx) => {
      if (leg.type === 'WALK') {
        const from: LngLat | null = leg.fromStop
          ? [leg.fromStop.lng, leg.fromStop.lat]
          : userLocation
            ? [userLocation.lng, userLocation.lat]
            : null;
        const to: LngLat | null = leg.toStop ? [leg.toStop.lng, leg.toStop.lat] : null;
        if (from && to) {
          boundsPts.push(from, to);
          walkFeatures.push({
            type: 'Feature',
            properties: {},
            geometry: { type: 'LineString', coordinates: [from, to] },
          });
        }
        return;
      }

      if (leg.type === 'BUS' && leg.fromStop && leg.toStop) {
        const route = routes.find(
          (r) => leg.routeCode && routeCodesMatch(r.code, leg.routeCode),
        );
        const color = route?.color ?? '#1779C2';
        const fullShape = route
          ? toLngLatCoords(getRouteShape(route, leg.direction ?? 'outbound'))
          : ([
              [leg.fromStop.lng, leg.fromStop.lat],
              [leg.toStop.lng, leg.toStop.lat],
            ] as LngLat[]);
        const segPts =
          leg.shape && leg.shape.length >= 2
            ? toLngLatCoords(leg.shape)
            : slicePolylineBetweenStops(fullShape, leg.fromStop, leg.toStop);

        boundsPts.push(...segPts);
        busFeatures.push({
          type: 'Feature',
          properties: { color },
          geometry: { type: 'LineString', coordinates: segPts },
        });

        const makePin = (lat: number, lng: number, fill: string, ring: string, tip: string) => {
          const el = document.createElement('div');
          el.className = 'vt-stop-marker';
          el.style.width = '14px';
          el.style.height = '14px';
          el.style.borderRadius = '9999px';
          el.style.backgroundColor = fill;
          el.style.border = `2.5px solid ${ring}`;
          const m = new maplibregl.Marker({ element: el, anchor: 'center' })
            .setLngLat([lng, lat])
            .addTo(map);
          attachHoverPopup(m, map, tip);
          tripMarkersRef.current.push(m);
        };

        makePin(
          leg.fromStop.lat,
          leg.fromStop.lng,
          idx <= 1 ? '#10B981' : '#7C3AED',
          '#0F172A',
          `<strong>${idx <= 1 ? 'Board' : 'Transfer to'} ${leg.routeCode ?? ''}</strong><br/>${leg.fromStop.name}`,
        );
        makePin(
          leg.toStop.lat,
          leg.toStop.lng,
          '#0F172A',
          '#FFFFFF',
          `<strong>Alight</strong><br/>${leg.toStop.name}`,
        );
      }
    });

    const walkFc: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: walkFeatures };
    const busFc: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: busFeatures };
    overlaySnapshotRef.current.tripWalk = walkFc;
    overlaySnapshotRef.current.tripBus = busFc;

    if (map.isStyleLoaded()) {
      ensureAllOverlayLayers(map);
      setGeoJsonSourceData(map, SRC_TRIP_WALK, walkFc);
      setGeoJsonSourceData(map, SRC_TRIP_BUS, busFc);
    }

    if (boundsPts.length >= 2) {
      let minLng = Infinity;
      let maxLng = -Infinity;
      let minLat = Infinity;
      let maxLat = -Infinity;
      for (const [lng, lat] of boundsPts) {
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
      map.fitBounds(
        [
          [minLng, minLat],
          [maxLng, maxLat],
        ],
        {
          padding: { top: 80, left: hasLeftRailOffset ? 420 : 28, right: 28, bottom: 220 },
          maxZoom: 15,
          duration: 600,
        },
      );
    }
  }, [selectedItinerary, routes, userLocation, hasLeftRailOffset, ensureAllOverlayLayers]);

  // Render optional HMM detour polyline overlay
  useEffect(() => {
    const fc =
      detourGeometry && detourGeometry.length >= 2
        ? lineFeatureCollection(detourGeometry)
        : emptyFeatureCollection();
    overlaySnapshotRef.current.detour = fc;
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    ensureAllOverlayLayers(map);
    setGeoJsonSourceData(map, SRC_DETOUR, fc);
  }, [detourGeometry, ensureAllOverlayLayers]);

  // Render User Origin Marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    userMarkerRef.current?.remove();
    userMarkerRef.current = null;
    if (!userLocation) return;

    const el = document.createElement('div');
    el.className = 'vt-stop-marker';
    el.innerHTML = `
      <div style="position:relative;width:28px;height:28px;display:flex;align-items:center;justify-content:center;">
        <span class="vt-live-pulse" style="position:absolute;width:24px;height:24px;border-radius:9999px;background:rgba(23,121,194,0.28);"></span>
        <span style="position:relative;width:13px;height:13px;border-radius:9999px;background:#1779C2;border:2.5px solid #FFFFFF;box-shadow:0 2px 6px rgba(0,0,0,0.3);"></span>
      </div>
    `;
    const m = new maplibregl.Marker({ element: el, anchor: 'center' })
      .setLngLat([userLocation.lng, userLocation.lat])
      .addTo(map);
    attachHoverPopup(m, map, 'Your location');
    userMarkerRef.current = m;
  }, [userLocation]);

  // Feed incoming BusPositions into YangoVehicleTrackers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const visiblePositions = positions.filter((p) => {
      if (!p.busId || !p.routeCode) return false;
      if (selectedItinerary) {
        const legRoutes = selectedItinerary.legs
          .filter((l) => l.type === 'BUS' && l.routeCode)
          .map((l) => l.routeCode as string);
        return legRoutes.some((rc) => routeCodesMatch(rc, p.routeCode));
      }
      if (selectedRoute) {
        return routeCodesMatch(selectedRoute.code, p.routeCode);
      }
      return true;
    });

    const activeIds = new Set(visiblePositions.map((p) => p.busId));
    for (const [busId, state] of busRenderMapRef.current.entries()) {
      if (!activeIds.has(busId)) {
        state.marker.remove();
        busRenderMapRef.current.delete(busId);
      }
    }

    const nowMs = Date.now();

    for (const pos of visiblePositions) {
      const route = findRouteByCode(pos.routeCode);
      const rcUpper = (pos.routeCode ?? '').toUpperCase();
      const operatorColor =
        route?.color ??
        (rcUpper.startsWith('SH') ? '#E11D48' : rcUpper.startsWith('V-') ? '#059669' : '#2563EB');
      const shortCode = route?.routeNumber ?? (pos.routeCode ?? '').replace(/^(AB|SH)/i, '');
      const isSelected = selectedBusId === pos.busId;
      const routeKey = `${pos.routeCode}:${pos.direction}`;
      const fixKey = `${pos.updatedAt}|${pos.lat.toFixed(6)}|${pos.lng.toFixed(6)}`;

      let entry = busRenderMapRef.current.get(pos.busId);
      const polyIdx = getPolylineIndexFor(pos.routeCode, pos.direction);

      if (!entry) {
        const el = document.createElement('div');
        el.className = 'vt-bus-marker';
        el.innerHTML = createBusMarkerHtml(
          pos,
          operatorColor,
          shortCode,
          pos.headingDeg ?? 0,
          isSelected,
        );
        const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([pos.lng, pos.lat])
          .addTo(map);
        marker.getElement().style.zIndex = isSelected ? '30' : pos.isSimulated ? '10' : '20';

        const tracker = polyIdx
          ? new YangoVehicleTracker(polyIdx, {
              playbackDelayMs: pos.isSimulated ? 2100 : 3500,
              offRouteThresholdM: 90,
              maxBackwardToleranceM: 25,
              maxDeadReckonSec: 5,
              maxPlausibleSpeedMps: pos.isSimulated ? 85 : 28,
            })
          : null;

        if (tracker) {
          tracker.pushGpsFix({
            lat: pos.lat,
            lon: pos.lng,
            speedKmh: (pos.smoothedSpeedMps || pos.speedMps || 6) * 3.6,
            headingDeg: pos.headingDeg ?? undefined,
            timestampMs: nowMs,
          });
        }

        entry = {
          busId: pos.busId,
          marker,
          tracker,
          routeKey,
          lastFixKey: fixKey,
          latestPos: pos,
          fallbackLat: pos.lat,
          fallbackLng: pos.lng,
          fallbackHeading: pos.headingDeg ?? 0,
          visualSig: `${shortCode}|${pos.source}|${pos.isSimulated}|${isSelected}`,
        };

        el.addEventListener('click', (e) => {
          e.stopPropagation();
          const cur = busRenderMapRef.current.get(pos.busId)?.latestPos ?? pos;
          callbacksRef.current.onSelectBus?.(cur);
        });

        busRenderMapRef.current.set(pos.busId, entry);
      } else {
        entry.latestPos = pos;
        entry.marker.getElement().style.zIndex = isSelected ? '30' : pos.isSimulated ? '10' : '20';

        if (entry.routeKey !== routeKey && polyIdx) {
          entry.routeKey = routeKey;
          entry.tracker = new YangoVehicleTracker(polyIdx, {
            playbackDelayMs: pos.isSimulated ? 2100 : 3500,
            offRouteThresholdM: 90,
            maxBackwardToleranceM: 25,
            maxDeadReckonSec: 5,
            maxPlausibleSpeedMps: pos.isSimulated ? 85 : 28,
          });
        }

        if (entry.lastFixKey !== fixKey) {
          entry.lastFixKey = fixKey;
          entry.fallbackLat = pos.lat;
          entry.fallbackLng = pos.lng;
          entry.fallbackHeading = pos.headingDeg ?? entry.fallbackHeading;

          entry.tracker?.pushGpsFix({
            lat: pos.lat,
            lon: pos.lng,
            speedKmh: (pos.smoothedSpeedMps || pos.speedMps || 6) * 3.6,
            headingDeg: pos.headingDeg ?? undefined,
            timestampMs: nowMs,
          });
        }

        const nextSig = `${shortCode}|${pos.source}|${pos.isSimulated}|${isSelected}`;
        if (entry.visualSig !== nextSig) {
          entry.visualSig = nextSig;
          entry.marker.getElement().innerHTML = createBusMarkerHtml(
            pos,
            operatorColor,
            shortCode,
            pos.headingDeg ?? 0,
            isSelected,
          );
        }
      }
    }
  }, [positions, routes, selectedRoute, selectedItinerary, selectedBusId, getPolylineIndexFor]);

  // Road-Lock Verification Demo Driver (+/-15m noisy GPS every 4s)
  useEffect(() => {
    const map = mapRef.current;
    if (!simulatingDrive || !map) {
      simMarkerRef.current?.remove();
      simMarkerRef.current = null;
      simTrackerRef.current = null;
      setSimPose(null);
      if (!showRawGpsRef.current && map?.isStyleLoaded()) {
        setGeoJsonSourceData(map, SRC_RAW_GPS, emptyFeatureCollection());
      }
      return;
    }

    const tracker = new YangoVehicleTracker(demoPolyline, {
      playbackDelayMs: 3500,
      offRouteThresholdM: 85,
      maxBackwardToleranceM: 25,
      maxDeadReckonSec: 5,
    });
    const startSample = demoPolyline.sampleAtDistance(0, 15);
    tracker.pushGpsFix({
      lon: startSample.coord[0],
      lat: startSample.coord[1],
      speedKmh: 28,
      timestampMs: Date.now() - 4000,
    });
    simTrackerRef.current = tracker;
    rawGpsPointsRef.current = [];

    const el = createDirectionalPuckElement('Y-56', '#0F172A');
    const simMarker = new maplibregl.Marker({
      element: el,
      rotationAlignment: 'map',
      pitchAlignment: 'map',
    })
      .setLngLat(startSample.coord)
      .addTo(map);
    simMarker.getElement().style.zIndex = '40';
    simMarkerRef.current = simMarker;

    let simDistM = 0;
    let stepIdx = 0;

    const emitNoisyFix = () => {
      simDistM = (simDistM + 68) % Math.max(100, demoPolyline.totalLengthM);
      const { coord, bearingDeg } = demoPolyline.sampleAtDistance(simDistM, 15);
      const sign = stepIdx % 2 === 0 ? 1 : -1;
      const lateralM = sign * (12 + (stepIdx % 4)); // +/-12..15m noisy drift
      stepIdx += 1;

      const noisy = perturbCoordinateMeters(coord[0], coord[1], bearingDeg, lateralM);
      const sample = tracker.pushGpsFix({
        lon: noisy.lon,
        lat: noisy.lat,
        speedKmh: 31,
        timestampMs: Date.now(),
      });

      rawGpsPointsRef.current = [
        ...rawGpsPointsRef.current.slice(-14),
        { lon: noisy.lon, lat: noisy.lat, errM: Math.round(sample.lateralErrorM) },
      ];

      if (showRawGpsRef.current && map.isStyleLoaded()) {
        setGeoJsonSourceData(map, SRC_RAW_GPS, {
          type: 'FeatureCollection',
          features: rawGpsPointsRef.current.map((pt, i) => ({
            type: 'Feature',
            properties: { errM: pt.errM, idx: i },
            geometry: { type: 'Point', coordinates: [pt.lon, pt.lat] },
          })),
        });
      }
    };

    if (!selectedRoute) {
      const full = lineFeatureCollection(demoCorridorCoords);
      overlaySnapshotRef.current.casing = full;
      overlaySnapshotRef.current.remaining = full;
      overlaySnapshotRef.current.routeColor = '#0EA5E9';
      if (map.isStyleLoaded()) {
        ensureAllOverlayLayers(map);
        setGeoJsonSourceData(map, SRC_ROUTE_CASING, full);
        setGeoJsonSourceData(map, SRC_ROUTE_REMAINING, full);
      }
    }

    map.easeTo({ center: startSample.coord, zoom: Math.max(map.getZoom(), 14.2), duration: 500 });
    emitNoisyFix();
    const timer = setInterval(emitNoisyFix, 4000);

    return () => {
      clearInterval(timer);
      simMarker.remove();
    };
  }, [simulatingDrive, demoPolyline, demoCorridorCoords, selectedRoute, ensureAllOverlayLayers]);

  // Toggle raw red noisy GPS fixes on GeoJSON layer cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;

    if (!showRawGps) {
      setGeoJsonSourceData(map, SRC_RAW_GPS, emptyFeatureCollection());
      return;
    }

    if (rawGpsPointsRef.current.length > 0) {
      setGeoJsonSourceData(map, SRC_RAW_GPS, {
        type: 'FeatureCollection',
        features: rawGpsPointsRef.current.map((pt, i) => ({
          type: 'Feature',
          properties: { errM: pt.errM, idx: i },
          geometry: { type: 'Point', coordinates: [pt.lon, pt.lat] },
        })),
      });
    } else {
      // Plot live buses' raw incoming coordinates as red dots when demo drive isn't active
      const liveDots: GeoJSON.Feature[] = [];
      for (const st of busRenderMapRef.current.values()) {
        liveDots.push({
          type: 'Feature',
          properties: { busId: st.busId },
          geometry: { type: 'Point', coordinates: [st.latestPos.lng, st.latestPos.lat] },
        });
      }
      setGeoJsonSourceData(map, SRC_RAW_GPS, { type: 'FeatureCollection', features: liveDots });
    }
  }, [showRawGps, positions]);

  // 60fps requestAnimationFrame polyline-locked animation loop (all live buses + demo puck)
  useEffect(() => {
    let rafId = 0;
    let lastHudSync = 0;
    let lastPolySync = 0;

    const frame = () => {
      const nowMs = Date.now();
      const map = mapRef.current;

      for (const entry of busRenderMapRef.current.values()) {
        if (entry.tracker) {
          const pose = entry.tracker.getPoseAt(nowMs);
          if (pose) {
            entry.marker.setLngLat([pose.lon, pose.lat]);
            const arrow = entry.marker.getElement().querySelector<HTMLElement>('[data-vt-arrow="1"]');
            if (arrow) {
              arrow.style.transform = `rotate(${Math.round(pose.bearingDeg)}deg)`;
            }
            continue;
          }
        }
        entry.marker.setLngLat([entry.fallbackLng, entry.fallbackLat]);
      }

      if (simulatingDriveRef.current && simTrackerRef.current && simMarkerRef.current) {
        const pose = simTrackerRef.current.getPoseAt(nowMs);
        if (pose) {
          simMarkerRef.current.setLngLat([pose.lon, pose.lat]);
          simMarkerRef.current.setRotation(pose.bearingDeg);

          if (map && map.isStyleLoaded() && nowMs - lastPolySync > 120) {
            lastPolySync = nowMs;
            const sliced = simTrackerRef.current.polyline.sliceAtDistance(pose.distAlongRouteM);
            const completedFc = lineFeatureCollection(sliced.completed);
            const remainingFc = lineFeatureCollection(sliced.remaining);
            overlaySnapshotRef.current.completed = completedFc;
            overlaySnapshotRef.current.remaining = remainingFc;
            setGeoJsonSourceData(map, SRC_ROUTE_COMPLETED, completedFc);
            setGeoJsonSourceData(map, SRC_ROUTE_REMAINING, remainingFc);

            if (followSimBusRef.current) {
              map.easeTo({ center: [pose.lon, pose.lat], duration: 110 });
            }
          }

          if (nowMs - lastHudSync > 250) {
            lastHudSync = nowMs;
            setSimPose(pose);
          }
        }
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const handleResetView = () => {
    mapRef.current?.easeTo({
      center: [ADDIS_CENTER[1], ADDIS_CENTER[0]],
      zoom: 12.8,
      pitch: 42,
      bearing: 0,
      duration: 500,
    });
  };

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div ref={containerRef} className="h-full w-full z-0" />

      {/* Unified Compact Map Controls (Collapsed by default to keep map clean) */}
      <div className="pointer-events-auto absolute right-2.5 top-[184px] md:top-auto md:bottom-8 z-[450] flex flex-col items-end gap-2">
        <div className="flex items-center gap-1.5">
          {layersOpen && (
            <div className="inline-flex items-center rounded-xl border border-slate-200/90 bg-white/95 backdrop-blur-md p-1 shadow-lg gap-0.5">
              {(
                [
                  { key: 'liberty', label: '3D' },
                  { key: 'bright', label: 'Light' },
                  { key: 'dark', label: 'Dark' },
                  { key: 'satellite', label: 'Sat' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => {
                    setLayerStyle(opt.key);
                    setLayersOpen(false);
                  }}
                  className={`rounded-lg px-2 py-1 text-[11px] font-bold transition-colors ${
                    layerStyle === opt.key
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={() => setLayersOpen((v) => !v)}
            title="Map style layers"
            className={`flex h-9 w-9 items-center justify-center rounded-xl border shadow-md backdrop-blur-md transition-colors ${
              layersOpen
                ? 'border-[#2563EB] bg-[#2563EB] text-white'
                : 'border-slate-200/90 bg-white/95 text-[#0F172A] hover:bg-slate-50'
            }`}
          >
            <Layers className="h-4 w-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => setRoadLockLabOpen((v) => !v)}
          title="GPS Road-Lock preview"
          className={`flex h-9 w-9 items-center justify-center rounded-xl border shadow-md backdrop-blur-md transition-colors ${
            roadLockLabOpen || simulatingDrive || showRawGps
              ? 'border-[#7C3AED] bg-[#7C3AED] text-white'
              : 'border-slate-200/90 bg-white/95 text-[#0F172A] hover:bg-slate-50'
          }`}
        >
          <Activity className="h-4 w-4" />
        </button>

        {onRequestLocate && (
          <button
            type="button"
            onClick={onRequestLocate}
            title="Center on my location"
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200/90 bg-white/95 text-[#0F172A] shadow-md backdrop-blur-md hover:bg-slate-50 transition-colors"
          >
            <LocateFixed className="h-4 w-4" />
          </button>
        )}

        <button
          type="button"
          onClick={handleResetView}
          title="Reset Addis Ababa view"
          className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200/90 bg-white/95 text-[#0F172A] shadow-md backdrop-blur-md hover:bg-slate-50 transition-colors"
        >
          <RotateCcw className="h-4 w-4" />
        </button>
      </div>

      {/* On-Demand Compact GPS Road-Lock Diagnostic Strip */}
      {roadLockLabOpen && (
        <div
          className={`pointer-events-auto absolute z-[450] left-2.5 right-2.5 sm:right-auto bottom-[155px] md:bottom-6 ${
            hasLeftRailOffset ? 'md:left-[396px]' : 'md:left-4'
          } max-w-[360px] rounded-2xl border border-slate-200/90 bg-white/95 p-2.5 shadow-xl backdrop-blur-md space-y-2`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <button
              type="button"
              onClick={() => setShowRawGps((v) => !v)}
              title="Toggle raw GPS dots"
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors ${
                showRawGps
                  ? 'border-rose-300 bg-rose-50 text-rose-700'
                  : 'border-slate-200 bg-[#F8FAFC] text-[#0F172A]'
              }`}
            >
              <Radio className="h-3 w-3" />
              Raw GPS
            </button>

            <button
              type="button"
              onClick={() => {
                if (!simulatingDrive) setShowRawGps(true);
                setSimulatingDrive((v) => !v);
              }}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
                simulatingDrive
                  ? 'bg-rose-600 text-white'
                  : 'vt-gradient text-white'
              }`}
            >
              {simulatingDrive ? <Square className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              {simulatingDrive ? 'Stop' : 'Sim Drive'}
            </button>

            <button
              type="button"
              onClick={() => setFollowSimBus((v) => !v)}
              title="Follow simulated bus"
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors ${
                followSimBus
                  ? 'border-[#0F172A] bg-[#0F172A] text-white'
                  : 'border-slate-200 bg-white text-[#64748B]'
              }`}
            >
              <Navigation className="h-3 w-3" />
            </button>
          </div>

          {simPose && (
            <div className="flex items-center justify-between font-mono-tabular text-[11px] text-[#64748B] px-1">
              <span>{simPose.speedKmh.toFixed(0)} km/h</span>
              <span>±{simPose.lateralErrorM.toFixed(1)}m snap</span>
              <span className="rounded bg-blue-50 px-1.5 py-0.5 font-semibold text-[#2563EB]">
                {simPose.mode}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

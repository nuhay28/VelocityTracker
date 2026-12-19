import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import { Compass, Navigation, Play, Radio, Square } from 'lucide-react';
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
} from './mapStyles';

export interface YangoBusMapProps {
  routeGeometry?: LngLat[];
  routeLabel?: string;
  routeColor?: string;
  initialStyle?: MapStyleKey;
  className?: string;
}

// Default curved Addis Ababa corridor segment (Shero Meda -> 4 Kilo -> Meskel Square curve)
const DEFAULT_ADDIS_CORRIDOR: LngLat[] = [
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

const SRC_COMPLETED = 'yango-route-completed';
const SRC_REMAINING = 'yango-route-remaining';
const SRC_RAW_GPS = 'yango-raw-gps-points';

export function YangoBusMap({
  routeGeometry,
  routeLabel = 'V-01',
  routeColor = '#0EA5E9',
  initialStyle = 'liberty',
  className = 'h-full w-full',
}: YangoBusMapProps) {
  const coords = useMemo<LngLat[]>(
    () => (routeGeometry && routeGeometry.length >= 2 ? routeGeometry : DEFAULT_ADDIS_CORRIDOR),
    [routeGeometry],
  );

  const polyline = useMemo(() => new RoutePolylineIndex(coords), [coords]);
  const trackerRef = useRef<YangoVehicleTracker | null>(null);
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);

  const [styleKey, setStyleKey] = useState<MapStyleKey>(initialStyle);
  const [followBus, setFollowBus] = useState(true);
  const [showRawGps, setShowRawGps] = useState(false);
  const [simulatingDrive, setSimulatingDrive] = useState(false);
  const [livePose, setLivePose] = useState<InterpolatedPose | null>(null);

  const rawPointsRef = useRef<Array<{ lon: number; lat: number; errM: number }>>([]);
  const latestDistRef = useRef(0);
  const showRawGpsRef = useRef(showRawGps);
  showRawGpsRef.current = showRawGps;
  const followBusRef = useRef(followBus);
  followBusRef.current = followBus;

  const ensureLayers = useCallback(
    (map: maplibregl.Map) => {
      ensureGeoJsonSource(map, SRC_REMAINING, lineFeatureCollection(coords));
      ensureGeoJsonSource(map, SRC_COMPLETED, emptyFeatureCollection());
      ensureGeoJsonSource(map, SRC_RAW_GPS, emptyFeatureCollection());

      if (!map.getLayer('yango-route-casing')) {
        map.addLayer({
          id: 'yango-route-casing',
          type: 'line',
          source: SRC_REMAINING,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#FFFFFF', 'line-width': 8, 'line-opacity': 0.92 },
        });
      }
      if (!map.getLayer('route-remaining')) {
        map.addLayer({
          id: 'route-remaining',
          type: 'line',
          source: SRC_REMAINING,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': routeColor, 'line-width': 4.5, 'line-opacity': 0.95 },
        });
      }
      if (!map.getLayer('route-completed')) {
        map.addLayer({
          id: 'route-completed',
          type: 'line',
          source: SRC_COMPLETED,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#64748B', 'line-width': 4.5, 'line-opacity': 0.85 },
        });
      }
      if (!map.getLayer('raw-gps-pulse-layer')) {
        map.addLayer({
          id: 'raw-gps-pulse-layer',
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
      if (!map.getLayer('raw-gps-core-layer')) {
        map.addLayer({
          id: 'raw-gps-core-layer',
          type: 'circle',
          source: SRC_RAW_GPS,
          paint: {
            'circle-radius': 4,
            'circle-color': '#E11D48',
            'circle-stroke-width': 1.5,
            'circle-stroke-color': '#FFFFFF',
          },
        });
      }
    },
    [coords, routeColor],
  );

  // Initialize MapLibre once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    ensureMapLibreWorker();

    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: resolveMapStyle(styleKey),
      center: coords[0],
      zoom: 14,
      pitch: 45,
      bearing: 0,
      canvasContextAttributes: { antialias: true },
    });

    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');

    const el = createDirectionalPuckElement(routeLabel, '#111318');
    const marker = new maplibregl.Marker({
      element: el,
      rotationAlignment: 'map',
      pitchAlignment: 'map',
    })
      .setLngLat(coords[0])
      .addTo(map);

    map.on('style.load', () => {
      ensureLayers(map);
      const sliced = polyline.sliceAtDistance(latestDistRef.current);
      setGeoJsonSourceData(map, SRC_COMPLETED, lineFeatureCollection(sliced.completed));
      setGeoJsonSourceData(map, SRC_REMAINING, lineFeatureCollection(sliced.remaining));
    });

    mapRef.current = map;
    markerRef.current = marker;

    return () => {
      marker.remove();
      map.remove();
      markerRef.current = null;
      mapRef.current = null;
    };
  }, []);

  // Re-initialize tracker whenever route polyline changes
  useEffect(() => {
    const tracker = new YangoVehicleTracker(polyline, {
      playbackDelayMs: 3500,
      offRouteThresholdM: 85,
      maxBackwardToleranceM: 25,
      maxDeadReckonSec: 5,
    });
    const firstSample = polyline.sampleAtDistance(0, 15);
    tracker.pushGpsFix({
      lon: firstSample.coord[0],
      lat: firstSample.coord[1],
      speedKmh: 24,
      timestampMs: Date.now() - 4000,
    });
    trackerRef.current = tracker;
    rawPointsRef.current = [];
    latestDistRef.current = 0;

    const map = mapRef.current;
    if (map && map.isStyleLoaded()) {
      ensureLayers(map);
      setGeoJsonSourceData(map, SRC_REMAINING, lineFeatureCollection(coords));
      setGeoJsonSourceData(map, SRC_COMPLETED, emptyFeatureCollection());
    }
  }, [coords, polyline, ensureLayers]);

  // Switch basemap style cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setStyle(resolveMapStyle(styleKey));
  }, [styleKey]);

  // Toggle raw red GPS points GeoJSON visibility
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getSource(SRC_RAW_GPS)) return;
    if (!showRawGps) {
      setGeoJsonSourceData(map, SRC_RAW_GPS, emptyFeatureCollection());
    }
  }, [showRawGps]);

  // Simulated noisy +/-15m GPS driver along route every 4s
  useEffect(() => {
    if (!simulatingDrive) return;
    let simDistM = 0;
    let stepIdx = 0;

    const pushFix = () => {
      const tracker = trackerRef.current;
      if (!tracker) return;
      simDistM = (simDistM + 68) % Math.max(100, polyline.totalLengthM);
      const { coord, bearingDeg } = polyline.sampleAtDistance(simDistM, 15);
      const sign = stepIdx % 2 === 0 ? 1 : -1;
      const offsetM = sign * (12 + (stepIdx % 4)); // +/-12m..15m lateral drift
      stepIdx += 1;

      const noisy = perturbCoordinateMeters(coord[0], coord[1], bearingDeg, offsetM);
      const sample = tracker.pushGpsFix({
        lon: noisy.lon,
        lat: noisy.lat,
        speedKmh: 31,
        timestampMs: Date.now(),
      });

      rawPointsRef.current = [
        ...rawPointsRef.current.slice(-14),
        { lon: noisy.lon, lat: noisy.lat, errM: Math.round(sample.lateralErrorM) },
      ];

      const map = mapRef.current;
      if (map && showRawGpsRef.current) {
        setGeoJsonSourceData(map, SRC_RAW_GPS, {
          type: 'FeatureCollection',
          features: rawPointsRef.current.map((pt, i) => ({
            type: 'Feature',
            properties: { errM: pt.errM, idx: i },
            geometry: { type: 'Point', coordinates: [pt.lon, pt.lat] },
          })),
        });
      }
    };

    pushFix();
    const timer = setInterval(pushFix, 4000);
    return () => clearInterval(timer);
  }, [simulatingDrive, polyline]);

  // 60fps requestAnimationFrame polyline-locked interpolation loop
  useEffect(() => {
    let rafId = 0;
    let lastHudUpdate = 0;

    const frame = () => {
      const tracker = trackerRef.current;
      const marker = markerRef.current;
      const map = mapRef.current;

      if (tracker && marker) {
        const pose = tracker.getPoseAt(Date.now());
        if (pose) {
          latestDistRef.current = pose.distAlongRouteM;
          marker.setLngLat([pose.lon, pose.lat]);
          marker.setRotation(pose.bearingDeg);

          if (map && map.isStyleLoaded()) {
            const sliced = tracker.polyline.sliceAtDistance(pose.distAlongRouteM);
            setGeoJsonSourceData(map, SRC_COMPLETED, lineFeatureCollection(sliced.completed));
            setGeoJsonSourceData(map, SRC_REMAINING, lineFeatureCollection(sliced.remaining));

            if (followBusRef.current && simulatingDrive) {
              map.easeTo({
                center: [pose.lon, pose.lat],
                duration: 120,
              });
            }
          }

          const now = performance.now();
          if (now - lastHudUpdate > 250) {
            lastHudUpdate = now;
            setLivePose(pose);
          }
        }
      }
      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [simulatingDrive]);

  return (
    <div className={`relative overflow-hidden ${className}`}>
      <div ref={mapContainerRef} className="h-full w-full" />

      {/* Style Switcher (Zero API Keys) */}
      <div className="absolute left-3 top-3 z-20 flex flex-wrap items-center gap-1 rounded-xl border border-[#E5E7EB] bg-white/95 p-1 shadow-md backdrop-blur-xs">
        {(['liberty', 'bright', 'dark', 'satellite'] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setStyleKey(k)}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-bold capitalize transition-colors ${
              styleKey === k
                ? 'bg-[#0F172A] text-[#22D3EE]'
                : 'text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            {k === 'liberty' ? '3D Liberty' : k}
          </button>
        ))}
      </div>

      {/* Interactive Road-Lock Verification Panel */}
      <div className="absolute bottom-4 left-3 right-3 sm:right-auto sm:max-w-md z-20 rounded-2xl border border-[#E5E7EB] bg-white/95 p-3 shadow-lg backdrop-blur-xs space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setShowRawGps((v) => !v);
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-bold transition-colors ${
              showRawGps
                ? 'border-rose-300 bg-rose-50 text-rose-800'
                : 'border-[#E5E7EB] bg-[#F6F7F9] text-[#111318] hover:border-[#111318]'
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            Show Raw Noisy GPS vs. Road-Locked Bus
          </button>

          <button
            type="button"
            onClick={() => setFollowBus((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-bold transition-colors ${
              followBus
                ? 'border-[#111318] bg-[#111318] text-white'
                : 'border-[#E5E7EB] bg-white text-[#5C6472]'
            }`}
          >
            <Navigation className="h-3 w-3" />
            Follow Bus
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setSimulatingDrive((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-extrabold transition-colors ${
              simulatingDrive
                ? 'bg-rose-600 text-white hover:bg-rose-700'
                : 'vt-gradient text-white'
            }`}
          >
            {simulatingDrive ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {simulatingDrive ? 'Stop Noisy Drive' : 'Start Simulated Noisy Drive (±15m)'}
          </button>

          {livePose && (
            <div className="flex items-center gap-2 font-mono-tabular text-[11px] text-[#5C6472]">
              <Compass className="h-3.5 w-3.5 text-[#1779C2]" />
              <span>{livePose.speedKmh.toFixed(1)} km/h</span>
              <span>·</span>
              <span>drift corrected: {livePose.lateralErrorM.toFixed(1)}m</span>
              <span>·</span>
              <span className="rounded bg-[#F6F7F9] px-1.5 py-0.5 font-bold text-[#111318]">
                {livePose.mode}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

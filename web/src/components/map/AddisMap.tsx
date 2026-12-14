import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { Compass, Layers, LocateFixed, RotateCcw } from 'lucide-react';
import type {
  AddisTerminal,
  BusDirection,
  BusPosition,
  BusRoute,
  Stop,
  TripItinerary,
} from '../../types/transit';
import {
  ADDIS_BOUNDS,
  ADDIS_CENTER,
  bearingDegrees,
  getRouteShape,
  getRouteStopsForDirection,
  haversineMeters,
  routeCodesMatch,
} from '../../lib/geo';
import { TELEMETRY_SOURCE_META } from '../../lib/telemetryMeta';

export type MapLayerStyle = 'street' | 'satellite';

interface AddisMapProps {
  routes: BusRoute[];
  terminals: AddisTerminal[];
  positions: BusPosition[];
  selectedRoute: BusRoute | null;
  selectedDirection: BusDirection;
  selectedStop: Stop | null;
  selectedBusId: string | null;
  selectedItinerary: TripItinerary | null;
  userLocation: { lat: number; lng: number } | null;
  hasLeftRailOffset?: boolean;
  onSelectBus?: (bus: BusPosition) => void;
  onSelectStop?: (stop: Stop) => void;
  onSelectTerminal?: (terminal: AddisTerminal) => void;
  onRequestLocate?: () => void;
}

interface BusAnimState {
  marker: L.Marker;
  prevLat: number;
  prevLng: number;
  currentLat: number;
  currentLng: number;
  targetLat: number;
  targetLng: number;
  prevHeading: number;
  currentHeading: number;
  targetHeading: number;
  startTime: number;
  durationMs: number;
  visualSig: string;
}

function interpolateAngle(from: number, to: number, t: number): number {
  const diff = (((to - from + 540) % 360) - 180);
  return (from + diff * t + 360) % 360;
}

function createBusIconHtml(
  pos: BusPosition,
  operatorColor: string,
  shortCode: string,
  headingDeg: number,
  isSelected: boolean,
): string {
  const sourceMeta = TELEMETRY_SOURCE_META[pos.source];
  const isLive = !pos.isSimulated;
  const isFailover = pos.source === 'TICKETER_FAILOVER';
  const ringColor = isFailover ? '#D97706' : isLive ? '#0F9D58' : '#64748B';
  const borderColor = isSelected ? '#F5B800' : isLive ? ringColor : '#FFFFFF';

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
        background:${isSelected ? '#111318' : operatorColor};
        color:#FFFFFF;
        border:2px solid ${borderColor};
        border-radius:9999px;
        padding:3px 7px;
        box-shadow:0 4px 12px rgba(17,19,24,0.28);
        font-family:'JetBrains Mono',monospace;
        font-size:11px;
        font-weight:700;
        line-height:1;
        white-space:nowrap;
        transform:scale(${isSelected ? 1.12 : 1});
      ">
        <span style="display:inline-flex;transform:rotate(${Math.round(headingDeg)}deg);transition:transform 0.2s linear;">
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
            <path d="M6 1L10.5 10.5L6 8.3L1.5 10.5L6 1Z" fill="${isSelected ? '#F5B800' : '#FFFFFF'}"/>
          </svg>
        </span>
        <span>${shortCode}</span>
        ${
          pos.isSimulated
            ? `<span style="background:rgba(255,255,255,0.22);border-radius:4px;padding:1px 3px;font-size:8px;letter-spacing:0.03em;">SIM</span>`
            : `<span style="width:6px;height:6px;border-radius:9999px;background:${isFailover ? '#FFC400' : '#6EE7B7'};display:inline-block;"></span>`
        }
      </div>
      ${
        isFailover
          ? `<div style="position:absolute;top:-5px;right:2px;background:#D97706;color:#fff;font-size:8px;font-weight:700;padding:1px 4px;border-radius:4px;border:1px solid #fff;">${sourceMeta.shortLabel}</div>`
          : ''
      }
    </div>
  `;
}

function slicePolylineBetweenStops(
  shape: Array<[number, number]>,
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
): Array<[number, number]> {
  if (shape.length < 2) {
    return [
      [from.lat, from.lng],
      [to.lat, to.lng],
    ];
  }

  let bestStartIdx = 0;
  let bestStartDist = Infinity;
  let bestEndIdx = shape.length - 1;
  let bestEndDist = Infinity;

  shape.forEach((pt, idx) => {
    const dStart = haversineMeters(from, { lat: pt[0], lng: pt[1] });
    if (dStart < bestStartDist) {
      bestStartDist = dStart;
      bestStartIdx = idx;
    }
    const dEnd = haversineMeters(to, { lat: pt[0], lng: pt[1] });
    if (dEnd < bestEndDist) {
      bestEndDist = dEnd;
      bestEndIdx = idx;
    }
  });

  if (bestStartIdx < bestEndIdx) {
    return [[from.lat, from.lng], ...shape.slice(bestStartIdx, bestEndIdx + 1), [to.lat, to.lng]];
  }
  return [
    [from.lat, from.lng],
    [to.lat, to.lng],
  ];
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
  userLocation,
  hasLeftRailOffset = false,
  onSelectBus,
  onSelectStop,
  onSelectTerminal,
  onRequestLocate,
}: AddisMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const streetLayerRef = useRef<L.TileLayer | null>(null);
  const satLayerRef = useRef<L.TileLayer | null>(null);
  const satLabelsRef = useRef<L.TileLayer | null>(null);

  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const terminalLayerRef = useRef<L.LayerGroup | null>(null);
  const tripLayerRef = useRef<L.LayerGroup | null>(null);
  const userLayerRef = useRef<L.LayerGroup | null>(null);
  const busLayerRef = useRef<L.LayerGroup | null>(null);

  const busAnimMapRef = useRef<Map<string, BusAnimState>>(new Map());
  const callbacksRef = useRef({ onSelectBus, onSelectStop, onSelectTerminal });
  callbacksRef.current = { onSelectBus, onSelectStop, onSelectTerminal };

  const [layerStyle, setLayerStyle] = useState<MapLayerStyle>('street');
  const [zoomLevel, setZoomLevel] = useState(13);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const bounds = L.latLngBounds(ADDIS_BOUNDS[0], ADDIS_BOUNDS[1]);
    const map = L.map(containerRef.current, {
      center: ADDIS_CENTER,
      zoom: 13,
      minZoom: 11,
      maxZoom: 18,
      maxBounds: bounds,
      maxBoundsViscosity: 1.0,
      zoomControl: false,
      attributionControl: true,
    });

    const streetLayer = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles &copy; Esri &mdash; Addis Ababa Streets',
        maxZoom: 19,
      },
    );

    const satLayer = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles &copy; Esri &mdash; Addis Ababa Satellite',
        maxZoom: 19,
      },
    );

    const satLabels = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      {
        maxZoom: 19,
        pane: 'overlayPane',
      },
    );

    streetLayer.addTo(map);
    L.control.zoom({ position: 'topright' }).addTo(map);

    const routeLayer = L.layerGroup().addTo(map);
    const terminalLayer = L.layerGroup().addTo(map);
    const tripLayer = L.layerGroup().addTo(map);
    const userLayer = L.layerGroup().addTo(map);
    const busLayer = L.layerGroup().addTo(map);

    map.on('zoomend', () => {
      setZoomLevel(map.getZoom());
    });

    mapRef.current = map;
    streetLayerRef.current = streetLayer;
    satLayerRef.current = satLayer;
    satLabelsRef.current = satLabels;
    routeLayerRef.current = routeLayer;
    terminalLayerRef.current = terminalLayer;
    tripLayerRef.current = tripLayer;
    userLayerRef.current = userLayer;
    busLayerRef.current = busLayer;

    return () => {
      map.remove();
      mapRef.current = null;
      busAnimMapRef.current.clear();
    };
  }, []);

  // Switch Street vs Satellite layers cleanly
  useEffect(() => {
    const map = mapRef.current;
    const street = streetLayerRef.current;
    const sat = satLayerRef.current;
    const labels = satLabelsRef.current;
    if (!map || !street || !sat || !labels) return;

    if (layerStyle === 'street') {
      if (map.hasLayer(sat)) map.removeLayer(sat);
      if (map.hasLayer(labels)) map.removeLayer(labels);
      if (!map.hasLayer(street)) street.addTo(map);
    } else {
      if (map.hasLayer(street)) map.removeLayer(street);
      if (!map.hasLayer(sat)) sat.addTo(map);
      if (!map.hasLayer(labels)) labels.addTo(map);
    }
  }, [layerStyle]);

  // Render 42 Curated Addis Terminals (zoom-aware density)
  useEffect(() => {
    const group = terminalLayerRef.current;
    if (!group) return;
    group.clearLayers();

    const maxToShow = zoomLevel >= 14 ? terminals.length : zoomLevel >= 13 ? 24 : 15;
    const visible = terminals.slice(0, maxToShow);

    for (const term of visible) {
      const shortName = term.name.split('/')[0].replace(' Terminal', '').trim();
      const icon = L.divIcon({
        className: 'vt-stop-marker',
        iconSize: [140, 28],
        iconAnchor: [70, 14],
        html: `
          <div style="display:flex;align-items:center;justify-content:center;pointer-events:auto;">
            <div style="
              display:inline-flex;align-items:center;gap:5px;
              background:rgba(255,255,255,0.94);
              border:1px solid #D1D5DB;
              border-radius:8px;
              padding:2px 7px;
              box-shadow:0 2px 6px rgba(17,19,24,0.12);
              font-size:10px;font-weight:700;color:#111318;
              white-space:nowrap;
            ">
              <span style="width:7px;height:7px;border-radius:2px;background:#F5B800;border:1px solid #111318;flex-shrink:0;"></span>
              <span>${shortName}</span>
            </div>
          </div>
        `,
      });

      const marker = L.marker([term.lat, term.lng], { icon, zIndexOffset: 50 });
      marker.on('click', () => {
        callbacksRef.current.onSelectTerminal?.(term);
      });
      const plusCodePill = term.plusCode
        ? ` <span style="font-family:'JetBrains Mono',monospace;font-size:10px;background:#F4F5F7;border:1px solid #E5E7EB;border-radius:4px;padding:0 4px;color:#111318;">${term.plusCode}</span>`
        : '';
      const roleLine = term.networkRole ?? term.landmarkHint;
      marker.bindTooltip(
        `<div style="font-size:11px;max-width:255px;white-space:normal;">
          <div><strong>${term.name}</strong>${term.nameAm ? ` <span style="color:#5C6472;">(${term.nameAm})</span>` : ''}${plusCodePill}</div>
          <div style="color:#5C6472;margin-top:2px;">${term.routeCount} bus routes · ${roleLine}</div>
        </div>`,
        { direction: 'top', offset: [0, -8] },
      );
      marker.addTo(group);
    }
  }, [terminals, zoomLevel]);

  // Render Selected Route Road-Snapped Polyline + Directional Stops
  useEffect(() => {
    const map = mapRef.current;
    const group = routeLayerRef.current;
    if (!map || !group) return;
    group.clearLayers();

    if (!selectedRoute || selectedItinerary) return;

    const shape = getRouteShape(selectedRoute, selectedDirection);
    const stops = getRouteStopsForDirection(selectedRoute, selectedDirection);
    const color = selectedRoute.color || '#1779C2';

    if (shape.length >= 2) {
      L.polyline(shape, {
        color: '#FFFFFF',
        weight: 8,
        opacity: 0.9,
        lineJoin: 'round',
      }).addTo(group);

      const mainLine = L.polyline(shape, {
        color,
        weight: 4.5,
        opacity: 0.95,
        lineJoin: 'round',
      }).addTo(group);

      const paddingLeft = hasLeftRailOffset ? 420 : 24;
      map.fitBounds(mainLine.getBounds(), {
        paddingTopLeft: [paddingLeft, 72],
        paddingBottomRight: [24, 190],
        maxZoom: 15,
      });
    }

    stops.forEach((stop, idx) => {
      const isOrigin = idx === 0;
      const isDest = idx === stops.length - 1;
      const isPicked = selectedStop?.id === stop.id;

      const marker = L.circleMarker([stop.lat, stop.lng], {
        radius: isPicked ? 8 : isOrigin || isDest ? 7 : 5,
        color: isPicked ? '#111318' : '#FFFFFF',
        weight: isPicked ? 3 : 2,
        fillColor: isPicked ? '#F5B800' : isOrigin ? '#0F9D58' : isDest ? '#111318' : color,
        fillOpacity: 1,
      });

      marker.on('click', () => {
        callbacksRef.current.onSelectStop?.(stop);
      });

      marker.bindTooltip(
        `<div style="font-size:11px;"><strong>${stop.name}</strong><br/>Stop ${idx + 1} of ${stops.length} · Click for live ETAs</div>`,
        { direction: 'top', offset: [0, -6] },
      );

      marker.addTo(group);
    });
  }, [selectedRoute, selectedDirection, selectedStop, selectedItinerary, hasLeftRailOffset]);

  // Render Trip Plan Polyline & Transfer Hubs
  useEffect(() => {
    const map = mapRef.current;
    const group = tripLayerRef.current;
    if (!map || !group) return;
    group.clearLayers();

    if (!selectedItinerary) return;

    const boundsPts: Array<[number, number]> = [];

    selectedItinerary.legs.forEach((leg, idx) => {
      if (leg.type === 'WALK') {
        const from = leg.fromStop
          ? [leg.fromStop.lat, leg.fromStop.lng]
          : userLocation
            ? [userLocation.lat, userLocation.lng]
            : null;
        const to = leg.toStop ? [leg.toStop.lat, leg.toStop.lng] : null;
        if (from && to) {
          const pts: Array<[number, number]> = [from as [number, number], to as [number, number]];
          boundsPts.push(...pts);
          L.polyline(pts, {
            color: '#111318',
            weight: 3.5,
            dashArray: '5, 7',
            opacity: 0.8,
          }).addTo(group);
        }
        return;
      }

      if (leg.type === 'BUS' && leg.fromStop && leg.toStop) {
        const route = routes.find(
          (r) => leg.routeCode && routeCodesMatch(r.code, leg.routeCode),
        );
        const color = route?.color ?? '#1779C2';
        const fullShape = route
          ? getRouteShape(route, leg.direction ?? 'outbound')
          : ([
              [leg.fromStop.lat, leg.fromStop.lng],
              [leg.toStop.lat, leg.toStop.lng],
            ] as Array<[number, number]>);

        const segPts =
          leg.shape && leg.shape.length >= 2
            ? leg.shape
            : slicePolylineBetweenStops(fullShape, leg.fromStop, leg.toStop);
        boundsPts.push(...segPts);

        L.polyline(segPts, {
          color: '#FFFFFF',
          weight: 8.5,
          opacity: 0.92,
        }).addTo(group);

        L.polyline(segPts, {
          color,
          weight: 5,
          opacity: 0.96,
        }).addTo(group);

        // Boarding pin
        L.circleMarker([leg.fromStop.lat, leg.fromStop.lng], {
          radius: 7,
          color: '#111318',
          weight: 2.5,
          fillColor: idx <= 1 ? '#0F9D58' : '#F5B800',
          fillOpacity: 1,
        })
          .bindTooltip(
            `<strong>${idx <= 1 ? 'Board' : 'Transfer to'} ${leg.routeCode ?? ''}</strong><br/>${leg.fromStop.name}`,
          )
          .addTo(group);

        // Alighting pin
        L.circleMarker([leg.toStop.lat, leg.toStop.lng], {
          radius: 7,
          color: '#FFFFFF',
          weight: 2.5,
          fillColor: '#111318',
          fillOpacity: 1,
        })
          .bindTooltip(`<strong>Alight</strong><br/>${leg.toStop.name}`)
          .addTo(group);
      }
    });

    if (boundsPts.length >= 2) {
      const paddingLeft = hasLeftRailOffset ? 420 : 28;
      map.fitBounds(L.latLngBounds(boundsPts), {
        paddingTopLeft: [paddingLeft, 80],
        paddingBottomRight: [28, 220],
        maxZoom: 15,
      });
    }
  }, [selectedItinerary, routes, userLocation, hasLeftRailOffset]);

  // Render User Origin / GPS Pulse Marker
  useEffect(() => {
    const group = userLayerRef.current;
    if (!group) return;
    group.clearLayers();
    if (!userLocation) return;

    const icon = L.divIcon({
      className: 'vt-stop-marker',
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      html: `
        <div style="position:relative;width:28px;height:28px;display:flex;align-items:center;justify-content:center;">
          <span class="vt-live-pulse" style="position:absolute;width:24px;height:24px;border-radius:9999px;background:rgba(23,121,194,0.28);"></span>
          <span style="position:relative;width:13px;height:13px;border-radius:9999px;background:#1779C2;border:2.5px solid #FFFFFF;box-shadow:0 2px 6px rgba(0,0,0,0.3);"></span>
        </div>
      `,
    });
    L.marker([userLocation.lat, userLocation.lng], { icon, zIndexOffset: 900 })
      .bindTooltip('Your location')
      .addTo(group);
  }, [userLocation]);

  // Update Live Bus Targets for 60fps Interpolation
  useEffect(() => {
    const group = busLayerRef.current;
    if (!group) return;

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
    for (const [busId, anim] of busAnimMapRef.current.entries()) {
      if (!activeIds.has(busId)) {
        group.removeLayer(anim.marker);
        busAnimMapRef.current.delete(busId);
      }
    }

    const now = performance.now();

    for (const pos of visiblePositions) {
      const route = routes.find((r) => routeCodesMatch(r.code, pos.routeCode));
      const rcUpper = (pos.routeCode ?? '').toUpperCase();
      const operatorColor =
        route?.color ??
        (rcUpper.startsWith('SH') ? '#E11D48' : rcUpper.startsWith('V-') ? '#059669' : '#1779C2');
      const shortCode = route?.routeNumber ?? (pos.routeCode ?? '').replace(/^(AB|SH)/i, '');
      const isSelected = selectedBusId === pos.busId;
      const existing = busAnimMapRef.current.get(pos.busId);

      const derivedHeading =
        pos.headingDeg ??
        (existing
          ? bearingDegrees(
              { lat: existing.currentLat, lng: existing.currentLng },
              { lat: pos.lat, lng: pos.lng },
            )
          : 0);

      const visualSig = `${shortCode}|${pos.source}|${pos.isSimulated}|${isSelected}|${Math.round(derivedHeading / 12)}`;

      if (!existing) {
        const icon = L.divIcon({
          className: 'vt-bus-marker',
          iconSize: [54, 38],
          iconAnchor: [27, 19],
          html: createBusIconHtml(pos, operatorColor, shortCode, derivedHeading, isSelected),
        });
        const marker = L.marker([pos.lat, pos.lng], {
          icon,
          zIndexOffset: isSelected ? 1000 : pos.isSimulated ? 300 : 700,
        });
        marker.on('click', () => {
          callbacksRef.current.onSelectBus?.(pos);
        });
        marker.addTo(group);

        busAnimMapRef.current.set(pos.busId, {
          marker,
          prevLat: pos.lat,
          prevLng: pos.lng,
          currentLat: pos.lat,
          currentLng: pos.lng,
          targetLat: pos.lat,
          targetLng: pos.lng,
          prevHeading: derivedHeading,
          currentHeading: derivedHeading,
          targetHeading: derivedHeading,
          startTime: now,
          durationMs: 2000,
          visualSig,
        });
      } else {
        const jumpedFar =
          haversineMeters(
            { lat: existing.currentLat, lng: existing.currentLng },
            { lat: pos.lat, lng: pos.lng },
          ) > 650;

        existing.prevLat = jumpedFar ? pos.lat : existing.currentLat;
        existing.prevLng = jumpedFar ? pos.lng : existing.currentLng;
        existing.targetLat = pos.lat;
        existing.targetLng = pos.lng;
        existing.prevHeading = existing.currentHeading;
        existing.targetHeading = derivedHeading;
        existing.startTime = now;
        existing.durationMs = jumpedFar ? 1 : 2000;

        existing.marker.off('click');
        existing.marker.on('click', () => {
          callbacksRef.current.onSelectBus?.(pos);
        });
        existing.marker.setZIndexOffset(isSelected ? 1000 : pos.isSimulated ? 300 : 700);

        if (existing.visualSig !== visualSig) {
          existing.visualSig = visualSig;
          existing.marker.setIcon(
            L.divIcon({
              className: 'vt-bus-marker',
              iconSize: [54, 38],
              iconAnchor: [27, 19],
              html: createBusIconHtml(pos, operatorColor, shortCode, derivedHeading, isSelected),
            }),
          );
        }
      }
    }
  }, [positions, routes, selectedRoute, selectedItinerary, selectedBusId]);

  // 60fps requestAnimationFrame Loop
  useEffect(() => {
    let rafId = 0;
    const step = (now: number) => {
      for (const anim of busAnimMapRef.current.values()) {
        const rawT = (now - anim.startTime) / anim.durationMs;
        const t = Math.min(1, Math.max(0, rawT));
        const lat = anim.prevLat + (anim.targetLat - anim.prevLat) * t;
        const lng = anim.prevLng + (anim.targetLng - anim.prevLng) * t;
        anim.currentLat = lat;
        anim.currentLng = lng;
        anim.currentHeading = interpolateAngle(anim.prevHeading, anim.targetHeading, t);
        anim.marker.setLatLng([lat, lng]);
      }
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const handleResetView = () => {
    mapRef.current?.setView(ADDIS_CENTER, 13, { animate: true });
  };

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div ref={containerRef} className="h-full w-full z-0" />

      {/* Crisp Floating Cartographic Controls (Bottom-Right on Desktop, below zoom on Mobile) */}
      <div className="pointer-events-auto absolute right-2.5 top-[148px] md:top-auto md:bottom-6 z-[450] flex flex-col items-end gap-2">
        {/* Street / Satellite Switcher */}
        <div className="inline-flex rounded-xl border border-[#E5E7EB] bg-white/95 backdrop-blur-xs p-1 shadow-md">
          <button
            type="button"
            onClick={() => setLayerStyle('street')}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition-colors ${
              layerStyle === 'street'
                ? 'bg-[#111318] text-white'
                : 'text-[#5C6472] hover:text-[#111318]'
            }`}
          >
            <Compass className="h-3.5 w-3.5" />
            Street
          </button>
          <button
            type="button"
            onClick={() => setLayerStyle('satellite')}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition-colors ${
              layerStyle === 'satellite'
                ? 'bg-[#111318] text-white'
                : 'text-[#5C6472] hover:text-[#111318]'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            Satellite
          </button>
        </div>

        <div className="flex gap-1.5">
          {onRequestLocate && (
            <button
              type="button"
              onClick={onRequestLocate}
              title="Center on my location"
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#E5E7EB] bg-white/95 text-[#111318] shadow-md hover:bg-[#F6F7F9] transition-colors"
            >
              <LocateFixed className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={handleResetView}
            title="Reset to Addis Ababa overview"
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#E5E7EB] bg-white/95 text-[#111318] shadow-md hover:bg-[#F6F7F9] transition-colors"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bus as BusIcon,
  Loader2,
  LogIn,
  Map as MapIcon,
  Radio,
  Shield,
  User as UserIcon,
} from 'lucide-react';
import { AuthScreen } from './components/auth/AuthScreen';
import { BrandLockup } from './components/common/BrandMark';
import { RiderShell } from './components/rider/RiderShell';

const ProfileModal = lazy(() =>
  import('./components/common/ProfileModal').then((m) => ({ default: m.ProfileModal })),
);

const CrewCockpit = lazy(() =>
  import('./components/crew/CrewCockpit').then((m) => ({ default: m.CrewCockpit })),
);
const AdminConsole = lazy(() =>
  import('./components/admin/AdminConsole').then((m) => ({ default: m.AdminConsole })),
);
const DriverBroadcaster = lazy(() =>
  import('./pages/DriverBroadcaster').then((m) => ({ default: m.DriverBroadcaster })),
);
import {
  api,
  ApiError,
  clearAuthSession,
  getStoredToken,
  getStoredUser,
} from './lib/api';
import {
  ADDIS_MESKEL_SQ,
  buildMergedRoutes,
  getRouteStopsForDirection,
  haversineMeters,
  isInsideAddis,
  routeCodesMatch,
} from './lib/geo';
import { type CrewPromoteEvent, VelocitySocketClient } from './lib/socket';
import type {
  AddisRawStop,
  AddisTerminal,
  AuthSession,
  Bus,
  BusDirection,
  BusPosition,
  BusRoute,
  FleetConnectionAlert,
  FleetHealthSnapshot,
  NearestBusResponse,
  PublicUser,
  Stop,
  StopApproachEvent,
} from './types/transit';

type WorkspaceView = 'rider' | 'driver' | 'crew' | 'admin';

function isDriverPath(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.pathname.replace(/\/+$/, '') === '/driver';
}

function defaultViewForRole(user: PublicUser | null): WorkspaceView {
  if (isDriverPath()) return 'driver';
  if (!user) return 'rider';
  if (user.role === 'admin') return 'admin';
  if (user.role === 'driver' || user.role === 'ticketer') return 'crew';
  return 'rider';
}

export function App() {
  const [token, setToken] = useState<string | null>(() => getStoredToken());
  const [user, setUser] = useState<PublicUser | null>(() => getStoredUser());
  const [guestMode, setGuestMode] = useState<boolean>(() => isDriverPath());
  const [activeView, setActiveView] = useState<WorkspaceView>(() =>
    defaultViewForRole(getStoredUser()),
  );

  const navigateView = useCallback((view: WorkspaceView) => {
    setActiveView(view);
    if (typeof window !== 'undefined') {
      const targetPath = view === 'driver' ? '/driver' : '/';
      if (window.location.pathname !== targetPath) {
        window.history.replaceState(null, '', targetPath);
      }
    }
  }, []);

  const [routes, setRoutes] = useState<BusRoute[]>([]);
  const [terminals, setTerminals] = useState<AddisTerminal[]>([]);
  const [allStops, setAllStops] = useState<AddisRawStop[]>([]);
  const [buses, setBuses] = useState<Bus[]>([]);
  const [positionsMap, setPositionsMap] = useState<Map<string, BusPosition>>(new Map());

  const [selectedRoute, setSelectedRoute] = useState<BusRoute | null>(null);
  const [selectedDirection, setSelectedDirection] = useState<BusDirection>('outbound');
  const [selectedStop, setSelectedStop] = useState<Stop | null>(null);
  const [nearestData, setNearestData] = useState<NearestBusResponse | null>(null);
  const [nearestLoading, setNearestLoading] = useState(false);
  const [nearestError, setNearestError] = useState<string | null>(null);

  const [userLocation, setUserLocation] = useState<{ lat: number; lng: number } | null>({
    lat: ADDIS_MESKEL_SQ.lat,
    lng: ADDIS_MESKEL_SQ.lng,
  });

  const [socketConnected, setSocketConnected] = useState(false);
  const [stopApproachEvent, setStopApproachEvent] = useState<StopApproachEvent | null>(null);
  const [promoteEvent, setPromoteEvent] = useState<CrewPromoteEvent | null>(null);
  const [fleetSnapshot, setFleetSnapshot] = useState<FleetHealthSnapshot | null>(null);
  const [adminAlerts, setAdminAlerts] = useState<FleetConnectionAlert[]>([]);
  const [profileOpen, setProfileOpen] = useState(false);
  const [locationToast, setLocationToast] = useState<string | null>(null);

  const routesRef = useRef<BusRoute[]>([]);
  routesRef.current = routes;
  const socketClientRef = useRef<VelocitySocketClient | null>(null);
  if (!socketClientRef.current) {
    socketClientRef.current = new VelocitySocketClient();
  }

  // Validate stored JWT on mount
  useEffect(() => {
    if (!token) return;
    api
      .getMe()
      .then((fresh) => {
        setUser(fresh);
      })
      .catch((err) => {
        if (err instanceof ApiError && err.statusCode === 401) {
          clearAuthSession();
          setToken(null);
          setUser(null);
        }
      });
  }, [token]);

  const loadNetworkAndFleet = useCallback(async () => {
    const [apiRoutesRes, datasetRes, busesRes, trackedRes] = await Promise.allSettled([
      api.listRoutes(),
      api.fetchAddisDataset(),
      api.listBuses(),
      api.listTrackedBuses(),
    ]);

    const apiRoutes =
      apiRoutesRes.status === 'fulfilled' && Array.isArray(apiRoutesRes.value)
        ? apiRoutesRes.value
        : [];
    const dataset = datasetRes.status === 'fulfilled' ? datasetRes.value : null;

    if (dataset) {
      setTerminals(dataset.terminals);
      setAllStops(dataset.stops);
    }

    const merged = buildMergedRoutes(apiRoutes, dataset);
    setRoutes(merged);

    if (busesRes.status === 'fulfilled' && Array.isArray(busesRes.value)) {
      setBuses(busesRes.value);
    }

    if (trackedRes.status === 'fulfilled' && Array.isArray(trackedRes.value)) {
      setPositionsMap((prev) => {
        const next = new Map(prev);
        for (const p of trackedRes.value) {
          next.set(p.busId, p);
        }
        return next;
      });
    }
  }, []);

  useEffect(() => {
    void loadNetworkAndFleet();
  }, [loadNetworkAndFleet]);

  // Socket.IO Real-Time Telemetry Lifecycle
  useEffect(() => {
    const client = socketClientRef.current;
    if (!client) return;

    client.updateHandlers({
      onConnect: async () => {
        setSocketConnected(true);
        const allAck = await client.subscribeRoute('all');
        if (allAck.ok && allAck.positions) {
          setPositionsMap((prev) => {
            const next = new Map(prev);
            for (const p of allAck.positions ?? []) next.set(p.busId, p);
            return next;
          });
        } else {
          // Baseline gateway fallback: subscribe directly to primary route(s)
          const synced = routesRef.current.filter((r) => r.apiSynced).slice(0, 6);
          const fallbackCodes = synced.length > 0 ? synced.map((r) => r.code) : ['56', 'AB056'];
          for (const code of fallbackCodes) {
            const ack = await client.subscribeRoute(code);
            if (ack.ok && ack.positions) {
              setPositionsMap((prev) => {
                const next = new Map(prev);
                for (const p of ack.positions ?? []) next.set(p.busId, p);
                return next;
              });
            }
          }
        }
        if (user?.role === 'admin') {
          client.subscribeAdminFleet();
        }
      },
      onDisconnect: () => {
        setSocketConnected(false);
      },
      onBusPosition: (pos) => {
        setPositionsMap((prev) => {
          const next = new Map(prev);
          next.set(pos.busId, pos);
          return next;
        });
      },
      onStopApproach: (ev) => {
        setStopApproachEvent(ev);
      },
      onSourceChanged: (ev) => {
        setPositionsMap((prev) => {
          const existing = prev.get(ev.busId);
          if (!existing) return prev;
          const next = new Map(prev);
          next.set(ev.busId, {
            ...existing,
            source: ev.activeSource,
            isSimulated: ev.isSimulated,
          });
          return next;
        });
      },
      onDirectionChanged: (ev) => {
        setPositionsMap((prev) => {
          const existing = prev.get(ev.busId);
          if (!existing) return prev;
          const next = new Map(prev);
          next.set(ev.busId, { ...existing, direction: ev.direction });
          return next;
        });
      },
      onCrewPromote: (ev) => {
        setPromoteEvent(ev);
      },
      onAdminFleetHealth: (snap) => {
        setFleetSnapshot(snap);
      },
      onAdminAlert: (alert) => {
        setAdminAlerts((prev) => [alert, ...prev].slice(0, 40));
      },
    });

    client.connect(token, {
      onConnect: async () => {
        setSocketConnected(true);
        const allAck = await client.subscribeRoute('all');
        if (allAck.ok && allAck.positions) {
          setPositionsMap((prev) => {
            const next = new Map(prev);
            for (const p of allAck.positions ?? []) next.set(p.busId, p);
            return next;
          });
        }
        if (user?.role === 'admin') {
          client.subscribeAdminFleet();
        }
      },
      onDisconnect: () => setSocketConnected(false),
      onBusPosition: (pos) => {
        setPositionsMap((prev) => {
          const next = new Map(prev);
          next.set(pos.busId, pos);
          return next;
        });
      },
      onStopApproach: (ev) => setStopApproachEvent(ev),
      onCrewPromote: (ev) => setPromoteEvent(ev),
      onAdminFleetHealth: (snap) => setFleetSnapshot(snap),
      onAdminAlert: (alert) => setAdminAlerts((prev) => [alert, ...prev].slice(0, 40)),
    });
  }, [token, user?.role]);

  // Resubscribe when focusing a specific route
  useEffect(() => {
    const client = socketClientRef.current;
    if (!client || !client.isConnected() || !selectedRoute) return;
    void client.subscribeRoute(selectedRoute.code);
  }, [selectedRoute]);

  // Safety fallback poll ONLY while Socket.IO is disconnected
  useEffect(() => {
    if (socketConnected) return;
    const timer = setInterval(() => {
      api
        .listTrackedBuses()
        .then((rows) => {
          setPositionsMap((prev) => {
            const next = new Map(prev);
            for (const p of rows) next.set(p.busId, p);
            return next;
          });
        })
        .catch(() => {
          /* keep last positions while offline */
        });
    }, 3000);
    return () => clearInterval(timer);
  }, [socketConnected]);

  const handleRequestLocate = useCallback(() => {
    if (!('geolocation' in navigator)) {
      setLocationToast('Browser GPS unavailable — anchored at Meskel Square, Addis Ababa.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (geo) => {
        const lat = geo.coords.latitude;
        const lng = geo.coords.longitude;
        if (isInsideAddis(lat, lng)) {
          setUserLocation({ lat, lng });
          setLocationToast('Centered on your Addis Ababa GPS location.');
        } else {
          setUserLocation({ lat: ADDIS_MESKEL_SQ.lat, lng: ADDIS_MESKEL_SQ.lng });
          setLocationToast(
            'Outside Addis Ababa bounds — anchored to Meskel Square for transit preview.',
          );
        }
      },
      () => {
        setUserLocation({ lat: ADDIS_MESKEL_SQ.lat, lng: ADDIS_MESKEL_SQ.lng });
        setLocationToast('Location permission denied — anchored to Meskel Square.');
      },
      { enableHighAccuracy: true, timeout: 6000 },
    );
  }, []);

  useEffect(() => {
    if (!locationToast) return;
    const t = setTimeout(() => setLocationToast(null), 4000);
    return () => clearTimeout(t);
  }, [locationToast]);

  const positions = useMemo(() => [...positionsMap.values()], [positionsMap]);

  const queryNearestBuses = useCallback(
    async (route: BusRoute, dir: BusDirection, stop?: Stop | null) => {
      setNearestLoading(true);
      setNearestError(null);
      try {
        const isUuid = (val?: string) =>
          Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

        const res = await api.findNearestBuses({
          routeCode: route.code,
          direction: dir,
          stopId: isUuid(stop?.id) ? stop?.id : undefined,
          lat: stop?.lat ?? userLocation?.lat ?? ADDIS_MESKEL_SQ.lat,
          lng: stop?.lng ?? userLocation?.lng ?? ADDIS_MESKEL_SQ.lng,
        });
        setNearestData(res);
      } catch {
        // Fallback directional computation for dataset routes not seeded on legacy backend
        const stops = getRouteStopsForDirection(route, dir);
        const targetStop =
          stop ??
          stops[0] ?? {
            id: 'stop',
            name: route.origin,
            lat: ADDIS_MESKEL_SQ.lat,
            lng: ADDIS_MESKEL_SQ.lng,
            order: 1,
          };

        const matchingBuses = positions
          .filter((p) => routeCodesMatch(p.routeCode, route.code) && p.direction === dir)
          .map((p) => {
            const dist = Math.round(haversineMeters(p, targetStop));
            const speed = Math.max(3, p.smoothedSpeedMps || p.speedMps || 4.8);
            const etaSec = Math.round(dist / speed);
            return {
              busId: p.busId,
              plateNumber: p.plateNumber,
              distanceMeters: dist,
              etaMinutes: Math.max(0, Math.round(etaSec / 60)),
              lat: p.lat,
              lng: p.lng,
              etaSeconds: etaSec,
              smoothedSpeedMps: speed,
              geofenceStatus: p.geofenceStatus,
              source: p.source,
              isSimulated: p.isSimulated,
              connectionHealth: p.connectionHealth,
            };
          })
          .sort((a, b) => a.distanceMeters - b.distanceMeters);

        setNearestData({
          route: { code: route.code, name: route.name },
          direction: dir,
          stop: {
            id: targetStop.id,
            name: targetStop.name,
            lat: targetStop.lat,
            lng: targetStop.lng,
          },
          buses: matchingBuses,
        });
      } finally {
        setNearestLoading(false);
      }
    },
    [positions, userLocation],
  );

  const handleSelectRoute = useCallback((route: BusRoute | null) => {
    setSelectedRoute(route);
    setSelectedStop(null);
    setNearestData(null);
    setNearestError(null);
  }, []);

  const handleChangeDirection = useCallback(
    (dir: BusDirection) => {
      setSelectedDirection(dir);
      if (selectedRoute) {
        void queryNearestBuses(selectedRoute, dir, selectedStop);
      }
    },
    [queryNearestBuses, selectedRoute, selectedStop],
  );

  const handleSelectStop = useCallback(
    (stop: Stop) => {
      setSelectedStop(stop);
      if (selectedRoute) {
        void queryNearestBuses(selectedRoute, selectedDirection, stop);
      }
    },
    [queryNearestBuses, selectedRoute, selectedDirection],
  );

  const handleClearPromoteEvent = useCallback(() => {
    setPromoteEvent(null);
  }, []);

  const handleCrewPositionUpdate = useCallback((pos: BusPosition) => {
    if (!pos?.busId || !pos?.routeCode) return;
    setPositionsMap((prev) => {
      const next = new Map(prev);
      next.set(pos.busId, pos);
      return next;
    });
  }, []);

  const handleAuthenticated = (session: AuthSession) => {
    setToken(session.accessToken);
    setUser(session.user);
    setGuestMode(false);
    navigateView(defaultViewForRole(session.user));
  };

  const handleSignOut = () => {
    clearAuthSession();
    setToken(null);
    setUser(null);
    setGuestMode(false);
    setProfileOpen(false);
    navigateView('rider');
  };

  // Show Onboarding / Sign-In screen when unauthenticated and not exploring as guest
  if (!user && !guestMode) {
    return (
      <AuthScreen
        onAuthenticated={handleAuthenticated}
        onContinueAsGuest={() => {
          setGuestMode(true);
          navigateView('rider');
        }}
      />
    );
  }

  const canAccessCrew =
    user?.role === 'driver' || user?.role === 'ticketer' || user?.role === 'admin';
  const canAccessAdmin = user?.role === 'admin';

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#F8FAFC]">
      {/* Minimal Frosted Top Bar */}
      <header className="z-[600] flex h-12 shrink-0 items-center justify-between gap-2 border-b border-slate-200/80 bg-white/95 backdrop-blur-md px-3 sm:px-5">
        <div className="flex items-center gap-2.5 min-w-0 shrink-0">
          <BrandLockup size={26} compact />

          <div
            title={
              socketConnected
                ? `Live stream · ${positions.length} active buses`
                : `Reconnecting · ${positions.length} active buses`
            }
            className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-slate-200/80 bg-[#F8FAFC] px-2 py-0.5 font-mono-tabular text-[11px] font-semibold text-[#0F172A]"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                socketConnected ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse'
              }`}
            />
            <span>{positions.length}</span>
          </div>
        </div>

        {/* Center Workspace Switcher */}
        <nav className="flex items-center gap-0.5 rounded-xl border border-slate-200/80 bg-[#F8FAFC] p-0.5 shrink-0">
          <button
            type="button"
            onClick={() => navigateView('rider')}
            title="Live Transit Map"
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition-all ${
              activeView === 'rider'
                ? 'bg-[#0F172A] text-white shadow-xs'
                : 'text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            <MapIcon className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden sm:inline">Map</span>
          </button>

          <button
            type="button"
            onClick={() => navigateView('driver')}
            title="Driver Broadcast Mode"
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition-all ${
              activeView === 'driver'
                ? 'bg-[#2563EB] text-white shadow-xs'
                : 'text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            <Radio className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden sm:inline">Drive</span>
          </button>

          {canAccessCrew && (
            <button
              type="button"
              onClick={() => navigateView('crew')}
              title="Crew Cockpit"
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition-all ${
                activeView === 'crew'
                  ? 'bg-[#0F172A] text-[#38BDF8] shadow-xs'
                  : 'text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              <BusIcon className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Crew</span>
            </button>
          )}

          {canAccessAdmin && (
            <button
              type="button"
              onClick={() => navigateView('admin')}
              title="Fleet Command"
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition-all ${
                activeView === 'admin'
                  ? 'bg-[#0F172A] text-[#38BDF8] shadow-xs'
                  : 'text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              <Shield className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Admin</span>
            </button>
          )}
        </nav>

        {/* Right Profile / Auth Trigger */}
        <div className="flex items-center">
          {user ? (
            <button
              type="button"
              onClick={() => setProfileOpen(true)}
              title={`${user.name} (${user.role})`}
              className="flex items-center gap-2 rounded-full border border-slate-200/80 bg-white hover:bg-[#F8FAFC] p-1 sm:pr-2.5 transition-colors"
            >
              <div className="h-6 w-6 rounded-full vt-gradient text-white overflow-hidden flex items-center justify-center shrink-0">
                {user.avatarUrl ? (
                  <img src={user.avatarUrl} alt={user.name} className="h-full w-full object-cover" />
                ) : (
                  <UserIcon className="h-3.5 w-3.5" />
                )}
              </div>
              <span className="hidden md:inline text-xs font-semibold text-[#0F172A] max-w-[96px] truncate">
                {user.name.split(' ')[0]}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setGuestMode(false)}
              className="inline-flex items-center gap-1.5 rounded-xl vt-gradient vt-gradient-hover px-3 py-1.5 text-xs font-bold text-white shadow-xs transition-all"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign In</span>
            </button>
          )}
        </div>
      </header>

      {/* Subtle Floating Toast */}
      {locationToast && (
        <div className="pointer-events-none fixed top-15 left-1/2 -translate-x-1/2 z-[1200] rounded-full bg-[#0F172A]/95 backdrop-blur-md px-3.5 py-1.5 text-xs font-medium text-white shadow-lg">
          {locationToast}
        </div>
      )}

      {/* Main Active View */}
      <main className="relative flex-1 min-h-0">
        {activeView === 'rider' && (
          <RiderShell
            routes={routes}
            terminals={terminals}
            allStops={allStops}
            buses={buses}
            positions={positions}
            selectedRoute={selectedRoute}
            selectedDirection={selectedDirection}
            selectedStop={selectedStop}
            nearestData={nearestData}
            nearestLoading={nearestLoading}
            nearestError={nearestError}
            stopApproachEvent={stopApproachEvent}
            userLocation={userLocation}
            isAuthenticated={Boolean(user)}
            onSelectRoute={handleSelectRoute}
            onChangeDirection={handleChangeDirection}
            onSelectStop={handleSelectStop}
            onFindNearestForMe={(route, dir) => void queryNearestBuses(route, dir, null)}
            onRequestLocate={handleRequestLocate}
            onRequireAuth={() => setGuestMode(false)}
            onDismissStopBanner={() => setStopApproachEvent(null)}
          />
        )}

        {activeView === 'driver' && (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center gap-2 text-xs font-semibold text-[#5C6472]">
                <Loader2 className="h-4 w-4 animate-spin text-[#111318]" />
                Loading Driver Broadcaster PWA…
              </div>
            }
          >
            <DriverBroadcaster
              user={user}
              routes={routes}
              buses={buses}
              onPositionUpdate={handleCrewPositionUpdate}
              onRequireSignIn={() => setGuestMode(false)}
            />
          </Suspense>
        )}

        {activeView === 'crew' && user && canAccessCrew && socketClientRef.current && (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center gap-2 text-xs font-semibold text-[#5C6472]">
                <Loader2 className="h-4 w-4 animate-spin text-[#111318]" />
                Loading Crew Cockpit…
              </div>
            }
          >
            <CrewCockpit
              user={user}
              buses={buses}
              routes={routes}
              terminals={terminals}
              positions={positions}
              socketClient={socketClientRef.current}
              promoteEvent={promoteEvent}
              onClearPromoteEvent={handleClearPromoteEvent}
              onPositionUpdate={handleCrewPositionUpdate}
            />
          </Suspense>
        )}

        {activeView === 'admin' && user && canAccessAdmin && socketClientRef.current && (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center gap-2 text-xs font-semibold text-[#5C6472]">
                <Loader2 className="h-4 w-4 animate-spin text-[#111318]" />
                Loading Admin Command Center…
              </div>
            }
          >
            <AdminConsole
              routes={routes}
              terminals={terminals}
              allStops={allStops}
              buses={buses}
              positions={positions}
              socketClient={socketClientRef.current}
              liveFleetSnapshot={fleetSnapshot}
              liveAlerts={adminAlerts}
              onRefreshData={loadNetworkAndFleet}
            />
          </Suspense>
        )}
      </main>

      {profileOpen && user && (
        <Suspense fallback={null}>
          <ProfileModal
            user={user}
            onClose={() => setProfileOpen(false)}
            onUserUpdated={(updated) => setUser(updated)}
            onSignOut={handleSignOut}
          />
        </Suspense>
      )}
    </div>
  );
}

export default App;

# VelocityTrack

Real-time public bus tracking, shortest-path trip planning, and crew telemetry platform for **Addis Ababa, Ethiopia** — covering **Anbessa**, **Sheger**, and **Green Addis (Velocity Express)** buses across **211 routes**, **1,194 geocoded stops**, and **41 curated Amharic-labeled terminals**.

Built with **NestJS v12 (TypeScript / ESM)**, **Socket.IO**, and a mobile-first + desktop **React 19 + Vite + Tailwind + Leaflet** web application.

---

## Key Features

- **Addis Ababa Transit Network (`data/addis_transit_data.json`):** 211 bidirectional routes (134 Anbessa, 72 Sheger, 5 Green Addis electric corridors `V-01`–`V-05`) with OSRM/GTFS road-snapped polylines, 1,194 deduplicated stops, and 41 terminals with Amharic (`nameAm`) labels.
- **Yango/Uber-Style Rider Experience (`web/`):**
  - Email Sign-In / Sign-Up (`passenger`, `driver`, `ticketer`) leading into an interactive **Addis Ababa-locked map** with **Street** and **Satellite** layers.
  - **"Where to?" Shortest-Path Trip Planner (`GET /tracking/plan`):** Precomputed 5,480-node Route-Stop Dijkstra engine returning direct and 1-transfer itineraries with walking legs, transfer hubs, road polylines, and live next-bus ETAs.
  - **Directional Nearest Bus (`GET /tracking/nearest`):** Finds approaching buses ahead of your stop (filtering out buses that already passed), using EMA smoothed speed + `20s` per-stop dwell penalties.
  - **Next-Stop Approach Banner:** Live geofence alerts (`APPROACHING` within 350 m / 90 s, `AT_STOP` within 60 m).
  - **Transit Assistant & Photo Problem Reports:** Grounded AI/fallback Q&A (`POST /assistant/ask`) and multipart incident reports (`POST /reports`) validated with `file-type` + `sharp`.
- **5-Tier Crew Telemetry & Automatic Driver-to-Ticketer Failover:**
  - Source priority: `HARDWARE_GPS` > `BLE_VEHICLE_LINK` > `DRIVER_PHONE` > `TICKETER_FAILOVER` > `SIMULATOR`.
  - **Web Bluetooth Pairing:** Cryptographic challenge-response GATT handshake (`POST /tracking/ble/challenge`, `POST /tracking/ble/pair`).
  - **Automatic Watchdog (`WatchdogService`):** Promotes the bus's armed Ticketer ("Weyala") automatically if the driver's phone goes silent (`> 15s`), hits `<= 10%` battery, or drops signal (`offline`), with anti-spoof proximity takeover validation and non-teleporting driver fail-back (`<= 80m` convergence).
- **Admin Fleet & Connection Monitor:** Real-time KPI strip, 7-column Connection Matrix, live alert feed (`admin:connection-alert`), embedded Addis Fleet Map, crew/BLE/hardware device bindings, and photo report triage.
- **GTFS-RT v2.0 Feed:** Open real-time `VehiclePositions` JSON feed (`GET /tracking/gtfs-rt/vehicle-positions`).

---

## Install and Run

Requirements: **Node.js 20+** and **npm**.

```bash
git clone <your-repository-url>
cd "Velocity Tracker"
npm install
cp .env.example .env
# Edit .env and set JWT_SECRET, ADMIN_EMAIL, and ADMIN_PASSWORD
npm run build:web
npm run start:dev
```

- **Web App (Rider, Crew Cockpit & Admin Monitor):** http://localhost:3000
- **Swagger API Docs:** http://localhost:3000/docs
- **Health Check:** http://localhost:3000/health
- **Postman Collection:** [VelocityTrack.postman_collection.json](./VelocityTrack.postman_collection.json)
- **System Architecture PDF:** [VelocityTrack-System-Architecture.pdf](./VelocityTrack-System-Architecture.pdf)

> For frontend hot-reload during UI development, run `npm run start:dev` in one terminal and `npm run dev:web` in another (Vite runs on `http://localhost:5173` and proxies API + Socket.IO requests to `:3000`).

---

## Environment Variables

Copy `.env.example` to `.env` (`.env` is gitignored and never committed):

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP/WebSocket port (default `3000`) |
| `JWT_SECRET` | Secret key used to sign JWT access tokens |
| `JWT_EXPIRES_IN_SECONDS` | JWT lifetime in seconds (default `3600`) |
| `ADMIN_EMAIL` | Seeded admin login email created on startup |
| `ADMIN_PASSWORD` | Seeded admin login password |
| `CORS_ORIGIN` | Comma-separated allowed origins for HTTP & Socket.IO |
| `SIMULATOR_ENABLED` | `true` to run the fleet GPS simulator for uncrewed buses |
| `SIMULATOR_SPEEDUP` | Demo simulator speed multiplier (default `10`) |
| `SEED_DEMO_CREW` | `true` to seed sample `driver56`, `ticketer56`, `rider` test accounts |
| `DEMO_USER_PASSWORD` | Password for seeded non-admin demo accounts |
| `DEVICE_INGEST_SECRET` | HMAC secret for dedicated vehicle hardware GPS & BLE signatures |
| `TELEMETRY_SILENCE_MS` | Silence window before watchdog promotes Ticketer (default `15000`) |
| `ANTHROPIC_API_KEY` | Optional; without it `/assistant/ask` uses deterministic fallback |
| `AI_MODEL` | Anthropic model identifier |
| `AI_TIMEOUT_MS` | AI request timeout before fallback (default `5000`) |

---

## API Endpoints & Socket.IO

Full interactive schemas live at `http://localhost:3000/docs` and in [VelocityTrack.postman_collection.json](./VelocityTrack.postman_collection.json).

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/health` | Public | API status + loaded Addis routes/stops/terminals/buses counts |
| `POST` | `/auth/register` | Public | Register `passenger`, `driver`, or `ticketer` (`admin` blocked) |
| `POST` | `/auth/login` | Public (5/m) | Issue signed JWT `accessToken` |
| `GET` | `/users/me` | Logged in | Authenticated user profile |
| `POST` | `/users/me/avatar` | Logged in (5/m) | Upload profile avatar (`multipart/form-data`, field `file`) |
| `GET` | `/users` | Admin | List users (supports `?role=driver\|ticketer\|passenger`) |
| `GET` | `/routes` | Public | List 211 Addis routes (`?search=`, `?operator=`, `?includeShape=`) |
| `GET` | `/routes/terminals` | Public | List 41 curated Addis terminals with Amharic names |
| `GET` | `/routes/stops` | Public | Search 1,194 stops by name or proximity (`?q=`, `?lat=`, `?lng=`) |
| `GET` | `/routes/:id` | Public | Full route by ID or code (`56`, `AB056`, `V-01`) with road polylines |
| `POST` | `/routes` | Admin | Provision a new route (auto-indexed by Dijkstra planner) |
| `GET` | `/buses`, `/buses/:id` | Public | Read fleet buses |
| `GET` | `/buses/my-assigned` | Crew / Admin | Buses assigned to logged-in driver or ticketer |
| `POST` | `/buses` | Admin | Register a new bus |
| `PATCH` | `/buses/:id/driver` | Admin | Assign driver (`Role.Driver`) |
| `PATCH` | `/buses/:id/ticketer` | Admin | Assign ticketer (`Role.Ticketer`) |
| `PATCH` | `/buses/:id/telemetry-devices` | Admin | Bind `hardwareDeviceId` and `bleBeaconId` |
| `GET` | `/tracking/buses` | Public | Live bus positions (`?route=56`) |
| `GET` | `/tracking/nearest` | Public | Nearest approaching buses ahead of a stop or GPS location |
| `GET` | `/tracking/plan` | Public | Dijkstra direct & 1-transfer trip planner |
| `GET` | `/tracking/gtfs-rt/vehicle-positions` | Public | GTFS-RT v2.0 JSON `VehiclePositions` feed |
| `POST` | `/tracking/telemetry/ping` | Crew / Admin (300/m) | Ingest crew GPS, battery, signal, BLE & crowd level |
| `POST` | `/tracking/hardware/ping` | HMAC Device (300/m) | Ingest dedicated OBD/GPS hardware ping (`X-Device-Signature`) |
| `POST` | `/tracking/crew/heartbeat` | Crew (60/m) | Ticketer standby readiness heartbeat |
| `POST` | `/tracking/crew/handover` | Crew / Admin | Manual lease handover or fail-back |
| `POST` | `/tracking/crew/takeover` | Crew / Admin | One-tap takeover with spatial/BLE anti-spoofing check |
| `POST` | `/tracking/ble/challenge`, `/pair` | Crew / Admin | Web Bluetooth beacon challenge & pairing verification |
| `GET` | `/tracking/admin/fleet-health` | Admin | Live fleet connection matrix, summary KPIs & alert stream |
| `POST` | `/reports`, `GET /reports/mine` | Logged in | File incident report with optional photo; view own reports |
| `GET` | `/reports`, `PATCH /reports/:id/status` | Admin | Review all reports and update status (`open`, `reviewing`, `resolved`) |
| `POST` | `/assistant/ask` | Logged in (5/m) | Ask grounded transit assistant (5s timeout + fallback) |
| `GET` | `/uploads/:filename` | Public | Stream sanitized WebP images |

### Socket.IO Events

- **Public:** emit `subscribe` with `{ routeCode: "56" }` or `{ routeCode: "all" }` -> receives `bus:position`, `bus:stop-approach`, `bus:telemetry-source-changed`, and `bus:direction-changed`.
- **Authenticated Crew (`auth.token`):** emit `crew:register`, `crew:ping`, `crew:heartbeat`, `crew:takeover`; receive `crew:promote-telemetry` and `crew:standby-telemetry`.
- **Authenticated Admin (`auth.token`):** emit `admin:subscribe-fleet`; receive `admin:fleet-health` and `admin:connection-alert`.

---

## Security

1. **Authentication & RBAC (Fail-Closed):** Global `JwtAuthGuard` protects every HTTP endpoint by default unless explicitly decorated `@Public()`. `RolesGuard` verifies `req.user.role` from signed JWT claims.
2. **Password & Admin Protection:** Passwords are salted and hashed with `bcrypt` (never returned in API responses). `POST /auth/register` strictly rejects `admin` self-registration; the admin account is seeded solely from `.env`. Login returns an identical `401 Unauthorized` message for invalid email or password to prevent account enumeration.
3. **Input Validation & Error Redaction:** Global `ValidationPipe` (`whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`) strips unknown fields and rejects invalid DTO types with `400`. `AllExceptionsFilter` returns one consistent JSON error envelope while keeping stack traces strictly in server logs.
4. **Rate Limiting & Headers:** `ThrottlerGuard` limits normal endpoints to 30 req/min/IP and tightens login, uploads, reports, and AI assistant routes to 5 req/min/IP (while allowing 300 req/min for authenticated 2s crew telemetry pings). `helmet` enforces strict HTTP security headers, CSP, and referrer policy, paired with allowlisted CORS origins.
5. **Telemetry Anti-Spoofing & Anti-Teleportation:** Crew pings verify bus assignment (`driverId`/`ticketerId`); hardware pings verify HMAC `X-Device-Signature`; one-tap Ticketer takeover enforces BLE presence or physical radius bounds (`TAKEOVER_LOCATION_MISMATCH`); driver fail-back rejects stale coordinates (`> 80m` delta) to prevent bus jumping.
6. **File Upload Hardening:** Multer enforces a 5 MB limit; `file-type` validates magic bytes from buffer headers; `sharp` caps input pixels (blocking decompression bombs), strips EXIF metadata, and re-encodes to WebP under UUID filenames; downloads enforce a strict UUID-`.webp` regex blocking `../` path traversal.
7. **AI Safety & Secrets Hygiene:** `AssistantService` computes transit facts locally and instructs the LLM to treat user text as untrusted input with a 5-second `AbortSignal` timeout and deterministic fallback. `.env` and `uploads/` are gitignored and never committed.

---

## Testing & Verification

```bash
npm run build:all   # Compiles NestJS backend (dist/) and React frontend (web/dist/)
npm run lint        # Runs oxlint --type-aware across src/ and test/
npm test            # Runs Vitest unit & integration suites
npm run test:e2e    # Runs Vitest Supertest + Socket.IO end-to-end suite
```

---

## Limitations & Next Steps

- **In-Memory Persistence:** Routes, stops, and terminals load from `data/addis_transit_data.json`, while users, live sessions, and reports live in memory. Migrating to PostgreSQL + PostGIS replaces only service internals (`ST_ClosestPoint` / `ST_LineLocatePoint`), keeping controllers, DTOs, and UI contracts unchanged.
- **Token Revocation & Object Storage:** Access tokens expire after 1 hour without refresh-token rotation, and uploaded WebP images are stored locally under `uploads/` rather than S3/object storage.

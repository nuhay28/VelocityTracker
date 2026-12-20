# VelocityTracker

**Real-Time Public Bus Tracking for Velocity Express**

VelocityTracker is a public transportation tracking platform designed for **Velocity Express in Addis Ababa, Ethiopia**.

The platform helps passengers find routes, view buses moving in real time, identify approaching buses, and estimate arrival times. It also provides dedicated interfaces for drivers, ticketers, and fleet administrators.

The project combines a NestJS backend, a React web application, live GPS simulation, route data, and real-time communication through Socket.IO.

> **Important — Demo data:** This repository currently uses five simulated routes (`V-01`–`V-05`) and 40 simulated buses (`VE-001`–`VE-040`). The route shapes, stops, and vehicle assignments are demonstration data, not verified operational information from Velocity Express.

---

## Table of Contents

- [Features](#features)
- [Technology Stack](#technology-stack)
- [Project Structure](#project-structure)
- [How the System Works](#how-the-system-works)
- [Getting Started](#getting-started)
- [Running the Application](#running-the-application)
- [Using VelocityTracker](#using-velocitytracker)
- [Demo Network](#demo-network)
- [API Overview](#api-overview)
- [Security](#security)
- [Optional Python ML Service](#optional-python-ml-service)
- [Environment Configuration](#environment-configuration)
- [Build and Test](#build-and-test)
- [Known Limitations](#known-limitations)
- [Future Improvements](#future-improvements)

---

## Features

### Passenger Experience

- **Route Search:** Search for routes using route codes or destination names.
- **Route-Based Bus Filtering:** Selecting a route displays only the buses assigned to that route.
- **Live Bus Map:** View simulated bus positions on an interactive map.
- **Two-Direction Tracking:** Follow buses traveling in either direction along a route.
- **Nearest Bus:** Find approaching buses near a selected stop or location.
- **Arrival Estimates:** View estimated arrival information.
- **Bus Details:** View information about selected buses.
- **Approaching-Stop Notifications:** Receive visual indicators when a bus approaches a stop.
- **Trip Planning:** Access route-planning functionality.
- **Transit Assistant:** Ask questions through the passenger assistant interface.
- **Problem Reports:** Submit reports, including optional photos.

### Driver and Ticketer Experience

- Dedicated crew interface.
- Driver position broadcasting.
- GPS and telemetry reporting.
- Bus assignment information.
- Driver and ticketer coordination.
- Ticketer standby and telemetry handover functionality.

### Administrator Experience

- Fleet monitoring dashboard.
- Bus and crew management.
- Driver and ticketer assignments.
- Fleet connection monitoring.
- ML and graph monitoring interfaces.
- Incident report management.

### Real-Time Communication

- Socket.IO for live bus position updates.
- Route-based subscriptions.
- Bus direction-change events.
- Telemetry source updates.
- Crew and administrator events.

### Bus Simulation

The backend includes a GPS simulator that allows the application to demonstrate bus movement without physical tracking devices.

- Simulated buses move along route shapes.
- Bus positions are broadcast periodically.
- Buses turn around at route terminals.
- The simulator supports configurable speed settings.

---

## Technology Stack

| Layer | Technologies |
|---|---|
| Backend | NestJS 12, TypeScript, Node.js |
| Frontend | React 19, TypeScript, Vite |
| Styling | Tailwind CSS 4 |
| Interactive Maps | MapLibre GL |
| Real-Time Communication | Socket.IO |
| Authentication | JWT, bcrypt |
| API Documentation | Swagger / OpenAPI |
| Validation | class-validator, class-transformer |
| Data | JSON route datasets and file-based runtime persistence |
| Optional ML Service | Python, FastAPI, scikit-learn |

---

## Project Structure

```text
VelocityTracker/
│
├── backend/                     Python ML service
│
├── data/
│   ├── addis_transit_data.json  Main route and stop dataset
│   ├── processed/               Processed transit data
│   └── runtime/                 Persisted application state
│
├── docs/                        Project documentation
│
├── models/                      ML model files
│
├── scripts/                     Data and ML utility scripts
│
├── src/                         NestJS backend
│   ├── auth/                    Authentication
│   ├── buses/                   Bus fleet management
│   ├── common/                  Shared utilities and services
│   ├── graph/                   Transit graph functionality
│   ├── ml/                      ETA prediction
│   ├── reports/                 Incident reports
│   ├── routes/                  Route and stop management
│   ├── tracking/                Live tracking and simulation
│   └── users/                   User management
│
├── test/                        Backend tests
│
├── web/                         React frontend
│   ├── public/
│   │   └── data/                Browser-accessible route data
│   └── src/
│       ├── components/
│       │   ├── admin/
│       │   ├── crew/
│       │   ├── map/
│       │   └── rider/
│       ├── lib/                 Frontend utilities
│       ├── pages/               Application pages
│       └── types/               TypeScript types
│
├── .env.example                 Environment variable template
├── package.json                 Backend scripts and dependencies
├── requirements-ml.txt          Optional ML dependencies
├── VelocityTrack.postman_collection.json
└── README.md
```

---

## How the System Works

VelocityTracker has three main parts:

**1. Backend**

The NestJS backend manages routes, buses, users, authentication, tracking, telemetry, and API requests.

**2. Frontend**

The React application provides separate experiences for passengers, drivers, ticketers, and administrators.

**3. Real-Time Tracking**

The backend simulator generates bus positions for demonstration purposes. Socket.IO distributes these updates to connected clients, allowing the frontend map to display moving buses.

### Route-Based Bus Filtering

The application uses route codes to identify which buses should appear on the passenger map.

For example:

- Selecting `V-01` displays buses `VE-001` through `VE-008`.
- Selecting `V-03` displays buses `VE-017` through `VE-024`.
- Switching routes updates the displayed buses accordingly.

The other routes' buses are excluded from the selected route's results.

---

## Getting Started

### Requirements

Install the following before running the project:

- Node.js 20 or newer
- npm
- Git
- Python (optional, for the external ML service)

### 1. Clone the Repository

```bash
git clone [https://github.com/nuhay28/VelocityTracker.git](https://github.com/nuhay28/VelocityTracker.git)

cd VelocityTracker
```

### 2. Install Dependencies

Install the backend dependencies:

```bash
npm install
```

Install the frontend dependencies:

```bash
npm --prefix web install
```

### 3. Configure Environment Variables

Create your local environment file.

**PowerShell:**

```powershell
Copy-Item .env.example .env
```

**Git Bash / macOS / Linux:**

```bash
cp .env.example .env
```

Open `.env` and configure the required settings.

At minimum, set a secure `JWT_SECRET`, along with your local administrator email and password.

Do not commit your `.env` file or share its secrets.

---

## Running the Application

Run the backend and frontend in separate terminals.

### Terminal 1 — Backend

From the project root:

```bash
npm run start:dev
```

The NestJS server runs on:

**http://localhost:3000**

Check the backend health endpoint:

http://localhost:3000/health

Open the Swagger API documentation:

http://localhost:3000/docs

Wait for the backend to finish starting before opening the frontend.

### Terminal 2 — Frontend

From the project root:

```bash
npm run dev:web
```

The Vite development server runs on:

**http://localhost:5173**

Open the application:

http://localhost:5173

The frontend proxies API and Socket.IO requests to the backend at `http://localhost:3000` by default.

If the backend is not running, the frontend may display connection errors such as `ECONNREFUSED`.

### Production Build

To build both applications:

```bash
npm run build:all
```

To start the compiled backend:

```bash
npm run start:prod
```

When the frontend has been built into `web/dist`, the backend can serve the built web application as well.

---

## Using VelocityTracker

1. Start the backend and frontend.
2. Open http://localhost:5173.
3. Select **Explore Live Map** or sign in.
4. Search for a route, such as `V-03`.
5. Select the route.
6. View the buses assigned to that route on the map.
7. Select a bus to view its details.
8. Switch to another route to see its buses.

Passengers can explore the live map without creating an account. Features requiring authentication will prompt users to sign in.

---

## Demo Network

The current demonstration network is configured for Velocity Express.

| Item | Demo Configuration |
|---|---|
| Operator | Velocity Express |
| Routes | 5 |
| Route codes | V-01 to V-05 |
| Stops | 20 |
| Simulated buses | 40 |
| Buses per route | 8 |
| Vehicle IDs | VE-001 to VE-040 |
| Directions | Outbound and inbound |

### Bus Direction

Each route supports two directions.

Four buses initially start in the outbound direction, and four start in the inbound direction.

When a simulated bus reaches its terminal, it changes direction and continues along the same route in the opposite direction.

### Demo Crew

Sample driver and ticketer assignments are configured for selected demo buses, including `VE-001`, `VE-002`, and `VE-009`.

These assignments are intended for development and testing.

---

## API Overview

The backend exposes REST API endpoints for the application's main functionality.

The complete API schemas are available through Swagger:

http://localhost:3000/docs

| Method | Endpoint | Description |
|---|---|---|
| GET | `/health` | Backend health and loaded dataset information |
| POST | `/auth/register` | Register an account |
| POST | `/auth/login` | Authenticate a user |
| GET | `/users/me` | Get the authenticated user's profile |
| GET | `/routes` | Retrieve available routes |
| GET | `/routes/:id` | Retrieve route details |
| GET | `/routes/stops` | Search available stops |
| GET | `/routes/terminals` | Retrieve terminal information |
| GET | `/buses` | Retrieve buses |
| GET | `/buses/:id` | Retrieve a specific bus |
| GET | `/tracking/buses` | Retrieve live bus positions |
| GET | `/tracking/nearest` | Find nearby approaching buses |
| GET | `/tracking/plan` | Generate a trip plan |
| GET | `/tracking/gtfs-rt/vehicle-positions` | Retrieve vehicle positions in GTFS-RT JSON format |
| POST | `/tracking/telemetry/ping` | Submit crew telemetry |
| POST | `/tracking/hardware/ping` | Submit hardware telemetry |
| POST | `/reports` | Submit an incident report |
| POST | `/assistant/ask` | Ask the transit assistant |

### Route Filtering Example

Retrieve buses on a specific route:

```http
GET http://localhost:3000/tracking/buses?route=V-03
```

Retrieve buses on another route:

```http
GET http://localhost:3000/tracking/buses?route=V-01
```

An unknown route code returns no matching buses.

### Socket.IO

The application uses Socket.IO for real-time communication.

Public tracking clients can subscribe to a route and receive events such as:

- `bus:position`
- `bus:stop-approach`
- `bus:telemetry-source-changed`
- `bus:direction-changed`

Crew and administrator clients also use authenticated Socket.IO events for their respective workflows.

---

## Security

VelocityTracker is built with defense-in-depth controls across authentication, input validation, file handling, and HTTP hardening:

| Threat | Mitigation |
| :--- | :--- |
| **Brute-force & API flooding** | Global rate limiting via `ThrottlerModule` / `ThrottlerGuard` (`30 requests/minute` per IP) registered as the first global guard in `AppModule`. |
| **Unauthorized access & privilege escalation** | Global `JwtAuthGuard` (verifies Bearer JWTs and token expiry; only routes explicitly marked `@Public()` bypass auth) followed by `RolesGuard` enforcing `@Roles()` (`admin`, `driver`, `ticketer`, `passenger`). |
| **Password exposure / database leaks** | Passwords are hashed with `bcrypt` (10 salt rounds) before storage and are never stored or returned in plain text in any API response. |
| **Secret leakage** | All credentials, API keys, and JWT secrets are loaded from environment variables via `ConfigModule` (`.env` is gitignored; only `.env.example` is committed). |
| **HTTP header attacks & XSS** | `helmet` configured in `src/main.ts` with a strict Content Security Policy (CSP), `strict-origin-when-cross-origin` referrer policy, and explicit CORS origin allowlisting (`parseCorsOrigins`). |
| **Malformed payloads & injection** | Global `ValidationPipe` validates and sanitizes all incoming request payloads against strict `class-validator` DTOs. |
| **Malicious file uploads & path traversal** | `UploadsService` enforces a `5 MB` size cap, inspects real file signatures (magic bytes) via `file-type` instead of trusting client extensions/MIME types, re-encodes images with `sharp` (with `limitInputPixels: 24_000_000` to block decompression bombs), and saves files under server-generated UUID filenames validated against a strict `SAFE_NAME` regex. |
| **Information leakage in errors** | Global `AllExceptionsFilter` catches all unhandled exceptions, logs stack traces internally via Nest `Logger`, and returns a consistent, sanitized JSON error shape to clients. |
| **Upstream AI hangs or failures** | `AiService` enforces a configurable request timeout (`AI_TIMEOUT_MS`, default `8000ms`), and `AssistantService` catches provider/network failures to return a graceful fallback response. |

---

## Optional Python ML Service

The project includes an optional Python-based ETA prediction service.

The main NestJS application can use its TypeScript ETA implementation without requiring the Python service.

To run the external ML service, first create a Python virtual environment:

```bash
python -m venv .venv
```

Install its dependencies:

```bash
# Windows
.\.venv\Scripts\python.exe -m pip install -r requirements-ml.txt
```

Start the FastAPI service:

```bash
# Windows
.\.venv\Scripts\python.exe -m uvicorn backend.ml.eta_predictor:app --host 127.0.0.1 --port 8001
```

The ML service uses port `8001` by default.

Configure `ML_SIDECAR_URL` in `.env` if a different address is required.

The external service is optional; the backend has a TypeScript fallback when the sidecar is unavailable.

---

## Environment Configuration

The following variables are available in `.env.example`.

| Variable | Purpose |
|---|---|
| `PORT` | Backend port (default `3000`) |
| `JWT_SECRET` | Secret used to sign JWT tokens |
| `JWT_EXPIRES_IN_SECONDS` | Access token lifetime |
| `ADMIN_EMAIL` | Initial administrator email |
| `ADMIN_PASSWORD` | Initial administrator password |
| `CORS_ORIGIN` | Allowed frontend origins |
| `SIMULATOR_ENABLED` | Enable or disable bus simulation |
| `SIMULATOR_SPEEDUP` | Simulation speed multiplier |
| `SEED_DEMO_CREW` | Enable demo crew seeding |
| `DEMO_USER_PASSWORD` | Password for demo accounts |
| `DEVICE_INGEST_SECRET` | Secret for hardware telemetry authentication |
| `TELEMETRY_SILENCE_MS` | Crew telemetry silence threshold |
| `ML_SIDECAR_URL` | External Python ML service address |
| `GEMINI_API_KEY` | Optional Gemini API key |
| `GEMINI_MODEL` | Gemini model configuration |
| `ANTHROPIC_API_KEY` | Optional Anthropic API key |
| `AI_MODEL` | AI assistant model configuration |
| `AI_TIMEOUT_MS` | AI request timeout |

Additional configuration options are documented in `.env.example`.

---

## Build and Test

Run these commands from the project root.

### Backend Build

```bash
npm run build
```

### Frontend Build

```bash
npm run build:web
```

### Build Both Applications

```bash
npm run build:all
```

### Lint

```bash
npm run lint
```

### Unit and Integration Tests

```bash
npm test
```

### End-to-End Tests

```bash
npm run test:e2e
```

---

## Known Limitations

VelocityTracker is currently a development and demonstration project.

- **Simulated network:** The five routes and 40 buses are demo data, not verified operational information.
- **Single route assignment:** Each bus currently has one assigned route code. Assigning the same bus to multiple routes is not yet supported by the current fleet model.
- **Simulated GPS:** Bus movement is generated by the backend simulator unless real telemetry sources are connected.
- **Graph and ML data:** Some graph and ML monitoring functionality uses supporting datasets from earlier transit-network development. Its results should not be treated as verified Velocity Express operational metrics.
- **Persistence:** Application state is stored locally in a JSON file rather than a production database.
- **Production deployment:** Real fleet integration, operational route verification, and deployment configuration are still required.

### Replacing the Demo Data

When verified Velocity Express route and fleet information becomes available:

1. Replace the route and stop data in `data/addis_transit_data.json`.
2. Update the matching frontend copy in `web/public/data/addis_transit_data.json`.
3. Update the demo fleet configuration in `src/buses/buses.service.ts`.
4. Verify route codes, stops, directions, and bus assignments.
5. Review saved runtime state in `data/runtime/state.json` when resetting the demo environment.
6. Run the build and tests again.

Avoid deleting runtime state without understanding that it can contain saved users, custom routes, bus assignments, and reports.

---

## Future Improvements

Potential next steps include:

- Integrating verified Velocity Express routes and stops.
- Supporting buses assigned to multiple routes.
- Connecting real GPS tracking devices.
- Improving arrival-time prediction with real operational data.
- Migrating runtime persistence to a production database.
- Deploying the backend and frontend for public access.
- Improving automated testing and production monitoring.

---

## Contributing

Contributions and improvements are welcome.

1. Create a branch for your changes.
2. Keep commits focused and descriptive.
3. Test your changes before submitting them.
4. Never commit `.env`, `node_modules`, `dist`, or private runtime data.

---

## License

This project is currently marked as unlicensed. A license should be added before the repository is distributed for reuse.
````[cite: 7]

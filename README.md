# VelocityTrack API

Backend for a live bus tracking app in Addis Ababa. Passengers see where the buses of a route are, find the closest bus that is still coming to their stop, ask an AI assistant about it, and report problems with a photo. Drivers and admins have their own roles.

Built with NestJS and TypeScript. Data is kept in memory for now (see Limitations).

## Main features

- Register and login with JWT, roles (passenger, driver, admin)
- Routes with ordered stops, and many buses sharing one route number (for example route 56, Shiromeda to Saris, both directions)
- GPS simulator that moves the buses, with live positions over Socket.IO
- "Closest bus" search: finds the nearest bus that has not passed your stop yet, with a distance and an ETA
- Image uploads (profile photo, problem report photo) checked by real file type and processed with sharp
- AI assistant that answers in plain language, with a timeout and a fallback answer if the AI is down

## Install and run

Requirements: Node.js 20 or newer, and npm.

```bash
git clone <your-repository-url>
cd velocitytrack-api
npm install
cp .env.example .env
# open .env and fill in the values (see the table below)
npm run start:dev
```

The API runs on http://localhost:3000 and the Swagger docs are at http://localhost:3000/docs.
On startup the log should show `Seeded admin account` and `Simulating 6 buses`.

## Environment variables

Copy `.env.example` to `.env`. The real `.env` is never committed.

| Variable | Purpose |
| --- | --- |
| `JWT_SECRET` | Secret used to sign tokens. Use a long random value. |
| `ADMIN_EMAIL` | Email of the admin account created on startup |
| `ADMIN_PASSWORD` | Password of the admin account (letters and numbers are safest) |
| `SIMULATOR_ENABLED` | `true` to run the GPS simulator |
| `SIMULATOR_SPEEDUP` | How many times faster than real life the buses move (10 is good for a demo) |
| `ANTHROPIC_API_KEY` | Optional. Without it the assistant uses its fallback answer |
| `AI_MODEL` | AI model name |
| `AI_TIMEOUT_MS` | How long to wait for the AI before using the fallback (default 5000) |

## Endpoints

Open http://localhost:3000/docs to try every endpoint. Click Authorize and paste the `accessToken` from login (without the word Bearer).

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| POST | `/auth/register` | public | Create a passenger account. A role cannot be chosen as admin. |
| POST | `/auth/login` | public | Returns an `accessToken` |
| GET | `/users/me` | logged in | Your profile |
| POST | `/users/me/avatar` | logged in | Upload a profile photo (multipart, field `file`) |
| GET | `/users` | admin | List all users |
| GET | `/routes` | public | List routes with their stops |
| GET | `/routes/:id` | public | One route |
| POST | `/routes` | admin | Create a route (at least 2 stops) |
| GET | `/buses` | public | List buses |
| GET | `/buses/:id` | public | One bus |
| POST | `/buses` | admin | Create a bus on a route |
| PATCH | `/buses/:id/driver` | admin | Assign a driver to a bus |
| GET | `/tracking/buses?route=56` | public | Current position of every bus on a route |
| GET | `/tracking/nearest` | public | Closest approaching buses for a stop or a GPS position |
| POST | `/reports` | logged in | Report a problem about a bus, optional photo |
| GET | `/reports/mine` | logged in | Your own reports |
| GET | `/reports` | admin | All reports |
| PATCH | `/reports/:id/status` | admin | Mark a report open or resolved |
| POST | `/assistant/ask` | logged in | Ask a question about the next bus |
| GET | `/uploads/:filename` | public | Download an uploaded image |

### Example: closest bus

`GET /tracking/nearest?routeCode=56&direction=outbound&lat=9.0105&lng=38.7615`

Use `direction=outbound` for Shiromeda to Saris and `inbound` for the way back. Send `lat` and `lng` (phone GPS) or a `stopId` (the passenger picks a stop). Buses that already passed the stop are left out.

### Live updates (Socket.IO)

Connect to http://localhost:3000, then send `subscribe` with `{ "routeCode": "56" }`. The reply contains the current positions, and a `bus:position` event arrives every 2 seconds for each bus. A test script is in `scripts/ws-test.mjs`.

### Response format

Success: `{ "success": true, "data": ... }`
Error: `{ "success": false, "statusCode": 400, "message": "...", "path": "...", "timestamp": "..." }`

## Security

- Passwords are hashed with bcrypt and never returned in any response.
- Authentication uses signed JWT tokens. A global guard protects every route by default, and public routes are marked explicitly with `@Public()`.
- A global roles guard protects admin routes (403 for other roles). Users cannot register as admin, and the admin account comes from `.env`.
- Guard order for every request: rate limit, then authentication, then role check.
- Input is validated with DTOs and a global validation pipe. Invalid or unexpected input gets a 400.
- Rate limiting: 30 requests per minute per IP overall, and 5 per minute for login, uploads, reports and the AI assistant.
- helmet sets secure HTTP headers, and CORS only allows the listed origins.
- Every request gets an `x-request-id`, and a global exception filter returns one clean error format without stack traces.
- Uploads: 5 MB limit, the real file type is checked from the first bytes of the file (a renamed text file is rejected), the image is re-encoded with sharp (this removes hidden metadata and rejects fake images), the file is saved under a generated name, and downloads only accept names in that exact format, so `../` tricks do not work.
- Report owners come from the token, never from the request body.
- AI assistant: the server computes the facts and the AI only words them. The prompt tells it to use only that data and to ignore instructions inside the question. The call has a timeout, and any failure returns a correct fallback answer. The API key stays on the server and is never committed.
- Secrets live in `.env`, which is listed in `.gitignore`, along with `uploads/`.

## Project structure

    src/
      auth/        register, login, JWT, admin seed
      users/       profile, avatar upload
      routes/      routes and stops
      buses/       buses, direction, driver assignment
      tracking/    GPS simulator, Socket.IO gateway, nearest-bus search
      reports/     problem reports with photo
      assistant/   AI answers with timeout and fallback
      uploads/     shared image checking and processing
      common/      guards, decorators, filters, interceptors, middleware, utils

## Limitations and next steps

- Data is stored in memory, so users, reports and positions disappear when the server restarts (only the admin, route and buses are seeded again). A real database (for example PostgreSQL, with PostGIS for locations) would replace only the service internals.
- Bus positions come from a simulator. The planned driver app will send real GPS positions through an authenticated driver endpoint.
- The stops of route 56 and their coordinates are approximate and should be checked on a map.
- Uploaded files are stored on the server disk. In production they would go to object storage.
- Report photos are served from a public URL protected only by an unguessable name. In production they would be served through an authenticated route.

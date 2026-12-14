/**
 * Node/TypeScript geofence event recorder & route-ETA client forwarding stop-to-stop
 * arrivals and Passenger Stop ETA requests to the FastAPI ML service on port 8001.
 *
 * Re-exports the single canonical implementation from `src/ml/ml-sidecar.bridge.ts`
 * so NestJS (`tsconfig.build.json` rootDir `./src`) and standalone tooling share one source of truth.
 */
export {
  MlSidecarBridge,
  MlSidecarClient,
  predictRouteEtaFromMlEngine,
  recordObservationToMlEngine,
  type SidecarObservationPayload,
  type SidecarRouteEtaInput,
  type SidecarRouteEtaResult,
} from '../../src/ml/ml-sidecar.bridge.js';

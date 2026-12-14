import { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import { GraphService } from '../graph/graph.service.js';
import { MlEtaService } from '../ml/ml-eta.service.js';
import { RoutesService } from '../routes/routes.service.js';
import { PlannerService } from '../tracking/planner.service.js';
import { TrackingService } from '../tracking/tracking.service.js';
import { AiService } from './ai.service.js';
import { AssistantService } from './assistant.service.js';

describe('AssistantService & AiService (Gemini RAG Grounding)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('calls Gemini generateContent with x-goog-api-key, skips thought parts, and returns text', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                { text: 'internal reasoning step', thought: true },
                { text: 'Bus AA-56001 on Route 56 is 4 min away.' },
              ],
            },
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const cfg = {
      get: (key: string) =>
        (
          ({
            GEMINI_API_KEY: 'AQ.test-key',
            GEMINI_MODEL: 'gemini-3.5-flash-lite',
            AI_TIMEOUT_MS: '6000',
          }) as Record<string, string | undefined>
        )[key],
    } as ConfigService;

    const ai = new AiService(cfg);
    expect(ai.enabled).toBe(true);
    expect(ai.provider).toBe('gemini');
    expect(ai.modelName).toBe('gemini-3.5-flash-lite');

    const text = await ai.complete('system instructions', 'question');
    expect(text).toBe('Bus AA-56001 on Route 56 is 4 min away.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('AQ.test-key');
  });

  it('grounds Gemini answers on Addis routes, stops, ML ETA metrics, and planner itineraries', async () => {
    const routes = new RoutesService();
    const graph = new GraphService(routes);
    const mlEta = new MlEtaService(routes, graph);
    mlEta.onModuleInit();

    const cfg = {
      get: (key: string) =>
        (
          ({
            GEMINI_API_KEY: 'AQ.test-key',
            GEMINI_MODEL: 'gemini-3.5-flash-lite',
          }) as Record<string, string | undefined>
        )[key],
    } as ConfigService;

    const tracking = new TrackingService(routes, cfg, mlEta);
    const planner = new PlannerService(routes, tracking);
    planner.onModuleInit();

    const ai = new AiService(cfg);
    const completeSpy = vi
      .spyOn(ai, 'complete')
      .mockResolvedValue('Take Route 56 from Meskel Square toward Megenagna.');

    const assistant = new AssistantService(tracking, ai, routes, planner, mlEta);
    const res = await assistant.ask({
      routeCode: '56',
      direction: 'outbound',
      lat: 9.0105,
      lng: 38.7615,
      question: 'How do I go from Meskel Square to Megenagna?',
    });

    expect(res.source).toBe('ai');
    expect(res.answer).toContain('Route 56');
    expect(completeSpy).toHaveBeenCalledTimes(1);

    const userPrompt = completeSpy.mock.calls[0][1];
    const jsonText = userPrompt
      .replace(/^VelocityTrack Grounded Data \(JSON\):\n/, '')
      .split('\n\nPassenger question:')[0];
    const grounded = JSON.parse(jsonText) as {
      networkSummary: { routesCount: number; mlModel: { maeSec: number } };
      matchedStops: Array<{ name: string }>;
      suggestedItineraries: Array<{ totalDurationMinutes: number; legs: unknown[] }>;
    };

    expect(grounded.networkSummary.routesCount).toBeGreaterThanOrEqual(200);
    expect(grounded.networkSummary.mlModel.maeSec).toBeGreaterThan(0);
    expect(grounded.matchedStops.length).toBeGreaterThanOrEqual(2);
    expect(grounded.suggestedItineraries.length).toBeGreaterThanOrEqual(1);
  });

  it('falls back gracefully to deterministic ETA output when Gemini errors', async () => {
    const routes = new RoutesService();
    const tracking = new TrackingService(routes);
    const cfg = {
      get: (key: string) =>
        (
          ({
            GEMINI_API_KEY: 'AQ.test-key',
          }) as Record<string, string | undefined>
        )[key],
    } as ConfigService;
    const ai = new AiService(cfg);
    vi.spyOn(ai, 'complete').mockRejectedValue(new Error('Gemini rate limit'));

    const assistant = new AssistantService(tracking, ai, routes);
    const res = await assistant.ask({
      routeCode: '56',
      direction: 'outbound',
      lat: 9.0105,
      lng: 38.7615,
      question: 'When is the next bus?',
    });

    expect(res.source).toBe('fallback');
    expect(res.answer).toContain('AB056');
  });
});

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

interface AiResponse {
  content?: Array<{ type: string; text?: string }>;
}

@Injectable()
export class AiService {
  constructor(private readonly config: ConfigService) {}

  get enabled(): boolean {
    return Boolean(this.config.get<string>('ANTHROPIC_API_KEY'));
  }

  // Throws on a missing key, timeout, network error, bad status or empty answer.
  // The caller decides what to do about it (see AssistantService).
  async complete(system: string, userMessage: string): Promise<string> {
    const apiKey = this.config.get<string>('ANTHROPIC_API_KEY');
    if (!apiKey) throw new Error('AI is not configured');

    const timeoutMs = Number(this.config.get<string>('AI_TIMEOUT_MS')) || 5000;

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: this.config.get<string>('AI_MODEL') ?? 'claude-sonnet-5-5',
        max_tokens: 200,
        system,
        messages: [{ role: 'user', content: userMessage }],
      }),
      signal: AbortSignal.timeout(timeoutMs), // abort the request if the AI is too slow
    });

    if (!response.ok) {
      throw new Error(`AI service returned status ${response.status}`);
    }

    const data = (await response.json()) as AiResponse;
    const text = data.content?.find((block) => block.type === 'text')?.text?.trim();
    if (!text) throw new Error('AI service returned an empty answer');
    return text;
  }
}

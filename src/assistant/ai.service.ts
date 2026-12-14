import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

interface AnthropicResponse {
  content?: Array<{ type: string; text?: string }>;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string; thought?: boolean }>;
    };
  }>;
}

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5';

@Injectable()
export class AiService {
  constructor(private readonly config: ConfigService) {}

  private get geminiKey(): string | undefined {
    const val = this.config.get<string>('GEMINI_API_KEY')?.trim();
    return val || undefined;
  }

  private get anthropicKey(): string | undefined {
    const val = this.config.get<string>('ANTHROPIC_API_KEY')?.trim();
    return val || undefined;
  }

  get provider(): 'gemini' | 'anthropic' | 'none' {
    if (this.geminiKey) return 'gemini';
    if (this.anthropicKey) return 'anthropic';
    return 'none';
  }

  get modelName(): string | null {
    if (this.geminiKey) {
      const configured = this.config.get<string>('GEMINI_MODEL')?.trim();
      const raw = configured || DEFAULT_GEMINI_MODEL;
      return raw.replace(/^models\//, '');
    }
    if (this.anthropicKey) {
      return this.config.get<string>('AI_MODEL')?.trim() || DEFAULT_ANTHROPIC_MODEL;
    }
    return null;
  }

  get enabled(): boolean {
    return this.provider !== 'none';
  }

  // Throws on a missing key, timeout, network error, bad status or empty answer.
  // The caller decides what to do about it (see AssistantService).
  async complete(system: string, userMessage: string): Promise<string> {
    const timeoutMs = Number(this.config.get<string>('AI_TIMEOUT_MS')) || 8000;

    if (this.geminiKey) {
      return this.completeWithGemini(this.geminiKey, system, userMessage, timeoutMs);
    }
    if (this.anthropicKey) {
      return this.completeWithAnthropic(this.anthropicKey, system, userMessage, timeoutMs);
    }
    throw new Error('AI is not configured');
  }

  private async completeWithGemini(
    apiKey: string,
    system: string,
    userMessage: string,
    timeoutMs: number,
  ): Promise<string> {
    const model = this.modelName ?? DEFAULT_GEMINI_MODEL;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: system }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: userMessage }],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 320,
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 200);
      throw new Error(`Gemini API returned status ${response.status}${detail ? `: ${detail}` : ''}`);
    }

    const data = (await response.json()) as GeminiResponse;
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const text = parts
      .filter((part) => !part.thought && typeof part.text === 'string')
      .map((part) => part.text!.trim())
      .filter(Boolean)
      .join('\n')
      .trim();

    if (!text) throw new Error('Gemini API returned an empty answer');
    return text;
  }

  private async completeWithAnthropic(
    apiKey: string,
    system: string,
    userMessage: string,
    timeoutMs: number,
  ): Promise<string> {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: this.config.get<string>('AI_MODEL') ?? DEFAULT_ANTHROPIC_MODEL,
        max_tokens: 260,
        system,
        messages: [{ role: 'user', content: userMessage }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`AI service returned status ${response.status}`);
    }

    const data = (await response.json()) as AnthropicResponse;
    const text = data.content?.find((block) => block.type === 'text')?.text?.trim();
    if (!text) throw new Error('AI service returned an empty answer');
    return text;
  }
}

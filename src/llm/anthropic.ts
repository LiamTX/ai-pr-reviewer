import axios, { AxiosInstance } from 'axios';
import { config } from '../config';
import { LLMClient } from './types';

interface AnthropicContentBlock {
  type: string;
  text?: string;
}

interface AnthropicResponse {
  content: AnthropicContentBlock[];
}

export class AnthropicClient implements LLMClient {
  readonly name = 'anthropic' as const;
  private readonly http: AxiosInstance;

  constructor() {
    this.http = axios.create({
      baseURL: 'https://api.anthropic.com',
      timeout: 120_000,
      headers: {
        'x-api-key': config.anthropic.apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
    });
  }

  async review(prompt: string, maxTokens: number): Promise<string> {
    const res = await this.http.post<AnthropicResponse>('/v1/messages', {
      model: config.anthropic.model,
      max_tokens: maxTokens,
      messages: [{ role: 'user', content: prompt }],
    });
    const text = res.data.content
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join('\n');
    return text.trim();
  }
}

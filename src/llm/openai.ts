import axios, { AxiosInstance } from 'axios';
import { config } from '../config';
import { LLMClient } from './types';

interface OpenAIChatResponse {
  choices: Array<{ message: { content: string | null } }>;
}

export class OpenAIClient implements LLMClient {
  readonly name = 'openai' as const;
  private readonly http: AxiosInstance;

  constructor() {
    this.http = axios.create({
      baseURL: 'https://api.openai.com',
      timeout: 120_000,
      headers: {
        Authorization: `Bearer ${config.openai.apiKey}`,
        'content-type': 'application/json',
      },
    });
  }

  async review(prompt: string, maxTokens: number): Promise<string> {
    const res = await this.http.post<OpenAIChatResponse>(
      '/v1/chat/completions',
      {
        model: config.openai.model,
        max_tokens: maxTokens,
        messages: [{ role: 'user', content: prompt }],
      },
    );
    const content = res.data.choices[0]?.message.content ?? '';
    return content.trim();
  }
}

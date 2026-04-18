export type LLMProviderName = 'anthropic' | 'openai';

export interface LLMClient {
  name: LLMProviderName;
  review(prompt: string, maxTokens: number): Promise<string>;
}

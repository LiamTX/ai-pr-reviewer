import { config } from '../config';
import { AnthropicClient } from './anthropic';
import { OpenAIClient } from './openai';
import { LLMClient } from './types';

let instance: LLMClient | null = null;

export function getLLM(): LLMClient {
  if (instance) return instance;
  if (config.llmProvider === 'anthropic') {
    instance = new AnthropicClient();
  } else {
    instance = new OpenAIClient();
  }
  return instance;
}

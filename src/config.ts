import { cleanEnv, str, num, port } from 'envalid';

const env = cleanEnv(process.env, {
  PORT: port({ default: 3000 }),
  NODE_ENV: str({
    choices: ['development', 'production', 'test'],
    default: 'development',
  }),
  LOG_LEVEL: str({
    choices: ['trace', 'debug', 'info', 'warn', 'error', 'fatal'],
    default: 'info',
  }),

  CODE_PROVIDER: str({ choices: ['github', 'azure'] }),
  GITHUB_TOKEN: str({ default: '' }),
  GITHUB_WEBHOOK_SECRET: str({ default: '' }),
  AZURE_PAT: str({ default: '' }),
  AZURE_ORG: str({ default: '' }),
  AZURE_WEBHOOK_SECRET: str({ default: '' }),

  LLM_PROVIDER: str({ choices: ['anthropic', 'openai'] }),
  ANTHROPIC_API_KEY: str({ default: '' }),
  ANTHROPIC_MODEL: str({ default: 'claude-opus-4-7' }),
  OPENAI_API_KEY: str({ default: '' }),
  OPENAI_MODEL: str({ default: 'gpt-4o' }),

  QUEUE_CONCURRENCY: num({ default: 2 }),
  QUEUE_MAX_RETRIES: num({ default: 3 }),
  MAX_REVIEWS_PER_PR: num({ default: 3 }),
  MAX_TOKENS: num({ default: 4096 }),
});

function requireVar(name: string, value: string): string {
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

if (env.CODE_PROVIDER === 'github') {
  requireVar('GITHUB_TOKEN', env.GITHUB_TOKEN);
  requireVar('GITHUB_WEBHOOK_SECRET', env.GITHUB_WEBHOOK_SECRET);
}

if (env.CODE_PROVIDER === 'azure') {
  requireVar('AZURE_PAT', env.AZURE_PAT);
  requireVar('AZURE_ORG', env.AZURE_ORG);
}

if (env.LLM_PROVIDER === 'anthropic') {
  requireVar('ANTHROPIC_API_KEY', env.ANTHROPIC_API_KEY);
}

if (env.LLM_PROVIDER === 'openai') {
  requireVar('OPENAI_API_KEY', env.OPENAI_API_KEY);
}

export const config = {
  port: env.PORT,
  nodeEnv: env.NODE_ENV,
  logLevel: env.LOG_LEVEL,
  isProduction: env.NODE_ENV === 'production',

  codeProvider: env.CODE_PROVIDER as 'github' | 'azure',
  github: {
    token: env.GITHUB_TOKEN,
    webhookSecret: env.GITHUB_WEBHOOK_SECRET,
  },
  azure: {
    pat: env.AZURE_PAT,
    org: env.AZURE_ORG,
    webhookSecret: env.AZURE_WEBHOOK_SECRET,
  },

  llmProvider: env.LLM_PROVIDER as 'anthropic' | 'openai',
  anthropic: {
    apiKey: env.ANTHROPIC_API_KEY,
    model: env.ANTHROPIC_MODEL,
  },
  openai: {
    apiKey: env.OPENAI_API_KEY,
    model: env.OPENAI_MODEL,
  },

  queue: {
    concurrency: env.QUEUE_CONCURRENCY,
    maxRetries: env.QUEUE_MAX_RETRIES,
  },
  limits: {
    maxReviewsPerPr: env.MAX_REVIEWS_PER_PR,
    maxTokens: env.MAX_TOKENS,
  },
} as const;

export type AppConfig = typeof config;

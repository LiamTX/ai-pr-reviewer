import express, { Request, Response } from 'express';
import { config } from './config';
import { detectProvider } from './providers/factory';
import { InMemoryQueue } from './queue/in-memory';
import { Analyzer, AnalyzeJobData } from './reviewer/analyzer';
import { logger } from './utils/logger';

function normalizeHeaders(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === 'string') {
      out[k.toLowerCase()] = v;
    } else if (Array.isArray(v)) {
      out[k.toLowerCase()] = v.join(',');
    }
  }
  return out;
}

function safeJsonParse(buf: Buffer): unknown {
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const app = express();

  const queue = new InMemoryQueue<AnalyzeJobData>({
    concurrency: config.queue.concurrency,
    maxRetries: config.queue.maxRetries,
  });

  const analyzer = new Analyzer();
  queue.process(analyzer.handle);

  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      uptime: process.uptime(),
      queue: queue.stats(),
      provider: config.codeProvider,
      llm: config.llmProvider,
    });
  });

  app.post(
    '/webhook',
    express.raw({ type: '*/*', limit: '10mb' }),
    (req: Request, res: Response) => {
      try {
        const rawBody = req.body as Buffer;
        const headers = normalizeHeaders(req);

        const body = safeJsonParse(rawBody);
        if (body === null) {
          res.status(400).json({ error: 'invalid JSON' });
          return;
        }

        const provider = detectProvider(headers, body);
        if (!provider) {
          logger.debug({ headers: Object.keys(headers) }, 'unknown provider');
          res.status(400).json({ error: 'unknown provider' });
          return;
        }

        if (!provider.verifySignature(headers, rawBody)) {
          logger.warn({ provider: provider.name }, 'invalid webhook signature');
          res.status(401).json({ error: 'invalid signature' });
          return;
        }

        const event = provider.parseWebhook(headers, body);
        if (!event) {
          res.status(204).end();
          return;
        }

        const job = queue.add({ provider: provider.name, event });
        logger.info(
          {
            jobId: job.id,
            provider: provider.name,
            repo: event.repoFullName,
            pr: event.prNumber,
            action: event.action,
          },
          'webhook accepted',
        );
        res.status(202).json({ jobId: job.id });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error({ err: message }, 'webhook handler failed');
        res.status(500).json({ error: 'internal error' });
      }
    },
  );

  app.listen(config.port, () => {
    logger.info(
      {
        port: config.port,
        provider: config.codeProvider,
        llm: config.llmProvider,
        nodeEnv: config.nodeEnv,
      },
      'pr-review-agent listening',
    );
  });
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  logger.error({ err: message }, 'fatal startup error');
  process.exit(1);
});

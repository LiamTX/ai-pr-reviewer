import { v4 as uuid } from 'uuid';
import { logger } from '../utils/logger';
import { Job, JobHandler, QueueInterface, QueueStats } from './types';

export interface InMemoryQueueOptions {
  concurrency: number;
  maxRetries: number;
}

export class InMemoryQueue<T> implements QueueInterface<T> {
  private pending: Job<T>[] = [];
  private processing = new Set<string>();
  private handler: JobHandler<T> | null = null;

  constructor(private readonly opts: InMemoryQueueOptions) {}

  add(data: T): Job<T> {
    const job: Job<T> = {
      id: uuid(),
      data,
      addedAt: Date.now(),
      retries: 0,
    };
    this.pending.push(job);
    logger.debug({ jobId: job.id, pending: this.pending.length }, 'job enqueued');
    this.pump();
    return job;
  }

  process(handler: JobHandler<T>): void {
    if (this.handler) {
      throw new Error('queue already has a handler registered');
    }
    this.handler = handler;
    this.pump();
  }

  stats(): QueueStats {
    return {
      pending: this.pending.length,
      processing: this.processing.size,
    };
  }

  private pump(): void {
    if (!this.handler) return;
    while (
      this.processing.size < this.opts.concurrency &&
      this.pending.length > 0
    ) {
      const job = this.pending.shift();
      if (!job) break;
      this.processing.add(job.id);
      this.runJob(job).finally(() => {
        this.processing.delete(job.id);
        this.pump();
      });
    }
  }

  private async runJob(job: Job<T>): Promise<void> {
    if (!this.handler) return;
    try {
      await this.handler(job);
      logger.debug({ jobId: job.id }, 'job finished');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (job.retries < this.opts.maxRetries) {
        job.retries += 1;
        const delay = Math.pow(2, job.retries) * 1000;
        logger.warn(
          { jobId: job.id, retry: job.retries, delay, err: message },
          'job failed, will retry',
        );
        setTimeout(() => {
          this.pending.push(job);
          this.pump();
        }, delay);
      } else {
        logger.error(
          { jobId: job.id, retries: job.retries, err: message },
          'job failed permanently, dropping',
        );
      }
    }
  }
}

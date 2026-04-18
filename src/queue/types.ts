export interface Job<T> {
  id: string;
  data: T;
  addedAt: number;
  retries: number;
}

export type JobHandler<T> = (job: Job<T>) => Promise<void>;

export interface QueueStats {
  pending: number;
  processing: number;
}

export interface QueueInterface<T> {
  add(data: T): Job<T>;
  process(handler: JobHandler<T>): void;
  stats(): QueueStats;
}

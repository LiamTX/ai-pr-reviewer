import { PullRequestEvent } from '../providers/types';

export class RateLimiter {
  private readonly counters = new Map<string, number>();

  static keyFor(event: PullRequestEvent): string {
    return `${event.provider}:${event.repoFullName}:${event.prNumber}`;
  }

  count(key: string): number {
    return this.counters.get(key) ?? 0;
  }

  isAllowed(key: string, max: number): boolean {
    return this.count(key) < max;
  }

  increment(key: string): void {
    this.counters.set(key, this.count(key) + 1);
  }
}

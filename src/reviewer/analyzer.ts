import { minimatch } from 'minimatch';
import { config } from '../config';
import { getLLM } from '../llm/factory';
import { getProvider } from '../providers/factory';
import {
  FileDiff,
  InlineComment,
  PullRequestEvent,
  RepoConfig,
  ReviewResult,
  Severity,
} from '../providers/types';
import { Job } from '../queue/types';
import { logger } from '../utils/logger';
import { buildPrompt } from './prompt';
import { RateLimiter } from './rate-limiter';

export interface AnalyzeJobData {
  provider: 'github' | 'azure';
  event: PullRequestEvent;
}

const DEFAULT_CONFIG_BASE = {
  language: 'pt-br',
  inline_comments: true,
  min_severity: 'warning' as Severity,
  ignore: [] as string[],
  focus: [] as string[],
};

function mergeConfig(partial: Partial<RepoConfig> | null): RepoConfig {
  return {
    max_reviews_per_pr:
      partial?.max_reviews_per_pr ?? config.limits.maxReviewsPerPr,
    max_tokens: partial?.max_tokens ?? config.limits.maxTokens,
    language: partial?.language ?? DEFAULT_CONFIG_BASE.language,
    inline_comments:
      partial?.inline_comments ?? DEFAULT_CONFIG_BASE.inline_comments,
    min_severity: partial?.min_severity ?? DEFAULT_CONFIG_BASE.min_severity,
    ignore: partial?.ignore ?? DEFAULT_CONFIG_BASE.ignore,
    focus: partial?.focus ?? DEFAULT_CONFIG_BASE.focus,
  };
}

function filterIgnored(diffs: FileDiff[], ignore: string[]): FileDiff[] {
  if (ignore.length === 0) return diffs;
  return diffs.filter((d) => !ignore.some((pattern) => minimatch(d.path, pattern)));
}

function extractJsonArray(raw: string): unknown[] | null {
  const trimmed = raw.trim();
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // fall through to fenced-block extraction
  }
  const match = trimmed.match(/\[[\s\S]*\]/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    return null;
  }
  return null;
}

function toInlineComments(raw: unknown[]): InlineComment[] {
  const out: InlineComment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as {
      file?: unknown;
      line?: unknown;
      severity?: unknown;
      message?: unknown;
    };
    if (
      typeof o.file !== 'string' ||
      typeof o.line !== 'number' ||
      typeof o.severity !== 'string' ||
      typeof o.message !== 'string'
    ) {
      continue;
    }
    const severity =
      o.severity === 'info' || o.severity === 'warning' || o.severity === 'critical'
        ? (o.severity as Severity)
        : 'info';
    out.push({
      file: o.file,
      line: o.line,
      severity,
      message: o.message,
    });
  }
  return out;
}

function summarize(
  event: PullRequestEvent,
  comments: InlineComment[],
): string {
  if (comments.length === 0) {
    return `🤖 **Review automático** — Nenhum apontamento encontrado no PR #${event.prNumber}.`;
  }
  const counts = comments.reduce(
    (acc, c) => {
      acc[c.severity] += 1;
      return acc;
    },
    { info: 0, warning: 0, critical: 0 } as Record<Severity, number>,
  );
  return [
    `🤖 **Review automático** — PR #${event.prNumber}`,
    `Apontamentos: 🚨 ${counts.critical} críticos, ⚠️ ${counts.warning} avisos, ℹ️ ${counts.info} infos.`,
  ].join('\n');
}

export class Analyzer {
  constructor(private readonly rateLimiter: RateLimiter = new RateLimiter()) {}

  readonly handle = async (job: Job<AnalyzeJobData>): Promise<void> => {
    const { event } = job.data;
    const log = logger.child({
      jobId: job.id,
      provider: event.provider,
      repo: event.repoFullName,
      pr: event.prNumber,
    });

    const provider = getProvider(event.provider);

    log.info('fetching repo config');
    const partial = await provider.getRepoConfig(event);
    const repoConfig = mergeConfig(partial);

    const key = RateLimiter.keyFor(event);
    if (!this.rateLimiter.isAllowed(key, repoConfig.max_reviews_per_pr)) {
      log.info(
        { count: this.rateLimiter.count(key), max: repoConfig.max_reviews_per_pr },
        'rate limited, skipping',
      );
      return;
    }

    log.info('fetching diff');
    const rawDiffs = await provider.getDiff(event);
    const diffs = filterIgnored(rawDiffs, repoConfig.ignore);

    if (diffs.length === 0) {
      log.info('no files to review after filtering');
      return;
    }

    log.info({ files: diffs.length }, 'calling LLM');
    const prompt = buildPrompt(event, diffs, repoConfig);
    const llm = getLLM();
    const rawResponse = await llm.review(prompt, repoConfig.max_tokens);

    let result: ReviewResult;
    if (repoConfig.inline_comments) {
      const array = extractJsonArray(rawResponse);
      if (array) {
        const inlineComments = toInlineComments(array);
        result = {
          body: summarize(event, inlineComments),
          inlineComments,
        };
      } else {
        log.warn('LLM did not return valid JSON array, falling back to text');
        result = { body: rawResponse };
      }
    } else {
      result = { body: rawResponse };
    }

    log.info('posting review');
    await provider.postReview(event, result);
    this.rateLimiter.increment(key);
    log.info('review done');
  };
}

import axios, { AxiosInstance } from 'axios';
import yaml from 'js-yaml';
import { config } from '../config';
import { logger } from '../utils/logger';
import { verifyGithubSignature } from '../utils/webhook-verify';
import {
  CodeProvider,
  FileDiff,
  FileStatus,
  PullRequestEvent,
  RepoConfig,
  ReviewResult,
} from './types';

const GITHUB_API = 'https://api.github.com';

function mapStatus(s: string): FileStatus {
  switch (s) {
    case 'added':
      return 'added';
    case 'removed':
      return 'removed';
    case 'renamed':
      return 'renamed';
    default:
      return 'modified';
  }
}

export class GithubProvider implements CodeProvider {
  readonly name = 'github' as const;
  private readonly http: AxiosInstance;

  constructor() {
    this.http = axios.create({
      baseURL: GITHUB_API,
      timeout: 30_000,
      headers: {
        Authorization: `Bearer ${config.github.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'pr-review-agent',
      },
    });
  }

  parseWebhook(
    headers: Record<string, string>,
    body: unknown,
  ): PullRequestEvent | null {
    const eventName = headers['x-github-event'];
    if (eventName !== 'pull_request') return null;

    const payload = body as {
      action?: string;
      pull_request?: {
        number: number;
        title: string;
        body: string | null;
        user: { login: string };
        base: { ref: string };
        head: { ref: string };
      };
      repository?: { full_name: string };
    };

    if (!payload.pull_request || !payload.repository) return null;

    let action: PullRequestEvent['action'];
    if (payload.action === 'opened') action = 'opened';
    else if (payload.action === 'synchronize') action = 'updated';
    else return null;

    return {
      provider: 'github',
      action,
      repoFullName: payload.repository.full_name,
      prNumber: payload.pull_request.number,
      prTitle: payload.pull_request.title,
      prDescription: payload.pull_request.body ?? '',
      authorLogin: payload.pull_request.user.login,
      baseBranch: payload.pull_request.base.ref,
      headBranch: payload.pull_request.head.ref,
      raw: body,
    };
  }

  verifySignature(headers: Record<string, string>, rawBody: Buffer): boolean {
    return verifyGithubSignature(
      config.github.webhookSecret,
      rawBody,
      headers['x-hub-signature-256'],
    );
  }

  async getDiff(event: PullRequestEvent): Promise<FileDiff[]> {
    const [owner, repo] = event.repoFullName.split('/');
    const files: FileDiff[] = [];
    let page = 1;
    // GitHub paginates files up to 30 per page; fetch up to 10 pages (300 files).
    while (page <= 10) {
      const res = await this.http.get<
        Array<{
          filename: string;
          status: string;
          patch?: string;
          additions: number;
          deletions: number;
        }>
      >(`/repos/${owner}/${repo}/pulls/${event.prNumber}/files`, {
        params: { per_page: 100, page },
      });
      if (res.data.length === 0) break;
      for (const f of res.data) {
        files.push({
          path: f.filename,
          status: mapStatus(f.status),
          patch: f.patch ?? '',
          additions: f.additions,
          deletions: f.deletions,
        });
      }
      if (res.data.length < 100) break;
      page += 1;
    }
    return files;
  }

  async getFileContent(
    event: PullRequestEvent,
    path: string,
    ref?: string,
  ): Promise<string | null> {
    const [owner, repo] = event.repoFullName.split('/');
    try {
      const res = await this.http.get<{ content: string; encoding: string }>(
        `/repos/${owner}/${repo}/contents/${encodeURIComponent(path)}`,
        { params: { ref: ref ?? event.headBranch } },
      );
      if (res.data.encoding === 'base64') {
        return Buffer.from(res.data.content, 'base64').toString('utf8');
      }
      return res.data.content;
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 404) {
        return null;
      }
      throw err;
    }
  }

  async postReview(
    event: PullRequestEvent,
    result: ReviewResult,
  ): Promise<void> {
    const [owner, repo] = event.repoFullName.split('/');
    const comments =
      result.inlineComments?.map((c) => ({
        path: c.file,
        line: c.line,
        side: 'RIGHT' as const,
        body: formatInlineBody(c.severity, c.message),
      })) ?? [];

    await this.http.post(
      `/repos/${owner}/${repo}/pulls/${event.prNumber}/reviews`,
      {
        event: 'COMMENT',
        body: result.body,
        comments,
      },
    );
    logger.info(
      {
        repo: event.repoFullName,
        pr: event.prNumber,
        inline: comments.length,
      },
      'github review posted',
    );
  }

  async getRepoConfig(
    event: PullRequestEvent,
  ): Promise<Partial<RepoConfig> | null> {
    const raw = await this.getFileContent(event, '.ai-review.yml', event.headBranch);
    if (!raw) return null;
    try {
      const parsed = yaml.load(raw);
      if (parsed && typeof parsed === 'object') {
        return parsed as Partial<RepoConfig>;
      }
      return null;
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'failed to parse .ai-review.yml',
      );
      return null;
    }
  }
}

function formatInlineBody(
  severity: 'info' | 'warning' | 'critical',
  message: string,
): string {
  const emoji =
    severity === 'critical' ? '🚨' : severity === 'warning' ? '⚠️' : 'ℹ️';
  return `${emoji} **${severity.toUpperCase()}** — ${message}`;
}

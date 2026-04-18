import axios, { AxiosInstance } from 'axios';
import { createPatch } from 'diff';
import yaml from 'js-yaml';
import { config } from '../config';
import { logger } from '../utils/logger';
import { hmacSha256Hex, timingSafeCompare } from '../utils/webhook-verify';
import {
  CodeProvider,
  FileDiff,
  FileStatus,
  PullRequestEvent,
  RepoConfig,
  ReviewResult,
} from './types';

interface AzureChange {
  item: { path: string; objectId?: string; originalObjectId?: string };
  changeType: string;
}

function mapAzureChangeType(ct: string): FileStatus {
  const lower = ct.toLowerCase();
  if (lower.includes('add')) return 'added';
  if (lower.includes('delete')) return 'removed';
  if (lower.includes('rename')) return 'renamed';
  return 'modified';
}

export class AzureProvider implements CodeProvider {
  readonly name = 'azure' as const;
  private readonly http: AxiosInstance;

  constructor() {
    const auth = Buffer.from(`:${config.azure.pat}`).toString('base64');
    this.http = axios.create({
      timeout: 30_000,
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/json',
        'User-Agent': 'pr-review-agent',
      },
    });
  }

  parseWebhook(
    headers: Record<string, string>,
    body: unknown,
  ): PullRequestEvent | null {
    void headers;
    const payload = body as {
      eventType?: string;
      resource?: {
        pullRequestId: number;
        title: string;
        description?: string;
        createdBy: { uniqueName?: string; displayName?: string };
        sourceRefName: string;
        targetRefName: string;
        repository: {
          id: string;
          name: string;
          project: { name: string };
        };
      };
    };
    if (!payload.eventType || !payload.resource) return null;

    let action: PullRequestEvent['action'];
    if (payload.eventType === 'git.pullrequest.created') action = 'opened';
    else if (payload.eventType === 'git.pullrequest.updated') action = 'updated';
    else return null;

    const resource = payload.resource;
    const repoFullName = `${config.azure.org}/${resource.repository.project.name}/${resource.repository.name}`;

    return {
      provider: 'azure',
      action,
      repoFullName,
      prNumber: resource.pullRequestId,
      prTitle: resource.title,
      prDescription: resource.description ?? '',
      authorLogin:
        resource.createdBy.uniqueName ??
        resource.createdBy.displayName ??
        'unknown',
      baseBranch: stripRefs(resource.targetRefName),
      headBranch: stripRefs(resource.sourceRefName),
      raw: body,
    };
  }

  verifySignature(headers: Record<string, string>, rawBody: Buffer): boolean {
    if (config.azure.webhookSecret) {
      const sig = headers['x-azure-devops-signature'];
      if (!sig) return false;
      const expected = hmacSha256Hex(config.azure.webhookSecret, rawBody);
      return timingSafeCompare(expected, sig);
    }
    const authHeader = headers['authorization'];
    if (!authHeader) {
      logger.warn('azure webhook without AZURE_WEBHOOK_SECRET and no basic auth header');
      return true;
    }
    return authHeader.toLowerCase().startsWith('basic ');
  }

  async getDiff(event: PullRequestEvent): Promise<FileDiff[]> {
    const { project, repoId } = await this.resolveRepo(event);
    const base = this.apiBase(project, repoId);

    const prRes = await this.http.get<{
      lastMergeSourceCommit?: { commitId: string };
      lastMergeTargetCommit?: { commitId: string };
    }>(`${base}/pullRequests/${event.prNumber}?api-version=7.0`);

    const sourceCommit = prRes.data.lastMergeSourceCommit?.commitId;
    const targetCommit = prRes.data.lastMergeTargetCommit?.commitId;
    if (!sourceCommit || !targetCommit) return [];

    const iterationsRes = await this.http.get<{
      value: Array<{ id: number }>;
    }>(
      `${base}/pullRequests/${event.prNumber}/iterations?api-version=7.0`,
    );
    const lastIteration =
      iterationsRes.data.value[iterationsRes.data.value.length - 1];
    if (!lastIteration) return [];

    const changesRes = await this.http.get<{
      changeEntries: AzureChange[];
    }>(
      `${base}/pullRequests/${event.prNumber}/iterations/${lastIteration.id}/changes?api-version=7.0`,
    );

    const diffs: FileDiff[] = [];
    for (const change of changesRes.data.changeEntries ?? []) {
      const path = change.item.path;
      if (!path) continue;
      const status = mapAzureChangeType(change.changeType);

      const [oldContent, newContent] = await Promise.all([
        status === 'added'
          ? Promise.resolve('')
          : this.fetchContent(project, repoId, path, targetCommit),
        status === 'removed'
          ? Promise.resolve('')
          : this.fetchContent(project, repoId, path, sourceCommit),
      ]);

      const patch = createPatch(
        path,
        oldContent ?? '',
        newContent ?? '',
        targetCommit.slice(0, 7),
        sourceCommit.slice(0, 7),
      );
      const { additions, deletions } = countAddDel(patch);

      diffs.push({ path, status, patch, additions, deletions });
    }
    return diffs;
  }

  async getFileContent(
    event: PullRequestEvent,
    path: string,
    ref?: string,
  ): Promise<string | null> {
    const { project, repoId } = await this.resolveRepo(event);
    return this.fetchContentByBranch(
      project,
      repoId,
      path,
      ref ?? event.headBranch,
    );
  }

  async postReview(
    event: PullRequestEvent,
    result: ReviewResult,
  ): Promise<void> {
    const { project, repoId } = await this.resolveRepo(event);
    const base = this.apiBase(project, repoId);

    await this.http.post(
      `${base}/pullRequests/${event.prNumber}/threads?api-version=7.0`,
      {
        comments: [
          {
            parentCommentId: 0,
            content: result.body,
            commentType: 1,
          },
        ],
        status: 1,
      },
    );

    if (result.inlineComments) {
      for (const c of result.inlineComments) {
        await this.http.post(
          `${base}/pullRequests/${event.prNumber}/threads?api-version=7.0`,
          {
            comments: [
              {
                parentCommentId: 0,
                content: `${severityEmoji(c.severity)} **${c.severity.toUpperCase()}** — ${c.message}`,
                commentType: 1,
              },
            ],
            status: 1,
            threadContext: {
              filePath: c.file,
              rightFileStart: { line: c.line, offset: 1 },
              rightFileEnd: { line: c.line, offset: 1 },
            },
          },
        );
      }
    }
    logger.info(
      {
        repo: event.repoFullName,
        pr: event.prNumber,
        inline: result.inlineComments?.length ?? 0,
      },
      'azure review posted',
    );
  }

  async getRepoConfig(
    event: PullRequestEvent,
  ): Promise<Partial<RepoConfig> | null> {
    const raw = await this.getFileContent(event, '/.ai-review.yml', event.headBranch);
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

  private async fetchContent(
    project: string,
    repoId: string,
    path: string,
    commitId: string,
  ): Promise<string | null> {
    try {
      const res = await this.http.get<string>(
        `https://dev.azure.com/${config.azure.org}/${project}/_apis/git/repositories/${repoId}/items`,
        {
          params: {
            path,
            'versionDescriptor.version': commitId,
            'versionDescriptor.versionType': 'commit',
            'api-version': '7.0',
            $format: 'text',
          },
          responseType: 'text',
          transformResponse: (d) => d,
        },
      );
      return typeof res.data === 'string' ? res.data : String(res.data);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 404) {
        return null;
      }
      throw err;
    }
  }

  private async fetchContentByBranch(
    project: string,
    repoId: string,
    path: string,
    branch: string,
  ): Promise<string | null> {
    try {
      const res = await this.http.get<string>(
        `https://dev.azure.com/${config.azure.org}/${project}/_apis/git/repositories/${repoId}/items`,
        {
          params: {
            path,
            'versionDescriptor.version': branch,
            'versionDescriptor.versionType': 'branch',
            'api-version': '7.0',
            $format: 'text',
          },
          responseType: 'text',
          transformResponse: (d) => d,
        },
      );
      return typeof res.data === 'string' ? res.data : String(res.data);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 404) {
        return null;
      }
      throw err;
    }
  }

  private async resolveRepo(
    event: PullRequestEvent,
  ): Promise<{ project: string; repoId: string }> {
    const parts = event.repoFullName.split('/');
    if (parts.length !== 3) {
      throw new Error(`invalid azure repoFullName: ${event.repoFullName}`);
    }
    const [, project, repoName] = parts;
    const raw = event.raw as {
      resource?: { repository?: { id?: string; name?: string } };
    };
    const repoIdFromPayload = raw.resource?.repository?.id;
    if (repoIdFromPayload) {
      return { project, repoId: repoIdFromPayload };
    }
    const res = await this.http.get<{ id: string }>(
      `https://dev.azure.com/${config.azure.org}/${project}/_apis/git/repositories/${repoName}?api-version=7.0`,
    );
    return { project, repoId: res.data.id };
  }

  private apiBase(project: string, repoId: string): string {
    return `https://dev.azure.com/${config.azure.org}/${project}/_apis/git/repositories/${repoId}`;
  }
}

function stripRefs(ref: string): string {
  return ref.replace(/^refs\/heads\//, '');
}

function countAddDel(patch: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }
  return { additions, deletions };
}

function severityEmoji(s: 'info' | 'warning' | 'critical'): string {
  return s === 'critical' ? '🚨' : s === 'warning' ? '⚠️' : 'ℹ️';
}

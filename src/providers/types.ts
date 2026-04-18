export type ProviderName = 'github' | 'azure';

export type PullRequestAction = 'opened' | 'updated';

export interface PullRequestEvent {
  provider: ProviderName;
  action: PullRequestAction;
  repoFullName: string;
  prNumber: number;
  prTitle: string;
  prDescription: string;
  authorLogin: string;
  baseBranch: string;
  headBranch: string;
  raw: unknown;
}

export type FileStatus = 'added' | 'modified' | 'removed' | 'renamed';

export interface FileDiff {
  path: string;
  status: FileStatus;
  patch: string;
  additions: number;
  deletions: number;
}

export type Severity = 'info' | 'warning' | 'critical';

export interface InlineComment {
  file: string;
  line: number;
  severity: Severity;
  message: string;
}

export interface ReviewResult {
  body: string;
  inlineComments?: InlineComment[];
}

export interface RepoConfig {
  max_reviews_per_pr: number;
  max_tokens: number;
  language: string;
  inline_comments: boolean;
  min_severity: Severity;
  ignore: string[];
  focus: string[];
}

export interface CodeProvider {
  name: ProviderName;
  parseWebhook(headers: Record<string, string>, body: unknown): PullRequestEvent | null;
  verifySignature(headers: Record<string, string>, rawBody: Buffer): boolean;
  getDiff(event: PullRequestEvent): Promise<FileDiff[]>;
  getFileContent(event: PullRequestEvent, path: string, ref?: string): Promise<string | null>;
  postReview(event: PullRequestEvent, result: ReviewResult): Promise<void>;
  getRepoConfig(event: PullRequestEvent): Promise<Partial<RepoConfig> | null>;
}

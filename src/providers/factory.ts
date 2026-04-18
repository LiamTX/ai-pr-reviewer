import { config } from '../config';
import { AzureProvider } from './azure';
import { GithubProvider } from './github';
import { CodeProvider, ProviderName } from './types';

let githubInstance: GithubProvider | null = null;
let azureInstance: AzureProvider | null = null;

export function getProvider(name: ProviderName): CodeProvider {
  if (name === 'github') {
    if (!githubInstance) githubInstance = new GithubProvider();
    return githubInstance;
  }
  if (!azureInstance) azureInstance = new AzureProvider();
  return azureInstance;
}

export function getConfiguredProvider(): CodeProvider {
  return getProvider(config.codeProvider);
}

export function detectProvider(
  headers: Record<string, string>,
  body: unknown,
): CodeProvider | null {
  if (headers['x-github-event']) return getProvider('github');

  const maybeBody = body as { eventType?: string } | null;
  if (maybeBody && typeof maybeBody.eventType === 'string') {
    if (maybeBody.eventType.startsWith('git.pullrequest')) {
      return getProvider('azure');
    }
  }
  if (
    headers['x-vss-activityid'] ||
    headers['x-vss-subscriptionid'] ||
    headers['x-azure-devops-signature']
  ) {
    return getProvider('azure');
  }
  return null;
}

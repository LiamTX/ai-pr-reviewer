import {
  FileDiff,
  PullRequestEvent,
  RepoConfig,
} from '../providers/types';

const MAX_PATCH_CHARS = 12_000;

export function buildPrompt(
  event: PullRequestEvent,
  diffs: FileDiff[],
  config: RepoConfig,
): string {
  const parts: string[] = [];

  parts.push(
    'Você é um code reviewer sênior. Analise o diff do Pull Request abaixo e aponte apenas problemas realmente relevantes.',
  );
  parts.push(`Responda no idioma: ${config.language}.`);
  parts.push(
    `Severidade mínima a considerar: ${config.min_severity}. Ignore observações abaixo dessa severidade.`,
  );

  if (config.focus.length > 0) {
    parts.push('Regras de foco obrigatórias:');
    for (const rule of config.focus) {
      parts.push(`- ${rule}`);
    }
  }

  parts.push('---');
  parts.push(`PR: ${event.prTitle}`);
  parts.push(`Autor: ${event.authorLogin}`);
  parts.push(`Branches: ${event.headBranch} -> ${event.baseBranch}`);
  if (event.prDescription) {
    parts.push(`Descrição:\n${truncate(event.prDescription, 2000)}`);
  }
  parts.push('---');
  parts.push('Diff dos arquivos alterados:');

  for (const d of diffs) {
    parts.push(`### File: ${d.path} (${d.status}, +${d.additions}/-${d.deletions})`);
    parts.push('```diff');
    parts.push(truncate(d.patch, MAX_PATCH_CHARS));
    parts.push('```');
  }

  parts.push('---');
  if (config.inline_comments) {
    parts.push(
      'Formato de resposta: responda APENAS com um array JSON válido, sem markdown, sem texto antes ou depois.',
    );
    parts.push(
      'Schema: [{ "file": string, "line": number, "severity": "info" | "warning" | "critical", "message": string }]',
    );
    parts.push(
      'Use números de linha do lado direito do diff (linhas adicionadas/modificadas). Se não houver problemas, retorne [].',
    );
  } else {
    parts.push(
      'Formato de resposta: markdown. Use uma seção por arquivo. Prefixe cada apontamento com um emoji de severidade:',
    );
    parts.push('- 🚨 critical\n- ⚠️ warning\n- ℹ️ info');
    parts.push('Se não houver problemas relevantes, responda "Sem apontamentos.".');
  }

  return parts.join('\n\n');
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n... [truncated]`;
}

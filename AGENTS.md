# AGENTS.md — PR Review Agent

Documentação central do projeto. Lê isto antes de mexer em qualquer coisa.

---

## 1. Visão geral

Serviço TypeScript que recebe webhooks de Pull Request do **GitHub** e do **Azure DevOps**, enfileira jobs de análise em memória, chama um LLM (**Anthropic** ou **OpenAI**) para revisar o diff, e posta o resultado como comentário no PR.

Os providers (GitHub/Azure) e os clients de LLM (Anthropic/OpenAI) são intercambiáveis via factory e configuração por variável de ambiente. A configuração pode ainda ser sobrescrita por repositório através de um arquivo `.ai-review.yml` na raiz do repositório analisado.

### Fluxo

```
                 ┌────────────────────────────────────────────────────────┐
                 │                                                        │
  ┌────────┐     │    ┌───────────┐   ┌──────────┐   ┌────────────────┐   │    ┌───────────┐
  │ GitHub │────▶│    │  Webhook  │   │   Fila   │   │    Worker      │   │    │    LLM    │
  │ Azure  │────▶│────│  /webhook │──▶│ in-memory│──▶│  (analyzer)    │──▶│───▶│ Anthropic │
  └────────┘     │    │           │   │          │   │                │   │    │  OpenAI   │
                 │    │ verify +  │   │ concurrency  │ diff + config  │   │    └─────┬─────┘
                 │    │ parse +   │   │ retry    │   │ + rate limit   │   │          │
                 │    │ enqueue   │   │          │   │ + prompt       │   │          │
                 │    └───────────┘   └──────────┘   └────────────────┘   │          │
                 │                                                        │          │
                 │                                ┌─────────────────┐     │          │
                 │                                │  Posta review   │◀────┼──────────┘
                 │                                │  no PR (API)    │     │
                 │                                └─────────────────┘     │
                 │                                                        │
                 └────────────────────────────────────────────────────────┘
```

---

## 2. Arquitetura e estrutura de pastas

```
ai-pr-reviewer/
├── src/
│   ├── server.ts              # Entrypoint, servidor Express
│   ├── config.ts              # Carrega e valida variáveis de ambiente (envalid)
│   │
│   ├── queue/
│   │   ├── types.ts           # Interface genérica da fila (QueueInterface<T>, Job<T>)
│   │   └── in-memory.ts       # Fila in-memory com concorrência e retry
│   │
│   ├── providers/
│   │   ├── types.ts           # Interfaces comuns: CodeProvider, PullRequestEvent, etc.
│   │   ├── factory.ts         # Detecta e instancia o provider correto
│   │   ├── github.ts          # Webhook parse, HMAC-SHA256, API REST do GitHub
│   │   └── azure.ts           # Webhook parse, verificação, API do Azure DevOps
│   │
│   ├── llm/
│   │   ├── types.ts           # Interface LLMClient
│   │   ├── factory.ts         # Retorna o client certo conforme LLM_PROVIDER
│   │   ├── anthropic.ts       # Client da API Anthropic (Messages)
│   │   └── openai.ts          # Client da API OpenAI (Chat Completions)
│   │
│   ├── reviewer/
│   │   ├── prompt.ts          # Monta o prompt com diff + configuração do repo
│   │   ├── analyzer.ts        # Orquestra: diff → prompt → LLM → posta
│   │   └── rate-limiter.ts    # Contador in-memory de reviews por PR
│   │
│   └── utils/
│       ├── logger.ts          # Pino (JSON estruturado, pretty em dev)
│       └── webhook-verify.ts  # Helpers HMAC e timing-safe compare
│
├── .env.example
├── .gitignore
├── AGENTS.md                  # Este arquivo
├── Dockerfile
├── package.json
├── tsconfig.json
└── README.md
```

**Responsabilidades por pasta**

| Pasta | Papel |
|-------|-------|
| `queue/` | Fila abstrata e implementação in-memory. Desacoplada do domínio para permitir trocar por Redis/BullMQ futuramente. |
| `providers/` | Tudo que fala com GitHub/Azure. Webhook, verificação de assinatura, API de diff, postagem de review, leitura de arquivo. |
| `llm/` | Tudo que fala com LLM. Única função pública: `review(prompt, maxTokens)`. |
| `reviewer/` | Lógica de orquestração que é **independente** de provider e de LLM. Depende só das interfaces. |
| `utils/` | Utilitários sem dependência de domínio. |

---

## 3. Stack tecnológica

### Runtime e linguagem

- **Node.js** `>= 20` — para `fetch` nativo, `crypto.timingSafeEqual`, e ESM moderno.
- **TypeScript** em `strict` mode — pega bug antes de rodar.

### Dependências de produção

| Pacote | Motivo |
|--------|--------|
| `express` | Servidor HTTP. Simples, estável, maduro. |
| `axios` | HTTP client para APIs externas (GitHub, Azure, LLMs). Interceptors e timeouts tornam retry e logging simples. |
| `pino` | Logger JSON estruturado, rápido, com níveis. |
| `envalid` | Valida e tipa `process.env` na inicialização. Falha rápido se faltar variável obrigatória. |
| `js-yaml` | Parse do `.ai-review.yml`. Padrão de mercado, seguro com `safeLoad`/`load`. |
| `minimatch` | Matching de globs para o campo `ignore` do `.ai-review.yml`. É a mesma lib que o npm usa. |
| `uuid` | IDs únicos para jobs na fila. |

### Dependências de desenvolvimento

| Pacote | Motivo |
|--------|--------|
| `typescript` | Compilador. |
| `tsx` | Roda arquivos `.ts` sem build intermediário. Substitui `ts-node`. |
| `nodemon` | Hot reload em dev. |
| `eslint` | Linting. |
| `pino-pretty` | Formata logs do pino em dev para leitura humana. |
| `@types/express` | Tipos do Express. |
| `@types/node` | Tipos do Node. |
| `@types/js-yaml` | Tipos do js-yaml. |
| `@types/uuid` | Tipos do uuid. |

> **Testes** ficam fora do escopo da v1. Serão adicionados (provavelmente vitest) na v2.

---

## 4. Variáveis de ambiente

Todas as variáveis são validadas na inicialização por `src/config.ts`. Se alguma obrigatória faltar, o processo falha antes de abrir porta.

### Servidor

| Variável | Tipo | Default | Obrigatória | Descrição |
|----------|------|---------|-------------|-----------|
| `PORT` | number | `3000` | não | Porta HTTP do servidor. |
| `NODE_ENV` | string | `development` | não | `development` \| `production` \| `test`. |
| `LOG_LEVEL` | string | `info` | não | Nível do pino: `trace` \| `debug` \| `info` \| `warn` \| `error`. |

### Code Provider

| Variável | Tipo | Default | Obrigatória | Descrição |
|----------|------|---------|-------------|-----------|
| `CODE_PROVIDER` | enum | — | sim | `github` ou `azure`. |
| `GITHUB_TOKEN` | string | — | se `CODE_PROVIDER=github` | PAT ou GitHub App token com permissão de escrita em PR. |
| `GITHUB_WEBHOOK_SECRET` | string | — | se `CODE_PROVIDER=github` | Segredo do webhook para validar HMAC. |
| `AZURE_PAT` | string | — | se `CODE_PROVIDER=azure` | Personal Access Token do Azure DevOps. |
| `AZURE_ORG` | string | — | se `CODE_PROVIDER=azure` | Nome da organização Azure DevOps. |
| `AZURE_WEBHOOK_SECRET` | string | — | não | Segredo compartilhado para HMAC opcional. Sem isso, usa Basic auth enviado pelo Azure. |

### LLM Provider

| Variável | Tipo | Default | Obrigatória | Descrição |
|----------|------|---------|-------------|-----------|
| `LLM_PROVIDER` | enum | — | sim | `anthropic` ou `openai`. |
| `ANTHROPIC_API_KEY` | string | — | se `LLM_PROVIDER=anthropic` | Chave de API do Anthropic. |
| `ANTHROPIC_MODEL` | string | `claude-opus-4-7` | não | ID do modelo Anthropic. |
| `OPENAI_API_KEY` | string | — | se `LLM_PROVIDER=openai` | Chave de API da OpenAI. |
| `OPENAI_MODEL` | string | `gpt-4o` | não | ID do modelo OpenAI. |

### Fila e limites

| Variável | Tipo | Default | Obrigatória | Descrição |
|----------|------|---------|-------------|-----------|
| `QUEUE_CONCURRENCY` | number | `2` | não | Máximo de jobs processados em paralelo. |
| `QUEUE_MAX_RETRIES` | number | `3` | não | Tentativas por job antes de desistir. |
| `MAX_REVIEWS_PER_PR` | number | `3` | não | Limite default de reviews por PR (pode ser sobrescrito por `.ai-review.yml`). |
| `MAX_TOKENS` | number | `4096` | não | Limite default de tokens na resposta do LLM. |

---

## 5. Configuração por repositório (`.ai-review.yml`)

Cada repositório pode ter um arquivo `.ai-review.yml` na raiz. Antes de cada análise, o agente busca esse arquivo via API do provider; se não existir ou não puder ser lido, usa os defaults das variáveis de ambiente.

### Schema completo

```yaml
# Máximo de reviews que o agente fará neste PR. Depois disso, os webhooks são ignorados.
# Default: env MAX_REVIEWS_PER_PR
max_reviews_per_pr: 3

# Limite de tokens na resposta do LLM.
# Default: env MAX_TOKENS
max_tokens: 4096

# Idioma da resposta do LLM.
# Valores comuns: pt-br, en
# Default: pt-br
language: pt-br

# Se true, pede que o LLM retorne JSON estruturado com comentários inline.
# Se false, pede um comentário único de resumo geral no PR.
# Default: true
inline_comments: true

# Severidade mínima para incluir no review.
# Valores: info | warning | critical
# Default: warning
min_severity: warning

# Globs de arquivos a ignorar (usa minimatch).
# Default: []
ignore:
  - "**/*.lock"
  - "**/dist/**"
  - "**/node_modules/**"
  - "**/*.min.js"

# Instruções extras injetadas no prompt do LLM.
# Default: []
focus:
  - "Verificar tratamento de erros e edge cases"
  - "Apontar problemas de segurança (XSS, SQLi, secrets expostos)"
  - "Sinalizar código morto ou duplicado"
```

---

## 6. Interfaces e contratos

Os contratos entre módulos são definidos em arquivos `types.ts`. O resto do código depende **apenas das interfaces**, nunca de implementações concretas.

### `src/providers/types.ts`

```ts
export type ProviderName = 'github' | 'azure';

export interface PullRequestEvent {
  provider: ProviderName;
  action: 'opened' | 'updated';
  repoFullName: string;      // "owner/repo" (github) ou "org/project/repo" (azure)
  prNumber: number;
  prTitle: string;
  prDescription: string;
  authorLogin: string;
  baseBranch: string;
  headBranch: string;
  raw: unknown;              // Payload bruto para uso específico do provider
}

export interface FileDiff {
  path: string;
  status: 'added' | 'modified' | 'removed' | 'renamed';
  patch: string;             // Unified diff
  additions: number;
  deletions: number;
}

export interface InlineComment {
  file: string;
  line: number;
  severity: 'info' | 'warning' | 'critical';
  message: string;
}

export interface ReviewResult {
  body: string;              // Resumo geral em markdown
  inlineComments?: InlineComment[];
}

export interface RepoConfig {
  max_reviews_per_pr: number;
  max_tokens: number;
  language: string;
  inline_comments: boolean;
  min_severity: 'info' | 'warning' | 'critical';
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
```

### `src/llm/types.ts`

```ts
export interface LLMClient {
  review(prompt: string, maxTokens: number): Promise<string>;
}
```

### `src/queue/types.ts`

```ts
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
```

---

## 7. Fluxo detalhado do webhook ao review

### 7.1 Entrada do webhook

```
POST /webhook
  ↓
1. Middleware express.raw captura o corpo bruto (Buffer) em req.rawBody
2. detectProvider(headers) → escolhe github | azure | null
3. Se null → 400 "unknown provider"
4. provider.verifySignature(headers, rawBody) → se false, 401
5. JSON.parse(rawBody) → body
6. provider.parseWebhook(headers, body) → PullRequestEvent | null
7. Se null → 204 "evento ignorado"
8. Se action ∉ { opened, updated } → 204
9. queue.add({ provider: provider.name, event })
10. 202 Accepted
```

### 7.2 Worker

```
analyzer.run(job)
  ├─ event = job.data.event
  ├─ provider = getProvider(job.data.provider)
  │
  ├─ partial = await provider.getRepoConfig(event)
  ├─ config = mergeWithDefaults(partial)
  │
  ├─ key = `${event.provider}:${event.repoFullName}:${event.prNumber}`
  ├─ if (!rateLimiter.isAllowed(key, config.max_reviews_per_pr))
  │     log "rate limited"; return
  │
  ├─ diff = await provider.getDiff(event)
  ├─ diff = filterIgnored(diff, config.ignore)
  ├─ if (diff empty) log "nothing to review"; return
  │
  ├─ prompt = buildPrompt(event, diff, config)
  ├─ raw = await llm.review(prompt, config.max_tokens)
  ├─ result = parseLLMResponse(raw, config.inline_comments)
  │
  ├─ await provider.postReview(event, result)
  └─ rateLimiter.increment(key)
```

Se qualquer passo lança, o job volta à fila até `QUEUE_MAX_RETRIES`.

---

## 8. Detalhes dos webhooks

### GitHub

- **Header de identificação**: `X-GitHub-Event: pull_request`
- **Actions relevantes**: `opened`, `synchronize` (mapeado para `updated`)
- **Verificação**: HMAC-SHA256 do corpo bruto com `GITHUB_WEBHOOK_SECRET`. Comparar com `X-Hub-Signature-256` (`sha256=...`) usando `crypto.timingSafeEqual`.
- **API de diff**: `GET https://api.github.com/repos/{owner}/{repo}/pulls/{n}/files`
- **API de review**: `POST https://api.github.com/repos/{owner}/{repo}/pulls/{n}/reviews`
  - Para review apenas de resumo: `{ event: "COMMENT", body }`.
  - Para comentários inline: `{ event: "COMMENT", body, comments: [{ path, line, body, side }] }`.
- **API de arquivo**: `GET https://api.github.com/repos/{owner}/{repo}/contents/{path}?ref={branch}` → body retorna `content` base64.
- **Auth**: `Authorization: Bearer ${GITHUB_TOKEN}`, header `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`.

### Azure DevOps

- **Header de identificação**: presença de `X-VSS-*` / `X-Azure-DevOps-*` ou campo `eventType` no corpo.
- **Eventos relevantes**: `git.pullrequest.created`, `git.pullrequest.updated`.
- **Verificação**:
  - Default: Azure DevOps Service Hooks enviam `Authorization: Basic <base64(user:pass)>`. Configure user/pass no Azure e compare com valor esperado (armazenado em env — opcional para v1; se ausente, aceita).
  - Alternativa: HMAC se `AZURE_WEBHOOK_SECRET` definido.
- **API de diff**: precisa compor a partir de:
  - `GET /{org}/{project}/_apis/git/repositories/{repoId}/pullRequests/{prId}/iterations?api-version=7.0`
  - `GET /{org}/{project}/_apis/git/repositories/{repoId}/pullRequests/{prId}/iterations/{iterId}/changes?api-version=7.0`
  - Para cada arquivo alterado, buscar conteúdo antes/depois e produzir patch unified.
- **API de review**: `POST /{org}/{project}/_apis/git/repositories/{repoId}/pullRequests/{prId}/threads?api-version=7.0` com `{ comments: [{ parentCommentId: 0, content, commentType: 1 }], status: 1 }`.
- **API de arquivo**: `GET /{org}/{project}/_apis/git/repositories/{repoId}/items?path={path}&versionDescriptor.version={branch}&api-version=7.0`.
- **Auth**: `Authorization: Basic base64(":${AZURE_PAT}")`.

---

## 9. Construção do prompt

`src/reviewer/prompt.ts` exporta `buildPrompt(event, diff, config)` retornando uma string. Estrutura:

1. **Papel**: "Você é um code reviewer sênior. Analise o diff abaixo apontando apenas problemas relevantes."
2. **Idioma**: "Responda em `{config.language}`."
3. **Severidade mínima**: "Ignore problemas abaixo de `{config.min_severity}`."
4. **Regras de foco** (se `config.focus` não vazio): lista em bullets.
5. **Contexto do PR**: título, descrição, branches, autor.
6. **Diff**: cada arquivo em bloco próprio:
   ```
   ### File: {path} ({status})
   ```diff
   {patch}
   ```
   ```
7. **Contrato de saída**:
   - Se `inline_comments: true`: "Responda APENAS um array JSON válido. Schema: `[{ file, line, severity, message }]`. Sem texto fora do JSON."
   - Se `inline_comments: false`: "Responda em markdown, com seções por arquivo. Use emojis de severidade." (⚠️ warning, ℹ️ info, 🚨 critical).

O parser em `analyzer.ts` tenta `JSON.parse` quando `inline_comments: true`; se falhar, cai para modo texto e posta como resumo.

---

## 10. Fila in-memory

Implementação em `src/queue/in-memory.ts`.

- **Estruturas**: `pending: Job<T>[]`, `processing: Set<string>` (ids em execução).
- **`add(data)`**: cria `Job` com `id = uuid()`, `retries = 0`, empurra para `pending`, chama `pump()`.
- **`pump()`**:
  - Enquanto `processing.size < concurrency` e `pending.length > 0`:
    - Tira o primeiro job de `pending`.
    - Adiciona `id` em `processing`.
    - Executa `handler(job)` em `Promise`:
      - sucesso → remove de `processing`, chama `pump()`.
      - erro → log de warn com `job.id` e `err.message`; se `retries < maxRetries`, `retries++` e re-insere em `pending` com `setTimeout(pump, 2^retries * 1000)` (backoff exponencial); senão log error e descarta.
- **`stats()`**: `{ pending: pending.length, processing: processing.size }`.

**Trade-off**: se o processo morre, jobs pendentes são perdidos. Aceitável para v1. A migração para fila persistente (Redis/BullMQ) só precisa trocar a implementação — a interface `QueueInterface<T>` não muda.

---

## 11. Rate limiter in-memory

Implementação em `src/reviewer/rate-limiter.ts`.

- Estrutura: `Map<string, number>`.
- Chave: `${provider}:${repoFullName}:${prNumber}`.
- `isAllowed(key, max)`: `(counter.get(key) ?? 0) < max`.
- `increment(key)`: `counter.set(key, (counter.get(key) ?? 0) + 1)` — chamado **apenas depois** de postar com sucesso.
- Reset em restart do processo — aceitável para v1.

---

## 12. Scripts npm

| Script | Comando | Uso |
|--------|---------|-----|
| `dev` | `nodemon --watch src --ext ts --exec tsx src/server.ts` | Dev com hot reload. |
| `build` | `tsc` | Compila para `dist/`. |
| `start` | `node dist/server.js` | Roda o build em produção. |
| `lint` | `eslint src --ext .ts` | Linting. |

> `test` não está incluído na v1.

---

## 13. Docker

`Dockerfile` multi-stage:

```dockerfile
# ---- build ----
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- runtime ----
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
EXPOSE 3000
CMD ["node", "dist/server.js"]
```

Subir:

```bash
docker build -t pr-review-agent .
docker run --env-file .env -p 3000:3000 pr-review-agent
```

Para `docker-compose`, um arquivo mínimo:

```yaml
services:
  agent:
    build: .
    env_file: .env
    ports:
      - "3000:3000"
    restart: unless-stopped
```

---

## 14. Padrões de código

- **Factory pattern** para providers e LLMs. O resto do código chama apenas a fábrica.
- **Interfaces para todo contrato** entre módulos. Nada importa implementação concreta de outra camada.
- **Funções puras** sempre que der; classes só quando há estado (fila, rate limiter).
- **Error handling**:
  - No worker: `try/catch` em volta de cada etapa, com `logger.error` incluindo `jobId` e `prNumber`. Rethrow se quiser que a fila faça retry; log-and-swallow quando o erro é permanente (ex.: PR fechado).
  - Em rotas HTTP: handler assíncrono sempre envolto em try/catch; nunca deixar promise sem catch.
- **Sem estado global mutável**, exceto `queue` e `rateLimiter` que são injetados no `analyzer` via closure/param.
- **Sem banco de dados** nesta versão. Persistência fica para v2.
- **Sem segredos em log**. Tokens não aparecem em mensagens de erro — o logger tem uma lista de redação.
- **Documentação em pt-br**, código e identificadores em inglês padrão.

---

## Como rodar em dev

```bash
npm install
cp .env.example .env
# Preencher as variáveis do provider e do LLM escolhidos
npm run dev
```

Endpoints:

- `POST /webhook` — recebe webhook.
- `GET /health` — `{ status, uptime, queue: { pending, processing } }`.

Para testar localmente sem GitHub/Azure, usar `ngrok http 3000` e apontar o webhook para a URL pública.

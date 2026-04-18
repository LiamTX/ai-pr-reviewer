# pr-review-agent

Agente que revisa **Pull Requests automaticamente usando LLM**. Recebe webhook do GitHub ou Azure DevOps, pede ao Anthropic (Claude) ou OpenAI (GPT) para analisar o diff, e posta o review como comentário no próprio PR.

- 🔌 **Providers intercambiáveis**: GitHub ou Azure DevOps.
- 🧠 **LLMs intercambiáveis**: Anthropic (`claude-opus-4-7` default) ou OpenAI (`gpt-4o` default).
- ⚙️ **Config por repositório**: arquivo `.ai-review.yml` na raiz do repo sobrescreve defaults.
- 💬 **Comentários inline ou resumo**: configurável.
- 🛡️ **Assinatura HMAC** verificada em todo webhook.
- 🚦 **Rate limit por PR** — evita gastar tokens em re-reviews infinitos.
- 📦 **Zero banco de dados** — fila e rate limiter in-memory (v1).

---

## Sumário

1. [Como funciona](#como-funciona)
2. [Requisitos](#requisitos)
3. [Instalação e execução](#instalação-e-execução)
4. [Configuração](#configuração)
   - [Variáveis de ambiente](#variáveis-de-ambiente)
   - [Webhook do GitHub](#webhook-do-github)
   - [Webhook do Azure DevOps](#webhook-do-azure-devops)
   - [Arquivo `.ai-review.yml` por repositório](#arquivo-ai-reviewyml-por-repositório)
5. [Endpoints](#endpoints)
6. [Rodar com Docker](#rodar-com-docker)
7. [Troubleshooting](#troubleshooting)
8. [Arquitetura e documentação completa](#arquitetura-e-documentação-completa)

---

## Como funciona

```
┌──────────────┐   webhook   ┌──────────────────────┐
│  GitHub /    │────────────▶│  POST /webhook       │
│  Azure PR    │             │  - detecta provider  │
└──────────────┘             │  - verifica HMAC     │
                             │  - parse do payload  │
                             │  - enfileira job     │
                             │  - responde 202      │
                             └──────────┬───────────┘
                                        │
                                        ▼
                             ┌──────────────────────┐
                             │  Fila in-memory      │
                             │  (concorrência N)    │
                             └──────────┬───────────┘
                                        │
                                        ▼
                             ┌──────────────────────┐
                             │  Worker (analyzer)   │
                             │  1. Lê .ai-review.yml│
                             │  2. Checa rate limit │
                             │  3. Busca diff       │
                             │  4. Filtra ignorados │
                             │  5. Monta prompt     │
                             │  6. Chama LLM        │
                             │  7. Posta review     │
                             └──────────┬───────────┘
                                        │
                                        ▼
                             ┌──────────────────────┐
                             │  Comentário no PR    │
                             └──────────────────────┘
```

Eventos relevantes:

- **GitHub**: `pull_request` com action `opened` ou `synchronize`.
- **Azure DevOps**: `git.pullrequest.created` ou `git.pullrequest.updated`.

Todo outro evento retorna `204` e é ignorado.

---

## Requisitos

- Node.js **>= 20**
- npm (ou pnpm/yarn, à vontade)
- Um token do provider escolhido:
  - GitHub: Personal Access Token com escopo `repo` (ou GitHub App token), **+** um segredo compartilhado do webhook.
  - Azure DevOps: Personal Access Token com permissão `Code (read & write)` e `Pull Request Threads (read & write)`.
- Uma chave de API do LLM escolhido (Anthropic **ou** OpenAI).

---

## Instalação e execução

```bash
git clone <repo> ai-pr-reviewer
cd ai-pr-reviewer

npm install
cp .env.example .env
# edite .env preenchendo o provider e o LLM escolhidos

npm run dev
```

Saída esperada:

```
[22:14:00] INFO: pr-review-agent listening
    port: 3000
    provider: "github"
    llm: "anthropic"
    nodeEnv: "development"
```

Scripts disponíveis:

| Comando | O que faz |
|---------|-----------|
| `npm run dev` | Roda com hot reload (nodemon + tsx). |
| `npm run build` | Compila para `dist/`. |
| `npm start` | Roda o build compilado. |
| `npm run lint` | ESLint sobre `src/`. |

---

## Configuração

### Variáveis de ambiente

Todas as variáveis são validadas na inicialização. Se faltar qualquer obrigatória, o processo falha antes de abrir a porta.

#### Servidor

| Variável | Obrigatória | Default | Descrição |
|----------|-------------|---------|-----------|
| `PORT` | não | `3000` | Porta HTTP. |
| `NODE_ENV` | não | `development` | `development` \| `production` \| `test`. |
| `LOG_LEVEL` | não | `info` | `trace` \| `debug` \| `info` \| `warn` \| `error` \| `fatal`. |

#### Escolha do Code Provider

```dotenv
CODE_PROVIDER=github   # ou: azure
```

**Se `CODE_PROVIDER=github`:**

| Variável | Obrigatória | Descrição |
|----------|-------------|-----------|
| `GITHUB_TOKEN` | sim | PAT com escopo `repo` ou token de GitHub App. |
| `GITHUB_WEBHOOK_SECRET` | sim | Segredo compartilhado configurado no webhook do GitHub. |

**Se `CODE_PROVIDER=azure`:**

| Variável | Obrigatória | Descrição |
|----------|-------------|-----------|
| `AZURE_PAT` | sim | Personal Access Token com permissões de Code + PR Threads. |
| `AZURE_ORG` | sim | Nome da organização no Azure DevOps. |
| `AZURE_WEBHOOK_SECRET` | não | Se definido, valida HMAC-SHA256. Se vazio, confia no `Authorization: Basic` enviado pelo Azure. |

#### Escolha do LLM Provider

```dotenv
LLM_PROVIDER=anthropic   # ou: openai
```

**Se `LLM_PROVIDER=anthropic`:**

| Variável | Obrigatória | Default | Descrição |
|----------|-------------|---------|-----------|
| `ANTHROPIC_API_KEY` | sim | — | Chave da API Anthropic. |
| `ANTHROPIC_MODEL` | não | `claude-opus-4-7` | ID do modelo. |

**Se `LLM_PROVIDER=openai`:**

| Variável | Obrigatória | Default | Descrição |
|----------|-------------|---------|-----------|
| `OPENAI_API_KEY` | sim | — | Chave da API OpenAI. |
| `OPENAI_MODEL` | não | `gpt-4o` | ID do modelo. |

#### Fila e limites

| Variável | Default | Descrição |
|----------|---------|-----------|
| `QUEUE_CONCURRENCY` | `2` | Jobs em paralelo. |
| `QUEUE_MAX_RETRIES` | `3` | Tentativas por job antes de descartar. |
| `MAX_REVIEWS_PER_PR` | `3` | Reviews máximos por PR (override via `.ai-review.yml`). |
| `MAX_TOKENS` | `4096` | Limite default de tokens na resposta do LLM. |

---

### Configuração completa no GitHub

O agente tem **dois lados** para configurar no GitHub:

- **Entrada**: webhook que o GitHub envia ao agente quando um PR é aberto/atualizado.
- **Saída**: chamadas de API que o agente faz ao GitHub para buscar diff, ler `.ai-review.yml` e postar o review.

Ambos os lados precisam de credenciais separadas: o **webhook secret** (valida a entrada) e o **token** (autentica a saída).

#### Passo 1 — Criar o token de saída (`GITHUB_TOKEN`)

Você tem duas opções. Escolha uma.

**Opção A — Personal Access Token (mais rápido)**

1. Vá em **GitHub → Settings → Developer settings → Personal access tokens**.
2. Escolha **Fine-grained tokens** (recomendado) ou **Tokens (classic)**.
3. Permissões necessárias:
   - **Fine-grained**: no repositório alvo (ou toda a org), dê acesso a:
     - `Contents` → **Read-only** (para ler `.ai-review.yml` e arquivos).
     - `Pull requests` → **Read and write** (para listar arquivos do PR e postar review).
     - `Metadata` → **Read-only** (sempre obrigatório).
   - **Classic**: escopo `repo` (inclui tudo que precisamos).
4. Gere e copie o token. Cole em `.env` como `GITHUB_TOKEN=...`.

**Opção B — GitHub App (recomendado para produção)**

1. **Organization Settings → Developer settings → GitHub Apps → New GitHub App**.
2. Permissões (Repository):
   - `Contents`: **Read-only**
   - `Pull requests`: **Read and write**
   - `Metadata`: **Read-only** (default)
3. Subscribe to events: **Pull request**.
4. Onde instalar: a própria org.
5. Após criar, **Install App** nos repositórios desejados.
6. Gere uma **private key** (`.pem`) e use-a para emitir **installation access tokens** (validade 1h). Esses tokens vão no `GITHUB_TOKEN` (em produção, renove programaticamente).

#### Passo 2 — Criar o webhook secret (`GITHUB_WEBHOOK_SECRET`)

Gere um segredo aleatório forte:

```bash
openssl rand -hex 32
```

Cole em `.env` como `GITHUB_WEBHOOK_SECRET=...`. Esse valor precisa bater com o que você vai configurar no webhook.

#### Passo 3 — Criar o webhook (entrada)

Para cada repositório que você quer revisar:

1. **Repo → Settings → Webhooks → Add webhook**.
2. Preencha:

   | Campo | Valor |
   |-------|-------|
   | **Payload URL** | `https://SEU-HOST/webhook` |
   | **Content type** | `application/json` |
   | **Secret** | o mesmo valor de `GITHUB_WEBHOOK_SECRET` |
   | **SSL verification** | **Enable** (deixe ligado) |
   | **Which events** | *Let me select individual events* → marque **apenas Pull requests** |
   | **Active** | ✅ |

3. Salve. O GitHub envia um `ping`; o agente responde `204` (ping não é `pull_request`). Isso é esperado.
4. Abra um PR de teste — o webhook deve aparecer verde em **Recent Deliveries** com status `202`.

#### Resumo — GitHub em `.env`

```dotenv
CODE_PROVIDER=github
GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
GITHUB_WEBHOOK_SECRET=ed6d7dce8f...   # openssl rand -hex 32
```

O agente aceita apenas as actions `opened` e `synchronize`. Qualquer outra é respondida com `204`.

---

### Configuração completa no Azure DevOps

Mesma ideia do GitHub: dois lados.

- **Entrada**: service hooks do Azure chamam `/webhook` quando um PR é criado/atualizado.
- **Saída**: agente chama a API REST do Azure DevOps para ler diff, ler `.ai-review.yml` e postar thread no PR.

#### Passo 1 — Criar o PAT de saída (`AZURE_PAT`)

1. Vá em **`https://dev.azure.com/{ORG}/_usersSettings/tokens`** (User settings → Personal access tokens).
2. **New Token**.
3. Preencha:
   - **Name**: `pr-review-agent`
   - **Organization**: a sua (ou *All accessible*)
   - **Expiration**: 90 dias (renove programaticamente em produção)
   - **Scopes**: clique em **Custom defined** e marque:
     - **Code**: **Read & write**
     - **Pull Request Threads**: **Read & write**
4. **Create**, copie o token (é mostrado uma única vez).
5. Cole em `.env`:

```dotenv
AZURE_PAT=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
AZURE_ORG=minha-organizacao
```

> O agente autentica as chamadas de saída com `Authorization: Basic base64(":${AZURE_PAT}")`.

#### Passo 2 — (Opcional) Criar o HMAC secret (`AZURE_WEBHOOK_SECRET`)

O Azure DevOps **não envia HMAC por padrão** — usa Basic auth. Se você quiser verificação HMAC (mais segura), gere:

```bash
openssl rand -hex 32
```

Cole em `.env` como `AZURE_WEBHOOK_SECRET=...` e configure um proxy/gateway que adicione o header `X-Azure-DevOps-Signature: <hmac-sha256-hex>` antes do webhook chegar ao agente. Se **não** definir essa variável, o agente aceita qualquer `Authorization: Basic` enviado pelo Azure — menos seguro, mas funciona no setup default.

#### Passo 3 — Criar os service hooks (entrada)

Service hooks no Azure DevOps são por **projeto** (não por repo). Precisamos de **duas subscriptions** — uma para `created`, outra para `updated`.

**Subscription 1 — Pull request created**

1. **Project Settings → Service hooks → Create subscription**.
2. **Service**: **Web Hooks** → *Next*.
3. **Trigger on this type of event**: **Pull request created** → *Next*.
4. Filtros (opcional): selecione o repo específico se quiser limitar.
5. **Action → Web Hooks**:

   | Campo | Valor |
   |-------|-------|
   | **URL** | `https://SEU-HOST/webhook` |
   | **Basic authentication username** | `agent` (qualquer string) |
   | **Basic authentication password** | senha forte — apenas para triagem |
   | **Resource details to send** | **All** |
   | **Messages to send** | None |
   | **Detailed messages to send** | None |

6. **Test** — deve retornar `202` ou `204`.
7. **Finish**.

**Subscription 2 — Pull request updated**

Repita os passos acima, mudando **Trigger** para **Pull request updated**.

#### Resumo — Azure em `.env`

```dotenv
CODE_PROVIDER=azure
AZURE_PAT=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
AZURE_ORG=minha-organizacao
# AZURE_WEBHOOK_SECRET=...    # opcional, só se você estiver rodando um proxy que adiciona HMAC
```

O agente aceita apenas `git.pullrequest.created` e `git.pullrequest.updated`. Qualquer outro evento retorna `204`.

#### Observação sobre Azure Repos e diff

O Azure DevOps não expõe um endpoint de "pull request files" direto como o GitHub. O agente:

1. Busca o PR e obtém `lastMergeSourceCommit` e `lastMergeTargetCommit`.
2. Lista `iterations` e pega a última.
3. Lista `changeEntries` da última iteration (caminhos + tipo de mudança).
4. Para cada arquivo, baixa conteúdo antes e depois e gera o patch unified com a lib `diff`.

É mais lento que o GitHub (mais chamadas), mas gera o mesmo formato de patch que o prompt do LLM espera.

### Arquivo `.ai-review.yml` por repositório

Opcional. Quando presente na **raiz** do repositório analisado, sobrescreve os defaults das env vars. O agente busca esse arquivo via API do provider antes de cada review; se não existir, usa defaults.

Exemplo completo:

```yaml
# Máximo de reviews por PR. Depois disso, novos webhooks são ignorados.
max_reviews_per_pr: 3

# Limite de tokens na resposta do LLM.
max_tokens: 4096

# Idioma do review.
language: pt-br

# true  -> comentários inline por linha, com severidade.
# false -> um único comentário de resumo no PR.
inline_comments: true

# Severidade mínima. Abaixo disso, o LLM é instruído a ignorar.
# info | warning | critical
min_severity: warning

# Globs de arquivos a pular (minimatch).
ignore:
  - "**/*.lock"
  - "**/dist/**"
  - "**/node_modules/**"
  - "**/*.min.js"

# Instruções extras injetadas no prompt. Liste o que é prioridade no seu repo.
focus:
  - "Verificar tratamento de erros e edge cases"
  - "Apontar problemas de segurança (XSS, SQLi, secrets expostos)"
  - "Sinalizar código morto ou duplicado"
```

Todos os campos são opcionais. Qualquer campo ausente usa o default.

---

## Endpoints

### `POST /webhook`

Recebe webhooks do provider configurado (detecção automática por header / payload).

Respostas:

| Status | Quando |
|--------|--------|
| `202 Accepted` | Evento válido, job enfileirado. Body: `{ "jobId": "..." }`. |
| `204 No Content` | Evento ignorado (ex.: PR fechado, comentário, outro tipo). |
| `400 Bad Request` | JSON inválido ou provider não reconhecido. |
| `401 Unauthorized` | Assinatura HMAC inválida. |
| `500 Internal Server Error` | Erro inesperado (raro — veja logs). |

### `GET /health`

Retorna estado do serviço e estatísticas da fila.

```json
{
  "status": "ok",
  "uptime": 123.45,
  "queue": { "pending": 0, "processing": 1 },
  "provider": "github",
  "llm": "anthropic"
}
```

Use para healthcheck em Kubernetes / Docker / load balancer.

---

## Rodar com Docker

```bash
docker build -t pr-review-agent .
docker run --env-file .env -p 3000:3000 pr-review-agent
```

Com `docker-compose`:

```yaml
services:
  agent:
    build: .
    env_file: .env
    ports:
      - "3000:3000"
    restart: unless-stopped
```

> ⚠️ Fila e rate limiter são in-memory: se o container reinicia, jobs pendentes são perdidos e o contador de reviews zera. Aceitável para v1. Para produção com alta volumetria, persistência vem na v2.

---

## Troubleshooting

**`401 invalid signature` em todo webhook do GitHub**
→ `GITHUB_WEBHOOK_SECRET` não bate com o secret configurado no webhook. Re-confira (sem espaços/newlines).

**`400 unknown provider`**
→ Header de identificação ausente. Se estiver testando com `curl`, inclua `-H "X-GitHub-Event: pull_request"` (GitHub) ou um corpo JSON com `eventType: "git.pullrequest.updated"` (Azure).

**LLM retorna JSON inválido quando `inline_comments: true`**
→ O agente faz fallback para texto e posta como resumo. Acontece com modelos menores; troque para um modelo mais capaz ou defina `inline_comments: false`.

**Review não aparece apesar de log `review done`**
→ Confira permissões do token. GitHub PAT precisa de `repo` (write). Azure PAT precisa de `Code (read & write)` e `Pull Request Threads (read & write)`.

**Rate limit atingido antes do esperado**
→ `MAX_REVIEWS_PER_PR` é contado em memória. Se o processo reiniciou, o contador zerou — mas cada restart recomeça. Ajuste o valor no env ou no `.ai-review.yml`.

**Diff gigante faz o LLM estourar tokens**
→ Use `ignore` no `.ai-review.yml` para excluir lock files, dist, assets gerados, etc. O prompt trunca patches acima de 12 000 chars por arquivo.

---

## Arquitetura e documentação completa

Este README cobre **uso e configuração**. Para detalhes técnicos — estrutura de pastas, interfaces dos contratos (`CodeProvider`, `LLMClient`, `QueueInterface`), fluxo detalhado passo-a-passo, construção do prompt, diferenças internas entre GitHub e Azure DevOps, padrões de código e trade-offs da v1 — veja **[AGENTS.md](./AGENTS.md)**.

---

## Licença

MIT — veja [LICENSE](./LICENSE).

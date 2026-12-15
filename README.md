# Plano

[![CI](https://github.com/venkateshg12/plano/actions/workflows/ci.yml/badge.svg)](https://github.com/venkateshg12/plano/actions/workflows/ci.yml)
[![Deploy AI tasks](https://github.com/venkateshg12/plano/actions/workflows/deploy-tasks.yml/badge.svg)](https://github.com/venkateshg12/plano/actions/workflows/deploy-tasks.yml)

**A real-time collaborative system-design workspace where an AI agent draws, reviews and documents your architecture.**

Describe a system in plain English and the AI lays it out on a shared canvas while your teammates watch and edit it live. The same diagram can be questioned in chat, scored by an automated architecture review, rebuilt from a photo of a whiteboard, and turned into a written technical spec.

| | |
|---|---|
| **Problem** | System diagrams are slow to draw, hard to review and quickly go stale next to the written spec. |
| **Solution** | One shared canvas that AI can edit, check and document, with every AI change undoable. |
| **Stack** | Next.js 16, Express 5, PostgreSQL (Prisma 8), Redis, an in-house Yjs realtime engine, Trigger.dev, NVIDIA NIM and Gemini |
| **Shape** | TypeScript monorepo (pnpm + Turborepo): web app, API, and a shared validation package |

## Contents

1. [Features](#features)
2. [System architecture](#system-architecture)
3. [Quality attributes](#quality-attributes): maintainability, scalability, reliability, security, observability
4. [Engineering deep dives](#engineering-deep-dives)
5. [Data model](#data-model)
6. [API overview](#api-overview)
7. [Repository structure](#repository-structure)
8. [Tech stack](#tech-stack)
9. [Getting started](#getting-started)
10. [Testing and CI/CD](#testing-and-cicd)
11. [Deployment](#deployment)
12. [Design decisions](#design-decisions)
13. [In-house realtime engine](#in-house-realtime-engine)
14. [Known limitations, technical debt and roadmap](#known-limitations-technical-debt-and-roadmap)

## Features

| Feature | What it does |
|---|---|
| **Build** | The AI adds, edits, moves and deletes nodes and edges from a prompt. Layout is computed, not guessed by the model. |
| **Ask** | A chatbot that knows the current diagram and streams its answer into the shared chat for the whole room. |
| **Review** | A 0-100 health score and findings (single points of failure, cycles, shared databases) from graph algorithms, plus AI recommendations that can each be applied with one click. |
| **Sketch to diagram** | Upload a whiteboard photo and a vision model rebuilds it as nodes and edges. |
| **Spec** | Generates a Markdown technical specification from the diagram and stores it with the project. |
| **Undo** | Every AI canvas change is snapshotted first and can be reverted. |
| **Collaboration** | Live cursors, presence, shared editing, owner and collaborator roles. |
| **Starter templates and export** | Microservices, CI/CD and event-driven starters. Export to Mermaid, PNG or JSON. |
| **Open canvas** | The site opens straight onto a canvas, with no account needed. A signed-out draft lives in the browser; signing in saves it as a project (up to 5 per account). |
| **Diagram editing** | 12 shapes, free-standing lines and arrows, styleable edges (path, dash, width, 10 arrowheads), adjustable text size (A−/A+ or Ctrl/⌘+Shift+< / >), double-click anywhere to write text, light and dark themes. |

## System architecture

```mermaid
flowchart LR
    Web["Next.js 16 web app<br/>editor, AI sidebar"] -->|"HTTPS, cookie auth"| API["Express 5 API<br/>route, controller, service"]
    Web <-->|"WSS, ticket auth"| LB["Realtime gateway + rooms<br/>canvas, chat, status"]
    API --> PG[("PostgreSQL<br/>Prisma 8")]
    API <--> Redis[("Redis<br/>queue, rate limits, cache,<br/>realtime tickets + pub/sub")]
    Redis --> Worker["BullMQ worker"] --> Gmail["Gmail API"]
    API -->|trigger task| TD["Trigger.dev<br/>design, chat, review, spec, image"]
    TD -->|"HTTPS + internal secret"| LB
    TD --> Blob[("Vercel Blob<br/>snapshots, specs")]
    TD --> AI["NVIDIA NIM, Gemini"]
```

### Lifecycle of an AI request

The API never waits on a model. It authorises the request, records a run, hands the work to Trigger.dev and returns immediately. Progress reaches the browser through the realtime room, so every collaborator sees it, not only the person who asked.

```mermaid
sequenceDiagram
    participant U as Browser
    participant A as API
    participant T as Trigger.dev task
    participant R as Realtime room
    participant M as Model provider
    U->>A: POST /ai/design (cookie auth)
    A->>A: project access check, rate limit, TaskRun row
    A->>T: trigger task
    A-->>U: 202 + runId + run-scoped token
    U->>T: subscribe to the run (realtime)
    T->>R: read diagram + chat history
    T->>M: generate edit plan (timeout, retry, fallback)
    T->>T: repair plan, quality gate, undo snapshot
    T->>R: apply changes in batches
    R-->>U: canvas updates for all collaborators
    T->>A: record provider, model, latency, tokens
```

### Layering and invariants

The API is strictly layered: **route -> controller -> service**. Controllers validate input with a shared Zod schema, call exactly one service and reply through one response envelope. Services hold the logic and fail fast with `appAssert`. They never touch `req` or `res`. One error handler turns validation, application and unexpected errors into consistent responses.

The web app is layered the same way: **component -> hook -> API function -> HTTP client**. Every server operation has one TanStack Query hook (`src/hooks/<domain>/`) wrapping one function in `src/api/<domain>.ts`, and all HTTP goes through a single axios instance that handles token refresh. Zustand holds UI state only, never copies of server data, and components contain no business rules.

```mermaid
flowchart TB
    subgraph Web["apps/web"]
        C["components"] --> H["hooks (TanStack Query)"] --> AF["api/*.ts"] --> HC["lib/api.ts (axios + refresh)"]
        C --> Z["store (Zustand, UI only)"]
        C --> RT["lib/realtime (Yjs room client)"]
    end
    subgraph Server["apps/server"]
        RO["routes"] --> CO["controllers (Zod)"] --> SE["services (appAssert, access checks)"]
        SE --> DB["prisma (orm)"]
        SE --> UT["utils: storage, cache, ai, ratelimiter"]
        SE --> TR["trigger (tasks)"]
        SE --> JB["jobs (BullMQ)"]
    end
    T["packages/types<br/>Zod schemas, graph analysis, layout"]
    HC -->|HTTP| RO
    RT -->|WebSocket| GW["realtime gateway"]
    Web -. imports .-> T
    Server -. imports .-> T
```

Rules the codebase enforces:

1. No model call runs inside a request handler. Handlers trigger a task.
2. The AI reads the diagram and chat from the room **on the server**. A client cannot feed it a forged graph.
3. Postgres stores metadata and the chat/status log; blob storage stores large artifacts (the canvas, specs, undo snapshots). For those, Postgres keeps only the reference.
4. Every project read or write goes through an owner or collaborator check.
5. A model's output is a proposal. It is repaired, quality-checked and re-validated before anything touches the canvas.
6. Session revocation goes through one function that also clears the session cache.

## Quality attributes

How the architecture meets the properties a production system is judged on. Each claim points at the code that delivers it; what is *not* there yet is listed under [technical debt](#known-limitations-technical-debt-and-roadmap).

### Maintainability

- **One place for each concern.** Strict layers on both sides (above). The access rule lives only in `assertProjectAccess` / `assertProjectOwner`, and session revocation only in `revokeSessions`.
- **One contract for both sides.** Request schemas, canvas types, graph analysis and layout live in `packages/types`, so a change to a request shape is made once and checked by the compiler in both apps.
- **Consistent errors.** Services throw through `appAssert`, one error handler maps Zod, application and unexpected errors to the `{ status, data, meta?, errors? }` envelope, and the web app reads only `error.code` / `error.message`.
- **Decisions are written down.** Four [architecture decision records](docs/adr/) explain the non-obvious choices, and `context/` holds the architecture, UI and coding-standards notes the code follows.
- **Enforced in CI.** Strict TypeScript, ESLint and 260 tests run on every push and pull request.

### Scalability

Every tier scales on its own. State lives in Postgres, Redis and blob storage, except the live rooms, which are designed to span instances.

| Tier | How it scales | Where |
|---|---|---|
| Web (Next.js) | Stateless; served from Vercel's edge. | `apps/web` |
| API (Express) | Stateless request handling behind a load balancer. Sessions are in Postgres (cached in Redis), rate limits are in Redis, so any instance can serve any request. | `apps/server/src` |
| Realtime rooms | One in-memory Yjs document per room per instance. Instances relay updates over Redis pub/sub and take a Redis lock to save, so a room can be served by several instances at once. Proven by tests and a local two-instance run. | `realtime/bus.ts`, `scale.test.ts` |
| AI work | Off the request path entirely: Trigger.dev runs tasks on its own workers. Concurrency limits (one run per project, four in total, tuned to the providers' quotas) protect the model quotas as load grows. The API only records a run and triggers. | `src/trigger/`, `trigger/limits.ts` |
| Email | BullMQ worker that runs in the API process or as its own process (`pnpm --filter server worker`). | `src/jobs/` |
| Data | Postgres keeps only metadata and references; large artifacts (canvas state, specs, snapshots) go to blob storage, so rows stay small. Feeds are trimmed to the newest 200 messages. | `utils/storage/` |
| Hot paths | Session checks cached for 60 s; cursor traffic batched every 50 ms per room; AI canvas writes applied in batches. | `middleware/authenticate.ts`, `realtime/presence.ts` |

Two Redis instances on purpose: the queue and rate limiter use `noeviction` (BullMQ loses jobs otherwise), while the cache uses `volatile-lru` so it can evict ([docker-compose.yml](docker-compose.yml)).

### Reliability

| Failure | What happens |
|---|---|
| Postgres unreachable | The API refuses to boot; at runtime `/health` returns `503` so a load balancer stops sending traffic. |
| Redis down or slow | A circuit breaker moves rate limiting to a bounded in-memory limiter; the cache reads as a miss and auth falls back to Postgres (fails closed, never open); the realtime bus keeps each instance serving its own sockets and every room republishes its state when Redis returns. |
| AI provider slow, rate limited or wrong | Per-attempt timeout, one retry on 429/5xx, then the next provider. A plan that fails the quality gate counts as a failure. A provider circuit breaker pauses a failing provider. |
| Blob write fails | The room stays dirty, tells its users "saving failed, retrying" and retries. A failed *read* fails the join rather than loading older data that the next save would write over. |
| API restart or deploy | `SIGTERM` flushes every room to storage, stops accepting connections, lets requests finish, then closes workers, cache and database (10 s cap). Clients reconnect and resync with a state-vector handshake, sending only what the server is missing. |
| Bad AI change | Every AI edit is snapshotted first and can be undone; Stop cancels the run. |
| Free-tier API asleep or down | Woken by a ping when the site opens and kept awake while a tab is visible. A user action that can't reach it gets a "server is starting" popup; the app checks every 20 s and then says "ready, please try again". Background reads never interrupt with a popup. |
| Bad client input | Zod validation at every boundary; the realtime gateway removes malformed CRDT entries and closes the socket; per-connection rate and frame limits. |
| Duplicate work | Email jobs use deterministic ids; refresh-token rotation is one conditional update, so concurrent refreshes cannot both win. |

### Security

Cookie-based JWT auth with a live session check, refresh rotation with replay detection, layered rate limiting, single-use WebSocket tickets with an `Origin` check, server-stamped identities, internal endpoints behind a constant-time secret check, byte-validated private uploads, and `helmet` headers. Details in [deep dive 4](#4-authentication-and-session-security) and [deep dive 5](#5-rate-limiting).

### Observability

- **Health:** `GET /health` reports Postgres, Redis and realtime stats (rooms, connections, update bytes).
- **Logs:** HTTP access logs (`morgan`, Apache `combined` format in production) and structured JSON lines for realtime events (`{ ts, scope, event, ... }`): joins and leaves, rejected connections and updates, saves, Redis bus outages, and per-room traffic every 10 s.
- **AI runs:** every run stores provider, model, latency, queue wait, token counts and whether it fell back; `GET /ai/usage/:projectId` aggregates them, and Trigger.dev's dashboard shows each run's logs.
- **Queues:** an optional, password-protected BullMQ dashboard (`/admin/queues`).

## Engineering deep dives

Each section states the problem, what was built and why.

### 1. Reliable AI output from unreliable models

**Problem.** Free-tier model APIs are slow, rate limited and sometimes return valid-looking nonsense. One bad plan must not corrupt a canvas that several people are editing.

**Approach.**
- **Provider chain with fallback.** NVIDIA Nemotron answers first and Gemini is the fallback (a second Gemini model sits behind it). Each attempt has a hard timeout. A 429 or 5xx is retried once, honouring a capped `Retry-After`. A timeout or poor result moves to the next provider. Every attempt (provider, model, latency, reason) is recorded on the run, and the UI shows which model answered.
- **Plan repair.** Operations are re-ordered so nodes exist before the edges that use them and deletions run last. Duplicate ids and edges to missing nodes are dropped. An endpoint named by its label ("Order Service") or polluted with reasoning text is matched back to the right node, so one bad reference costs one edge, not the diagram.
- **Quality gate.** On an empty canvas, a plan with fewer than three components, or fewer connections than 60% of its components, is rejected and the next provider is tried. This catches the case of valid JSON describing 11 boxes and 1 arrow.
- **Layout is code.** The model decides *what* to draw, a dagre layout decides *where*.
- **Batched writes.** The diagram is applied in four groups plus edges instead of one write per node. It grows in stages and stays fast.
- **Fail loudly.** If every provider fails the run fails. Production never falls back to canned output.

**Why this order.** Measured on the same four design prompts (`pnpm --filter server ai:eval` reproduces it against the real providers):

| Provider | Model | Success | Average time | Valid edges |
|---|---|---|---|---|
| NVIDIA | Nemotron 3 Super | 4/4 | 5.0 s | 100% |
| Google | Gemini 3.8 Flash | 4/4 | 16.4 s | 98% |

Nemotron is a reasoning model. With thinking enabled, one run produced valid JSON for 11 nodes and a single edge; with thinking disabled every run connected its nodes. See [ADR 0001](docs/adr/0001-ai-provider-fallback.md).

### 2. Architecture review as algorithms, advised by the model

**Problem.** An LLM asked "is this design good?" gives inconsistent, unverifiable scores.

**Approach.** A pure function in the shared package, running in the browser and on the server, computes:
- single points of failure (articulation points, iterative Tarjan),
- circular dependencies (strongly connected components, Kosaraju),
- islands and unconnected nodes,
- datastores shared by three or more services,
- missing building blocks (cache, queue, gateway, auth, monitoring).

Every point lost from the 0-100 score traces to a finding. The AI review receives these findings as facts, so it adds judgement but cannot contradict the algorithms. The score is deterministic, free and works with no API key. See [ADR 0002](docs/adr/0002-analysis-is-code-the-model-advises.md).

### 3. Undo, cancel and safe "apply fix"

- Before a run changes the canvas, the graph is snapshotted to blob storage and referenced from the `TaskRun` row. Undo restores it, and only for the project's most recent AI change, so it can never clobber later human edits unnoticed.
- Stop calls Trigger.dev's run cancellation and releases the room.
- "Apply fix" reads the recommendation's operations back from the room's stored review, never from the request body. They are re-validated against the current canvas, snapshotted, and applied, so a tampered client cannot inject operations.

### 4. Authentication and session security

| Token | Lifetime | Cookie path |
|---|---|---|
| Access JWT | 15 minutes | `/` |
| Refresh JWT | 30 days | the refresh endpoint only |

Both are `httpOnly`, `Secure` and `SameSite=Strict`. The algorithm is pinned, and each token type has its own audience and secret.

- **Live session check.** Every request confirms the session row still exists (cached in Redis for 60 seconds). A valid signature alone is not enough, so logout, password reset or revoking a device takes effect immediately.
- **Refresh rotation with replay detection.** Each refresh token carries a unique id (`jti`) and rotation is one conditional update, so two concurrent refreshes cannot both win. The previous id is accepted only inside a short grace window; outside it, reuse counts as replay and the session is revoked.
- **Client refresh queue.** The browser collapses concurrent 401s into a single refresh call and replays the queued requests.
- **Passwords.** bcrypt with 12 rounds, and a dummy comparison for unknown emails so response time does not reveal which emails exist. Verification and reset tokens are stored hashed and are single use.
- **Google sign-in.** The ID token is verified on the server before an account is created or linked.
- **Realtime access.** A WebSocket cannot carry the auth cookies across sites, so the browser asks the API (through the proxy, with its cookies) for a single-use 60-second ticket. It is issued only after the membership check, stored hashed in Redis, and consumed atomically on the upgrade. The gateway also checks `Origin`, and every reconnect needs a new ticket, so removing a collaborator takes effect at once: their open sockets are closed and they cannot get another ticket.

### 5. Rate limiting

A custom limiter rather than a library, because the requirements were specific.

- **Algorithm.** A sliding window log in a Redis sorted set, evaluated by one atomic Lua script. It is correct across API instances and has no burst at window edges.
- **Variants.** A plain limit, a *punitive* one (exceeding it sets a lock, used for login and password flows) and a *dual bucket* (per browser and per IP together).
- **Layered login protection.** Login is limited per IP and email, per account and per source IP, so neither one account attacked from many IPs nor many accounts attacked from one IP gets through. The per-account limit is deliberately not punitive, so nobody can lock another user out by typing their email.
- **AI cost control.** AI generation has its own per-user limit, separate from normal API traffic.
- **Trustworthy client IP.** The IP is never taken from a raw header. Trusted proxies are listed explicitly, and behind the web app's proxy a shared secret authenticates the real-IP header.
- **Fail open, safely.** A circuit breaker switches to a bounded in-memory limiter if Redis is down or slow, so Redis trouble never takes the API down. The AI providers have a similar breaker that pauses a failing provider.

### 6. Background work, two systems on purpose

| | Trigger.dev | BullMQ |
|---|---|---|
| **Used for** | AI runs (design, chat, review, spec, image) | Verification and password-reset email |
| **Why** | Long, retried, and watched live from the browser. Managed durable runs with realtime subscriptions. | Small, high-volume, fire-and-forget. A simple Redis queue fits. |
| **Reliability** | Retries happen inside the run (provider timeout, retry and fallback), so the task itself runs once; a 300 s max duration; one run per project and four in total at a time | Exponential backoff, deterministic job ids so a token is never queued twice |

The email worker runs inside the API process and can also run on its own (`pnpm --filter server worker`). It skips malformed payloads, deleted users and already-verified accounts.

### 7. Realtime canvas and storage

- **In-house realtime engine** holds the live canvas (Yjs CRDT), presence, and two server-ordered feeds: `ai-chat` (conversation) and `ai-status-feed` (AI progress). The room id is the project id; see [In-house realtime engine](#in-house-realtime-engine).
- **Private blob storage** holds each room's saved state (`rooms/<id>.ydoc`) and a JSON copy of the canvas that the server writes after every save, plus specs, undo snapshots and uploaded sketches. Content is served only through access-checked API routes. In development without a token, files go to a local `.storage/` folder.
- **Uploads** are validated by their bytes: a type allowlist, a 4 MB cap and a magic-byte check. SVG is rejected. Sketches are deleted when the run ends.

### 8. Shared package

`packages/types` holds the Zod schemas, graph analysis, layout and Mermaid export. Because the browser and the server import the same code, they cannot disagree about a request shape or a health score. Both apps consume the CommonJS build in `dist/` (Turborepo builds it before every build, typecheck and test). After editing `packages/types` while running `pnpm dev`, rebuild it with `pnpm --filter @repo/types build`, or the apps keep using the old build.

## Data model

```mermaid
erDiagram
    User ||--o{ Session : has
    User ||--o{ VerificationLink : has
    User ||--o{ Project : owns
    Project ||--o{ ProjectCollaborator : "shared with (by email)"
    Project ||--o{ ProjectSpec : has
    Project ||--o{ TaskRun : "AI runs"
    Project ||--o{ RoomMessage : "chat and status log"
    User ||--o{ TaskRun : starts
```

| Model | Purpose |
|---|---|
| `User`, `Session`, `VerificationLink` | Accounts, refresh-token sessions (current and previous `jti`), hashed email and reset tokens |
| `Project`, `ProjectCollaborator` | Ownership and invitations. Collaborators are invited by email, so an invite works before the person has an account. |
| `ProjectSpec` | Metadata and a reference to the Markdown in blob storage |
| `RoomMessage` | The room's chat and AI-status log (`feed`, JSON `data`), ordered by the server and trimmed to the newest 200 per feed. The canvas is not here; it lives in blob storage. |
| `TaskRun` | One row per AI run: kind, status, provider, model, latency, queue wait, token counts, whether it fell back, and the undo snapshot reference |

Schema changes use Prisma 8's contract workflow: edit `apps/server/src/prisma/contract.prisma`, then `pnpm --filter server db:plan <name>` and `pnpm --filter server db:apply`.

## API overview

All JSON responses use the envelope `{ status, data, meta?, errors? }`. Every `/projects`, `/ai`, `/session` and `/realtime` route requires authentication.

| Area | Endpoints |
|---|---|
| **Auth** | `POST /auth/register`, `/auth/login`, `/auth/google` · `GET /auth/refresh`, `/auth/logout`, `/auth/me` · `GET /auth/verify/:token` · `POST /auth/verify/resend`, `/auth/password/forgot`, `/auth/password/reset/:token` · `PATCH /auth/me` · `POST /auth/me/password` |
| **Sessions** | `GET /session` · `DELETE /session/:id` |
| **Projects** | `GET`/`POST /projects` · `GET`/`PATCH`/`DELETE /projects/:id` |
| **Collaborators** | `GET`/`POST /projects/:id/collaborators` · `DELETE /projects/:id/collaborators/:email` (invite and remove are owner-only) |
| **Canvas** | `GET /projects/:id/canvas` (the JSON copy the room's server saves; the live canvas is edited over the WebSocket) |
| **Specs** | `GET /projects/:id/specs` · `GET /projects/:id/specs/:specId[/download]` |
| **AI** | `POST /ai/design` (Build and Ask), `/ai/spec`, `/ai/design-from-image`, `/ai/review`, `/ai/review/apply` · `POST /ai/runs/:runId/token`, `/cancel`, `/revert` · `GET /ai/usage/:projectId` |
| **Realtime** | `POST /realtime/ticket` (authenticated) · WebSocket upgrade on `/realtime?ticket=…` |
| **Internal** | `/internal/rooms/:id/{state,update,messages,presence}`: Trigger.dev tasks only, bearer `INTERNAL_API_SECRET`, never forwarded by the web proxy |
| **Ops** | `GET /health` |

AI start endpoints return `202` with `{ runId, publicAccessToken }`. The token is scoped to that single run and is re-issued only to the user who started it.

## Repository structure

```
.
├── apps/
│   ├── web/                         Next.js 16 client
│   │   └── src/
│   │       ├── app/                 App Router pages, same-origin API proxy (/backend/[...path])
│   │       ├── components/          editor (canvas, AI sidebar), auth, ui
│   │       ├── api/ + hooks/        the only way the web app reads or writes server data
│   │       ├── store/               Zustand UI state
│   │       └── lib/                 single axios instance with silent token refresh;
│   │                                realtime/ (room client, connection, React bindings, undo)
│   └── server/                      Express 5 API
│       ├── trigger.config.ts        Trigger.dev project and production env sync
│       └── src/
│           ├── routes/              URL + verb + middleware -> controller
│           ├── controllers/         validate (Zod), call one service, reply with ok()
│           ├── services/            business logic, appAssert, access checks
│           ├── middleware/          authenticate, rate limiters, error handler
│           ├── realtime/            WebSocket gateway, rooms, presence, feeds, persistence, Redis bus, tickets
│           ├── trigger/             Trigger.dev tasks: design, chat, review, spec, image
│           ├── jobs/                BullMQ email queue, producers, processors, worker
│           ├── utils/               ai/ (providers, fallback, plan repair), ratelimiter/,
│           │                        storage/, auth/, cache/, realtime.ts (task-side helpers)
│           └── prisma/              contract.prisma and the generated ORM client
├── packages/
│   ├── types/                       Zod schemas, graph analysis, layout, Mermaid export
│   ├── eslint-config/               shared lint rules
│   └── typescript-config/           shared tsconfig bases
├── .github/workflows/
│   ├── ci.yml                       typecheck, lint, test, build on every push and PR
│   └── deploy-tasks.yml             deploys the Trigger.dev tasks on server changes to main
├── docs/                            deployment guide, AI eval notes, ADRs, realtime engine spec + failure drills
├── context/                         project, architecture and coding-standards notes
└── docker-compose.yml               local Redis (queue and cache) and Postgres
```

## Tech stack

| Area | Technology |
|---|---|
| Language and monorepo | TypeScript, pnpm workspaces, Turborepo |
| Web | Next.js 16, React 19, Tailwind CSS v4, shadcn/ui, TanStack Query, Zustand |
| Canvas and realtime | React Flow, dagre, In-house Yjs CRDT + WebSocket engine |
| API | Node.js 22, Express 5, Zod 4 |
| Database | PostgreSQL, Prisma 8 (contract API) |
| AI | Trigger.dev 4, Vercel AI SDK, NVIDIA NIM (Nemotron 3 Super), Google Gemini |
| Cache, queue, limiter | Redis (`ioredis`), BullMQ |
| Email | Gmail API |
| Storage | Vercel Blob (private) |
| Auth | JWT, bcrypt, Google sign-in |
| Quality | Vitest, ESLint, GitHub Actions |
| Local infrastructure | Docker Compose |

## Getting started

**Prerequisites:** Node.js 20.9+ (22 recommended), pnpm 9, Docker, and a Trigger.dev project. NVIDIA and Gemini keys, a Vercel Blob token, Google OAuth and Gmail credentials are optional locally. Without AI keys, development uses simple offline generators.

```bash
git clone https://github.com/venkateshg12/plano.git && cd plano
pnpm install

docker compose up -d                              # Redis (queue + cache) and Postgres

cp apps/server/.env.example apps/server/.env      # fill in the values below
cp apps/web/.env.example apps/web/.env.local      # NEXT_PUBLIC_API_URL

pnpm --filter server db:plan init                 # first run only: create the tables
pnpm --filter server db:apply

pnpm dev            # web on :3000, API on :5000 (the API also runs the email worker)
pnpm dev:trigger    # second terminal: run the AI tasks locally via the Trigger.dev CLI
```

**Required environment variables** (the commented full lists are in `apps/server/.env.example` and `apps/web/.env.example`):

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `JWT_SECRET`, `JWT_REFRESH_SECRET` | Token signing. At least 32 characters each and different from each other (`openssl rand -hex 32`). |
| `CORS_ORIGIN` | Allowed web origin(s), comma-separated |
| `INTERNAL_API_SECRET` | Shared secret (32+ characters) for the Trigger.dev tasks' calls into `/internal/rooms/*`. Tasks also need `INTERNAL_API_URL`, the API's public URL. |
| `TRIGGER_SECRET_KEY` | Trigger AI tasks. Use the `tr_dev_` key locally and the `tr_prod_` key in production. |

**Optional:** `NVIDIA_API_KEY` and `GOOGLE_GENERATIVE_AI_API_KEY` (AI providers), `BLOB_READ_WRITE_TOKEN` (durable storage, required in production), `REDIS_*` and `CACHE_REDIS_*`, `GMAIL_*` (email), `GOOGLE_CLIENT_ID` (Google sign-in), `NEXT_PUBLIC_API_URL` (web), `NEXT_PUBLIC_REALTIME_URL` (web: defaults to `ws://localhost:5000/realtime`; use `wss://<api>/realtime` in production, and put the web origin in the API's `CORS_ORIGIN`, which the socket's `Origin` check uses).

**Email setup:** a one-time browser authorization at `http://localhost:5000/api/auth/gmail` prints `GMAIL_REFRESH_TOKEN` in the API console. Paste it into `.env` and restart.

## Testing and CI/CD

```bash
pnpm test                      # all workspaces (260 tests)
pnpm --filter server realtime:load   # realtime load and convergence test (about 5 minutes)
pnpm typecheck && pnpm lint
pnpm --filter server ai:eval   # compare AI providers on benchmark prompts (calls real APIs)
```

The tests target the parts that are easy to get subtly wrong: the provider fallback runner (timeouts, retries, ordering), plan repair and the quality gate, plan batching, graph analysis (articulation points, cycles, scoring), layout, Mermaid export, the rate-limiter and client-IP trust rules, the proxy helpers, and canvas text sizing. The realtime engine has the most coverage: CRDT convergence under random, duplicated and reordered updates, the protocol over real sockets (including joining a room that is still loading), persistence and restart, feed identity stamping, per-user undo, and two API instances sharing rooms through an in-memory bus.

| Pipeline | Trigger | What it does |
|---|---|---|
| **CI** (`ci.yml`) | Push to `main`, every pull request | Install, typecheck, lint, test and build. A newer push cancels the older run. |
| **Deploy AI tasks** (`deploy-tasks.yml`) | Push to `main` touching `apps/server`, `packages/types`, the lockfile or the workflow itself | Runs the full CI workflow first as a gate (reused via `workflow_call`), so only a passing commit ships. Then checks the required secrets (present, 32+ characters where the API requires it, a public `https://` `INTERNAL_API_URL`) and names any problem before building, then runs `trigger deploy`. Environment variables come from the GitHub `production` environment's secrets and are synced to Trigger.dev by `trigger.config.ts`. One deploy at a time, never cancelled half way. |

## Deployment

The target is free tiers: **web on Vercel, API on Render, Postgres on Neon, Redis on Redis Cloud, AI tasks on Trigger.dev**. The full step-by-step guide is in [docs/deployment.md](docs/deployment.md).

The one non-obvious part is cookies. `*.vercel.app` and `*.onrender.com` are different sites, so a browser calling the API directly would treat the login cookies as third-party. `SameSite=Lax` is not sent on cross-site requests and `SameSite=None` is blocked by Brave, Safari and Firefox. So the browser talks only to the web app, and a Next.js route handler forwards `/backend/*` to the API ([ADR 0003](docs/adr/0003-same-origin-api-proxy.md)):

```mermaid
flowchart LR
    B["Browser"] -->|"first-party cookies<br/>/backend/*"| V["Vercel<br/>Next.js proxy route"]
    V -->|"real IP + shared secret"| R["Render<br/>Express API"]
    R --> N[("Neon Postgres")]
    R --> C[("Redis Cloud")]
```

- The WebSocket does not go through the proxy (a Next.js route handler cannot proxy an upgrade). The browser connects to the API directly at `NEXT_PUBLIC_REALTIME_URL`, authenticated by a ticket it fetched through the proxy, and the API checks the request's `Origin` against `CORS_ORIGIN`.
- The proxy forwards only an allowlist of headers, never follows redirects, and times out at 55 s (Vercel Hobby allows 60 s).
- The visitor's IP travels in a header the API trusts only when `PROXY_SHARED_SECRET` matches, so rate limits stay per visitor.
- Render's free tier sleeps when idle. The web app pings `/health` (which also wakes Postgres) the moment the site opens and every 10 minutes while the tab is visible, so the API is usually up before anyone needs it. Pages that need a session keep a "waking up" splash and retry for about two minutes. When a button needs the API and it isn't answering, a "The server is starting" popup says so and the app checks `/health` every 20 seconds, with no time limit; once it answers, a "The server is ready, please try again" popup appears. While the API is known to be down, such actions are not sent at all (no 55-second hang), and nothing is resent on the user's behalf, so an account can't be created twice (`lib/serverWake.ts`).
- In production the API refuses to boot without durable storage, never returns canned AI output, and keeps the queue dashboard and IP debug endpoint off by default.
- Set `TRIGGER_SECRET_KEY` on the API to the **production** (`tr_prod_`) key. A `tr_dev_` key sends tasks to the Dev environment, which only runs while `trigger dev` is open on a laptop.

## Design decisions

| Decision | Why |
|---|---|
| Trigger.dev for AI, BullMQ for email | AI runs are long, retried and watched live, which Trigger.dev provides as managed durable runs. Email is small and high-volume and fits a plain queue. |
| NVIDIA first, Gemini second | Measured: 5.0 s versus 16.4 s on average, both reliable once validated. |
| Review is algorithms plus a model | The model cannot contradict the algorithms, the score is deterministic and free, and it works without an API key. |
| Server reads the room, not the client | A client cannot feed the AI a forged graph or chat history. |
| Repair plans before applying | The canvas is shared state. One wrong id from a model should cost one dropped edge, not a broken diagram. |
| Batched canvas writes | One write per node was slow and chatty. Four groups plus edges are faster and nicer to watch. |
| Same-origin proxy | Keeps strict cookies working on free hosting in every browser. |
| Custom Lua rate limiter with a circuit breaker | Atomic and correct across instances, and Redis trouble never takes the API down. |
| Shared validation and graph code | The browser and server cannot disagree about a request shape or a health score. |
| Postgres holds references, blob holds content | Keeps rows small and lets large artifacts move storage backends without a schema change. |

Architecture decision records: [docs/adr/](docs/adr/).

## In-house realtime engine

> Architecture and design specification: [docs/realtime-engine/](docs/realtime-engine/README.md) · decision record: [ADR 0004](docs/adr/0004-own-realtime-engine.md) · failure drills: [docs/realtime-engine/failure-drills.md](docs/realtime-engine/failure-drills.md).

The in-house engine powers five core capabilities: the collaborative canvas (CRDT), presence and smooth cursors,
server-ordered Postgres feeds (`ai-chat` and `ai-status-feed`), server-side AI canvas writes, and per-user undo.
[Yjs](https://github.com/yjs/yjs) supplies the CRDT merge algorithm. The binary WebSocket transport, rate-limited
gateway, single-use ticket auth, 50 ms coalesced presence, durable blob persistence, Redis horizontal pub/sub,
and internal task APIs are completely in-house.

```mermaid
flowchart LR
    B["Browser"] -->|"HTTPS /backend (proxy, cookies)<br/>POST /realtime/ticket"| API["Express API"]
    B <-->|"WSS /realtime?ticket=..."| GW["Realtime gateway<br/>(same Node process)"]
    T["Trigger.dev task"] -->|"HTTPS + internal secret<br/>binary Yjs diff"| GW
    GW --- RM["RoomManager<br/>one Y.Doc per room"]
    RM --> Blob[("Blob<br/>room state + JSON snapshot")]
    RM --> PG[("Postgres<br/>chat and status log")]
    RM <-->|"pub/sub per room"| R[("Redis")]
```

| Problem | Solved implementation |
|---|---|
| Concurrent edits to one diagram | One Yjs document per room. Nodes are nested maps, so concurrent moves, label edits, and additions merge conflict-free. |
| Authenticating a WebSocket across sites | Single-use 60s ticket generated via `/realtime/ticket` (stored in Redis with SHA-256 hash), consumed atomically on WebSocket upgrade. A request with a missing or unlisted `Origin` is refused, which blocks cross-site hijacking. |
| Cheap reconnects and offline edits | State-vector binary handshake (`SYNC_STEP1`, `SYNC_STEP2`, `UPDATE`). Clients send only missing updates upon reconnecting. |
| Cursor traffic scalability | Throttled client-side, batched per room on the server every 50 ms, and slow/lagging sockets drop presence frames first. |
| Chat order and trusted author | Feeds are a Postgres log (`RoomMessage`), not part of the CRDT. Server stamps the author from the authenticated session ticket. |
| AI edits racing with humans | Tasks edit via `MutableFlow` using the same plan applier interface, posting binary diffs over internal secret-authenticated HTTP that merge cleanly with concurrent human edits. |
| Undo in a shared document | `FlowUndoManager` scoped exclusively to the local client's origin, preserving teammates' and AI modifications. |
| Durability and graceful shutdown | The server saves each room: full compacted state to blob storage after 2 s idle (10 s at most while editing), plus a JSON copy. Saves queue, retry on failure and are flushed when the last person leaves and on `SIGTERM`. A failed read of room state fails the join rather than loading older data. |
| Horizontal scale-out | Updates fan out across instances via Redis pub/sub (`rt:room:${roomId}`). A Redis lock lets one instance write a room's blob at a time. A room opened on a second instance asks its peers for presence and unsaved state, because pub/sub keeps nothing; after a Redis outage every room republishes its state. |
| Malformed or abusive clients | A CRDT cannot refuse an operation once merged, so the gateway checks what each update touched, deletes anything malformed and closes the socket (`4413`). Frame size, update, presence, feed and save rates are limited per connection, and a user can hold 10 sockets per room. |

### Tests and measurements

- **Property test (`property.test.ts`):** 5 simulated replicas receive random edits out of order and with duplicates and all end identical.
- **Protocol tests over real sockets (`gateway.test.ts`, `scale.test.ts`):** origin and ticket checks, joining a room that is still loading, offline edits merging, malformed-entry quarantine, frame and rate limits, two API instances converging, kicks, project deletion and a Redis outage.
- **Failure behaviour:** what is covered by tests and what still needs a manual run is in [docs/realtime-engine/failure-drills.md](docs/realtime-engine/failure-drills.md).
- **Load test** (`pnpm --filter server realtime:load`, 60 s per size, every client making 10 random edits per second: add, move, relabel, connect, delete). Latency is end to end: the sender stamps the time inside a node's data and each other client reads it back when the update arrives. At the end every client and the server must hold identical documents. Measured on one machine; the server and all simulated clients share one Node process, so CPU and memory overstate the server alone and the 50-client row is limited by the test harness as much as by the engine.

| Clients | Converged | p50 | p95 | p99 | Frames/s received | CPU (one core) | RSS |
|---|---|---|---|---|---|---|---|
| 2 | yes | 1 ms | 3 ms | 4 ms | 18 | 6% | 160 MB |
| 5 | yes | 1 ms | 3 ms | 4 ms | 179 | 10% | 191 MB |
| 20 | yes | 3 ms | 24 ms | 55 ms | 3,326 | 69% | 593 MB |
| 50 | yes | 86 ms | 174 ms | 298 ms | 15,388 | 115% | 1,398 MB |

Persistence and feeds are in memory during the load test, so it never touches blob storage or Postgres. Numbers from a different machine or a networked deployment will differ.

## Known limitations, technical debt and roadmap

**Limitations**
- Free-tier hosting means cold starts on the API and tight limits on the AI providers.
- Undo covers only the most recent AI change per project.
- Specs have no version history or review workflow.
- A room holds at most 500 nodes and 1,000 edges.
- Render's free tier runs one API instance, so multi-instance scale-out is proven by tests and a local run, not deployed.
- The browser-level failure drills (API restart with open tabs, two instances on a real Redis, throttled network) are written down but have not been run by hand yet; see [failure-drills.md](docs/realtime-engine/failure-drills.md).
- Chat history from before the move to the in-house engine was not migrated.

**Technical debt** (known, scoped, and what would come before real production traffic)

| Area | Today | Next step |
|---|---|---|
| Observability | Access logs, structured realtime logs, `/health` and per-run AI metrics. No metrics endpoint, tracing or error tracking. | A structured logger (pino) with request ids, Prometheus or OpenTelemetry metrics, and Sentry on both apps. |
| Test coverage | Deep on the realtime engine, AI pipeline, graph analysis and rate limiter. Thin on services: only the project service has tests; auth, collaborators, specs and the AI service do not. No end-to-end tests. | Service tests against a test database, and Playwright end-to-end tests in CI. |
| Multi-instance saving | When another instance holds a room's save lock, this instance assumes the holder has the same state and marks itself saved. If Redis dropped updates between them, the saved file can miss this instance's edits until they reconverge. Not reachable on today's single-instance deployment. | Keep the room dirty and retry after the lock expires, or merge with the stored state before writing. |
| Packaging | The API runs TypeScript through `tsx` and has no container image; the API, WebSocket gateway and email worker share one process by default. | A compiled bundle and a Dockerfile, and the worker as its own process. |
| Access checks | `assertProjectAccess` makes three to four sequential queries per project request. | One joined query, or a short-lived membership cache. |

**Roadmap**
- [x] In-house realtime engine replacing Liveblocks.
- Per-project AI budgets and a response cache for repeated prompts.
- Version history for the canvas (AI-run snapshots already exist).
- End-to-end browser tests in CI.
- Bundle the API for lower memory use and faster cold starts.
- Metrics, tracing and error tracking (see technical debt).

## Author

Venkatesh · [github.com/venkateshg12](https://github.com/venkateshg12)

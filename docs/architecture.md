# Architecture

How Fablet is put together, and why it is split the way it is.

## The three processes

```
browser
  │  https://fablet.artdevelopers.site
  ▼
nginx            static SPA + reverse proxy        :80 / :443
  ├─ /              → /var/www/fablet               (built React bundle)
  ├─ /api/          → 127.0.0.1:4000                (apps/api)
  └─ /__deploy/     → 127.0.0.1:9097                (GitHub webhook receiver)
        │
        ▼
apps/api          Node 24 · Express 5 · Mongoose 9  :4000
  │  X-AI-Key shared secret, loopback only
  ▼
services/ai       Python · Flask 3 · ChromaDB       :8001
        │
        ▼
Groq (chat + Whisper) · Piper (local ONNX TTS)
```

Only the API talks to the AI service, and only over loopback with a shared
secret. The browser never holds a model key, and the AI service never holds a
session. That split is what makes the quota accounting possible: every model
call passes through one process that can count it.

## Why three processes and not one

| Concern | Where it lives | Why not elsewhere |
| --- | --- | --- |
| Sessions, money, permissions | `apps/api` | Needs transactional Mongo reads and must never be blocked by a slow model call |
| Embeddings, generation, speech | `services/ai` | Python has the ChromaDB and ONNX ecosystem; Node does not |
| Rendering | `apps/web` | Static bundle, cacheable for a year, deployable by rsync |

The API is the **only** writer of durable state. The AI service is stateless
apart from its Chroma directory and returns text; the API decides what to
persist. That is why "which graph node is which concept" is decided in
`lib/knowledge/merge.js` and not in the model's output.

## Request lifecycle

Every authenticated route runs the same chain, in this order:

1. `helmet`, CORS against `FRONTEND_ORIGIN`, `cookieParser`, `express.json`.
2. A route-specific rate limiter (auth: 30/15min in production, admin: 60/15min
   for mutations only, contact: 10/15min). Reads are never throttled.
3. `requireAuth` — verifies the `access_token` cookie, sets `req.userId`.
4. `resolveAccount` — loads the user and decides the billing account:
   `user:<id>` or `institution:<id>`.
5. `attachEntitlements` — reads the subscription and puts `req.entitlements` on
   the request so no route re-fetches it.
6. `requireFeature('…')` on premium routes — answers `402` with the evaluated
   entitlements when the plan does not include the feature.
7. The handler, which validates with zod and answers.
8. The catch-all error handler, which maps duplicate keys to `409` and everything
   else to a `500` without leaking internals.

The admin console substitutes `requireAdmin` for steps 3–5 and accepts either
cookie pair, so one sign-in reaches both the app and the console.

## Data stores

**MongoDB** is the source of truth for everything durable:

| Collection | Holds |
| --- | --- |
| `users` | Identity, role, institution membership, hashed refresh tokens |
| `institutions` | The B2B tenant |
| `coursemodules` | Courses with their embedded `curriculum` (sections → lessons) |
| `plans` | The editable plan catalogue |
| `subscriptions` | One row per billing account |
| `paymentintents` | Crypto payment ledger |
| `stripeevents` | Webhook idempotency keys, 90 day TTL |
| `knowledgedocuments`, `knowledgechunks` | Ingestion state and extracted text |
| `graphnodes`, `graphedges`, `graphmergecandidates` | The concept graph |
| `newsposts`, `ssocodes`, `aiexusages`, `auditevents`, `lessonprogresses` | Feature-specific |

**ChromaDB** holds vectors, in three kinds of collection:

- `course-<id>` — per-course RAG for lesson generation (`rag.py`)
- `kb-inst-<id>` — an institution's private corpus
- `kb-platform` and `kb-pool` — platform material and the shared pool

Vectors are **derived**. If Chroma is lost, re-ingesting rebuilds it. Nothing
durable lives there, which is why deletes are best-effort on the vector side and
authoritative in Mongo.

## The three surfaces

| Surface | Route prefix | Guard | Shell |
| --- | --- | --- | --- |
| Marketing | `/` | Redirects any signed-in user to their console | `Navbar` + `Footer` |
| Auth | `/signin`, `/signup`, `/forgot-password`, `/auth/*` | `GuestRoute` (except `/auth/verify`) | Full-bleed split screen |
| Student | `/dashboard` | `RequireRole roles={["student"]}` | `DashboardShell` |
| Institution | `/institution` | `RequireRole roles={["institution"]}` | `InstitutionShell` |
| Admin | `/admin` | `RequireRole roles={["admin"]}` | `AdminShell` |

`RequireRole` renders a loading screen while the session resolves, redirects to
`/signin` when there is no user, and redirects to the user's own home when the
role does not match — so a student who types `/admin` lands back in their
dashboard rather than on an error page.

## Billing

One piece of machinery serves both B2C and B2B. The unit is an **account**:

- `user:<id>` — a student, billed individually
- `institution:<id>` — an institution, billed as a whole

`getSubscription` creates the row on first read: institutions start on a 14-day
trial, students start free and active. Entitlements are computed from the plan
catalogue, not stored per user, so an admin price edit or seat change applies
everywhere without a migration.

Two payment providers feed the same subscription:

- **Crypto** — a payment intent holds the expected amount and a 60-minute
  window; a background watcher polls Binance deposit history and credits the
  intent oldest-first. Truth never comes from the client.
- **Stripe** — hosted Checkout and Billing Portal. A webhook projects Stripe's
  subscription state onto the local row, guarded by an event id so a retried
  delivery cannot extend a period twice.

The two cannot both be live for one account: starting a card checkout expires any
waiting crypto intent, and a live card subscription blocks crypto checkout.

## AI budget

Limits are enforced twice, deliberately:

- **Per account, per day**, in Mongo (`aiexusages`), by `consumeAiQuota` inside
  the API. Survives restarts and is not shared between institutions.
- **Process-wide**, in memory, by `Guard` inside the AI service: paced calls,
  a daily request budget and a daily token budget.

The API's counter answers "this institution has used its 200 calls"; the guard
answers "we are spending too much on Groq right now". Both are needed — the first
is a product limit, the second is a cost limit.

## The knowledge pipeline

See [knowledge-graph.md](knowledge-graph.md) for the detail. The shape:

```
upload → extract → queue → chunk → embed → extract graph → dedupe → ready
                                            │
                                            └─ ambiguous pairs → review queue
```

Each stage is written to the document *before* the work runs, so a crash leaves
the last stage visible instead of a silent stall. A document stuck in a working
stage past `KNOWLEDGE_STALE_MINUTES` is requeued by the worker.

## What is deliberately not built

Honest scope, so nobody hunts for it:

- The premium **orchestration engine** validates and queues a brief; it does not
  run a swarm. The gate is real, the engine is not.
- The **video agent** is entitlement-gated and returns `coming_soon`.
- `apps/mobile` and `apps/desktop` are templates, not product surfaces.
- There is no CLI. Any documentation that mentions `fablet swarm …` predates this
  architecture; see [architecture/vision.md](architecture/vision.md).

## Where to read code

| To understand | Read |
| --- | --- |
| The route map | `apps/api/src/index.js` |
| The session model | `apps/api/src/lib/session.js` |
| Money | `apps/api/src/lib/payments.js` and `lib/stripe.js` |
| Entitlements | `apps/api/src/lib/subscriptions.js` |
| Concept merging | `apps/api/src/lib/knowledge/merge.js` |
| The prompt shape | `services/ai/app.py` |
| The URL map | `apps/web/src/App.jsx` |

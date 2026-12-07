# apps/api

The Fablet backend. Express 5 on Node 24, Mongoose 9 against MongoDB, zod for
validation. It owns sessions, permissions, billing and every write in the
product.

The full HTTP contract lives in [`docs/api/openapi.yaml`](../../docs/api/openapi.yaml).
This file is about running and extending the service.

## Run it

```sh
npm install
cp .env.example .env      # then fill in MONGODB_URI, JWT_ACCESS_SECRET, JWT_REFRESH_SECRET
npm run dev               # nodemon, listens on PORT (default 3000)
```

The web app's dev server proxies `/api` to `127.0.0.1:4000`, so if you are running
the front end, set `PORT=4000` locally or change the proxy in `apps/web/vite.config.js`.

Three variables are required and the process throws at import if any is missing.
Everything else has a working default; the integrations report readiness flags
rather than failing, so the API boots (and degrades honestly) without Stripe, Binance,
Cloudinary, the mail gateway or the AI service.

## Layout

```
src/
├── index.js              app assembly, mount order, startup seeding
├── db.js                 the single Mongo connection
├── config/
│   ├── env.js            the only reader of process.env
│   └── plans.js          static plan catalogue (the seed for the editable one)
├── middleware/
│   ├── auth.js           requireAuth — verifies the access cookie
│   ├── admin.js          requireAdmin — accepts either cookie pair
│   ├── account.js        resolveAccount — user: or institution: billing key
│   └── entitlements.js   attachEntitlements, requireFeature
├── routes/               one file per surface; each opens with its route map
├── models/               Mongoose schemas; each opens with its invariants
├── lib/                  the rules: sessions, billing, payments, AI, knowledge
│   └── knowledge/        ingestion, graph, merging, the pool
└── utils/                tokens, email templates
```

## How a request is handled

`src/index.js` mounts, in order: `helmet` → CORS → **the Stripe webhook (before
any body parser)** → `cookieParser` → `express.json` → SSO → a mutation-only rate
limiter → the routers.

Authenticated routes then run the same chain:

```
requireAuth → resolveAccount → attachEntitlements → [requireFeature] → handler
```

- `requireAuth` verifies the JWT and sets `req.userId`. No database read.
- `resolveAccount` loads the user and decides whether this is a `user:` or an
  `institution:` billing account.
- `attachEntitlements` resolves the subscription once, so no route re-fetches it.
- `requireFeature('orchestration')` answers `402` with the evaluated entitlements.

Admin routes substitute `requireAdmin`, which accepts either cookie pair.

## Conventions

**Sessions are cookies, never bearer headers.** `access_token` lives on `/` and
`refresh_token` on `/api/auth`; both are `httpOnly` and the client never reads
them. Only the sha256 of a refresh token is stored, and a reused token revokes
every session for that user. See `src/lib/session.js`.

**Every secret field is `select: false`.** `passwordHash` and `refreshTokens` are
invisible to a query unless it asks with `.select('+passwordHash')`. If you add a
sensitive field, do the same.

**Validate with zod, in the handler.** There is no validation middleware; each
route parses its own body and returns the first issue's message. The schemas are
reused across surfaces (`courseFieldsSchema` / `coursePatchSchema`), so a field
added once is accepted everywhere.

**`toPublicJSON` is the only safe way to return a user.** The admin console uses
its own `serializeUser`, which is deliberately wider.

**AI calls are counted before they are made.** Anything that reaches the AI
service goes through `consumeAiQuota` first, except `/ai/extract` — extraction
happens locally and spends no model budget.

**Background work follows one shape.** `paymentWatcher.js` and
`knowledge/worker.js` both use module-level singletons, an idempotent start,
`unref()`ed timers, an immediate first tick, and a per-tick `try/catch`. The
knowledge worker claims documents atomically so two instances cannot double-ingest.

## Adding a route

1. Put it in the router that owns the surface and add it to that file's
   `@route` list — the header is the map.
2. Validate the body with zod at the top of the handler.
3. If it touches billing, mount the same auth chain the neighbouring routes use.
   If it gates on a plan feature, add `requireFeature`.
4. If it changes durable state that an operator may need to explain later, call
   `recordAudit`.
5. Add the path to `docs/api/openapi.yaml`. Keep the `operationId` in step with
   the handler name.

## Environment

See `.env.example` for the annotated list. The groups that matter:

| Group | Variables | Without them |
| --- | --- | --- |
| Required | `MONGODB_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | The process refuses to start |
| Origins | `FRONTEND_ORIGIN`, `APP_URL` | CORS rejects the browser; Stripe return URLs point at localhost |
| Mail | `MAILAPI_URL`, `MAILAPI_KEY`, `MAIL_FROM`, `CONTACT_INBOX` | Activation, reset and contact emails log a failure |
| Card payments | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | `providers[].available` is false and checkout refuses |
| Crypto payments | `BINANCE_API_KEY`, `BINANCE_API_SECRET` (read-only) | The watcher does not start |
| AI service | `AI_SERVICE_URL`, `AI_SERVICE_KEY` | All AI routes answer `503` |
| Knowledge | `KNOWLEDGE_*` | Thresholds fall back to the defaults in `config/env.js` |
| Demo | `INSTANT_LOGIN`, `INSTANT_DEMO_PASSWORD` | No demo accounts, no password in the browser |

## Where to look

| Question | File |
| --- | --- |
| What routes exist? | `src/index.js`, then the `@route` list at the top of each router |
| How do sessions work? | `src/lib/session.js` |
| Why is a plan still live after cancelling? | `isLive` in `src/lib/subscriptions.js` |
| How is a crypto deposit matched? | `reconcileIntents` in `src/lib/payments.js` |
| Why did a Stripe event not apply? | `handleStripeEvent` and `applyStripeSubscription` in `src/lib/stripe.js` |
| How are two concepts merged? | `src/lib/knowledge/merge.js` |

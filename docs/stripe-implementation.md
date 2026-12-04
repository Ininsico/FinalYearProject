# Stripe Billing — How It Actually Works

How Fablet bills a paid plan: card through Stripe, crypto through a read-only
Binance deposit matcher, and how both project into one subscription document.

> Scope: this covers **card** (Stripe Checkout + Billing Portal) and the
> **crypto** path it shares a state machine with. The deployment runbook,
> verification record, and live-mode checklist are in
> [`stripe-deployment.md`](./stripe-deployment.md).
>
> The platform deploy pipeline is in [`deployment.md`](./deployment.md).

---

## 1. TL;DR

- **There are two payment providers and one subscription projection.** Card and
  crypto both end in `Subscription` (one document per billing account).
- **Plans live in MongoDB, not code.** `apps/api/src/config/plans.js` holds the
  seed defaults; `Plan` owns the live catalogue and admins edit it at runtime.
  A synchronous in-memory cache (`lib/planStore.js`) serves every read.
- **Card checkout is Stripe-hosted.** No Stripe.js, no card form. Products and
  prices are created server-side from the plan catalogue using a stable
  `fablet_<planId>` lookup key.
- **Crypto is a USDT deposit matcher.** The API issues a deposit address and a
  reference, then a background watcher reads Binance deposit history and
  settles the intent when the exact amount lands.
- **Webhooks are the durable card sync path.** `POST /api/subscriptions/stripe/webhook`
  is mounted before `express.json()`, verified by signature, deduped by event id,
  and every handler calls the same `applyStripeSubscription()`.
- **A card subscription and a crypto subscription cannot both be live.** Starting
  card checkout expires a waiting crypto intent; crypto checkout is refused while
  a card subscription is live.
- **Entitlements are derived, never stored on the user.** `entitlementsFor()`
  computes `live` + `features` from the subscription and its plan on every read.
- **Billing is optional at boot.** Without Stripe keys the API still runs; card
  reports unavailable and the UI disables the button. Same for Binance.

---

## 2. Architecture at a glance

```mermaid
flowchart TB
    FE["React app<br/>BillingPanel"]

    subgraph API["apps/api"]
      R["routes/subscriptions.js"]
      SS["lib/subscriptions.js<br/>projection + entitlements"]
      ST["lib/stripe.js"]
      PY["lib/payments.js<br/>intent matching"]
      PS["lib/planStore.js"]
      W["lib/paymentWatcher.js"]
    end

    DB[("MongoDB<br/>Plan · Subscription<br/>PaymentIntent · StripeEvent")]
    STRIPE["Stripe"]
    BIN["Binance<br/>read-only"]

    FE -->|"GET /api/subscriptions"| R
    FE -->|"POST checkout provider=stripe"| R
    FE -->|"POST checkout provider=crypto"| R
    R --> ST
    R --> PY
    R --> SS
    R --> PS
    ST --> STRIPE
    PY --> BIN
    W -->|"poll every 45s"| BIN
    W --> PY
    W --> SS
    ST --> DB
    PY --> DB
    SS --> DB
    PS --> DB
    STRIPE -->|"webhook"| R
```

Three paths write subscription state, all through one function per provider:

| Path | Trigger | Writes via |
|---|---|---|
| `POST /api/subscriptions/stripe/confirm` | Browser returns from Checkout with `session_id` | `applyStripeSubscription()` |
| `POST /api/subscriptions/stripe/webhook` | Stripe server-to-server event | `applyStripeSubscription()` |
| `POST /api/subscriptions/confirm` + watcher | Deposit found on-chain | `activateSubscription()` |

Confirm and webhook converge on the same projection, so a duplicate delivery and
a racing confirm end in the same state.

---

## 3. File map

| File | Role |
|---|---|
| `apps/api/src/config/plans.js` | Seed plan catalogue, `FEATURES`, payment window, credited deposit statuses |
| `apps/api/src/config/env.js` | Reads every key, exposes `env.stripe.*` and `env.binance.*` with `configured` getters |
| `apps/api/src/models/Plan.js` | Editable plan catalogue (`planId`, price, seats, entitlements, `stripeProductId`) |
| `apps/api/src/models/Subscription.js` | One billing account's projected state + Stripe IDs + history |
| `apps/api/src/models/PaymentIntent.js` | A crypto deposit request and its reconciliation state |
| `apps/api/src/models/StripeEvent.js` | Webhook delivery ledger, 90-day TTL, unique `eventId` |
| `apps/api/src/lib/planStore.js` | Seed-once + in-memory cache; `allPlans`, `planById`, `plansForAudience` |
| `apps/api/src/lib/subscriptions.js` | `getSubscription`, `activateSubscription`, `cancelSubscription`, `entitlementsFor`, `hasFeature` |
| `apps/api/src/lib/stripe.js` | Client, product/price/customer provisioning, checkout, portal, status mapping, webhook handler |
| `apps/api/src/lib/payments.js` | Intent creation, serialization, pure matching core, `reconcilePayments` |
| `apps/api/src/lib/binance.js` | Read-only signed GETs: balances, deposit history, deposit address |
| `apps/api/src/lib/paymentWatcher.js` | Background poll that settles landed deposits |
| `apps/api/src/routes/stripeWebhook.js` | Raw-body webhook router |
| `apps/api/src/routes/subscriptions.js` | All billing HTTP endpoints |
| `apps/api/src/middleware/account.js` | Resolves `req.account` → `{ type, id }` |
| `apps/api/src/middleware/entitlements.js` | Attaches `req.entitlements`, enforces `requireFeature()` |
| `apps/api/src/index.js` | Mounts the raw-body router before `express.json()`, starts the watcher |
| `apps/web/src/lib/billing.js` | Frontend API wrappers |
| `apps/web/src/components/billing/BillingPanel.jsx` | The whole billing UI, shared by student and institution |
| `apps/web/src/pages/dashboard/Premium.jsx` | Student upgrade page (`#plans` host) |
| `apps/web/src/pages/institution/Billing.jsx` | Institution billing page |
| `apps/web/src/pages/Pricing.jsx` | Public plan cards |
| `apps/web/src/pages/admin/Payments.jsx` | Admin card invoices + crypto intent ledger |

---

## 4. Environment

```bash
# Stripe
STRIPE_SECRET_KEY=sk_test_...
STRIPE_PUBLISHABLE_KEY=pk_test_...   # returned to the client, unused by the UI
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_CURRENCY=usd

# Return URLs. Falls back to FRONTEND_ORIGIN.
APP_URL=http://localhost:5173

# Crypto (read-only Binance key: deposit history + address only)
BINANCE_API_KEY=
BINANCE_API_SECRET=
BINANCE_BASE_URL=https://api.binance.com
BINANCE_DEPOSIT_COIN=USDT
BINANCE_DEPOSIT_NETWORK=TRX
PAYMENTS_TOLERANCE_PERCENT=2
PAYMENTS_POLL_SECONDS=45

# Periods
SUBSCRIPTION_TRIAL_DAYS=14
SUBSCRIPTION_PERIOD_DAYS=30
```

Three different readiness flags matter, and they are not interchangeable:

| Helper | True when | Gates |
|---|---|---|
| `stripeConfigured()` | `STRIPE_SECRET_KEY` set | Invoice listing, billing portal |
| `webhookConfigured()` | `STRIPE_WEBHOOK_SECRET` set | Webhook route |
| `billingEnabled()` | **both** set | Card checkout offered at all |

`billingMode()` returns `'live'` when the secret matches `/^(sk\|rk)_live/`,
otherwise `'test'`. The UI shows a `stripe test` chip when it is not live.

> Never copy a `stripe listen` secret into a deployed endpoint. Each webhook
> endpoint has its own signing secret.

---

## 5. Plans — database-backed, seeded from code

`config/plans.js` is only the **seed**. `initPlanStore()` runs at boot and
upserts each plan with `$setOnInsert`, so it never overwrites an admin edit.

Seeded catalogue:

| ID | Name | Audience | Price | Seats | Features |
|---|---|---|---|---|---|
| `student-basic` | Student Basic | student | 0 USDT | 1 | — |
| `student-pro` | Student Pro | student | 9 USDT / month | 1 | `orchestration`, `video` |
| `institution-starter` | Institution Starter | institution | 49 USDT / month | 10 | `orchestration`, `video` |
| `institution-scale` | Institution Scale | institution | 149 USDT / month | 50 | `orchestration`, `video` |

`FEATURES = ['orchestration', 'video']` is the closed vocabulary. Admin edits are
validated against it.

Runtime shape (`planStore.shape()`):

```js
{
  id, name, audience, amountUsdt, period, summary,
  features: [...],                       // display highlights
  entitlements: { seats, features: [] },  // enforcement
  stripeProductId,                        // persisted on the Plan document
}
```

`amountUsdt` is both the crypto amount and the card price — card charges are
USD at par, so `$9` and `9 USDT` are the same plan.

Admins edit prices and entitlements at runtime:

```
GET   /api/admin/plans
PATCH /api/admin/plans/:planId   { name?, amountUsdt?, period?, summary?, seats?, features?, highlights? }
```

`PATCH` validates feature names, saves, calls `reloadPlanStore()`, and writes an
audit record with before/after. **No deploy is needed.**

### Card prices follow the catalogue

`ensureStripePrice(plan)`:

1. Look up `stripe.prices.list({ lookup_keys: ['fablet_<planId>'] })`.
2. If the active price matches amount, currency and interval → reuse it.
3. Otherwise create a product if `Plan.stripeProductId` is missing/stale
   (`Fablet <plan name>`), then create the price with
   `lookup_key: 'fablet_<planId>'` and **`transfer_lookup_key: true`**.

Interval comes from `period`: `/year|annual/i` → `year`, else `month`.

That lookup key is what `resolvePlanId()` reads back from a subscription, so a
plan→price association survives price edits. Existing subscriptions keep the
price they were sold at until the plan is changed.

---

## 6. The billing account

One `Subscription` document per **account**, keyed `"<type>:<id>"`:

- `user:<userId>` — a student is billed individually.
- `institution:<institutionId>` — the whole institution is billed as one account;
  seats come from the plan.

`middleware/account.js` resolves this from the authenticated user, so every
billing route reads `req.account.type` / `req.account.id`. This is the only
reason the same `BillingPanel` works for both audiences — the plan list differs,
the machinery does not.

### User vs account

`User` holds identity and role. **Entitlements are not stored on the user.**
`entitlementsFor()` recomputes them from the subscription each read, so a plan
edit or an expiry is reflected immediately.

---

## 7. Data model

### `Subscription`

| Field | Type | Meaning |
|---|---|---|
| `accountId` | `String` unique | `"user:<id>"` or `"institution:<id>"` |
| `accountType` | `'user' \| 'institution'` | Billing audience |
| `planId` | `String` | Current plan |
| `status` | `'trialing' \| 'active' \| 'canceled' \| 'expired'` | Local state |
| `provider` | `String \| null` | `'stripe'`, `'crypto'`, or `null` |
| `seats` | `Number` | Copied from the plan's entitlements |
| `currentPeriodStart` / `currentPeriodEnd` | ISO `String` | Billing period |
| `trialEndsAt` | ISO `String \| null` | Institution trial |
| `canceledAt` | ISO `String \| null` | When cancellation was requested |
| `activatedAt` | ISO `String \| null` | First activation |
| `lastPaymentReference` | `String \| null` | Idempotency key for `activateSubscription` |
| `stripeCustomerId` | `String` sparse unique | `cus_...` |
| `stripeSubscriptionId` | `String` sparse unique | `sub_...` |
| `stripeStatus` | `String \| null` | Raw Stripe status, including `past_due` |
| `cancelAtPeriodEnd` | `Boolean` | Mirrors Stripe |
| `history` | `[historyEntry]` | Capped at 100, newest first |

`historyEntry` = `{ at, action, detail, reference }` with no `_id`.

First read creates the row (`getSubscription`), with a deliberate split:

- **student** → `planId: student-basic`, `status: 'active'`, no period end.
- **institution** → `planId: institution-starter`, `status: 'trialing'`,
  period and trial end at `SUBSCRIPTION_TRIAL_DAYS`.

### `PaymentIntent`

| Field | Meaning |
|---|---|
| `reference` | `FBLT-<base36 stamp>-<4 hex>`, unique, shown to the user |
| `accountId` / `accountType` | Same key shape as `Subscription` |
| `userId`, `userName`, `userEmail` | Who started it |
| `planId`, `planName`, `planPeriod` | What is being bought |
| `expectedAmount`, `tolerancePercent`, `minAmount`, `maxAmount` | Matching band (`2%` by default) |
| `asset`, `network`, `address` | `USDT` / `TRX` / the Binance deposit address |
| `status` | `awaiting_payment \| confirmed \| overpaid \| mismatch \| expired \| failed` |
| `matchedTotal`, `consumedTxIds` | What settled it, and which deposits were spent |
| `createdAt`, `expiresAt` | 60-minute window (`PAYMENT_WINDOW_MINUTES`) |
| `checkedAt`, `confirmedAt`, `attemptCount` | Reconciliation bookkeeping |
| `demo` | Set when an admin settled it manually |

`provider` on this model is fixed to `'crypto'`. Card payments are not intents.

### `StripeEvent`

`{ eventId (unique), type, accountId, receivedAt }` with a TTL index expiring
after **90 days**. This is the webhook idempotency ledger.

### `Plan`

Covered in section 5.

---

## 8. API surface

Base path `/api/subscriptions`.

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| `GET` | `/plans` | Public | — | `{ plans }` (optional `?audience=student\|institution`) |
| `GET` | `/` | Account | — | Whole billing state |
| `POST` | `/checkout` | Account | `{ planId, provider?: 'crypto'\|'stripe' }` | Card: `201`/`200` checkout URL or update · Crypto: `201 { intent }` |
| `POST` | `/confirm` | Account | `{ intentId? }` | `{ settled, intent, subscription? }` |
| `POST` | `/stripe/confirm` | Account | `{ sessionId }` | `{ settled, subscription, sessionStatus, paymentStatus }` |
| `POST` | `/stripe/portal` | Account | — | `{ url }` |
| `POST` | `/crypto/cancel` | Account | — | `{ intent }` |
| `POST` | `/cancel` | Account | — | `{ subscription }` |
| `POST` | `/resume` | Account | — | `{ subscription }` |

Everything except `/plans` sits behind
`requireAuth → resolveAccount → attachEntitlements`.

### The `GET /` payload

This is the single read the whole UI is built on:

```js
{
  account: { type, id },
  subscription, live, expired, reason, features, seats, allFeatures,  // entitlements
  plans: [...],                    // only this account's audience
  providers: [
    { id: 'stripe', label: 'Card (Stripe)', available, mode, currency, hosted: true },
    { id: 'crypto', label: 'Crypto (USDT)', available, asset, network },
  ],
  stripe: { configured, webhookConfigured, mode, customer, subscription,
            status, cancelAtPeriodEnd, portalAvailable },
  openIntent: {...} | null,
  invoices: [...],                 // crypto intents + Stripe invoices, newest 25
}
```

Stripe IDs in `subscription`, `stripe.customer` and `stripe.subscription` are
**redacted** by `redactStripeId()` — `cus_…AbCd` style. Full IDs never leave the
server.

`invoices` merges two ledgers: serialized crypto intents and Stripe invoices
(`serializeStripeInvoice`, amount in major units, `asset: 'USD'`).

### Admin

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/admin/plans` | Live catalogue + `FEATURES` |
| `PATCH` | `/api/admin/plans/:planId` | Edit price, seats, features |
| `GET` | `/api/admin/stripe/payments` | Recent card invoices, `{ configured, webhookConfigured, mode, invoices }` |
| `GET` | `/api/admin/payments` | Crypto intent ledger (200 newest) |
| `POST` | `/api/admin/payments/:id/settle` | Demo-settle an intent without a chain deposit |
| `GET` | `/api/admin/subscriptions` · `/analytics` · `/:accountId` | Billing overview |
| `POST` | `/api/admin/subscriptions/:accountId/activate` · `/cancel` · `/resume` | Manual override |
| `PATCH` | `/api/admin/subscriptions/:accountId` | Direct field edit |

Every admin mutation writes an audit record.

---

## 9. Card flow (Stripe)

### 9.1 Start checkout

`POST /api/subscriptions/checkout { planId, provider: 'stripe' }` →
`startStripeCheckout()`, which in order:

1. Rejects if `!billingEnabled()` → `503`.
2. Rejects a free plan → `400 "That plan is free — nothing to pay"`.
3. Ensures the local subscription row and the Stripe customer.
4. **Existing subscription?** Retrieve it.
   - `active` / `trialing` / `past_due` → `changeStripePlan()` and return
     `{ provider: 'stripe', mode: 'updated', subscription }`. **No second
     subscription is created.**
   - `unpaid` → `409`, settle it in the portal first.
5. **Otherwise adopt.** `adoptExistingSubscription()` lists the customer's
   subscriptions and applies the first live one. This covers a webhook that
   arrived before the first billing read, or a subscription created directly in
   the dashboard.
6. **Otherwise create a Checkout Session.**

```js
await stripe.checkout.sessions.create({
  mode: 'subscription',
  customer: customerId,
  client_reference_id: accountId,          // "user:<id>" | "institution:<id>"
  line_items: [{ price: price.id, quantity: 1 }],
  success_url: `${appUrl}${returnPath}?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
  cancel_url:  `${appUrl}${returnPath}?checkout=cancelled`,
  allow_promotion_codes: true,
  billing_address_collection: 'auto',
  customer_update: { address: 'auto', name: 'auto' },
  subscription_data: {
    metadata: { accountId, accountType, planId },
    ...(trialDays > 0 ? { trial_period_days: trialDays } : {}),
  },
  metadata: { accountId, accountType, planId },
})
```

`returnPath` is `/dashboard/premium` for students, `/institution/billing` for
institutions. `{CHECKOUT_SESSION_ID}` must stay a literal — Stripe replaces it.

`trialDays` carries the **remaining** institution trial, so a school that
upgrades mid-trial is not given a fresh one.

Finally `expireOpenCryptoIntent(accountId)` closes any waiting deposit: a card
payment supersedes it.

### 9.2 Return → confirm

`BillingPanel` reads `?checkout=` on mount:

- `success` with `session_id` → `POST /stripe/confirm`.
- `cancelled` → "Card checkout canceled. Nothing was charged."
- The query string is then stripped with `navigate(..., { replace: true })`.

`confirmStripeCheckout()` enforces ownership before touching state:

- `session.client_reference_id` or `metadata.accountId` must equal the caller's
  accountId → else `403`.
- With no account reference, the session's customer must match the stored
  `stripeCustomerId` → else `403`.

It then re-retrieves the subscription with `expand: ['items.data.price']`, calls
`applyStripeSubscription()`, expires the open crypto intent, and reports
`settled` when the local status is `active`, `trialing` or `canceled`.

Confirm is a **UX shortcut**, not the source of truth. The webhook is.

### 9.3 Webhook

Mounted in `index.js` **above** `cookieParser()` and `express.json()`:

```js
app.use('/api/subscriptions/stripe/webhook', stripeWebhookRouter)
```

`routes/stripeWebhook.js` uses `express.raw({ type: 'application/json' })`, so
`req.body` is the exact `Buffer` Stripe signed. Any JSON parser ahead of it
silently breaks every signature.

Handler contract:

| Condition | Response |
|---|---|
| `!secretKey \|\| !webhookSecret` | `503` |
| Signature invalid | `400` |
| Event already in `StripeEvent` | `200 { received: true, duplicate: true }` |
| Handler threw | `500` — Stripe retries |
| Success | `200 { received: true, handled: true, type }` |

Handled events:

| Event | Effect |
|---|---|
| `checkout.session.completed` | `syncCheckoutSession()` |
| `checkout.session.async_payment_succeeded` | Same, for delayed methods |
| `customer.subscription.created` | `applyStripeSubscription()` |
| `customer.subscription.updated` | Renewals, status changes, plan changes |
| `customer.subscription.deleted` | Canceled / expired |
| `invoice.paid` | Re-sync so the period advances (attaches the invoice id as reference) |
| `invoice.payment_failed` | Re-sync so `past_due` projects |
| `invoice.payment_action_required` | Re-sync (3-D Secure needed) |
| `customer.subscription.trial_will_end` | History note only — no state change |

Anything else is acknowledged and ignored. Duplicate suppression is by
`event.id`, recorded after the handler succeeds, so a failed event is retried
and a successful one is not re-applied.

### 9.4 Status mapping

`statusForStripe()` is the only translation from Stripe to local state:

| Stripe status | Local `status` | Effect |
|---|---|---|
| `trialing` | `trialing` | Full access |
| `active` | `active` | Full access |
| `past_due` | `active` | Kept live while Stripe retries; `stripeStatus` preserves `past_due` |
| `canceled` | `canceled` if period end is future, else `expired` | Access until period end |
| `unpaid`, `incomplete_expired`, `paused` | `expired` | No access |
| `incomplete` | — (`null`) | Linkage stored, entitlement untouched |

`incomplete` is deliberately not mapped: an unfinished checkout has not paid, and
guessing would cut off a working plan.

Period bounds come from `current_period_start/end`, falling back to the first
subscription item's fields (newer API versions moved them).

### 9.5 Plan changes

`changeStripePlan()` updates the **existing** subscription item:

```js
await stripe.subscriptions.update(existing.id, {
  items: [{ id: item.id, price: price.id }],
  proration_behavior: 'create_prorations',
  cancel_at_period_end: false,
  metadata: { accountId, accountType, planId: plan.id },
})
```

`create_prorations` defers the difference to the next invoice rather than forcing
an immediate charge and a new 3-D Secure challenge. The response is applied to
Mongo immediately, so the UI updates without waiting for a webhook.

### 9.6 Portal, cancel, resume

- `POST /stripe/portal` requires only `stripeConfigured()` and a customer; creates
  a `billingPortal.sessions` for payment methods, invoices and cancellation,
  returning to the same billing page.
- `POST /cancel` → `cancelStripeSubscription()` sets `cancel_at_period_end: true`
  and re-projects. Access continues until the period ends.
- `POST /resume` → clears `cancel_at_period_end`. If Stripe says the subscription
  is already `canceled`, it answers `409` and a new checkout is required.
- Both routes fall back to `cancelSubscription()` / `resumeSubscription()` when
  `provider !== 'stripe'`, which is how crypto and admin-settled plans cancel.

### 9.7 History written by the projection

`applyStripeSubscription()` appends only what actually changed, so a duplicate
event cannot duplicate history: `subscription.plan_changed`,
`cancel_scheduled`, `resumed`, `activated`, `trial_started`, `canceled`,
`expired`, `renewed`, `payment_failed`, `payment_recovered`,
`trial_ending` (from the note path).

It compares 14 tracked fields and **returns without saving when nothing differs**.
That is the other half of idempotency, alongside the event ledger.

---

## 10. Crypto flow (Binance)

Truth about whether a deposit landed comes from Binance, never from the client.

### 10.1 Start

`POST /checkout { planId }` (provider defaults to `crypto`):

1. Validate plan and that its `audience` matches the account type.
2. Refuse a free plan.
3. **Refuse if the account is card-billed** — a live Stripe subscription
   (`active`/`trialing`/`canceled`) answers `409` so one period cannot be
   charged twice.
4. Refuse if an intent is already open (`409` with the intent).
5. `503` if Binance is not configured.
6. Fetch the deposit address (read-only), create the intent.

The intent carries a 60-minute window, the expected amount, and a ±2% band
(`PAYMENTS_TOLERANCE_PERCENT`).

### 10.2 Settlement

Two triggers, one core:

- `POST /confirm` — the user pressed "I have paid — check now".
- `lib/paymentWatcher.js` — polls `reconcilePayments()` every
  `PAYMENTS_POLL_SECONDS` (45s), unref'd so it never holds the process open, and
  disabled entirely when Binance is not configured.

`reconcileIntents()` is a **pure function** — no I/O, so the money rules are
unit-testable. Its rules:

- Only deposits with status in `{1, 6}` (`CREDITED_STATUSES`) and `amount > 0`.
- A `txId` already claimed by any intent is never credited again — one deposit
  can settle exactly one subscription.
- Intents are processed **oldest first**.
- A deposit counts only if
  `insertTime >= intent.createdAt - 60s` (a small clock-skew allowance).
- Candidates are summed until the expected amount is reached.

Outcomes:

| Sum | Status | Meaning |
|---|---|---|
| `>= minAmount` and `<= maxAmount` | `confirmed` | Settled |
| `> maxAmount` | `overpaid` | Settled; overpayment noted for finance |
| `> 0` but `< minAmount` | `mismatch` | Partial; message states the shortfall |
| `0` and past `expiresAt` | `expired` | Window closed |

On `confirmed`/`overpaid`, `activateSubscription()` runs with
`provider: 'crypto'` and the tx id as reference.

### 10.3 Activation semantics

`activateSubscription()` is idempotent per `lastPaymentReference`: the same
reference twice returns the current row unchanged. Otherwise it:

- sets the plan, `status: 'active'`, `periodDays` from `SUBSCRIPTION_PERIOD_DAYS`
  (30),
- clears `trialEndsAt` and `canceledAt`, stamps `activatedAt`,
- when the provider is **not** `stripe`, nulls `stripeSubscriptionId` and
  `stripeStatus` and clears `cancelAtPeriodEnd` — the ends become uncoupled —
  **but keeps `stripeCustomerId`**, so a later card checkout reuses the customer,
- prepends a `subscription.activated` history entry.

### 10.4 Cancel a waiting payment

`POST /crypto/cancel` marks the open intent `expired` with
`"Canceled by the account owner."`, freeing the account to choose another method.

### 10.5 Read-only by construction

`lib/binance.js` exposes only `serverTime`, `accountBalances`,
`depositHistory`, `depositAddress`, `tickerPrices`. There is **no generic request
helper**, so nothing in the module can reach an order, transfer or withdrawal
route. The API key should still carry no withdrawal or trading scope.

---

## 11. Provider arbitration

The invariant: **one live paid period per account.**

| Action | Guard |
|---|---|
| Start card checkout | Expires any open crypto intent |
| Start crypto checkout | `409` while a live Stripe subscription exists |
| Crypto settles | Clears the Stripe subscription link, keeps the customer |
| Cancel / resume | Routes to Stripe when `provider === 'stripe'`, else local |

The UI enforces the same rule by only offering one method's plans at a time; the
server enforces it regardless.

---

## 12. Entitlements

```js
const isLive = (sub, now = Date.now()) =>
  sub.status === 'active' ||
  ((sub.status === 'trialing' || sub.status === 'canceled') &&
    sub.currentPeriodEnd && Date.parse(sub.currentPeriodEnd) > now)
```

Note that `canceled` stays live until the period actually ends — canceling
schedules the end, it does not remove access.

`entitlementsFor()` returns:

```js
{ subscription, live, expired, reason, features, seats, allFeatures }
```

- `features` is `[]` when not live, so a lapsed account cannot pass a feature
  check by retaining its plan id.
- `reason` is a human string used by the 402 response.
- `seats` always comes from the plan's entitlements.

Enforcement is `requireFeature(feature)` on premium endpoints:

- not live → `402 { code: 'upgrade_required', feature, entitlements }`
- live but missing the feature → `402` with the current `features`

Hiding a button is not enforcement; the gate runs server-side.

---

## 13. Security model

| Concern | Handling |
|---|---|
| Card data | Never reaches Fablet — Stripe-hosted Checkout only |
| API auth | `requireAuth` cookie session, then `resolveAccount` |
| Checkout ownership | `client_reference_id`/`metadata.accountId`, or customer fallback |
| Webhook authenticity | `constructEvent()` over the raw body + `stripe-signature` |
| Raw body integrity | `express.raw()` mounted before every parser |
| Replay / duplicate | `StripeEvent.eventId` unique index, 90-day TTL |
| Secret exposure | Stripe IDs redacted in every response; secrets server-only |
| Price tampering | Client sends a plan **id**; amount is read from the catalogue |
| Open redirect | Return URLs built from `APP_URL`, never from request data |
| Crypto spoofing | Settlement reads Binance deposits only; the client cannot assert payment |
| Double settlement | `txId` claimed once globally + `lastPaymentReference` |
| Unauthenticated premium | `requireFeature` on the endpoint, not just the UI |

Caveats worth knowing:

- The webhook is not rate-limited separately; signature verification is the gate.
- Admin `POST /payments/:id/settle` marks an intent paid **without a deposit**.
  It is a demo/finance override — it sets `demo: true` and writes an audit record,
  but it is not a payment proof.
- `GET /plans` is public and exposes prices, which is intentional.

---

## 14. Errors

Billing routes answer `{ error }`. Stripe failures preserve an explicit
`error.status` when set, otherwise `502`.

| Status | When |
|---|---|
| `400` | Invalid/unknown plan, free plan, plan audience mismatch, missing `sessionId` |
| `401` | No valid session |
| `402` | `upgrade_required` from `requireFeature` |
| `403` | Checkout belongs to another account |
| `404` | No waiting intent, or intent not yours |
| `409` | Crypto waiting already open · account is card-billed · Stripe `unpaid` |
| `502` | Stripe or Binance call failed |
| `503` | Card not configured, crypto not configured, webhook not configured |
| `500` | Webhook handler threw (Stripe retries) |

The UI surfaces `err.message` inline in `BillingPanel` as a red bordered alert,
and success/notice in a green one. There are no toasts.

---

## 15. Running it locally

```bash
# API (port 4000)
cd apps/api && npm install && npm run dev

# Web (port 5173, proxies /api)
cd apps/web && npm install && npm run dev
```

Forward webhooks and copy the printed secret into `apps/api/.env`:

```bash
stripe listen --forward-to localhost:4000/api/subscriptions/stripe/webhook
stripe trigger customer.subscription.updated
```

Checks:

```bash
# Public catalogue
curl http://localhost:4000/api/subscriptions/plans

# Billing state (needs the session cookie)
curl -b "…" http://localhost:4000/api/subscriptions
```

Test cards:

| Scenario | Card |
|---|---|
| Success | `4242 4242 4242 4242` |
| Declined | `4000 0000 0000 0002` |
| 3-D Secure | `4000 0025 0000 3155` |

Any future expiry, any CVC.

Crypto needs a Binance key. Without one the provider reports
`available: false` and only card is offered. `POST /api/subscriptions/confirm`
cannot settle anything, and the watcher logs
`[payments] watcher disabled: Binance is not configured`.

---

## 16. Known gaps

1. **`adaptive_pricing` is not disabled on the Checkout Session.** Stripe may
   present a converted local currency to a buyer outside the US even though the
   price is USD at par. Add `adaptive_pricing: { enabled: false }` if that
   matters.
2. **Prorations are deferred.** `create_prorations` puts the difference on the
   next invoice. Switching to `always_invoice` requires handling 3-D Secure
   mid-flow.
3. **Invoice history is read live from Stripe.** `GET /` calls
   `invoices.list` on every load; a Stripe outage makes the invoice table empty
   while the rest of the payload still succeeds (`try/catch` around it).
4. **No refund or dispute handling.** Neither is projected into the local
   subscription.
5. **`expired` is only set by a Stripe sync**, not by a scheduled job. A crypto
   period that lapses shows as live until something calls `entitlementsFor()`
   with a past `currentPeriodEnd` — which `isLive` then correctly reports as not
   live, but the stored `status` stays `active`.
6. **One subscription per account is enforced by a unique index**, not by an
   application check. A second checkout for the same account relies on the
   adoption path in 9.1.
7. **The crypto tolerance is global.** `PAYMENTS_TOLERANCE_PERCENT` applies to
   every plan; per-plan tolerance would need a schema change.
8. **`student-basic` has `currentPeriodEnd: null`.** Any code that formats the
   period end must handle null (the UI already branches on it).

---

## 17. Quick reference

```text
Billing base:          /api/subscriptions
Webhook:               POST /api/subscriptions/stripe/webhook   (raw body, no auth)
Card return:           /dashboard/premium?checkout=success&session_id=...
                       /institution/billing?checkout=success&session_id=...
Cancel return:         ...?checkout=cancelled
Plan catalogue seed:   apps/api/src/config/plans.js
Live catalogue:        Plan collection + lib/planStore.js cache
Projection:            lib/subscriptions.js
Stripe integration:    lib/stripe.js
Crypto matching:       lib/payments.js (pure core: reconcileIntents)
Crypto polling:        lib/paymentWatcher.js
Entitlement gate:      middleware/entitlements.js → requireFeature()
Frontend:              apps/web/src/lib/billing.js + components/billing/BillingPanel.jsx
```

The mental model: **plans live in the database, checkout sessions and deposit
intents are disposable, `Subscription` is the only projection, and card +
crypto are two entry points that both end in one account-level state.**

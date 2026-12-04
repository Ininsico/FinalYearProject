# Stripe & Crypto Billing — Deployment Runbook

Deploying and operating Fablet's billing: Stripe card checkout alongside the
crypto (USDT/Binance) deposit matcher.

> How the code works: [`stripe-implementation.md`](./stripe-implementation.md).
> The platform deploy pipeline: [`deployment.md`](./deployment.md).

**Current state: no verified production billing record exists in this repo.**
Everything below is the procedure to deploy and verify, not a claim that it has
been done. Section 11 is the record table to fill in after a real run.

## Contents

1. [What ships](#1-what-ships)
2. [Deployment checklist](#2-deployment-checklist)
3. [Environment variables](#3-environment-variables)
4. [Stripe dashboard setup](#4-stripe-dashboard-setup)
5. [Crypto setup (Binance)](#5-crypto-setup-binance)
6. [Deploying through the VM pipeline](#6-deploying-through-the-vm-pipeline)
7. [Verification runbook](#7-verification-runbook)
8. [End-to-end test script](#8-end-to-end-test-script)
9. [Going live](#9-going-live)
10. [Troubleshooting](#10-troubleshooting)
11. [Deployment record](#11-deployment-record)
12. [Security checklist](#12-security-checklist)
13. [Operational reference](#13-operational-reference)

---

## 1. What ships

| Piece | Value |
|---|---|
| Site | `https://fablet.artdevelopers.site` |
| Billing base path | `/api/subscriptions` |
| Webhook path | `/api/subscriptions/stripe/webhook` |
| Checkout type | Stripe-hosted Checkout (redirect, no Stripe.js) |
| Payment providers | `stripe` (card, USD) · `crypto` (USDT on TRX via Binance) |
| Plans | `student-basic` (free) · `student-pro` (9 USDT) · `institution-starter` (49 USDT) · `institution-scale` (149 USDT) |
| Plan storage | MongoDB `plans` collection, seeded from `config/plans.js` |
| API service | systemd `fablet-api`, port **4000** |
| Web root | `/var/www/fablet` |
| Source checkout | `/var/www/fablet-src` |
| API env file | `/var/www/fablet-src/apps/api/.env` |
| Payment watcher | in-process, `PAYMENTS_POLL_SECONDS` (default 45s) |

Two independent integrations, one subscription projection:

- **Card** — Stripe Checkout + Billing Portal, webhooks project state.
- **Crypto** — deposit address + intent, a poller matches Binance deposits.

An account holds exactly one live paid period; the two methods are mutually
exclusive while a period is live.

---

## 2. Deployment checklist

Short version for a fresh environment.

- [ ] `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` set in
      `apps/api/.env` — **both**, or card checkout is not offered at all.
- [ ] `APP_URL` set to the real browser origin, with `https://` in production.
- [ ] Webhook endpoint created in the Stripe dashboard pointing at
      `/api/subscriptions/stripe/webhook`, subscribed to the nine events.
- [ ] Its signing secret copied into `STRIPE_WEBHOOK_SECRET` (test and live
      endpoints have different secrets).
- [ ] Billing Portal activated in the dashboard.
- [ ] `BINANCE_API_KEY` / `BINANCE_API_SECRET` set — **read-only key**, deposit
      history and address scopes only.
- [ ] `BINANCE_DEPOSIT_COIN` / `BINANCE_DEPOSIT_NETWORK` match the account.
- [ ] nginx proxies `/api/` to `127.0.0.1:4000` without touching the body.
- [ ] API restarted with the new environment, health check green.
- [ ] `GET /api/subscriptions/plans` returns the four seeded plans.
- [ ] One full test-mode card checkout completed.
- [ ] One crypto intent created, a real deposit matched, period activated.
- [ ] Test customer, subscription and intent cleaned up.
- [ ] Switch to live keys only after the above pass.

---

## 3. Environment variables

In `/var/www/fablet-src/apps/api/.env` (and locally in `apps/api/.env`):

```bash
# --- Card payments (Stripe Checkout + Billing Portal) ---
STRIPE_SECRET_KEY=sk_test_...
STRIPE_PUBLISHABLE_KEY=pk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_CURRENCY=usd

# --- Return URLs ---
# Falls back to FRONTEND_ORIGIN. Must be the real browser origin.
APP_URL=https://fablet.artdevelopers.site

# --- Crypto payments (read-only Binance deposit matching) ---
# Read-only key: deposit history + deposit address only.
# Never enable withdrawal or trading scopes on this key.
BINANCE_API_KEY=
BINANCE_API_SECRET=
BINANCE_BASE_URL=https://api.binance.com
BINANCE_DEPOSIT_COIN=USDT
BINANCE_DEPOSIT_NETWORK=TRX
PAYMENTS_TOLERANCE_PERCENT=2
PAYMENTS_POLL_SECONDS=45

# --- Periods ---
SUBSCRIPTION_TRIAL_DAYS=14
SUBSCRIPTION_PERIOD_DAYS=30
```

| Variable | Required | Secret | Notes |
|---|---|---|---|
| `STRIPE_SECRET_KEY` | For card | **yes** | Server only. Prefix drives `billingMode()`. |
| `STRIPE_PUBLISHABLE_KEY` | No | no | Returned by the API; the UI uses hosted checkout and never reads it. |
| `STRIPE_WEBHOOK_SECRET` | For card | **yes** | From the exact endpoint. Different per endpoint and per mode. |
| `STRIPE_CURRENCY` | No | no | Default `usd`. Card charges are at par with USDT. |
| `APP_URL` | Yes | no | Checkout return URLs and portal return. Trailing slashes stripped. |
| `BINANCE_API_KEY` | For crypto | **yes** | Read-only scope only. |
| `BINANCE_API_SECRET` | For crypto | **yes** | Read-only scope only. |
| `PAYMENTS_TOLERANCE_PERCENT` | No | no | Default `2`. Matching band either side of the price. |
| `PAYMENTS_POLL_SECONDS` | No | no | Default `45`. Clamped to a 10s floor. |

### Readiness is three separate flags

Misconfiguring one produces a confusing partial state. From `config/env.js` and
`lib/stripe.js`:

| Flag | True when | What breaks without it |
|---|---|---|
| `stripeConfigured()` | `STRIPE_SECRET_KEY` set | Invoice listing, portal |
| `webhookConfigured()` | `STRIPE_WEBHOOK_SECRET` set | Webhook route returns `503` |
| `billingEnabled()` | **both** set | Card checkout is not offered at all |

So setting the secret key but not the webhook secret means **card checkout is
silently unavailable** rather than half-working. Both must be present.

The API boots cleanly with no billing configured — that is intentional, not a
failure. `GET /` then reports `providers[].available: false`.

### Updating environment only

```bash
ssh root@<vm>
cd /var/www/fablet-src/apps/api
nano .env
systemctl restart fablet-api
systemctl status fablet-api --no-pager
```

A plain `systemctl restart` re-reads the file, so no special flag is needed —
but confirm the health check passes afterwards (section 6).

---

## 4. Stripe dashboard setup

### 4.1 Test mode first

1. Enable **Test mode** in the dashboard.
2. **Developers → API keys** → copy the secret (`sk_test_...`).
3. Put it in `STRIPE_SECRET_KEY`.
4. Keep `sk_live_...` out of the system until the test flow has passed.

### 4.2 Webhook endpoint

**Developers → Webhooks → Add endpoint.**

```text
https://fablet.artdevelopers.site/api/subscriptions/stripe/webhook
```

Subscribe to exactly these nine events:

```text
checkout.session.completed
checkout.session.async_payment_succeeded
customer.subscription.created
customer.subscription.updated
customer.subscription.deleted
invoice.paid
invoice.payment_failed
invoice.payment_action_required
customer.subscription.trial_will_end
```

`invoice.payment_action_required` matters: it is how a 3-D Secure challenge on a
renewal reaches the local `past_due` projection.
`customer.subscription.trial_will_end` only writes a history note, but it gives
institutions a visible warning ahead of trial expiry.

Then reveal the **Signing secret** (`whsec_...`) and put it in
`STRIPE_WEBHOOK_SECRET`. Use **Send test webhook** and confirm a `2xx`.

### 4.3 Billing Portal

**Settings → Billing → Customer portal** → activate. At minimum enable:

- update payment methods
- view invoices
- cancel subscriptions

The portal is for card details, invoices and cancellation only. Plan switching
happens in the app (section 8.3), because Fablet prices are provisioned
server-side from the catalogue — they *are* reusable catalog prices, so plan
switching in the portal is technically possible, but the app's flow is the
supported path and keeps proration behaviour predictable.

### 4.4 Products and prices

**Nothing needs to be pre-created.** On first checkout for a plan,
`ensureStripePrice()` provisions the product (`Fablet <Plan Name>`) and a price
with `lookup_key: fablet_<planId>`.

Consequences worth knowing:

- Editing a plan price in the admin console creates a **new** price and
  transfers the lookup key. Existing subscriptions keep the price they were sold
  at until the plan is changed.
- The dashboard will accumulate historical prices. Archive old ones if they
  clutter the catalogue — do not delete a price an active subscription uses.
- `Plan.stripeProductId` is stored on the Plan document, so a later deployment
  reuses the same product.

### 4.5 Cloudflare / WAF

If the domain is behind Cloudflare:

- Do not challenge, CAPTCHA or "Under Attack" the webhook path.
- Allow Stripe's POSTs through the WAF.
- nginx must proxy the body unchanged.

A block appears in Stripe's delivery log as a non-2xx and the signature never
reaches Node.

---

## 5. Crypto setup (Binance)

### 5.1 The key must be read-only

Create the API key with **only**:

- Enable Reading ✔
- Deposit history / wallet address read ✔

**Disable** spot & margin trading, futures, withdrawals, and internal transfers.
`lib/binance.js` exposes no generic request helper, so the code cannot reach
those routes — but the key itself must not be able to either. Treat this as
defence in depth, not as the only control.

### 5.2 Network and coin

```bash
BINANCE_DEPOSIT_COIN=USDT
BINANCE_DEPOSIT_NETWORK=TRX
```

The network string is Binance's own (`TRX` for Tron). Using a network the account
cannot receive on makes `depositAddress()` fail at intent creation with
`502 Could not load the deposit address`.

### 5.3 Tolerance

`PAYMENTS_TOLERANCE_PERCENT=2` sets the accepted band:

- `minAmount = price × 0.98`
- `maxAmount = price × 1.02`

A deposit below the minimum becomes `mismatch` with the shortfall stated in the
message; above the maximum becomes `overpaid` (settled, flagged for finance).
This absorbs exchange and withdrawal fees on the buyer's side. Widen it if fees
routinely exceed 2%; narrow it if underpayment abuse appears.

### 5.4 Settlement cadence

The watcher polls every `PAYMENTS_POLL_SECONDS` (default 45s) and is disabled
entirely when Binance is not configured. It logs:

```text
[payments] watching USDT deposits on TRX every 45s
[payments] settled 1 payment intent(s)
[payments] watcher disabled: Binance is not configured
```

Settlement also happens on demand via `POST /api/subscriptions/confirm`, which
the UI calls every 20s while an intent is open, plus the "I have paid — check now"
button. So a buyer is not dependent on the poller's cadence.

### 5.5 Payment window

Intents expire after **60 minutes** (`PAYMENT_WINDOW_MINUTES`). An expired
intent does not settle; the buyer must start a new one. The countdown is shown in
the UI.

---

## 6. Deploying through the VM pipeline

Pushing to `main` triggers the GitHub webhook pipeline described in
[`deployment.md`](./deployment.md). A normal billing change needs no special
handling:

```bash
git add .
git commit -m "Describe the billing change"
git push origin main
```

The VM pulls, installs, builds `apps/web`, publishes `dist/` to `/var/www/fablet`,
restarts `fablet-api`, and health-checks the API.

Watch the deploy:

```bash
ssh root@<vm> "tail -f /var/www/fablet-src/logs/deploy.log"
```

### 6.1 After every deploy

```bash
ssh root@<vm> "\
  cd /var/www/fablet-src && git rev-parse --short HEAD && \
  systemctl is-active fablet-api && \
  curl -fsS http://127.0.0.1:4000/health"
```

Expected: the pushed commit, `active`, and `{"ok":true}`.

### 6.2 nginx requirements

- `location /api/` → `http://127.0.0.1:4000`, body passed through unchanged.
- **No** JSON parser, rewrite or buffering change in front of the webhook path.
- If Cloudflare is in front, exclude `/api/subscriptions/stripe/webhook`.

### 6.3 Deployment only needs the plan seed on first boot

`initPlanStore()` upserts any missing plan from `config/plans.js` with
`$setOnInsert`. It never overwrites an admin edit. To change a price, use the
admin console — not a deploy.

Boot log line to confirm:

```text
[plans] plan store init failed: ...     ← only on failure
```

No success line is printed; verify with `GET /api/subscriptions/plans`.

---

## 7. Verification runbook

### 7.1 Plan catalogue

```bash
curl -sS https://fablet.artdevelopers.site/api/subscriptions/plans | jq
```

Expect four plans: `0`, `9`, `49`, `149` USDT, with the student plans under
`audience: "student"` and the rest under `institution`.

```bash
# Audience filter
curl -sS "https://fablet.artdevelopers.site/api/subscriptions/plans?audience=student"
```

### 7.2 Billing state

Needs a signed-in session cookie.

```bash
curl -sS -b "access_token=..." https://fablet.artdevelopers.site/api/subscriptions | jq
```

Check:

- `providers[]` — both `stripe` and `crypto` report `available: true`.
- `stripe.configured`, `stripe.webhookConfigured`, `stripe.mode` all as expected.
- `live` matches the account's real state.
- `plans` only contains the account's audience.

### 7.3 Webhook endpoint

Valid signature → `200`. Invalid → `400`. Unset secrets → `503`.

```bash
# No signature: must be 400, not 200 and not 500
curl -sS -o /dev/null -w '%{http_code}\n' \
  -X POST https://fablet.artdevelopers.site/api/subscriptions/stripe/webhook \
  -H 'content-type: application/json' -d '{"id":"evt_test"}'
```

Then use the dashboard's **Send test webhook** for a real signed delivery.

Check for stuck deliveries with the Stripe API:

```js
const events = await stripe.events.list({ limit: 20 })
for (const e of events.data) console.log(e.id, e.type, e.pending_webhooks)
```

`pending_webhooks: 0` means nothing is left pending. Non-zero means the endpoint
is failing, disabled or blocked.

Inspect the endpoint itself:

```js
const ep = await stripe.webhookEndpoints.retrieve('we_...')
console.log(ep.status, ep.url, ep.enabled_events)
```

### 7.4 Idempotency ledger

```bash
ssh root@<vm> "mongosh \"\$MONGODB_URI\" --quiet --eval \
  'db.stripeevents.countDocuments()'"
```

Confirm re-delivering one event does not grow the count. The response for a
duplicate is `{ received: true, duplicate: true }`.

### 7.5 Payment watcher

```bash
ssh root@<vm> "journalctl -u fablet-api -n 100 --no-pager | grep -i payments"
```

Expect the `watching USDT deposits on TRX every 45s` line at boot when Binance
is configured, or the `disabled` line when it is not. If the key is missing, the
crypto provider reports `available: false` and only card is offered.

---

## 8. End-to-end test script

Run these in test mode.

### 8.1 Card purchase

1. Sign in as a student test account.
2. Open `/dashboard/premium` and scroll to `#plans`.
3. Select method **Card (Stripe)** — the chip should say either `stripe test` or
   nothing when live.
4. Choose Student Pro → **Pay by card**.
5. Stripe Checkout: card `4242 4242 4242 4242`, any future expiry, any CVC,
   any postal code.
6. Redirect returns to `/dashboard/premium?checkout=success&session_id=...`.
7. Expect the notice **"Card payment confirmed. Your plan is active."** and the
   plan chip reading `active` with `premium live`.

Confirm in the dashboard:

- Checkout session: `status: complete`, `payment_status: paid`, `amount_total: 900`, `currency: usd`.
- A subscription exists with `metadata.planId = student-pro` and
  `metadata.accountId = user:<id>`.
- The subscription's price has `lookup_key = fablet_student-pro`.

### 8.2 Plan change

Pro → Institution is not a valid cross-audience change; use a second student
plan only if one is added to the catalogue. Today the student audience has one
paid plan, so the meaningful plan-change test is an **institution** account:

`institution-starter` → `institution-scale` on the same account should:

- return `{ provider: 'stripe', mode: 'updated', subscription }`,
- change the existing subscription's item amount `4900 → 14900`,
- **not** create a second subscription.

Verify the subscription count for that customer is still `1`.

### 8.3 Portal

```text
POST /api/subscriptions/stripe/portal → { url: "https://billing.stripe.com/..." }
```

Open it, update a payment method, then return. The return lands on
`/dashboard/premium` or `/institution/billing`.

### 8.4 Cancel and resume

- **Cancel subscription** → expects
  `"Cancellation scheduled. Access continues until the period ends."`, local
  `cancel_at_period_end: true`, `status: canceled`, `live` still `true`.
- **Resume subscription** → expects
  `"Your subscription will renew automatically."` and `cancelAtPeriodEnd: false`.

### 8.5 Crypto, with a real deposit

1. Select method **Crypto (USDT)**.
2. Choose Student Pro → **Pay with crypto**.
3. An intent panel opens with the deposit address, the exact amount, a live
   countdown, and a `FBLT-...` reference.
4. Send exactly `9 USDT` on **TRX** to that address from an exchange or wallet.
5. Within ~45s (or immediately via **I have paid — check now**) the panel closes
   and the plan activates.

Confirm the intent moved `awaiting_payment → confirmed`, that `consumedTxIds`
contains the real tx id, and that `Subscription.lastPaymentReference` matches it.

**Send the same amount twice** — the second deposit must **not** extend the
period a second time; `consumedTxIds` makes the tx id single-use.
`subscription.activated` must appear once in history.

### 8.6 Underpayment

Send less than `98%` of the price. Expect the intent to become `mismatch` with a
message naming the shortfall, and the plan to stay inactive.

### 8.7 Cross-provider guard

With a live card subscription, attempt crypto checkout. Expect `409` explaining
the account is billed by card until the period ends. Then cancel the card
subscription and confirm crypto becomes available again.

### 8.8 Cleanup

```js
await stripe.subscriptions.cancel('sub_...')
await stripe.customers.del('cus_...')
```

Then remove the test MongoDB documents (`subscriptions`, `paymentintents`,
`stripeevents` for the test account). Do not delete a customer before cancelling
its subscription.

---

## 9. Going live

- [ ] Complete Stripe account activation (business, bank, tax identity).
- [ ] Replace `STRIPE_SECRET_KEY` with `sk_live_...`.
- [ ] Create a **live-mode** webhook endpoint with the same nine events.
- [ ] Put that endpoint's `whsec_...` into `STRIPE_WEBHOOK_SECRET`.
- [ ] Activate the **live** Billing Portal configuration.
- [ ] Set business name, statement descriptor, support email, receipts.
- [ ] Decide on Stripe Tax; configure tax codes and registrations if enabled.
- [ ] Rotate the Binance key if it was ever used in test or shared.
- [ ] Verify `stripe.mode` reports `live` in `GET /api/subscriptions`.
- [ ] Verify a live webhook delivery returns `2xx`.
- [ ] Run one real small-value card payment and refund it.
- [ ] Keep test keys in local/staging only.

Test and live webhook secrets are **not** interchangeable, and test and live
Customers/Subscriptions are entirely separate namespaces. A test
`stripeCustomerId` stored locally is meaningless in live mode — expect existing
test accounts to need a fresh checkout.

---

## 10. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Card option missing entirely | `billingEnabled()` false — secret **or** webhook secret unset | Set both, restart |
| `503 Card payments are not configured` | Same | Same |
| `503 Stripe webhooks are not configured` on the webhook | `STRIPE_WEBHOOK_SECRET` unset | Set it, restart |
| Checkout succeeds but lands on the wrong site | `APP_URL` wrong | Set the real origin, including `https://` |
| Webhook `400 Invalid signature` | Body parsed before the route, wrong secret, or proxy altered the body | Keep the raw router first; recopy the endpoint secret; check nginx/Cloudflare |
| Webhook `500` after a real payment | Handler threw | Read the log, fix, then **resend** the event from the dashboard |
| Paid but still on Basic | Webhook lost and confirm failed | Check Stripe delivery log; call `POST /api/subscriptions/stripe/confirm` with the session id |
| `403 This checkout belongs to another account` | Session id from another account or a stale URL | Use the correct account |
| `409 ... unpaid balance` | Stripe subscription is `unpaid` | Settle in the portal, then retry |
| `409 This account is billed by card...` | Live card subscription blocks crypto | Cancel the card subscription first |
| Second card subscription appeared | Adoption path skipped — check `stripeSubscriptionId` was stored | Inspect the subscription row; the guard is in `startStripeCheckout` |
| Portal says no billing account | No `stripeCustomerId` yet | Start a card checkout once |
| Crypto provider unavailable | Binance key unset | Set both keys, restart |
| `502 Could not load the deposit address` | Wrong coin/network, or key scope wrong | Check `BINANCE_DEPOSIT_*` and key permissions |
| Deposit arrived, nothing settled | Watcher off, wrong network, or amount outside the band | Check the log, check the intent status (`mismatch`/`expired`), widen tolerance |
| Intent stuck `awaiting_payment` past the window | Nobody reconciled it after expiry | Any `POST /confirm` or watcher tick marks it `expired` |
| Renewal date missing | Newer Stripe API moved `current_period_end` | Already handled via the `items.data[0]` fallback |
| Plan price edit did not affect existing subscribers | Expected — the sold price is kept | Change the plan to provision a new price |
| `past_due` not showing | Missing `invoice.payment_failed` / `payment_action_required` subscription | Add both events to the endpoint |
| `X-Forwarded-For` warning in logs | Express `trust proxy` off behind nginx | `app.set('trust proxy', 1)` — already set in `index.js`; check for a second proxy |

### Resending an event

Dashboard → Webhook endpoint → **Events** → pick the event → **Resend**. The
handler is idempotent by event id and by field comparison, so resending is safe.

### Inspecting one checkout session

```js
const s = await stripe.checkout.sessions.retrieve('cs_test_...', { expand: ['subscription'] })
console.log({
  status: s.status, payment_status: s.payment_status,
  customer: s.customer, subscription: s.subscription?.id,
  owner: s.client_reference_id, plan: s.metadata?.planId, amount: s.amount_total,
})
```

### Inspecting one intent

```js
db.paymentintents.findOne({ reference: 'FBLT-...' })
```

Look at `status`, `matchedTotal`, `consumedTxIds`, `statusMessage`, `expiresAt`.

---

## 11. Deployment record

Fill this in after a real production run. It is deliberately blank — no verified
billing deployment record exists in this repository.

| Item | Result |
|---|---|
| Deployed commit | _pending_ |
| `fablet-api` state | _pending_ |
| Plan catalogue | _pending_ |
| Stripe mode | _pending_ |
| Webhook endpoint id | _pending_ |
| Signature test (valid / invalid) | _pending_ |
| Test card checkout | _pending_ |
| Plan change in place | _pending_ |
| Billing portal session | _pending_ |
| Cancellation projection | _pending_ |
| Crypto deposit matched | _pending_ |
| Duplicate deposit rejected | _pending_ |
| `pending_webhooks` | _pending_ |
| Test customer / user cleaned up | _pending_ |

---

## 12. Security checklist

- [ ] `STRIPE_SECRET_KEY` only on the server, never in the bundle.
- [ ] `STRIPE_WEBHOOK_SECRET` only on the server.
- [ ] Webhook receives the raw body (raw router mounted before `express.json()`).
- [ ] Signature verified on every webhook delivery.
- [ ] Checkout ownership checked in `/stripe/confirm`.
- [ ] Plan and price resolved server-side from the catalogue; the client sends an id only.
- [ ] Return URLs built from `APP_URL`, never from request data.
- [ ] Stripe IDs redacted in every API response.
- [ ] Event ledger unique on `eventId`; duplicate deliveries acknowledged.
- [ ] Binance key is read-only: no withdrawal, no trading, no transfers.
- [ ] A deposit tx id can settle at most one intent, ever.
- [ ] `requireFeature()` guards premium endpoints — hiding a button is not enough.
- [ ] Test and live keys strictly separated.
- [ ] No secrets in Git, logs, screenshots or the frontend bundle.
- [ ] Cloudflare/WAF does not challenge the webhook path.
- [ ] Someone is alerted when webhook deliveries fail.

---

## 13. Operational reference

### Paths

```text
API env:            /var/www/fablet-src/apps/api/.env
Web root:           /var/www/fablet
Deploy log:         /var/www/fablet-src/logs/deploy.log
Service:            fablet-api.service  (port 4000)
Public site:        https://fablet.artdevelopers.site
```

### URLs

```text
Plans:              GET  /api/subscriptions/plans
Billing state:      GET  /api/subscriptions
Card checkout:      POST /api/subscriptions/checkout   { planId, provider: "stripe" }
Crypto checkout:    POST /api/subscriptions/checkout   { planId, provider: "crypto" }
Stripe confirm:     POST /api/subscriptions/stripe/confirm  { sessionId }
Stripe portal:      POST /api/subscriptions/stripe/portal
Crypto confirm:     POST /api/subscriptions/confirm    { intentId? }
Crypto cancel:      POST /api/subscriptions/crypto/cancel
Cancel / resume:    POST /api/subscriptions/cancel | /resume
Webhook:            POST /api/subscriptions/stripe/webhook
Card return:        /dashboard/premium?checkout=success&session_id=...
                    /institution/billing?checkout=success&session_id=...
```

### Commands

```bash
# Local
cd apps/api && npm run dev            # :4000
cd apps/web && npm run dev            # :5173, proxies /api

# Forward webhooks locally, then copy the printed whsec_ into apps/api/.env
stripe listen --forward-to localhost:4000/api/subscriptions/stripe/webhook
stripe trigger customer.subscription.updated

# Production
ssh root@<vm> "systemctl status fablet-api --no-pager"
ssh root@<vm> "journalctl -u fablet-api -n 120 --no-pager | grep -iE 'stripe|payments|plans'"
ssh root@<vm> "curl -fsS http://127.0.0.1:4000/health"
curl -sS https://fablet.artdevelopers.site/api/subscriptions/plans | jq
```

### Test cards

| Scenario | Card |
|---|---|
| Success | `4242 4242 4242 4242` |
| Declined | `4000 0000 0000 0002` |
| 3-D Secure | `4000 0025 0000 3155` |

Any future expiry, any CVC, any postal code. Test mode only.

# Deployment

Fablet ships through a custom GitHub-webhook pipeline on the VM. No GitHub
Actions: GitHub notifies the VM, and the VM pulls `origin/main` and rebuilds
itself in place.

## How a push ships

1. Someone pushes to `main` on `github.com/Ininsico/FinalYearProject`.
2. GitHub sends a signed `push` webhook (HMAC-SHA256, `X-Hub-Signature-256`) to
   `https://fablet.artdevelopers.site/__deploy/`.
3. nginx proxies `/__deploy/` to `127.0.0.1:9097` (`fablet-deploy.service`).
   The receiver verifies the signature, accepts only `refs/heads/main`, and
   launches the deploy under `flock` so runs never overlap.
4. `/opt/fablet-deploy/deploy.sh` pulls, migrates the layout if needed,
   installs, builds, publishes, restarts, and health-checks.

Reference copies of both the receiver and the deploy script live in
[`deploy/vm/`](../deploy/vm). The deploy script replaces its own runtime copy
from `deploy/vm/deploy.sh` on each run (syntax-checked first, previous version
kept as `.bak`), so future pipeline changes ship through the same pipeline as
everything else.

If the receiver is down, GitHub records the failed delivery in the repo's
webhook settings, where it can be redelivered.

## What a deploy does

1. `git fetch --prune origin && git reset --hard origin/main` in `/var/www/fablet-src`
2. Migrates gitignored runtime state (`.env`, `node_modules`, AI data) when the
   checkout moves from the legacy flat layout to `apps/` + `services/`
3. `npm install --include=dev` in `apps/api` and `apps/web`
4. `npm run build` in `apps/web`
5. `rsync -a --delete --exclude .well-known apps/web/dist/ /var/www/fablet/`
6. rewrites the systemd units to match the current layout, then daemon-reloads
7. restarts `fablet-api` and waits for the API to answer 200 (up to 60s); the
   AI service is only reinstalled and restarted when files under `services/ai`
   changed
8. logs health checks and finishes; failures are visible in the deploy log

## Where things live on the VM

| Thing | Path |
| --- | --- |
| Deploy receiver | `/opt/fablet-deploy/server.py` — systemd `fablet-deploy`, `127.0.0.1:9097` |
| Deploy script | `/opt/fablet-deploy/deploy.sh` (self-syncs from `deploy/vm/deploy.sh`) |
| Webhook secret | `/opt/fablet-deploy/.secret` |
| Webhook log | `/var/www/fablet-src/logs/webhook.log` |
| Deploy log | `/var/www/fablet-src/logs/deploy.log` |
| Git checkout built from | `/var/www/fablet-src` |
| nginx root | `/var/www/fablet` |
| API service | `fablet-api.service` — runs `apps/api`, port 4000 |
| AI service | `fablet-ai.service` — runs `services/ai`, port 8001 |

Recreating the GitHub hook (repo Settings → Webhooks) if ever needed:
payload URL `https://fablet.artdevelopers.site/__deploy/`, content type
`application/json`, events: `push` only, secret = contents of
`/opt/fablet-deploy/.secret`.

## Transactional email

All Fablet email (activation, password reset, contact form) goes through the
self-hosted mail stack on the VM. No third-party email provider is used.

| Piece | Where |
| --- | --- |
| docker-mailserver | Docker container `mailserver`, SMTP `25/465/587`, IMAP `143/993` |
| Mail API (nodemailer bridge) | `/opt/mailapi`, PM2 process `mailapi`, `127.0.0.1:5021` |
| Public endpoint | `https://mailapi.artdevelopers.site` (nginx → `127.0.0.1:5021`) |
| API service | `fablet-api`, posts to `/send` with the `X-API-Key` header |

The backend reads these from `/var/www/fablet-src/apps/api/.env`:

```sh
MAILAPI_URL=https://mailapi.artdevelopers.site
MAILAPI_KEY=<key from /opt/mailapi/.apikey>
MAIL_FROM=fablet@artdevelopers.site
MAIL_FROM_NAME=Fablet
CONTACT_INBOX=fablet@artdevelopers.site
```

`/opt/mailapi/.env` holds the SMTP credentials (`SMTP_USER`/`SMTP_PASS`) and
`ALLOWED_FROM=@artdevelopers.site`. Restart it after changing either file:

```sh
pm2 restart mailapi --update-env
```

## Card payments (Stripe)

Card checkout runs alongside the crypto (USDT/Binance) flow. Stripe Checkout
and the Billing Portal are hosted, so card details never reach Fablet. Plans and
prices are created server-side from the editable plan catalogue; card charges
are in USD at par with the USDT list price.

Set these in `/var/www/fablet-src/apps/api/.env` (and in local `apps/api/.env`):

```sh
APP_URL=https://fablet.artdevelopers.site
STRIPE_SECRET_KEY=sk_live_...
STRIPE_PUBLISHABLE_KEY=pk_live_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_CURRENCY=usd
```

`APP_URL` is the origin used for Checkout return URLs and Billing Portal links.
It defaults to `FRONTEND_ORIGIN` when omitted. The webhook secret is required
for card checkout to be offered: renewals, cancellations and failed payments
are projected into the local subscription from webhook events.

### Webhook

Add an endpoint in the Stripe dashboard pointing at:

```text
https://fablet.artdevelopers.site/api/subscriptions/stripe/webhook
```

Subscribe it to these events:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `invoice.paid`
- `invoice.payment_failed`
- `invoice.payment_action_required`
- `customer.subscription.trial_will_end`

The route is mounted before `express.json()` in `apps/api/src/index.js` so the
raw body reaches `stripe.webhooks.constructEvent`. Event ids are stored in the
`stripeevents` collection for idempotency, and subscription writes only happen
when a projected field actually changes.

For local testing, forward Stripe events to the API port:

```sh
stripe listen --forward-to localhost:4000/api/subscriptions/stripe/webhook
stripe trigger checkout.session.completed
```

The `stripe listen` command prints a `whsec_...` secret for local
`STRIPE_WEBHOOK_SECRET`.

### Billing portal

Enable the customer portal in the Stripe dashboard (test and live modes
separately). The default configuration already supports updating a card,
viewing invoices and canceling a subscription. Fablet opens the portal from the
billing page and returns the customer to `/dashboard/premium` or
`/institution/billing`.

### Behaviour notes

- Existing card subscriptions are updated in place for plan changes; Fablet
  never creates a second subscription for the same account.
- A live card subscription blocks new crypto checkout until it is canceled, so
  the same period cannot be charged twice.
- Starting card checkout expires any waiting crypto intent.
- Admin price edits apply to new checkouts and plan changes. Existing Stripe
  subscriptions keep the Stripe price they were created with until changed in
  the Stripe dashboard.

## Repository layout (November 2026 restructure)

| Before | After |
| --- | --- |
| `Frontend/` | `apps/web/` |
| `Backend/` | `apps/api/` |
| `MobileApp/` | `apps/mobile/` |
| `DesktopApp/` | `apps/desktop/` |
| `AI/` | `services/ai/` |
| `Server/` | `deploy/` |
| `CI-CD.md` | `docs/deployment.md` (this file) |
| `README.md` (concept spec) | `docs/architecture/vision.md` |
| `Research/` | `docs/research/` |
| `OperatingSystem/`, `sandbox/` | removed (empty placeholders) |

## Database

The backend runs against the local MongoDB on the VM —
`mongodb://127.0.0.1:27017/FinalYearProjectFablet`, set in
`/var/www/fablet-src/apps/api/.env`. Nightly logical backups land in
`/root/db-backups/fablet-local-*.archive` (cron `/etc/cron.d/fablet-backup`,
14-day retention).

To pull data in from the old Atlas cluster once it is reachable again:

```sh
bash /opt/fablet-deploy/restore-atlas.sh
```

## Manual operations

```sh
# deploy right now (exactly what the webhook runs)
bash /opt/fablet-deploy/deploy.sh

# watch a deploy as it happens
tail -f /var/www/fablet-src/logs/deploy.log

# service states
systemctl status fablet-api fablet-ai fablet-deploy

# workstation checks (reads deploy/.env for SSH credentials)
cd deploy && npm run preflight && npm run verify

# local equivalents of the build steps
cd apps/web && npm ci && npm run build
cd apps/api && npm ci && npm start
```

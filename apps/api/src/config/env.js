/**
 * @file Environment parsing — the only place `process.env` is read.
 *
 * @remarks
 * Three required values are checked at import time and **throw** if missing:
 * `MONGODB_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`. Failing at boot is
 * better than starting a server that will 500 on every login.
 *
 * Everything else has a sane default so a fresh clone runs with only those three.
 * Integrations that need real credentials expose their own readiness flag rather
 * than throwing, because the product works without them:
 *
 * | Group | Ready when |
 * | --- | --- |
 * | `stripe` | `secretKey` set; `ready` additionally requires the webhook secret |
 * | `binance` | both key and secret set |
 * | `cloudinary` | cloud name, key and secret set |
 * | `sso` | client id, secret and redirect URI set |
 * | `instantLogin` | explicitly enabled, never on by accident |
 *
 * `parseMs` accepts `15m` / `7d` style durations and falls back silently on
 * anything unparseable, so a typo in a TTL cannot produce `NaN` expiry.
 *
 * `appUrl` strips trailing slashes because it is concatenated into Stripe return
 * URLs. There is no trailing-slash-tolerant URL builder downstream.
 */
import dotenv from 'dotenv'

dotenv.config()

const REQUIRED = ['MONGODB_URI', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']

for (const key of REQUIRED) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}`)
  }
}

function parseMs(value, fallback) {
  if (!value) return fallback
  const match = /^(\d+)\s*(s|m|h|d)$/.exec(value.trim())
  if (!match) return fallback
  const n = Number(match[1])
  const unit = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2]]
  return n * unit
}

export const env = {
  port: Number(process.env.PORT) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  mongoUri: process.env.MONGODB_URI,
  jwtAccessSecret: process.env.JWT_ACCESS_SECRET,
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET,
  accessTokenMs: parseMs(process.env.ACCESS_TOKEN_TTL, 15 * 60_000),
  refreshTokenMs: parseMs(process.env.REFRESH_TOKEN_TTL, 7 * 86_400_000),
  frontendOrigin: process.env.FRONTEND_ORIGIN || 'http://localhost:5173',
  // Public origin used for Stripe return URLs and billing-portal links. Falls
  // back to the frontend origin so one env var is enough in development.
  appUrl: (process.env.APP_URL || process.env.FRONTEND_ORIGIN || 'http://localhost:5173').replace(
    /\/+$/,
    ''
  ),
  cookieSecure:
    process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production',
  cookieSameSite: process.env.COOKIE_SAME_SITE || 'strict',
  isProd: process.env.NODE_ENV === 'production',

  // Password reset (self-hosted mail gateway + signed reset token)
  jwtResetSecret: process.env.JWT_RESET_SECRET || '',
  resetTokenMs: parseMs(process.env.RESET_TOKEN_TTL, 15 * 60_000),
  // Email verification / account activation (reuses reset token TTL)
  jwtVerifySecret: process.env.JWT_VERIFY_SECRET || process.env.JWT_RESET_SECRET || '',
  resetFrontendUrl:
    process.env.RESET_FRONTEND_URL ||
    `${process.env.FRONTEND_ORIGIN || 'http://localhost:5173'}/auth/reset`,

  // Email via the self-hosted mail gateway (mailapi -> docker-mailserver)
  mailApiUrl: process.env.MAILAPI_URL || 'https://mailapi.artdevelopers.site',
  mailApiKey: process.env.MAILAPI_KEY || '',
  mailFrom: process.env.MAIL_FROM || 'fablet@artdevelopers.site',
  mailFromName: process.env.MAIL_FROM_NAME || 'Fablet',
  contactInbox: process.env.CONTACT_INBOX || 'fablet@artdevelopers.site',

  // Other integrations (available for future endpoints)
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
    apiKey: process.env.CLOUDINARY_API_KEY || '',
    apiSecret: process.env.CLOUDINARY_API_SECRET || '',
    url: process.env.CLOUDINARY_URL || '',
  },
  groqApiKey: process.env.GROQ_API_KEY || '',

  // Crypto payments — READ-ONLY Binance access for deposit matching.
  binance: {
    apiKey: process.env.BINANCE_API_KEY || '',
    apiSecret: process.env.BINANCE_API_SECRET || '',
    baseUrl: process.env.BINANCE_BASE_URL || 'https://api.binance.com',
    coin: process.env.BINANCE_DEPOSIT_COIN || 'USDT',
    network: process.env.BINANCE_DEPOSIT_NETWORK || 'TRX',
    get configured() {
      return Boolean(this.apiKey && this.apiSecret)
    },
  },

  payments: {
    tolerancePercent: Number(process.env.PAYMENTS_TOLERANCE_PERCENT) || 2,
    pollSeconds: Number(process.env.PAYMENTS_POLL_SECONDS) || 45,
  },

  subscriptions: {
    trialDays: Number(process.env.SUBSCRIPTION_TRIAL_DAYS) || 14,
    periodDays: Number(process.env.SUBSCRIPTION_PERIOD_DAYS) || 30,
  },

  // Card payments — Stripe Checkout + Billing Portal. Plans and prices are
  // created server-side from the editable plan catalogue; card charges are in
  // USD at par with the USDT list price. The webhook secret is required for
  // renewals and cancellations to project into the local subscription.
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY || '',
    publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || '',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
    currency: (process.env.STRIPE_CURRENCY || 'usd').toLowerCase(),
    get configured() {
      return Boolean(this.secretKey)
    },
    get webhookConfigured() {
      return Boolean(this.webhookSecret)
    },
    get ready() {
      return Boolean(this.secretKey && this.webhookSecret)
    },
    get mode() {
      return /^(sk|rk)_live/.test(this.secretKey) ? 'live' : 'test'
    },
  },

  // Knowledge-graph ingestion (upload → extract → embed → graph → merge).
  knowledge: {
    pollSeconds: Number(process.env.KNOWLEDGE_POLL_SECONDS) || 20,
    maxUploadMb: Number(process.env.KNOWLEDGE_MAX_UPLOAD_MB) || 25,
    // A pair scoring at or above this merges with no human in the loop.
    autoMergeThreshold: Number(process.env.KNOWLEDGE_AUTO_MERGE) || 0.9,
    // Between this and the auto threshold the pair waits in the review queue.
    reviewThreshold: Number(process.env.KNOWLEDGE_REVIEW_MERGE) || 0.6,
    maxChunksPerDoc: Number(process.env.KNOWLEDGE_MAX_CHUNKS) || 400,
    graphBatchSize: Number(process.env.KNOWLEDGE_GRAPH_BATCH) || 12,
    // A job left in a working state longer than this is assumed abandoned.
    staleMinutes: Number(process.env.KNOWLEDGE_STALE_MINUTES) || 10,
  },

  // AI service guardrails — each user gets a daily call budget; the Flask
  // service additionally enforces pacing and daily token budgets.
  ai: {
    dailyLimitUser: Number(process.env.AI_DAILY_LIMIT_USER) || 60,
    dailyLimitInstitution: Number(process.env.AI_DAILY_LIMIT_INSTITUTION) || 200,
  },

  // Instant demo logins, one identity per role. Off unless explicitly enabled.
  instantLogin: {
    enabled: process.env.INSTANT_LOGIN === 'true',
    password: process.env.INSTANT_DEMO_PASSWORD || 'InstantDemo123',
  },

  // First-party single sign-on. Fablet acts as the identity provider for
  // artdevelopers.site apps that share this user store.
  sso: {
    clientId: process.env.SSO_CLIENT_ID || '',
    clientSecret: process.env.SSO_CLIENT_SECRET || '',
    redirectUri: process.env.SSO_REDIRECT_URI || '',
  },
}

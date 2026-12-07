/**
 * @file Application entry point and the route map.
 *
 * Read this file first when you need to know what the API serves and in which
 * order the middleware runs. Everything here is ordering-sensitive.
 *
 * @remarks
 * **Mount order is load-bearing:**
 *
 * 1. `trust proxy` — so rate limiting and secure cookies see the real client
 *    through nginx rather than `127.0.0.1`.
 * 2. `helmet`, then CORS against `FRONTEND_ORIGIN` with credentials.
 * 3. **The Stripe webhook, before any body parser.** Signature verification hashes
 *    the exact bytes Stripe sent, so `express.json()` must never touch it.
 * 4. `cookieParser`, then `express.json` with a 10 kB cap.
 * 5. **SSO, before the credential limiter** — the hand-off is a GET and the
 *    exchange is authenticated by a secret plus a single-use code.
 * 6. The auth limiter, which skips GET so session restore cannot lock the app out.
 *
 * **Reads are never rate limited** on `/api/auth` or `/api/admin`; only mutations
 * count. The console queries on every page, and a throttle that can lock an
 * operator out of their own dashboard is worse than the abuse it prevents.
 *
 * **`GET /api/auth/me` and `GET /api/auth/demo-identities` live here, not in
 * `routes/auth.js`**, because the former needs `resolveSession` (silent refresh)
 * and the latter must answer before any session exists.
 *
 * **Startup is ordered too:** connect to Mongo, then seed the plan store, the
 * demo identities and the starter dictionary, then start the payment watcher and
 * the knowledge worker, then listen. Each seed is individually wrapped, so a
 * failed seed logs and the server still starts — an empty catalogue is a worse
 * outcome than a crash only if someone can see it, and this way they can.
 *
 * **The catch-all error handler never leaks internals.** A duplicate key becomes
 * `409`; everything else becomes a generic `500` with the detail in the log.
 */
import express from 'express'
import helmet from 'helmet'
import cors from 'cors'
import cookieParser from 'cookie-parser'
import rateLimit from 'express-rate-limit'
import { env } from './config/env.js'
import { connectDB } from './db.js'
import { initPlanStore } from './lib/planStore.js'
import authRouter from './routes/auth.js'
import ssoRouter from './routes/sso.js'
import adminRouter from './routes/admin.js'
import subscriptionsRouter from './routes/subscriptions.js'
import stripeWebhookRouter from './routes/stripeWebhook.js'
import institutionsRouter from './routes/institutions.js'
import premiumRouter from './routes/premium.js'
import dictionaryRouter from './routes/dictionary.js'
import studentsRouter from './routes/students.js'
import newsRouter from './routes/news.js'
import { resolveSession } from './lib/session.js'
import { requireAdmin } from './middleware/admin.js'
import { startPaymentWatcher } from './lib/paymentWatcher.js'
import { startKnowledgeWorker } from './lib/knowledge/worker.js'
import { ensureInstantLogins, demoIdentities } from './lib/instantLogins.js'
import { ensureDictionarySeed } from './lib/dictionarySeed.js'
import User from './models/User.js'
import { z } from 'zod'
import { sendEmail } from './utils/email.js'

const app = express()

// Trust the nginx reverse proxy in front of this service so rate limiting and
// secure cookies resolve the real client IP from X-Forwarded-For / X-Forwarded-Proto.
app.set('trust proxy', 1)

// --- Security baseline ---
app.use(helmet())
app.use(
  cors({
    origin: env.frontendOrigin,
    credentials: true,
  })
)
// Stripe signature verification needs the raw request body. This must stay
// above `cookieParser()` / `express.json()` so no parser touches the payload.
app.use('/api/subscriptions/stripe/webhook', stripeWebhookRouter)

app.use(cookieParser())
app.use(express.json({ limit: '10kb' }))

// Fablet ID SSO is mounted ahead of the credential rate limiter: the browser
// hand-off is a GET, and the token exchange is authenticated by a client
// secret plus a single-use code.
app.use('/api/auth/sso', ssoRouter)

// Brute-force protection on the auth surface. Reads (session restore, demo
// identities) are skipped — only credential submissions count — so normal
// browsing can never lock the app out. Development gets a far higher ceiling.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: env.isProd ? 30 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.method === 'GET',
  message: { error: 'Too many attempts, try again later' },
})
app.use('/api/auth', authLimiter)

app.get('/health', (req, res) => res.json({ ok: true }))

// Current user for session restore. A valid access token wins; otherwise the
// refresh cookie silently rotates the session, so an expired access token
// never reads as "logged out".
app.get('/api/auth/me', async (req, res) => {
  const user = await resolveSession(req, res)
  if (!user) return res.status(401).json({ error: 'Not authenticated' })
  res.json({ user: user.toPublicJSON() })
})

// Demo identities for the sign-in chooser. Empty unless INSTANT_LOGIN is on.
app.get('/api/auth/demo-identities', (req, res) => {
  res.json({ enabled: env.instantLogin.enabled, identities: demoIdentities() })
})

app.use('/api/auth', authRouter)

// Admin API: reads are never throttled (the console queries on every page);
// mutations keep a generous ceiling.
const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: env.isProd ? 60 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.method === 'GET',
  message: { error: 'Too many attempts, try again later' },
})
app.use('/api/admin', adminLimiter, adminRouter)
app.get('/api/admin/dashboard', requireAdmin, async (req, res) => {
  const students = await User.countDocuments({ role: 'student' })
  const institutions = await User.countDocuments({ role: 'institution' })
  const admins = await User.countDocuments({ role: 'admin' })
  res.json({ stats: { students, institutions, admins } })
})

// Billing, institutions and premium (entitlement-gated) surfaces.
app.use('/api/subscriptions', subscriptionsRouter)
app.use('/api/institutions', institutionsRouter)
app.use('/api/premium', premiumRouter)
app.use('/api/dictionary', dictionaryRouter)
app.use('/api/students', studentsRouter)
app.use('/api/news', newsRouter)

// Public contact form: emails the enquiry to the Fablet inbox.
const contactLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many messages, try again later' },
})
const contactSchema = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().email(),
  message: z.string().trim().min(1).max(5000),
})
app.post('/api/contact', contactLimiter, async (req, res) => {
  const parsed = contactSchema.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0].message })
  }
  const { name, email, message } = parsed.data
  try {
    await sendEmail({
      to: env.contactInbox,
      replyTo: email,
      subject: `New Fablet enquiry from ${name}`,
      text: `${message}\n\nFrom: ${name} <${email}>`,
      html: `<p>${message.replace(/</g, '&amp;').replace(/>/g, '&gt;').replace(/\n/g, '<br/>')}</p>
             <p style="color:#666">From: ${name} &lt;${email}&gt;</p>`,
    })
    return res.json({ ok: true })
  } catch (err) {
    console.error('[contact] send failed:', err?.message || err)
    return res.status(502).json({ error: 'Could not send your message right now' })
  }
})

// Catch-all error handler — never leak internals.
app.use((err, req, res, next) => {
  console.error('[error]', err?.message || err)
  if (err?.code === 11000) {
    return res.status(409).json({ error: 'Resource already exists' })
  }
  res.status(500).json({ error: 'Internal server error' })
})

connectDB()
  .then(async () => {
    try {
      await initPlanStore()
    } catch (err) {
      console.error('[plans] plan store init failed:', err?.message || err)
    }

    try {
      const seeded = await ensureInstantLogins()
      if (seeded) {
        console.log(`[demo] instant logins ready (${seeded.accounts} identities, ${seeded.institution})`)
      }
    } catch (err) {
      console.error('[demo] instant login seeding failed:', err?.message || err)
    }

    try {
      const seededModules = await ensureDictionarySeed()
      if (seededModules) {
        console.log(`[dictionary] seeded ${seededModules} starter course modules`)
      }
    } catch (err) {
      console.error('[dictionary] seeding failed:', err?.message || err)
    }

    startPaymentWatcher()
    startKnowledgeWorker()

    app.listen(env.port, () => {
      console.log(`[server] Fablet API listening on http://localhost:${env.port}`)
    })
  })
  .catch((err) => {
    console.error('[db] failed to connect:', err?.message || err)
    process.exit(1)
  })

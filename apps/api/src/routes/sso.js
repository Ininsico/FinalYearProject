/**
 * @file Fablet ID — first-party single sign-on for artdevelopers.site apps.
 *
 * Mounted at `/api/auth/sso` in `src/index.js`, **ahead of** the credential rate
 * limiter: the browser hand-off is a GET, and the token exchange is authenticated
 * by a client secret plus a single-use code rather than a password.
 *
 * @route GET  /authorize  Browser hand-off; mints a one-time code
 * @route POST /token      Server-to-server exchange for the Fablet profile
 *
 * @remarks
 * The flow, in full:
 *
 * 1. A client app sends the browser to `GET /authorize` with its `client_id`,
 *    `redirect_uri` and optional `state`.
 * 2. If the browser has a Fablet session, Fablet mints a 2-minute, single-use
 *    code and redirects to `redirect_uri?code=…&state=…`. Otherwise the browser
 *    goes to the Fablet sign-in page and returns here via `next`.
 * 3. The client's **backend** exchanges the code at `POST /token` with its client
 *    secret and receives the public Fablet profile.
 *
 * Three properties are load-bearing:
 *
 * - **`next` is kept relative** (`req.originalUrl`, which starts with `/`), so the
 *   post-login redirect can only return to this same origin. A crafted absolute
 *   URL cannot turn this into an open redirect.
 * - **Only the SHA-256 hash of a code is stored** (`SsoCode.codeHash`), so a
 *   database read cannot replay a code that is still in flight.
 * - **The exchange is atomic** (`findOneAndUpdate` on `usedAt: null` and
 *   `expiresAt > now`), so two concurrent exchanges can never both succeed.
 *
 * There is no dynamic client registration. Client ids, secrets and redirect URIs
 * live in the API environment; anything unrecognised answers `400`/`401`.
 */
import { Router } from 'express'
import crypto from 'crypto'
import { z } from 'zod'
import { env } from '../config/env.js'
import SsoCode from '../models/SsoCode.js'
import User from '../models/User.js'
import { resolveSession } from '../lib/session.js'

/**
 * Fablet ID — first-party single sign-on.
 *
 * Flow:
 *   1. A client app sends the browser to GET /api/auth/sso/authorize with its
 *      client_id, redirect_uri and state.
 *   2. If the browser has a Fablet session, Fablet mints a one-time code and
 *      redirects back to the client with ?code=...&state=...
 *      Otherwise it sends the browser to the Fablet sign-in page and returns
 *      here afterwards via the `next` parameter.
 *   3. The client's backend exchanges the code at POST /api/auth/sso/token
 *      using its client secret and receives the public Fablet profile.
 *
 * Client secrets and redirect URIs live in the API environment; no dynamic
 * client registration is exposed.
 */
const router = Router()

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex')

function secretEquals(a, b) {
  const left = Buffer.from(String(a || ''))
  const right = Buffer.from(String(b || ''))
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}

const isConfigured = () =>
  Boolean(env.sso.clientId && env.sso.clientSecret && env.sso.redirectUri)

router.get('/authorize', async (req, res) => {
  res.set('Cache-Control', 'no-store')

  if (!isConfigured()) {
    return res.status(503).json({ error: 'Fablet ID SSO is not configured' })
  }

  const { client_id: clientId, redirect_uri: redirectUri, state } = req.query

  if (clientId !== env.sso.clientId || redirectUri !== env.sso.redirectUri) {
    return res.status(400).json({ error: 'Unknown SSO client' })
  }

  // Existing Fablet session wins. resolveSession also rotates an expired
  // access token through the refresh cookie when possible.
  const user = await resolveSession(req, res)

  if (!user) {
    // Keep `next` relative so the post-login redirect can only return to this
    // same Fablet origin. The authorize endpoint re-checks the client next time.
    const next = req.originalUrl.startsWith('/') ? req.originalUrl : '/'
    return res.redirect(
      `${env.frontendOrigin}/signin?next=${encodeURIComponent(next)}`
    )
  }

  const code = crypto.randomBytes(32).toString('base64url')
  await SsoCode.create({
    codeHash: sha256(code),
    userId: user._id,
    clientId,
    redirectUri,
    expiresAt: new Date(Date.now() + 2 * 60 * 1000),
  })

  const target = new URL(redirectUri)
  target.searchParams.set('code', code)
  if (typeof state === 'string' && state) {
    target.searchParams.set('state', state)
  }

  return res.redirect(target.toString())
})

router.post('/token', async (req, res) => {
  res.set('Cache-Control', 'no-store')

  if (!isConfigured()) {
    return res.status(503).json({ error: 'Fablet ID SSO is not configured' })
  }

  const parsed = z
    .object({
      code: z.string().min(16),
      client_id: z.string().min(1),
      client_secret: z.string().min(1),
      redirect_uri: z.string().url(),
    })
    .safeParse(req.body)

  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0].message })
  }

  const { code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri } =
    parsed.data

  if (
    clientId !== env.sso.clientId ||
    redirectUri !== env.sso.redirectUri ||
    !secretEquals(clientSecret, env.sso.clientSecret)
  ) {
    return res.status(401).json({ error: 'Invalid client credentials' })
  }

  // Atomically consume the code. The filter on usedAt/expiry means two
  // concurrent exchanges can never both succeed.
  const record = await SsoCode.findOneAndUpdate(
    {
      codeHash: sha256(code),
      clientId,
      redirectUri,
      usedAt: null,
      expiresAt: { $gt: new Date() },
    },
    { $set: { usedAt: new Date() } },
    { new: true }
  )

  if (!record) {
    return res.status(400).json({ error: 'Invalid or expired code' })
  }

  const user = await User.findById(record.userId)
  if (!user) {
    return res.status(400).json({ error: 'Identity no longer exists' })
  }

  return res.json({ user: user.toPublicJSON() })
})

export default router

/**
 * @file Session guard for every authenticated route.
 *
 * Verifies the `access_token` cookie and puts `req.userId` on the request. That is
 * all it does — no database read, so it is cheap enough to mount on every route.
 *
 * @remarks
 * This guard deliberately does **not** attach the user document or the billing
 * account. Routes that need either call `resolveAccount` (from `account.js`) and
 * the billing ones then call `attachEntitlements`. Splitting it this way keeps
 * every authenticated route at one JWT verification, and the console — which
 * reads on every page — from paying for a subscription lookup it may not need.
 *
 * The role claim inside the token is **not** trusted here. `requireAdmin` checks
 * it separately, so a route cannot accidentally accept a non-admin token just
 * because it is signed.
 *
 * A token that fails verification is treated as no token: `401`, never `500`.
 */
import { verifyAccessToken } from '../utils/tokens.js'

export function requireAuth(req, res, next) {
  const token = req.cookies?.access_token
  if (!token) {
    return res.status(401).json({ error: 'Not authenticated' })
  }
  try {
    const payload = verifyAccessToken(token)
    req.userId = payload.sub
    next()
  } catch {
    return res.status(401).json({ error: 'Session expired or invalid' })
  }
}

/**
 * @file Admin guard for the operator console.
 *
 * @remarks
 * Accepts **either** cookie pair:
 *
 * - `admin_access_token` — the dedicated admin session from `POST /api/admin/login`
 * - `access_token` — an ordinary session whose `role` claim is `admin`
 *
 * That second branch is deliberate: an operator who signed in once can reach both
 * the app and the console without a second login. `req.isAdminSession` records
 * which one was used, so a route can tighten the rule later if it needs to.
 *
 * `req.userId` is set here, because admin routes mount this instead of
 * `requireAuth` — they are mutually exclusive, not layered.
 */
import { verifyAccessToken } from '../utils/tokens.js'

export function requireAdmin(req, res, next) {
  const token = req.cookies?.admin_access_token || req.cookies?.access_token

  if (!token) {
    return res.status(401).json({ error: 'Not authenticated as admin' })
  }

  try {
    const payload = verifyAccessToken(token)
    if (payload.role !== 'admin') {
      return res.status(403).json({ error: 'Admin access required' })
    }
    req.userId = payload.sub
    req.isAdminSession = Boolean(req.cookies?.admin_access_token)
    next()
  } catch {
    return res.status(401).json({ error: 'Admin session expired or invalid' })
  }
}

/**
 * @file Resolve the caller's billing account.
 *
 * Runs after `requireAuth` on every route that touches billing, and puts two
 * things on the request:
 *
 * - `req.user` — the full user document
 * - `req.account` — `{ type: 'user' | 'institution', id }`
 *
 * @remarks
 * The account, not the user, is what a subscription hangs off. A student is
 * billed individually; an institution is billed once for all its members. That
 * distinction is made **here and only here**, so the billing machinery downstream
 * never has to know which kind of customer it is serving — it just receives an
 * account key.
 *
 * `role === 'institution'` alone is not enough: an institution-role user without
 * an `institutionId` (possible during a half-finished onboarding) falls back to a
 * personal account rather than crashing on `undefined.toString()`.
 */
import User from '../models/User.js'

/**
 * Resolve the authenticated user and the billing account their subscription
 * hangs off: an institution account is billed as a whole, a student is billed
 * individually.
 */
export async function resolveAccount(req, res, next) {
  try {
    const user = await User.findById(req.userId)
    if (!user) return res.status(401).json({ error: 'Not authenticated' })

    req.user = user
    req.account =
      user.role === 'institution' && user.institutionId
        ? { type: 'institution', id: user.institutionId.toString() }
        : { type: 'user', id: user._id.toString() }

    next()
  } catch (error) {
    next(error)
  }
}

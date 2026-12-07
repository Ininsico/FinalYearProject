/**
 * @file The append-only audit trail.
 *
 * `recordAudit` is the only writer anywhere in the codebase, and no route updates
 * or deletes an event. That is what makes the trail worth reading: a row cannot be
 * explained away by a later edit.
 *
 * @remarks
 * Two deliberate choices:
 *
 * - **Auditing never breaks the request it describes.** Every failure is caught
 *   and logged; a Mongo blip must not roll back a completed subscription change.
 *   The cost is that a missing audit row is possible and is not an error the
 *   caller can act on.
 * - **`before` and `after` are stored as `Mixed`.** Different resources have
 *   different interesting fields — a plan's price, a user's role, a
 *   subscription's period — and inventing a union type for them would be worse
 *   than storing the two snapshots the caller chose to record.
 *
 * Callers pass `{ id, email }` for the actor; `id` and `email` are stored
 * separately so the trail survives a user rename or deletion.
 */
import AuditEvent from '../models/AuditEvent.js'

export async function recordAudit({ actor, action, targetType = null, targetId = null, before = null, after = null }) {
  try {
    await AuditEvent.create({
      actorId: actor?.id ?? null,
      actorEmail: actor?.email ?? null,
      action,
      targetType,
      targetId: targetId ? String(targetId) : null,
      before,
      after,
      at: new Date().toISOString(),
    })
  } catch (error) {
    // Auditing must never break the request it is describing.
    console.error('[audit] write failed:', error?.message || error)
  }
}

export function listAudit({ action, targetId, targetType, limit = 100 } = {}) {
  const filter = {}
  if (action) filter.action = action
  if (targetId) filter.targetId = String(targetId)
  if (targetType) filter.targetType = targetType
  return AuditEvent.find(filter).sort({ at: -1 }).limit(Math.min(Number(limit) || 100, 500))
}

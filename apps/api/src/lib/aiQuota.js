/**
 * @file Per-account daily AI budget, counted in Mongo.
 *
 * @remarks
 * This is half of a two-layer limit. The other half is the `Guard` inside the AI
 * service, which paces calls and caps token spend process-wide. This layer answers
 * a product question — "has *this* institution used its 200 calls today?" — and
 * lives in Mongo so it survives a restart and is not shared between tenants.
 *
 * The key is `<scope>:<id>:<YYYY-MM-DD>`, with the day in UTC. That makes the
 * counter a single atomic `findOneAndUpdate` with `$inc`, so two concurrent
 * requests cannot both read the same count and both be allowed.
 *
 * **The count increments even when the call is refused.** `allowed` is computed
 * from the post-increment value, which is `count > limit`. A caller that keeps
 * hammering a spent budget therefore moves its own counter, not a shared one, and
 * the next day starts clean.
 */
import AiUsage from '../models/AiUsage.js'

export async function consumeAiQuota(scope, id, limit) {
  const day = new Date().toISOString().slice(0, 10)
  const key = `${scope}:${id}:${day}`

  const doc = await AiUsage.findOneAndUpdate(
    { key },
    { $inc: { count: 1 } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  )

  return { allowed: doc.count <= limit, used: doc.count, limit, day }
}

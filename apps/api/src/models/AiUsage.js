/**
 * @file Daily AI usage counters, one row per scope per day.
 *
 * @remarks
 * The key is `<scope>:<id>:<YYYY-MM-DD>` in UTC, and every increment is an atomic
 * `findOneAndUpdate` — that is what makes the limit safe under concurrent
 * requests. Counts live in Mongo rather than memory so a restart does not hand
 * everyone a fresh budget.
 *
 * There is no cleanup job: rows are tiny and the day is part of the key, so an old
 * row is simply never read again. The second layer of limit — pacing and daily
 * token spend — lives in the AI service's `Guard`, not here.
 */
import mongoose from 'mongoose'

/** Daily AI usage counters, one row per scope/day. */
const aiUsageSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, index: true },
    count: { type: Number, default: 0 },
  },
  { timestamps: true }
)

export default mongoose.model('AiUsage', aiUsageSchema)

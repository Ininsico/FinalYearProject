/**
 * @file Webhook delivery log — the Stripe idempotency key.
 *
 * @remarks
 * Stripe retries failed events, so `eventId` is unique and a duplicate delivery is
 * acknowledged without re-applying subscription state. Without this table, a
 * retried `invoice.paid` would extend a period twice.
 *
 * Records expire after 90 days. Stripe's own retry window is measured in days, so
 * 90 days is comfortably past the point where a redelivery is possible.
 */
import mongoose from 'mongoose'

const stripeEventSchema = new mongoose.Schema({
  eventId: { type: String, required: true, unique: true },
  type: { type: String, default: '' },
  accountId: { type: String, default: null },
  receivedAt: { type: Date, default: Date.now },
})

stripeEventSchema.index({ receivedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 90 })

export default mongoose.model('StripeEvent', stripeEventSchema)

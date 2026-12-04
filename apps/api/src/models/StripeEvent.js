import mongoose from 'mongoose'

/**
 * Webhook delivery log. Stripe retries failed events, so the event id is the
 * idempotency key: a duplicate delivery is acknowledged without re-applying
 * the subscription state. Records expire after 90 days.
 */
const stripeEventSchema = new mongoose.Schema({
  eventId: { type: String, required: true, unique: true },
  type: { type: String, default: '' },
  accountId: { type: String, default: null },
  receivedAt: { type: Date, default: Date.now },
})

stripeEventSchema.index({ receivedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 90 })

export default mongoose.model('StripeEvent', stripeEventSchema)

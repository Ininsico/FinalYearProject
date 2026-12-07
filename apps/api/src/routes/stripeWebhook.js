/**
 * @file Stripe event delivery.
 *
 * Mounted at `/api/subscriptions/stripe/webhook` in `src/index.js`, **above**
 * `cookieParser()` and `express.json()`. That position is the whole point of this
 * file: signature verification hashes the exact bytes Stripe sent, so any parser
 * that runs first would make every signature fail.
 *
 * @route POST /  Verify the signature, then handle the event
 *
 * @remarks
 * Contract with Stripe, in order of consequence:
 *
 * - **Invalid signature → `400`.** Stripe does not retry a 4xx.
 * - **Handler threw → `500`.** Stripe retries a 5xx, which is what we want for a
 *   transient failure such as a Mongo blip.
 * - **Duplicate `event.id` → `200 { duplicate: true }`.** Event ids are the
 *   idempotency key, stored in `stripeevents` with a 90-day TTL, so a redelivery
 *   is acknowledged without re-applying subscription state.
 * - **Either secret missing → `503`.** Nothing is silently ignored; an
 *   unconfigured deployment tells Stripe the truth.
 *
 * The actual projection lives in `lib/stripe.js#handleStripeEvent`; this file
 * only verifies and delegates.
 */
import { Router } from 'express'
import express from 'express'
import { env } from '../config/env.js'
import { constructStripeEvent, handleStripeEvent } from '../lib/stripe.js'

const router = Router()

/**
 * Stripe signature verification needs the exact bytes Stripe sent, so this
 * router must be mounted before `express.json()` in `src/index.js`.
 */
router.post('/', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!env.stripe.secretKey || !env.stripe.webhookSecret) {
    return res.status(503).json({ error: 'Stripe webhooks are not configured' })
  }

  let event
  try {
    event = constructStripeEvent(req.body, req.headers['stripe-signature'])
  } catch (error) {
    console.error('[stripe] webhook signature failed:', error.message)
    return res.status(400).json({ error: 'Invalid signature' })
  }

  try {
    const result = await handleStripeEvent(event)
    return res.json({ received: true, ...result })
  } catch (error) {
    console.error(`[stripe] webhook ${event.type} failed:`, error?.message || error)
    // A 5xx tells Stripe to retry the event later.
    return res.status(500).json({ error: 'Webhook processing failed' })
  }
})

export default router

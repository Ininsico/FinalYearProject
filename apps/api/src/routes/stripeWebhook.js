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

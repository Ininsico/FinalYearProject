/**
 * @file Billing: plan catalogue, crypto intents, card checkout, portal.
 *
 * Mounted at `/api/subscriptions` in `src/index.js`.
 *
 * @route GET  /plans              Public plan catalogue (marketing reads this)
 * @route GET  /                   The whole billing state, in one request
 * @route POST /checkout           Start a period via crypto or Stripe
 * @route POST /confirm            Reconcile the open crypto intent
 * @route POST /stripe/confirm     Exchange the Checkout Session from the return URL
 * @route POST /stripe/portal      Mint a hosted Billing Portal URL
 * @route POST /crypto/cancel      Abandon the waiting intent
 * @route POST /cancel             Cancel at period end
 * @route POST /resume             Undo a scheduled cancellation
 *
 * @remarks
 * **`/plans` is declared before the auth chain on purpose.** The pricing page is
 * public and renders live prices; everything below it needs a session and a
 * resolved account.
 *
 * The crypto and card flows are mutually exclusive for a given period, and both
 * guards live in `POST /checkout`:
 *
 * - a live card subscription refuses a crypto checkout (`409`) so the same
 *   period cannot be charged twice
 * - starting a card checkout expires any waiting crypto intent
 *
 * A plan must be sold to the account's audience: a user cannot checkout an
 * institution plan and an institution cannot checkout a student plan (`400`).
 * The plan list is already audience-filtered via `audienceForAccountType`.
 *
 * `POST /confirm` exists because crypto has no webhook. The client polls it while
 * the payment window is open; it reconciles against Binance deposit history and
 * settles nothing until the money is actually there.
 */
import { Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/auth.js'
import { resolveAccount } from '../middleware/account.js'
import { attachEntitlements } from '../middleware/entitlements.js'
import { env } from '../config/env.js'
import { audienceForAccountType, planById, planSoldToAccount, plansForAudience } from '../lib/planStore.js'
import { depositAddress } from '../lib/binance.js'
import {
  createIntent,
  findIntent,
  findOpenIntent,
  listIntents,
  markIntentStatus,
  reconcilePayments,
  serializeIntent,
} from '../lib/payments.js'
import {
  activateSubscription,
  cancelSubscription,
  entitlementsFor,
  resumeSubscription,
} from '../lib/subscriptions.js'
import {
  billingEnabled,
  billingMode,
  cancelStripeSubscription,
  confirmStripeCheckout,
  createBillingPortalSession,
  listStripeInvoices,
  resumeStripeSubscription,
  startStripeCheckout,
  stripeConfigured,
  webhookConfigured,
} from '../lib/stripe.js'
import Subscription from '../models/Subscription.js'
import { recordAudit } from '../lib/audit.js'

const router = Router()

const accountIdOf = (account) => `${account.type}:${account.id}`

function stripeFailure(res, error) {
  console.error('[stripe]', error?.message || error)
  if (error?.status) return res.status(error.status).json({ error: error.message })
  return res.status(502).json({ error: 'Stripe could not complete that request. Try again.' })
}

const isStripeError = (error) =>
  Boolean(error?.status || String(error?.type || '').startsWith('Stripe'))

/** Public: the plan catalogue, so marketing pages can render real prices. */
router.get('/plans', (req, res) => {
  const audience = ['student', 'institution'].includes(String(req.query.audience))
    ? String(req.query.audience)
    : null
  res.json({
    plans: plansForAudience(audience),
  })
})

router.use(requireAuth, resolveAccount, attachEntitlements)

/** The whole billing state of the account in one read. */
router.get('/', async (req, res) => {
  const accountId = accountIdOf(req.account)
  const entitlements = await entitlementsFor(req.account.type, req.account.id)
  const [open, intents, stripeRow] = await Promise.all([
    findOpenIntent(accountId),
    listIntents({ accountId }),
    stripeConfigured() ? Subscription.findOne({ accountId }).select('stripeCustomerId') : null,
  ])

  let cardInvoices = []
  if (stripeRow?.stripeCustomerId) {
    try {
      cardInvoices = await listStripeInvoices(stripeRow.stripeCustomerId)
    } catch (error) {
      console.error('[stripe] invoice list failed:', error?.message || error)
    }
  }

  const invoices = [
    ...intents.slice(0, 25).map((intent) => ({
      id: String(intent._id),
      reference: intent.reference,
      planName: intent.planName,
      planId: intent.planId,
      provider: intent.provider,
      amount: intent.matchedTotal || intent.expectedAmount,
      asset: intent.asset,
      status: intent.status,
      createdAt: intent.createdAt,
      confirmedAt: intent.confirmedAt,
    })),
    ...cardInvoices,
  ]
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 25)

  const subscription = entitlements.subscription

  res.json({
    account: { type: req.account.type, id: req.account.id },
    ...entitlements,
    plans: plansForAudience(audienceForAccountType(req.account.type)),
    providers: [
      {
        id: 'stripe',
        label: 'Card (Stripe)',
        available: billingEnabled(),
        mode: billingMode(),
        currency: env.stripe.currency.toUpperCase(),
        hosted: true,
      },
      {
        id: 'crypto',
        label: `Crypto (${env.binance.coin})`,
        available: env.binance.configured,
        asset: env.binance.coin,
        network: env.binance.network,
      },
    ],
    stripe: {
      configured: stripeConfigured(),
      webhookConfigured: webhookConfigured(),
      mode: billingMode(),
      customer: subscription.stripeCustomer,
      subscription: subscription.stripeSubscription,
      status: subscription.stripeStatus,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      portalAvailable: Boolean(stripeConfigured() && stripeRow?.stripeCustomerId),
    },
    openIntent: serializeIntent(open),
    invoices,
  })
})

const checkoutSchema = z.object({
  planId: z.string().min(1),
  provider: z.enum(['crypto', 'stripe']).optional(),
})

/** Start a paid period through Stripe Checkout or a crypto payment intent. */
router.post('/checkout', async (req, res, next) => {
  try {
    const parsed = checkoutSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ error: 'Choose a valid plan' })

    const plan = planById(parsed.data.planId)
    if (!plan) return res.status(400).json({ error: 'Choose a valid plan' })
    if (!planSoldToAccount(plan, req.account.type)) {
      return res.status(400).json({
        error: `That plan is for ${plan.audience} accounts`,
      })
    }
    if (plan.amountUsdt <= 0) {
      return res.status(400).json({ error: 'That plan is free — nothing to pay' })
    }

    const provider = parsed.data.provider ?? 'crypto'

    if (provider === 'stripe') {
      try {
        const result = await startStripeCheckout({
          accountType: req.account.type,
          id: req.account.id,
          user: req.user,
          plan,
        })
        await recordAudit({
          actor: { id: String(req.user._id), email: req.user.email },
          action: 'subscription.stripe_checkout',
          targetType: req.account.type,
          targetId: req.account.id,
          after: { planId: plan.id, mode: result.mode },
        })
        return res.status(result.mode === 'updated' ? 200 : 201).json(result)
      } catch (error) {
        return stripeFailure(res, error)
      }
    }

    const entitlements = await entitlementsFor(req.account.type, req.account.id)
    const subscription = entitlements.subscription
    if (
      subscription.provider === 'stripe' &&
      subscription.stripeSubscription &&
      ['active', 'trialing', 'canceled'].includes(subscription.status)
    ) {
      return res.status(409).json({
        error: `This account is billed by card${
          subscription.currentPeriodEnd
            ? ` until ${new Date(subscription.currentPeriodEnd).toLocaleDateString()}`
            : ''
        }. Manage the card subscription before paying by crypto.`,
      })
    }

    const accountId = accountIdOf(req.account)
    const existing = await findOpenIntent(accountId)
    if (existing) {
      return res.status(409).json({
        error: 'This account already has a payment waiting',
        intent: serializeIntent(existing),
      })
    }

    if (!env.binance.configured) {
      return res.status(503).json({ error: 'Crypto payments are not configured' })
    }

    let address
    try {
      address = await depositAddress({ coin: env.binance.coin, network: env.binance.network })
    } catch (error) {
      return res.status(502).json({ error: `Could not load the deposit address: ${error.message}` })
    }

    const intent = await createIntent({
      user: { id: String(req.user._id), name: req.user.name, email: req.user.email },
      plan,
      accountId,
      accountType: req.account.type,
      asset: env.binance.coin,
      network: env.binance.network,
      address: address.address,
    })

    return res.status(201).json({ intent: serializeIntent(intent) })
  } catch (error) {
    next(error)
  }
})

const confirmSchema = z.object({ intentId: z.string().optional() })

/** Confirm the open crypto payment and, if it landed, start the period. */
router.post('/confirm', async (req, res, next) => {
  try {
    const parsed = confirmSchema.safeParse(req.body ?? {})
    const accountId = accountIdOf(req.account)

    const target =
      parsed.success && parsed.data.intentId
        ? await findIntent(parsed.data.intentId)
        : await findOpenIntent(accountId)

    if (!target || target.accountId !== accountId) {
      return res.status(404).json({ error: 'No payment is waiting for this account' })
    }

    const result = await reconcilePayments()
    const updated = result.intents.find((row) => row.id === String(target._id)) ?? null
    const state = updated ?? target.toObject()

    if (state.status !== 'confirmed' && state.status !== 'overpaid') {
      return res.json({ settled: false, intent: serializeIntent(state) })
    }

    const subscription = await activateSubscription({
      accountType: req.account.type,
      id: req.account.id,
      planId: state.planId,
      provider: 'crypto',
      reference: state.consumedTxIds?.[0] ?? state.reference,
    })

    await recordAudit({
      actor: { id: String(req.user._id), email: req.user.email },
      action: 'subscription.activated',
      targetType: req.account.type,
      targetId: req.account.id,
      after: { planId: state.planId, reference: state.consumedTxIds?.[0] ?? state.reference },
    })

    return res.json({ settled: true, intent: serializeIntent(state), subscription })
  } catch (error) {
    next(error)
  }
})

const stripeConfirmSchema = z.object({ sessionId: z.string().min(1) })

/** Confirm the Stripe Checkout Session in the success URL (webhook fallback). */
router.post('/stripe/confirm', async (req, res) => {
  try {
    const parsed = stripeConfirmSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ error: 'Missing checkout session' })

    const result = await confirmStripeCheckout({
      sessionId: parsed.data.sessionId,
      accountId: accountIdOf(req.account),
    })

    if (result.settled) {
      await recordAudit({
        actor: { id: String(req.user._id), email: req.user.email },
        action: 'subscription.stripe_activated',
        targetType: req.account.type,
        targetId: req.account.id,
        after: { planId: result.subscription?.planId },
      })
    }

    return res.json(result)
  } catch (error) {
    return stripeFailure(res, error)
  }
})

/** Hosted Stripe Billing Portal for card details, invoices and cancellation. */
router.post('/stripe/portal', async (req, res) => {
  try {
    const url = await createBillingPortalSession({
      accountType: req.account.type,
      id: req.account.id,
      user: req.user,
    })
    return res.json({ url })
  } catch (error) {
    return stripeFailure(res, error)
  }
})

/** Abandon the waiting crypto intent so the account can switch methods. */
router.post('/crypto/cancel', async (req, res, next) => {
  try {
    const open = await findOpenIntent(accountIdOf(req.account))
    if (!open) return res.status(404).json({ error: 'No crypto payment is waiting' })
    const intent = await markIntentStatus({
      id: open._id,
      status: 'expired',
      note: 'Canceled by the account owner.',
    })
    return res.json({ intent: serializeIntent(intent) })
  } catch (error) {
    next(error)
  }
})

router.post('/cancel', async (req, res, next) => {
  try {
    const accountId = accountIdOf(req.account)
    const row = await Subscription.findOne({ accountId })
    let subscription

    if (row?.provider === 'stripe' && row.stripeSubscriptionId) {
      subscription = await cancelStripeSubscription({
        accountType: req.account.type,
        id: req.account.id,
        stripeSubscriptionId: row.stripeSubscriptionId,
      })
    } else {
      subscription = await cancelSubscription(req.account.type, req.account.id)
    }

    await recordAudit({
      actor: { id: String(req.user._id), email: req.user.email },
      action: 'subscription.canceled',
      targetType: req.account.type,
      targetId: req.account.id,
    })
    res.json({ subscription })
  } catch (error) {
    if (isStripeError(error)) return stripeFailure(res, error)
    next(error)
  }
})

router.post('/resume', async (req, res, next) => {
  try {
    const accountId = accountIdOf(req.account)
    const row = await Subscription.findOne({ accountId })
    let subscription

    if (row?.provider === 'stripe' && row.stripeSubscriptionId) {
      subscription = await resumeStripeSubscription({
        accountType: req.account.type,
        id: req.account.id,
        stripeSubscriptionId: row.stripeSubscriptionId,
      })
    } else {
      subscription = await resumeSubscription(req.account.type, req.account.id)
    }

    await recordAudit({
      actor: { id: String(req.user._id), email: req.user.email },
      action: 'subscription.resumed',
      targetType: req.account.type,
      targetId: req.account.id,
    })
    res.json({ subscription })
  } catch (error) {
    if (isStripeError(error)) return stripeFailure(res, error)
    next(error)
  }
})

export default router

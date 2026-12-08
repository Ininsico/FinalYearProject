/**
 * @file The Stripe integration: plans, checkout, portal, and webhook projection.
 *
 * Card checkout runs alongside the crypto flow and converges on the same local
 * `Subscription` row. Stripe Checkout and the Billing Portal are hosted, so card
 * details never reach Fablet.
 *
 * @remarks
 * **The SDK is constructed lazily** (`stripeClient()`), so the API boots without
 * keys and every entry point can answer `503` instead of throwing at import time.
 *
 * **Prices mirror the editable catalogue.** A Stripe price is found by a stable
 * lookup key `fablet_<planId>` and reused only while its unit amount, currency
 * and interval still match the plan — the unit amount is USD at par with the
 * plan's USDT list figure. After an admin price edit the mismatch is
 * detected, a new price is created, and the lookup key is transferred to it — so
 * existing subscriptions keep their old price while new checkouts get the new one.
 *
 * **Card prices are USD at par.** Plans are listed in USDT, but a card checkout
 * charges USD at par with the list price, so the Checkout page shows the same
 * figure as the crypto flow; `adaptive_pricing` is therefore disabled in
 * `startStripeCheckout` so Stripe does not convert and diverge.
 *
 * **`applyStripeSubscription` is the single state-application function.** Checkout
 * confirmation and every webhook event funnel through it. It only writes when a
 * projected field actually changed, appending history entries for plan changes,
 * status changes, period extensions, scheduled and cleared cancellations, and
 * `past_due` transitions. That is what makes a retried delivery harmless.
 *
 * **Plan identity is resolved defensively** (`resolvePlanId`): lookup key, then
 * metadata, then an amount match, then the local fallback. A subscription created
 * directly in the Stripe dashboard has no metadata, and losing its plan would
 * silently downgrade a paying customer.
 *
 * **An incomplete checkout is remembered, not applied.** It links the customer and
 * subscription so a later `updated` event can project, but leaves the entitlement
 * state untouched — nobody has paid yet.
 *
 * `startStripeCheckout` updates an existing card subscription **in place** rather
 * than creating a second one, and expires any waiting crypto intent first.
 */
import Stripe from 'stripe'
import { env } from '../config/env.js'
import Plan from '../models/Plan.js'
import Subscription from '../models/Subscription.js'
import StripeEvent from '../models/StripeEvent.js'
import { allPlans, planById, reloadPlanStore } from './planStore.js'
import { accountKey, getSubscription, redactStripeId } from './subscriptions.js'
import { findOpenIntent, markIntentStatus } from './payments.js'

let client = null

/** Lazily construct the SDK so the API still boots without Stripe keys. */
export function stripeClient() {
  if (!env.stripe.secretKey) return null
  if (!client) {
    client = new Stripe(env.stripe.secretKey, {
      appInfo: { name: 'Fablet', version: '1.0.0' },
      maxNetworkRetries: 2,
      timeout: 20_000,
    })
  }
  return client
}

export const stripeConfigured = () => Boolean(env.stripe.secretKey)
export const webhookConfigured = () => Boolean(env.stripe.webhookSecret)
/** Card checkout is only offered when both halves of the integration exist. */
export const billingEnabled = () => Boolean(env.stripe.secretKey && env.stripe.webhookSecret)
export const billingMode = () => env.stripe.mode

export function billingReturnPath(accountType) {
  return accountType === 'institution' ? '/institution/billing' : '/dashboard/premium'
}

function fail(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

const asIso = (seconds) => (seconds ? new Date(Number(seconds) * 1000).toISOString() : null)
const cents = (plan) => Math.round(Number(plan.amountUsdt ?? 0) * 100)
const lookupKey = (planId) => `fablet_${planId}`
const intervalFor = (plan) => (/year|annual/i.test(plan.period ?? '') ? 'year' : 'month')

function priceMatches(price, plan) {
  return Boolean(
    price &&
      price.active !== false &&
      price.unit_amount === cents(plan) &&
      String(price.currency || '').toLowerCase() === env.stripe.currency &&
      price.recurring?.interval === intervalFor(plan)
  )
}

async function ensureProduct(plan) {
  const stripe = stripeClient()
  if (!stripe) throw fail(503, 'Card payments are not configured')

  if (plan.stripeProductId) {
    try {
      const product = await stripe.products.retrieve(plan.stripeProductId)
      if (!product.deleted) return plan.stripeProductId
    } catch (error) {
      if (error?.code !== 'resource_missing') throw error
    }
  }

  const product = await stripe.products.create({
    name: `Fablet ${plan.name}`,
    description: plan.summary || undefined,
    metadata: { planId: plan.id, audience: plan.audience },
  })
  await Plan.updateOne({ planId: plan.id }, { $set: { stripeProductId: product.id } })
  await reloadPlanStore()
  return product.id
}

/**
 * The Stripe price for a plan, created from the editable catalogue. A price is
 * reused only while its amount, currency and interval still match; otherwise a
 * new price takes over the stable lookup key.
 */
export async function ensureStripePrice(plan) {
  const stripe = stripeClient()
  if (!stripe) throw fail(503, 'Card payments are not configured')
  if (!plan || plan.amountUsdt <= 0) throw fail(400, 'That plan is free — nothing to pay')

  const lookup = lookupKey(plan.id)
  const existing = await stripe.prices.list({ lookup_keys: [lookup], active: true, limit: 1 })
  const current = existing.data[0]
  if (priceMatches(current, plan)) return current

  const product = await ensureProduct(plan)
  return stripe.prices.create({
    product,
    currency: env.stripe.currency,
    unit_amount: cents(plan),
    recurring: { interval: intervalFor(plan) },
    lookup_key: lookup,
    transfer_lookup_key: true,
    nickname: plan.name,
    metadata: { planId: plan.id },
  })
}

export async function ensureStripeCustomer({ accountType, id, email, name }) {
  const stripe = stripeClient()
  if (!stripe) throw fail(503, 'Card payments are not configured')

  const key = accountKey(accountType, id)
  await getSubscription(accountType, id)
  const row = await Subscription.findOne({ accountId: key })
  if (!row) throw fail(500, 'Could not load the billing account')

  if (row.stripeCustomerId) {
    try {
      const customer = await stripe.customers.retrieve(row.stripeCustomerId)
      if (!customer.deleted) return row.stripeCustomerId
    } catch (error) {
      if (error?.code !== 'resource_missing') throw error
    }
  }

  const customer = await stripe.customers.create({
    email: email || undefined,
    name: name || undefined,
    metadata: { accountId: key, accountType },
  })
  row.stripeCustomerId = customer.id
  await row.save()
  return customer.id
}

function periodBounds(subscription) {
  const item = subscription.items?.data?.[0]
  return {
    start: asIso(subscription.current_period_start ?? item?.current_period_start ?? subscription.start_date),
    end: asIso(subscription.current_period_end ?? item?.current_period_end),
  }
}

function statusForStripe(subscription) {
  const { end } = periodBounds(subscription)
  switch (subscription.status) {
    case 'trialing':
      return 'trialing'
    case 'active':
    case 'past_due':
      return 'active'
    case 'canceled':
      return end && Date.parse(end) > Date.now() ? 'canceled' : 'expired'
    case 'unpaid':
    case 'incomplete_expired':
    case 'paused':
      return 'expired'
    // An incomplete checkout has not paid yet; leave the local state alone.
    case 'incomplete':
    default:
      return null
  }
}

async function resolvePlanId(subscription, fallback) {
  const item = subscription.items?.data?.[0]
  let price = item?.price
  if (typeof price === 'string') {
    try {
      price = await stripeClient().prices.retrieve(price)
    } catch {
      price = null
    }
  }

  const lookup = price?.lookup_key
  if (lookup?.startsWith('fablet_')) {
    const id = lookup.slice('fablet_'.length)
    if (planById(id)) return id
  }

  const meta = subscription.metadata?.planId || price?.metadata?.planId
  if (meta && planById(meta)) return meta

  if (price?.unit_amount != null) {
    const match = allPlans().find(
      (plan) =>
        plan.amountUsdt > 0 &&
        Math.round(plan.amountUsdt * 100) === price.unit_amount &&
        String(price.currency || '').toLowerCase() === env.stripe.currency
    )
    if (match) return match.id
  }

  return fallback
}

function customerIdOf(value) {
  return typeof value === 'string' ? value : value?.id ?? null
}

function invoiceSubscriptionId(invoice) {
  const raw =
    invoice.subscription ||
    invoice.parent?.subscription_details?.subscription ||
    invoice.subscription_details?.subscription ||
    null
  return typeof raw === 'string' ? raw : raw?.id ?? null
}

/**
 * Project a Stripe subscription onto the local billing account. This is the
 * single state-application function used by checkout confirmation and every
 * webhook event. It only writes when something actually changed, so repeated
 * deliveries cannot duplicate history or extend a period twice.
 */
export async function applyStripeSubscription(subscription, options = {}) {
  if (!subscription?.id) throw fail(400, 'Stripe did not return a subscription')

  const accountId = options.accountId || subscription.metadata?.accountId || null
  const accountType =
    options.accountType ||
    subscription.metadata?.accountType ||
    (accountId?.startsWith('institution:')
      ? 'institution'
      : accountId?.startsWith('user:')
        ? 'user'
        : null)

  let row = accountId ? await Subscription.findOne({ accountId }) : null
  if (!row) row = await Subscription.findOne({ stripeSubscriptionId: subscription.id })
  if (!row && accountId && accountType) {
    await getSubscription(accountType, accountId.split(':')[1])
    row = await Subscription.findOne({ accountId })
  }
  if (!row) {
    console.warn(`[stripe] no local account for subscription ${redactStripeId(subscription.id)}`)
    return null
  }

  const customerId = customerIdOf(subscription.customer)
  const mapped = statusForStripe(subscription)

  if (!mapped) {
    // Incomplete checkouts have not paid yet. Remember the linkage so a later
    // update can be applied, but do not touch the current entitlement state.
    const changed =
      row.stripeSubscriptionId !== subscription.id ||
      row.stripeCustomerId !== (customerId || row.stripeCustomerId) ||
      row.stripeStatus !== subscription.status
    if (changed) {
      row.stripeSubscriptionId = subscription.id
      row.stripeCustomerId = customerId || row.stripeCustomerId
      row.stripeStatus = subscription.status
      await row.save()
    }
    return getSubscription(row.accountType, row.accountId.split(':')[1])
  }

  const planId = await resolvePlanId(subscription, row.planId)
  const plan = planById(planId) ?? planById(row.planId)
  const { start, end } = periodBounds(subscription)
  const now = new Date().toISOString()

  const next = {
    planId: plan?.id ?? planId,
    status: mapped,
    provider: 'stripe',
    seats: plan?.entitlements?.seats ?? row.seats,
    currentPeriodStart: start ?? row.currentPeriodStart,
    currentPeriodEnd: end ?? row.currentPeriodEnd,
    trialEndsAt: mapped === 'trialing' ? asIso(subscription.trial_end) ?? row.trialEndsAt : null,
    canceledAt: subscription.cancel_at_period_end
      ? row.canceledAt || asIso(subscription.canceled_at) || now
      : mapped === 'expired' || mapped === 'canceled'
        ? row.canceledAt || asIso(subscription.ended_at) || asIso(subscription.canceled_at) || now
        : null,
    activatedAt:
      mapped === 'active' || mapped === 'trialing' ? row.activatedAt || now : row.activatedAt,
    stripeCustomerId: customerId || row.stripeCustomerId,
    stripeSubscriptionId: subscription.id,
    stripeStatus: subscription.status,
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
    lastPaymentReference: options.reference || row.lastPaymentReference,
  }

  const tracked = [
    'planId',
    'status',
    'provider',
    'seats',
    'currentPeriodStart',
    'currentPeriodEnd',
    'trialEndsAt',
    'canceledAt',
    'activatedAt',
    'stripeCustomerId',
    'stripeSubscriptionId',
    'stripeStatus',
    'cancelAtPeriodEnd',
    'lastPaymentReference',
  ]
  const changed = tracked.filter((key) => String(row[key] ?? '') !== String(next[key] ?? ''))
  if (!changed.length) return getSubscription(row.accountType, row.accountId.split(':')[1])

  const history = []
  const planChanged = next.planId !== row.planId
  const statusChanged = next.status !== row.status
  const periodExtended =
    Boolean(next.currentPeriodEnd) && next.currentPeriodEnd !== row.currentPeriodEnd
  const cancelScheduled = next.cancelAtPeriodEnd && !row.cancelAtPeriodEnd
  const cancelCleared = !next.cancelAtPeriodEnd && row.cancelAtPeriodEnd
  const stripeStatusChanged = next.stripeStatus !== row.stripeStatus
  const reference = options.reference ? redactStripeId(options.reference) : null

  if (planChanged) {
    history.push({
      at: now,
      action: 'subscription.plan_changed',
      detail: `${planById(row.planId)?.name ?? row.planId} → ${plan?.name ?? next.planId} via Stripe`,
      reference,
    })
  }
  if (cancelScheduled) {
    history.push({
      at: now,
      action: 'subscription.cancel_scheduled',
      detail: `Card subscription cancels on ${
        next.currentPeriodEnd ? new Date(next.currentPeriodEnd).toDateString() : 'the period end'
      }`,
    })
  } else if (cancelCleared) {
    history.push({
      at: now,
      action: 'subscription.resumed',
      detail: 'Card subscription will renew automatically',
    })
  }
  if (statusChanged) {
    const action =
      next.status === 'active'
        ? 'subscription.activated'
        : next.status === 'trialing'
          ? 'subscription.trial_started'
          : next.status === 'canceled'
            ? 'subscription.canceled'
            : next.status === 'expired'
              ? 'subscription.expired'
              : 'subscription.updated'
    history.push({
      at: now,
      action,
      detail: `${plan?.name ?? next.planId} via Stripe · ${subscription.status}`,
      reference,
    })
  } else if (periodExtended && next.status === 'active') {
    history.push({
      at: now,
      action: 'subscription.renewed',
      detail: `${plan?.name ?? next.planId} · next period ends ${
        next.currentPeriodEnd ? new Date(next.currentPeriodEnd).toDateString() : '—'
      }`,
      reference,
    })
  }
  if (stripeStatusChanged && next.stripeStatus === 'past_due') {
    history.push({
      at: now,
      action: 'subscription.payment_failed',
      detail: 'Stripe is retrying the last card payment',
    })
  } else if (stripeStatusChanged && row.stripeStatus === 'past_due' && next.stripeStatus === 'active') {
    history.push({
      at: now,
      action: 'subscription.payment_recovered',
      detail: 'Stripe collected the outstanding card payment',
    })
  }

  for (const key of tracked) row[key] = next[key]
  if (history.length) {
    row.history = [...history, ...(row.history ?? [])].slice(0, 100)
  }
  await row.save()

  return getSubscription(row.accountType, row.accountId.split(':')[1])
}

/** A card payment supersedes any crypto intent still waiting for a deposit. */
export async function expireOpenCryptoIntent(accountId) {
  const open = await findOpenIntent(accountId)
  if (!open) return null
  return markIntentStatus({
    id: open._id,
    status: 'expired',
    note: 'Superseded by a card payment.',
  })
}

export async function syncCheckoutSession(session) {
  if (!session) return null
  const accountId = session.client_reference_id || session.metadata?.accountId || null
  let subscription = session.subscription
  if (subscription && typeof subscription === 'object') subscription = subscription.id
  if (!subscription) return null

  const stripe = stripeClient()
  const fresh = await stripe.subscriptions.retrieve(subscription, {
    expand: ['items.data.price'],
  })
  const result = await applyStripeSubscription(fresh, { accountId })
  if (accountId) await expireOpenCryptoIntent(accountId)
  return result
}

/**
 * Adopt a live subscription that already belongs to the customer but was never
 * projected locally (for example, a webhook delivered before the first billing
 * read, or a subscription created directly in the Stripe dashboard).
 */
/** Confirm the Checkout Session returned in the success URL. */
export async function confirmStripeCheckout({ sessionId, accountId }) {
  const stripe = stripeClient()
  if (!stripe) throw fail(503, 'Card payments are not configured')

  const session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ['subscription'] })
  const owner = session.client_reference_id || session.metadata?.accountId || null
  if (owner && owner !== accountId) {
    throw fail(403, 'This checkout belongs to another account')
  }
  if (!owner) {
    const row = await Subscription.findOne({ accountId }).select('stripeCustomerId')
    if (customerIdOf(session.customer) !== row?.stripeCustomerId) {
      throw fail(403, 'This checkout belongs to another account')
    }
  }

  const subscription = await syncCheckoutSession(session)
  const settled = Boolean(
    subscription && ['active', 'trialing', 'canceled'].includes(subscription.status)
  )
  return {
    settled,
    subscription,
    sessionStatus: session.status,
    paymentStatus: session.payment_status,
  }
}

export async function adoptExistingSubscription({ customerId, accountId, accountType }) {
  const stripe = stripeClient()
  if (!stripe || !customerId) return null

  const list = await stripe.subscriptions.list({
    customer: customerId,
    status: 'all',
    limit: 10,
    expand: ['data.items.data.price'],
  })
  const live = list.data.find((sub) => ['active', 'trialing', 'past_due'].includes(sub.status))
  if (!live) return null

  const subscription = await applyStripeSubscription(live, { accountId, accountType })
  if (!subscription) return null
  return { subscription, stripeSubscription: live }
}

async function changeStripePlan(existing, plan, { accountId, accountType }) {
  const stripe = stripeClient()
  const price = await ensureStripePrice(plan)
  const item = existing.items?.data?.[0]
  if (!item) throw fail(502, 'Stripe subscription has no billable item')

  const updated = await stripe.subscriptions.update(existing.id, {
    items: [{ id: item.id, price: price.id }],
    proration_behavior: 'create_prorations',
    cancel_at_period_end: false,
    metadata: { accountId, accountType, planId: plan.id },
  })
  return applyStripeSubscription(updated, { accountId, accountType })
}

/**
 * Start card checkout, or update the existing card subscription in place when
 * the account already has one. Returns either a hosted Checkout URL or the
 * updated local subscription.
 */
export async function startStripeCheckout({ accountType, id, user, plan }) {
  if (!billingEnabled()) throw fail(503, 'Card payments are not configured')
  if (!plan || plan.amountUsdt <= 0) throw fail(400, 'That plan is free — nothing to pay')

  const stripe = stripeClient()
  const accountId = accountKey(accountType, id)
  await getSubscription(accountType, id)
  const row = await Subscription.findOne({ accountId })
  if (!row) throw fail(500, 'Could not load the billing account')

  const customerId = await ensureStripeCustomer({
    accountType,
    id,
    email: user?.email,
    name: user?.name,
  })

  if (row.stripeSubscriptionId) {
    let existing = null
    try {
      existing = await stripe.subscriptions.retrieve(row.stripeSubscriptionId, {
        expand: ['items.data.price'],
      })
    } catch (error) {
      if (error?.code !== 'resource_missing') throw error
    }
    if (existing) {
      if (['active', 'trialing', 'past_due'].includes(existing.status)) {
        const subscription = await changeStripePlan(existing, plan, { accountId, accountType })
        return { provider: 'stripe', mode: 'updated', subscription }
      }
      if (existing.status === 'unpaid') {
        throw fail(
          409,
          'The card subscription has an unpaid balance. Settle it in the billing portal first.'
        )
      }
    }
  }

  const adopted = await adoptExistingSubscription({ customerId, accountId, accountType })
  if (adopted) {
    if (adopted.subscription.planId !== plan.id) {
      const subscription = await changeStripePlan(adopted.stripeSubscription, plan, {
        accountId,
        accountType,
      })
      return { provider: 'stripe', mode: 'updated', subscription }
    }
    return { provider: 'stripe', mode: 'updated', subscription: adopted.subscription }
  }

  const price = await ensureStripePrice(plan)
  const trialDays =
    row.status === 'trialing' && row.trialEndsAt
      ? Math.max(0, Math.ceil((Date.parse(row.trialEndsAt) - Date.now()) / 86_400_000))
      : 0

  const base = `${env.appUrl}${billingReturnPath(accountType)}`
  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    client_reference_id: accountId,
    line_items: [{ price: price.id, quantity: 1 }],
    // Keep the placeholder literal: Stripe replaces {CHECKOUT_SESSION_ID}.
    success_url: `${base}?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}?checkout=cancelled`,
    allow_promotion_codes: true,
    // Plans are priced in USD and card charges are USD at par with the USDT
    // list price. Left on, Stripe would show a converted local currency and
    // charge that instead, so the amount on the page would not match the plan.
    adaptive_pricing: { enabled: false },
    billing_address_collection: 'auto',
    customer_update: { address: 'auto', name: 'auto' },
    subscription_data: {
      metadata: { accountId, accountType, planId: plan.id },
      ...(trialDays > 0 ? { trial_period_days: trialDays } : {}),
    },
    metadata: { accountId, accountType, planId: plan.id },
  })

  await expireOpenCryptoIntent(accountId)
  return { provider: 'stripe', mode: 'checkout', url: session.url, sessionId: session.id }
}

export async function createBillingPortalSession({ accountType, id, user }) {
  if (!stripeConfigured()) throw fail(503, 'Card payments are not configured')
  const stripe = stripeClient()
  const customerId = await ensureStripeCustomer({
    accountType,
    id,
    email: user?.email,
    name: user?.name,
  })
  const session = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: `${env.appUrl}${billingReturnPath(accountType)}`,
  })
  return session.url
}

export async function cancelStripeSubscription({ accountType, id, stripeSubscriptionId }) {
  const stripe = stripeClient()
  if (!stripe) throw fail(503, 'Card payments are not configured')
  const updated = await stripe.subscriptions.update(stripeSubscriptionId, {
    cancel_at_period_end: true,
  })
  return applyStripeSubscription(updated, {
    accountId: accountKey(accountType, id),
    accountType,
  })
}

export async function resumeStripeSubscription({ accountType, id, stripeSubscriptionId }) {
  const stripe = stripeClient()
  if (!stripe) throw fail(503, 'Card payments are not configured')
  const current = await stripe.subscriptions.retrieve(stripeSubscriptionId)
  if (current.status === 'canceled') {
    throw fail(409, 'This card subscription has ended. Start a new checkout.')
  }
  const updated = await stripe.subscriptions.update(stripeSubscriptionId, {
    cancel_at_period_end: false,
  })
  return applyStripeSubscription(updated, {
    accountId: accountKey(accountType, id),
    accountType,
  })
}

export function serializeStripeInvoice(invoice) {
  const line = invoice.lines?.data?.[0]
  const amount = Number(invoice.amount_paid ?? invoice.amount_due ?? invoice.total ?? 0) / 100
  return {
    id: invoice.id,
    reference: invoice.number || redactStripeId(invoice.id),
    planName: line?.description || line?.price?.nickname || 'Card payment',
    planId: line?.price?.metadata?.planId ?? null,
    provider: 'stripe',
    amount,
    asset: String(invoice.currency || 'usd').toUpperCase(),
    status: invoice.status === 'paid' ? 'confirmed' : invoice.status || 'open',
    createdAt: asIso(invoice.created) || new Date().toISOString(),
    confirmedAt: asIso(invoice.status_transitions?.paid_at),
  }
}

export async function listStripeInvoices(customerId, limit = 25) {
  const stripe = stripeClient()
  if (!stripe || !customerId) return []
  const invoices = await stripe.invoices.list({ customer: customerId, limit })
  return invoices.data.map(serializeStripeInvoice)
}

export async function listAllStripeInvoices(limit = 50) {
  const stripe = stripeClient()
  if (!stripe) return []
  const invoices = await stripe.invoices.list({ limit, expand: ['data.customer'] })
  return invoices.data.map((invoice) => ({
    ...serializeStripeInvoice(invoice),
    customer: {
      id: redactStripeId(customerIdOf(invoice.customer)),
      email:
        typeof invoice.customer === 'object'
          ? invoice.customer?.email
          : invoice.customer_email || null,
      name: typeof invoice.customer === 'object' ? invoice.customer?.name : null,
    },
    subscription: redactStripeId(invoiceSubscriptionId(invoice)),
    hostedInvoiceUrl: invoice.hosted_invoice_url || null,
  }))
}

export function constructStripeEvent(payload, signature) {
  const stripe = stripeClient()
  if (!stripe || !env.stripe.webhookSecret) {
    throw new Error('Stripe webhooks are not configured')
  }
  if (!signature) throw new Error('Missing Stripe signature')
  return stripe.webhooks.constructEvent(payload, signature, env.stripe.webhookSecret)
}

async function noteAccount(accountId, action, detail) {
  if (!accountId) return
  const row = await Subscription.findOne({ accountId })
  if (!row) return
  row.history = [
    { at: new Date().toISOString(), action, detail },
    ...(row.history ?? []),
  ].slice(0, 100)
  await row.save()
}

/** Handle one verified Stripe event. Duplicate deliveries are acknowledged. */
export async function handleStripeEvent(event) {
  if (!event?.id) throw new Error('Invalid Stripe event')

  const seen = await StripeEvent.findOne({ eventId: event.id })
  if (seen) return { duplicate: true, type: event.type }

  const stripe = stripeClient()
  let accountId = null
  let trialEnding = false

  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const session = event.data.object
      accountId = session.client_reference_id || session.metadata?.accountId || null
      await syncCheckoutSession(session)
      break
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const subscription = event.data.object
      accountId = subscription.metadata?.accountId || null
      await applyStripeSubscription(subscription, { accountId })
      break
    }
    case 'invoice.paid': {
      const invoice = event.data.object
      accountId =
        invoice.parent?.subscription_details?.metadata?.accountId ||
        invoice.metadata?.accountId ||
        null
      const subscriptionId = invoiceSubscriptionId(invoice)
      if (subscriptionId) {
        const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
          expand: ['items.data.price'],
        })
        accountId = accountId || subscription.metadata?.accountId || null
        await applyStripeSubscription(subscription, { accountId, reference: invoice.id })
      }
      break
    }
    case 'invoice.payment_failed':
    case 'invoice.payment_action_required': {
      const invoice = event.data.object
      accountId =
        invoice.parent?.subscription_details?.metadata?.accountId ||
        invoice.metadata?.accountId ||
        null
      const subscriptionId = invoiceSubscriptionId(invoice)
      if (subscriptionId) {
        const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
          expand: ['items.data.price'],
        })
        accountId = accountId || subscription.metadata?.accountId || null
        await applyStripeSubscription(subscription, { accountId })
      }
      break
    }
    case 'customer.subscription.trial_will_end': {
      const subscription = event.data.object
      accountId = subscription.metadata?.accountId || null
      trialEnding = true
      break
    }
    default:
      break
  }

  if (accountId && trialEnding) {
    await noteAccount(accountId, 'subscription.trial_ending', 'The card trial ends in three days')
  }

  try {
    await StripeEvent.create({ eventId: event.id, type: event.type, accountId })
  } catch (error) {
    if (error?.code !== 11000) throw error
  }

  return { handled: true, type: event.type }
}

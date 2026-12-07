/**
 * @file Subscription lifecycle and entitlements — the rules behind every gate.
 *
 * @remarks
 * **Lifecycle.** `getSubscription` is the only creator: institutions start on a
 * trial, students start free and active. It is an idempotent upsert, so a billing
 * page read on a brand-new account creates the row and returns it, and every
 * caller after that reads the same row.
 *
 * **`isLive` is the definition everything else depends on:**
 *
 * - `active` — live, until the period end is checked by feature gating
 * - `trialing` or `canceled` — live while `currentPeriodEnd` is in the future
 *
 * The `canceled`-yet-live case is deliberate: cancelling means "do not renew", not
 * "revoke now". A customer who cancels keeps what they paid for until the period
 * ends, then lapses.
 *
 * **`entitlementsFor` is the single shape the whole app reads.** It answers
 * `live`, `expired`, a human `reason`, the live feature list, the seat count and
 * the subscription itself. `features` is empty when the plan is not live, so a
 * caller can never accidentally grant a feature by reading the list without
 * checking `live` first.
 *
 * **`activateSubscription` is idempotent per payment reference.** Both the crypto
 * watcher and the Stripe webhook retry, and neither may extend a period twice;
 * matching `lastPaymentReference` short-circuits to a no-op. It also drops the
 * Stripe subscription link when the payer switches to crypto or an admin
 * settlement, so a later cancel cannot act on an ended card subscription — while
 * keeping the customer id, so a future card checkout reuses it.
 *
 * `redactStripeId` exists because the ids are useful in support (`cus_…c0d1`) and
 * worthless to an attacker in full.
 */
import Subscription from '../models/Subscription.js'
import { env } from '../config/env.js'
import { defaultPlanFor, FEATURES } from '../config/plans.js'
import { planById, planEntitlementsOf } from './planStore.js'

const addDays = (date, days) => new Date(date.getTime() + days * 86400000).toISOString()

export const accountKey = (accountType, id) => `${accountType}:${id}`

/** Stripe ids are useful for support, but never returned in full to a client. */
export function redactStripeId(id) {
  if (!id) return null
  const text = String(id)
  const separator = text.indexOf('_')
  if (separator > 0 && text.length > separator + 5) {
    return `${text.slice(0, separator + 1)}…${text.slice(-4)}`
  }
  return text.length > 8 ? `${text.slice(0, 4)}…${text.slice(-4)}` : '••••'
}

function normalize(row) {
  const plan = planById(row.planId) ?? planById(defaultPlanFor(row.accountType))
  const entitlements = plan?.entitlements ?? { seats: 1, features: [] }
  return {
    accountId: row.accountId,
    accountType: row.accountType,
    planId: plan?.id ?? row.planId,
    planName: plan?.name ?? row.planId,
    amountUsdt: plan?.amountUsdt ?? 0,
    status: row.status,
    provider: row.provider,
    seats: row.seats,
    currentPeriodStart: row.currentPeriodStart,
    currentPeriodEnd: row.currentPeriodEnd,
    trialEndsAt: row.trialEndsAt,
    canceledAt: row.canceledAt,
    activatedAt: row.activatedAt,
    lastPaymentReference: row.lastPaymentReference,
    stripeCustomer: redactStripeId(row.stripeCustomerId),
    stripeSubscription: redactStripeId(row.stripeSubscriptionId),
    stripeStatus: row.stripeStatus ?? null,
    cancelAtPeriodEnd: Boolean(row.cancelAtPeriodEnd),
    entitlements,
    features: entitlements.features,
    history: row.history ?? [],
  }
}

/** The subscription for an account, created as a trial on first read. */
export async function getSubscription(accountType, id) {
  const key = accountKey(accountType, id)
  const existing = await Subscription.findOne({ accountId: key })
  if (existing) return normalize(existing)

  const planId = defaultPlanFor(accountType)
  const plan = planById(planId)
  const now = new Date()
  const trialDays = env.subscriptions.trialDays

  // Students start on the free plan with no trial; institutions get a real trial.
  const isTrial = accountType === 'institution'

  const created = await Subscription.findOneAndUpdate(
    { accountId: key },
    {
      $setOnInsert: {
        accountId: key,
        accountType,
        planId,
        status: isTrial ? 'trialing' : 'active',
        provider: null,
        seats: planEntitlementsOf(planId).seats,
        currentPeriodStart: now.toISOString(),
        currentPeriodEnd: isTrial ? addDays(now, trialDays) : null,
        trialEndsAt: isTrial ? addDays(now, trialDays) : null,
        history: [
          {
            at: now.toISOString(),
            action: isTrial ? 'trial.started' : 'account.created',
            detail: isTrial
              ? `${trialDays}-day trial of ${plan?.name ?? planId}`
              : `Free ${plan?.name ?? planId} account`,
          },
        ],
      },
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  )

  return normalize(created)
}

async function appendHistory(key, entry) {
  await Subscription.updateOne(
    { accountId: key },
    { $push: { history: { $each: [{ at: new Date().toISOString(), ...entry }], $position: 0, $slice: 100 } } }
  )
}

/**
 * Settle a subscription from a confirmed payment. Idempotent per payment
 * reference, so a retried webhook cannot extend the period twice.
 */
export async function activateSubscription({
  accountType,
  id,
  planId,
  provider,
  reference,
  periodDays = env.subscriptions.periodDays,
}) {
  const key = accountKey(accountType, id)
  const subscription = await Subscription.findOne({ accountId: key })
  if (!subscription) return null

  if (reference && subscription.lastPaymentReference === reference) return normalize(subscription)

  const plan = planById(planId) ?? planById(subscription.planId)
  const now = new Date()

  subscription.planId = plan?.id ?? subscription.planId
  subscription.status = 'active'
  subscription.provider = provider ?? subscription.provider ?? null
  subscription.seats = planEntitlementsOf(subscription.planId).seats
  subscription.currentPeriodStart = now.toISOString()
  subscription.currentPeriodEnd = addDays(now, periodDays)
  subscription.trialEndsAt = null
  subscription.canceledAt = null
  subscription.activatedAt = now.toISOString()
  subscription.lastPaymentReference = reference ?? null
  // A crypto/admin payment takes over billing. Drop the old Stripe
  // subscription link so cancel/resume cannot act on an ended subscription,
  // but keep the customer so a later card checkout reuses it.
  if (provider && provider !== 'stripe') {
    subscription.stripeSubscriptionId = null
    subscription.stripeStatus = null
    subscription.cancelAtPeriodEnd = false
  }
  subscription.history = [
    {
      at: now.toISOString(),
      action: 'subscription.activated',
      detail: `${plan?.name ?? subscription.planId} via ${provider ?? 'payment'} · ${periodDays} days`,
      reference: reference ?? null,
    },
    ...(subscription.history ?? []),
  ].slice(0, 100)

  await subscription.save()
  return normalize(subscription)
}

export async function cancelSubscription(accountType, id) {
  const key = accountKey(accountType, id)
  const subscription = await Subscription.findOne({ accountId: key })
  if (!subscription) return null

  subscription.status = 'canceled'
  subscription.canceledAt = new Date().toISOString()
  await subscription.save()
  await appendHistory(key, {
    action: 'subscription.canceled',
    detail: `Access continues until ${new Date(subscription.currentPeriodEnd).toDateString()}`,
  })

  return normalize(await Subscription.findById(subscription._id))
}

export async function resumeSubscription(accountType, id) {
  const key = accountKey(accountType, id)
  const subscription = await Subscription.findOne({ accountId: key })
  if (!subscription) return null

  subscription.status = subscription.trialEndsAt ? 'trialing' : 'active'
  subscription.canceledAt = null
  await subscription.save()
  await appendHistory(key, { action: 'subscription.resumed' })

  return normalize(await Subscription.findById(subscription._id))
}

const isLive = (subscription, now = Date.now()) =>
  subscription.status === 'active' ||
  ((subscription.status === 'trialing' || subscription.status === 'canceled') &&
    subscription.currentPeriodEnd &&
    Date.parse(subscription.currentPeriodEnd) > now)

/** The entitlement envelope an account currently holds. */
export async function entitlementsFor(accountType, id) {
  const subscription = await getSubscription(accountType, id)
  const live = isLive(subscription)

  return {
    subscription,
    live,
    expired: !live && (subscription.status === 'trialing' || subscription.status === 'active'),
    reason: live
      ? null
      : subscription.status === 'canceled'
        ? `The subscription was canceled on ${new Date(subscription.canceledAt).toDateString()}`
        : `The ${subscription.status} period ended on ${new Date(subscription.currentPeriodEnd).toDateString()}`,
    features: live ? subscription.features : [],
    seats: subscription.entitlements.seats,
    allFeatures: FEATURES,
  }
}

/** True when the account may use a premium feature right now. */
export async function hasFeature(accountType, id, feature) {
  const ent = await entitlementsFor(accountType, id)
  return ent.live && ent.features.includes(feature)
}

/** Thrown as a 402 so the client can send the user to the upgrade page. */
export function upgradeRequired(message, feature = null) {
  const error = new Error(message ?? 'This feature needs an active plan')
  error.status = 402
  error.code = 'upgrade_required'
  error.feature = feature
  return error
}

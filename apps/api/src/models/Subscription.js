/**
 * @file One subscription per billing account.
 *
 * @remarks
 * The account, not the user, owns this row: `user:<id>` for a student and
 * `institution:<id>` for a tenant, so one machine serves both B2C and B2B. Every
 * read and write goes through `lib/subscriptions.js`, which is where the
 * lifecycle rules live; this file is only the shape.
 *
 * **The Stripe fields are a projection.** Stripe owns card subscriptions, and
 * `stripeCustomerId` / `stripeSubscriptionId` / `stripeStatus` /
 * `cancelAtPeriodEnd` are what the webhook writes. The sparse unique indexes mean
 * one Stripe customer or subscription can never be attached to two accounts,
 * while Crypto-only accounts leave the fields null.
 *
 * **`history` is capped at 100 by the writers**, newest first, and is the only
 * narrative a customer or operator sees: activated, renewed, plan changed,
 * cancel scheduled, payment failed. It is appended, never rewritten.
 *
 * `currentPeriodEnd` is the field that matters most: `isLive` treats `trialing`
 * and `canceled` as still live **until** it passes. Cancelling schedules an
 * ending; it does not revoke access.
 */
import mongoose from 'mongoose'

const historyEntry = new mongoose.Schema(
  {
    at: { type: String, required: true },
    action: { type: String, required: true },
    detail: { type: String, default: null },
    reference: { type: String, default: null },
  },
  { _id: false }
)

const subscriptionSchema = new mongoose.Schema(
  {
    accountId: { type: String, required: true, unique: true, index: true },
    accountType: { type: String, enum: ['user', 'institution'], required: true },
    planId: { type: String, required: true },
    status: {
      type: String,
      enum: ['trialing', 'active', 'canceled', 'expired'],
      default: 'trialing',
    },
    provider: { type: String, default: null },
    seats: { type: Number, default: 1 },
    currentPeriodStart: { type: String, default: null },
    currentPeriodEnd: { type: String, default: null },
    trialEndsAt: { type: String, default: null },
    canceledAt: { type: String, default: null },
    activatedAt: { type: String, default: null },
    lastPaymentReference: { type: String, default: null },
    // Stripe projection. IDs never leave the server unredacted; the sparse
    // unique indexes keep one customer/subscription per billing account.
    stripeCustomerId: { type: String, index: { unique: true, sparse: true } },
    stripeSubscriptionId: { type: String, index: { unique: true, sparse: true } },
    stripeStatus: { type: String, default: null },
    cancelAtPeriodEnd: { type: Boolean, default: false },
    history: { type: [historyEntry], default: [] },
  },
  { timestamps: true }
)

export default mongoose.model('Subscription', subscriptionSchema)

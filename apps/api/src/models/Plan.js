/**
 * @file The editable plan catalogue.
 *
 * @remarks
 * Seeded once from `config/plans.js` (the static defaults) and thereafter owned
 * by the database, so an admin can tune prices, seats and the features a plan
 * unlocks without a deploy. `lib/planStore.js` is the only reader worth knowing
 * about: it caches these rows and reloads after every write.
 *
 * **`amountUsdt` is the source of price.** Card charges are USD at par, so a
 * Stripe price is created from this number and re-created when it changes. A zero
 * amount means free, and checkout refuses it before reaching Stripe.
 *
 * **`entitlements` is the machine-readable half.** `highlights` is marketing copy;
 * `entitlements.seats` and `entitlements.features` are what actually gate access
 * (`FEATURES` in `config/plans.js`). Editing a feature list therefore changes
 * behaviour, and editing a highlight does not.
 *
 * **`stripeProductId` is cached deliberately.** Reusing a product keeps dashboard
 * history readable; the price, not the product, is what changes when an amount
 * changes.
 */
import mongoose from 'mongoose'

const planSchema = new mongoose.Schema(
  {
    planId: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true },
    audience: { type: String, enum: ['student', 'institution'], required: true },
    amountUsdt: { type: Number, default: 0 },
    period: { type: String, default: 'per month' },
    summary: { type: String, default: '' },
    highlights: { type: [String], default: [] },
    entitlements: {
      seats: { type: Number, default: 1 },
      features: { type: [String], default: [] },
    },
    // Stripe product used for card checkout. The price itself is looked up by
    // its stable `fablet_<planId>` lookup key so an admin price edit creates a
    // fresh Stripe price without losing the plan association.
    stripeProductId: { type: String, default: null },
    order: { type: Number, default: 0 },
  },
  { timestamps: true }
)

export default mongoose.model('Plan', planSchema)

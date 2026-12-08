/**
 * @file The live plan catalogue, cached in memory.
 *
 * @remarks
 * Three sources, in falling order of authority:
 *
 * 1. The `plans` collection — seeded once from `config/plans.js` with an
 *    insert-only upsert, then owned by the database so an admin can change a
 *    price, seat count or feature without a deploy.
 * 2. The in-memory `cache`, reloaded after any admin write. This is what makes
 *    lookups synchronous while staying consistent with the database.
 * 3. `staticFallback()` — `config/plans.js` itself, used only when the cache is
 *    empty (the DB was unreachable at boot).
 *
 * `store()` chooses between 2 and 3, so a caller never has to know which one
 * answered. It also means checkout can still be priced correctly during the
 * brief window before `initPlanStore` finishes.
 *
 * The fallback is deliberately **insert-only**: `$setOnInsert` never overwrites a
 * row an admin has edited, so adding a plan in code adds it on the next boot
 * without resetting the others.
 *
 * The account-type ↔ audience mapping lives in `config/plans.js`
 * (`audienceForAccountType`, `planSoldToAccount`) and is re-exported here so
 * routes and lib modules can import it from one place.
 */
import Plan from '../models/Plan.js'
import { PLANS, audienceForAccountType, planSoldToAccount } from '../config/plans.js'

export { audienceForAccountType, planSoldToAccount }

/**
 * The live plan catalogue: database-backed (seeded from the static defaults)
 * with a synchronous in-memory cache, so pricing, checkout, activation and
 * entitlement checks all read the same editable source of truth.
 */
let cache = new Map()

const shape = (row) => ({
  id: row.planId,
  name: row.name,
  audience: row.audience,
  amountUsdt: row.amountUsdt,
  period: row.period,
  summary: row.summary ?? '',
  features: row.highlights ?? [],
  entitlements: {
    seats: row.entitlements?.seats ?? 1,
    features: row.entitlements?.features ?? [],
  },
  stripeProductId: row.stripeProductId ?? null,
})

const staticFallback = () =>
  new Map(
    PLANS.map((plan) => [
      plan.id,
      shape({
        planId: plan.id,
        name: plan.name,
        audience: plan.audience,
        amountUsdt: plan.amountUsdt,
        period: plan.period,
        summary: plan.summary,
        highlights: plan.features,
        entitlements: plan.entitlements,
      }),
    ])
  )

/** Seed missing plans from the static defaults (insert-only) and load the cache. */
export async function initPlanStore() {
  await Promise.all(
    PLANS.map((plan, index) =>
      Plan.updateOne(
        { planId: plan.id },
        {
          $setOnInsert: {
            planId: plan.id,
            name: plan.name,
            audience: plan.audience,
            amountUsdt: plan.amountUsdt,
            period: plan.period,
            summary: plan.summary,
            highlights: plan.features,
            entitlements: { seats: plan.entitlements.seats, features: plan.entitlements.features },
            order: index,
          },
        },
        { upsert: true }
      )
    )
  )
  await reloadPlanStore()
}

export async function reloadPlanStore() {
  const rows = await Plan.find().sort({ order: 1, planId: 1 })
  cache = new Map(rows.map((row) => [row.planId, shape(row.toObject())]))
}

const store = () => (cache.size ? cache : staticFallback())

export function allPlans() {
  return [...store().values()]
}

export function planById(planId) {
  return store().get(planId) ?? null
}

export function planEntitlementsOf(planId) {
  return planById(planId)?.entitlements ?? { seats: 1, features: [] }
}

export function plansForAudience(audience) {
  return allPlans().filter((plan) => !audience || plan.audience === audience)
}

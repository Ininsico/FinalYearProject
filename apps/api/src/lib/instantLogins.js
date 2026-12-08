/**
 * @file Demo identities behind the one-click sign-in buttons.
 *
 * Five real accounts — two students (Free, Pro), two institution identities
 * (Owner, Member) and one admin — so the consoles can be compared side by side
 * without anyone signing up. They are real rows with real roles; nothing about
 * the dashboards is faked. The Pro student starts on the paid `student-pro`
 * plan and the two institution identities share one "Instant Demo
 * Institute", so the premium and the institution surfaces are reachable in
 * one click.
 *
 * @remarks
 * **Off unless `INSTANT_LOGIN=true`.** `ensureInstantLogins` returns `null` and
 * `demoIdentities()` returns `[]` unless explicitly enabled, so a production
 * deployment cannot expose a known password by forgetting a flag.
 *
 * **The password is rewritten on every boot.** An existing demo row has its hash
 * replaced with `INSTANT_DEMO_PASSWORD`, so the buttons can never fail against a
 * stale hash after the environment variable changes.
 *
 * `demoIdentities` returns the password to the browser on purpose — the sign-in
 * page offers it as a one-click fill. That is only acceptable because this
 * endpoint answers with an empty list when the feature is off.
 *
 * The institution identities own "Instant Demo Institute", created once and
 * reused; that tenant is also what `dictionarySeed.js` hangs half the starter
 * catalogue off.
 */
import { env } from '../config/env.js'
import User, { hashPassword } from '../models/User.js'
import Institution from '../models/Institution.js'
import { activateSubscription, getSubscription } from './subscriptions.js'
import { DEFAULT_INSTITUTION_PLAN } from '../config/plans.js'
import { planById, planEntitlementsOf } from './planStore.js'

const INSTITUTION_NAME = 'Instant Demo Institute'

export const INSTANT_IDENTITIES = [
  {
    role: 'student',
    label: 'Student · Free',
    name: 'Demo Student',
    email: 'student@fablet.dev',
    summary: 'Free account, basic dashboard',
  },
  {
    role: 'student',
    label: 'Student · Pro',
    name: 'Demo Pro Student',
    email: 'pro@fablet.dev',
    summary: 'Active Student Pro plan, premium unlocked',
    plan: 'student-pro',
  },
  {
    role: 'institution',
    label: 'Institution · Owner',
    name: 'Demo Institution Owner',
    email: 'institution@fablet.dev',
    summary: 'Owns a demo institute on a 14-day trial',
    institution: 'owner',
  },
  {
    role: 'institution',
    label: 'Institution · Member',
    name: 'Demo Institution Member',
    email: 'member@fablet.dev',
    summary: 'Member of the demo institute, no owner controls',
    institution: 'member',
  },
  {
    role: 'admin',
    label: 'Admin',
    name: 'Fablet Admin',
    email: 'admin@fablet.dev',
    summary: 'Full operator console',
  },
]

async function ensureUser(definition) {
  const email = definition.email.toLowerCase()
  const existing = await User.findOne({ email }).select('+passwordHash')

  if (existing) {
    // Keep the demo password in lockstep with INSTANT_DEMO_PASSWORD so the
    // one-click buttons can never fail against a stale hash.
    existing.passwordHash = await hashPassword(env.instantLogin.password)
    existing.isVerified = true
    existing.role = definition.role
    await existing.save()
    return existing
  }

  return User.create({
    name: definition.name,
    email,
    passwordHash: await hashPassword(env.instantLogin.password),
    isVerified: true,
    role: definition.role,
    planId: definition.plan ?? (definition.role === 'institution' ? DEFAULT_INSTITUTION_PLAN : 'student-basic'),
  })
}

/** Put a demo account on a paid plan so the premium surfaces are reachable. */
async function ensurePaidPlan(user, planId) {
  const plan = planById(planId)
  if (!plan || plan.amountUsdt <= 0) return

  if (user.planId !== plan.id) {
    user.planId = plan.id
    await user.save()
  }

  const accountId = user._id.toString()
  // The row must exist before it can be activated.
  await getSubscription('user', accountId)
  await activateSubscription({
    accountType: 'user',
    id: accountId,
    planId: plan.id,
    provider: 'demo',
    reference: `demo-${plan.id}`,
    periodDays: 30,
  })
}

export async function ensureInstantLogins() {
  if (!env.instantLogin.enabled) return null

  let institution = null

  for (const definition of INSTANT_IDENTITIES) {
    const user = await ensureUser(definition)

    if (definition.plan) await ensurePaidPlan(user, definition.plan)

    if (!definition.institution) continue

    // The institute is owned by the first institution identity that has no
    // institution yet, so the member can join it afterwards.
    if (!institution) {
      institution = await Institution.findOne({ name: INSTITUTION_NAME })
    }

    if (!institution) {
      institution = await Institution.create({
        name: INSTITUTION_NAME,
        domain: 'demo.fablet.dev',
        contactEmail: user.email,
        ownerId: user._id,
        planId: DEFAULT_INSTITUTION_PLAN,
        seats: planEntitlementsOf(DEFAULT_INSTITUTION_PLAN).seats,
        status: 'trialing',
      })

      await getSubscription('institution', institution._id.toString())
    }

    if (String(user.institutionId) !== String(institution._id)) {
      user.institutionId = institution._id
      user.institutionRole = definition.institution === 'owner' ? 'owner' : 'member'
      if (!user.planId || user.planId === 'student-basic') {
        user.planId = institution.planId
      }
      await user.save()
    }
  }

  return { accounts: INSTANT_IDENTITIES.length, institution: institution?.name ?? null }
}

/** Identities for the sign-in chooser. Only served when instant login is on. */
export function demoIdentities() {
  if (!env.instantLogin.enabled) return []
  return INSTANT_IDENTITIES.map(({ role, label, name, email, summary }) => ({
    role,
    label,
    name,
    email,
    summary,
    password: env.instantLogin.password,
  }))
}

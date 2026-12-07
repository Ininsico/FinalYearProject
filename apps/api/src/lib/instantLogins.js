/**
 * @file Demo identities behind the one-click sign-in buttons.
 *
 * Three real accounts — one student, one institution owner, one admin — so the
 * three consoles can be compared side by side without anyone signing up. They are
 * real rows with real roles; nothing about the dashboards is faked.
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
 * The institution account owns "Instant Demo Institute", created once and reused;
 * that tenant is also what `dictionarySeed.js` hangs half the starter catalogue
 * off.
 */
import { env } from '../config/env.js'
import User, { hashPassword } from '../models/User.js'
import Institution from '../models/Institution.js'
import { getSubscription } from './subscriptions.js'
import { DEFAULT_INSTITUTION_PLAN } from '../config/plans.js'
import { planEntitlementsOf } from './planStore.js'

const INSTITUTION_NAME = 'Instant Demo Institute'

export const INSTANT_IDENTITIES = [
  {
    role: 'student',
    label: 'Student',
    name: 'Demo Student',
    email: 'student@fablet.dev',
    summary: 'Free account, basic dashboard',
  },
  {
    role: 'institution',
    label: 'Institution',
    name: 'Demo Institution Owner',
    email: 'institution@fablet.dev',
    summary: 'Owns a demo institute on a 14-day trial',
    institution: true,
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
    planId: definition.role === 'institution' ? DEFAULT_INSTITUTION_PLAN : 'student-basic',
  })
}

export async function ensureInstantLogins() {
  if (!env.instantLogin.enabled) return null

  let institution = null

  for (const definition of INSTANT_IDENTITIES) {
    const user = await ensureUser(definition)

    if (!definition.institution) continue

    institution = user.institutionId
      ? await Institution.findById(user.institutionId)
      : null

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

      user.institutionId = institution._id
      user.institutionRole = 'owner'
      await user.save()

      await getSubscription('institution', institution._id.toString())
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

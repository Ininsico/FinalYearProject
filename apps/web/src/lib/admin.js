/**
 * @file Operator console data access.
 *
 * Every admin screen goes through this module: users, plans, institutions,
 * subscriptions, payments and the audit trail. Paths are `/api/admin/*`.
 *
 * @remarks
 * These calls authenticate with the admin cookie pair if it exists and with a
 * normal admin session otherwise — the server accepts either, so this module
 * never has to know which one the operator signed in with.
 *
 * `qs()` builds query strings and drops empty values, so a screen can pass its
 * whole filter state without checking each field. Searching is server-side;
 * nothing here filters a list in the browser.
 *
 * The shapes returned are the console's, not the self-service ones:
 * `fetchSubscription` includes the account card, its payment intents and its
 * audit trail, and `fetchStripePayments` answers readiness flags even when Stripe
 * is unconfigured so the page can explain itself.
 */
import { api } from "./auth"

const qs = (params) => {
  const clean = Object.fromEntries(Object.entries(params ?? {}).filter(([, v]) => v !== "" && v != null))
  const s = new URLSearchParams(clean).toString()
  return s ? `?${s}` : ""
}

export const fetchAdminStats = () => api("/api/admin/stats")
export const fetchPlans = () => api("/api/admin/plans")
export const updatePlan = (planId, patch) =>
  api(`/api/admin/plans/${encodeURIComponent(planId)}`, { method: "PATCH", body: JSON.stringify(patch) })

export const fetchUsers = (params) => api(`/api/admin/users${qs(params)}`)
export const updateUser = (id, patch) =>
  api(`/api/admin/users/${id}`, { method: "PATCH", body: JSON.stringify(patch) })
export const deleteUser = (id) => api(`/api/admin/users/${id}`, { method: "DELETE" })

export const fetchInstitutions = () => api("/api/admin/institutions")
export const updateInstitution = (id, patch) =>
  api(`/api/admin/institutions/${id}`, { method: "PATCH", body: JSON.stringify(patch) })

export const fetchStripePayments = () => api("/api/admin/stripe/payments")
export const fetchSubscriptions = (params) => api(`/api/admin/subscriptions${qs(params)}`)
export const fetchSubscriptionAnalytics = () => api("/api/admin/subscriptions/analytics")
export const fetchSubscription = (accountId) =>
  api(`/api/admin/subscriptions/${encodeURIComponent(accountId)}`)
export const updateSubscription = (accountId, patch) =>
  api(`/api/admin/subscriptions/${encodeURIComponent(accountId)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
export const cancelSubscription = (accountId) =>
  api(`/api/admin/subscriptions/${encodeURIComponent(accountId)}/cancel`, { method: "POST" })
export const resumeSubscription = (accountId) =>
  api(`/api/admin/subscriptions/${encodeURIComponent(accountId)}/resume`, { method: "POST" })
export const adminActivateSubscription = (accountId, planId) =>
  api(`/api/admin/subscriptions/${encodeURIComponent(accountId)}/activate`, {
    method: "POST",
    body: JSON.stringify({ planId }),
  })

export const fetchPayments = () => api("/api/admin/payments")
export const settlePayment = (id) => api(`/api/admin/payments/${id}/settle`, { method: "POST" })

export const fetchAudit = (action) => api(`/api/admin/audit${qs({ action })}`)

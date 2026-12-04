import { api } from "./auth"

/** The whole billing state of the signed-in account. */
export function fetchBilling() {
  return api("/api/subscriptions")
}

/** The plan catalogue (public — marketing pages use it too). */
export function fetchPlans(audience) {
  return api(`/api/subscriptions/plans${audience ? `?audience=${audience}` : ""}`)
}

/**
 * Start a paid period. `provider` is "stripe" for hosted card checkout or
 * "crypto" for a USDT deposit intent.
 */
export function startCheckout(planId, provider = "crypto") {
  return api("/api/subscriptions/checkout", {
    method: "POST",
    body: JSON.stringify({ planId, provider }),
  })
}

/** Ask the server to check the chain for the deposit. */
export function confirmPayment(intentId) {
  return api("/api/subscriptions/confirm", {
    method: "POST",
    body: JSON.stringify(intentId ? { intentId } : {}),
  })
}

/** Reconcile a Stripe Checkout Session from the success URL. */
export function confirmStripeCheckout(sessionId) {
  return api("/api/subscriptions/stripe/confirm", {
    method: "POST",
    body: JSON.stringify({ sessionId }),
  })
}

/** Open the hosted Stripe Billing Portal. */
export function openBillingPortal() {
  return api("/api/subscriptions/stripe/portal", { method: "POST" })
}

/** Abandon the waiting crypto intent so another method can be chosen. */
export function cancelCryptoIntent() {
  return api("/api/subscriptions/crypto/cancel", { method: "POST" })
}

export function cancelSubscription() {
  return api("/api/subscriptions/cancel", { method: "POST" })
}

export function resumeSubscription() {
  return api("/api/subscriptions/resume", { method: "POST" })
}

export function fetchPremiumStatus() {
  return api("/api/premium/status")
}

export function registerInstitution(payload) {
  return api("/api/institutions/register", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function fetchInstitution() {
  return api("/api/institutions/me")
}

export function inviteMember(payload) {
  return api("/api/institutions/members", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

/**
 * @file The whole billing console, shared by students and institutions.
 *
 * @remarks
 * This one component carries every billing behaviour the product has, which is why
 * the two billing pages are thin wrappers around it.
 *
 * **Three asynchronous flows are reconciled here:**
 *
 * 1. **Returning from Stripe.** `?checkout=success&session_id=…` is exchanged with
 *    `confirmStripeCheckout`, then the query is stripped with a `replace`
 *    navigation so a refresh cannot replay it. This is the webhook's fallback, not
 *    a duplicate — whichever lands first settles the period.
 * 2. **Waiting on a crypto deposit.** While an intent is open, `confirmPayment` is
 *    polled every 20 seconds and a countdown ticks toward `expiresAt`. There is no
 *    crypto webhook, so polling is the only way this completes.
 * 3. **Choosing a provider.** `stripe` navigates to the hosted URL; `crypto`
 *    creates an intent and starts the wait. The provider radio is driven by
 *    `billing.providers[].available`, so an unconfigured provider is disabled
 *    rather than failing on click.
 *
 * Everything re-reads `fetchBilling()` after a successful action, because the
 * response is the single source of truth for plan, period, invoices and the open
 * intent.
 */
import { useCallback, useEffect, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import {
  Check,
  Copy,
  CircleNotch,
  Warning,
  ArrowClockwise,
  ArrowSquareOut,
  CreditCard,
  CurrencyCircleDollar,
  X,
} from "@phosphor-icons/react"
import {
  fetchBilling,
  startCheckout,
  confirmPayment,
  confirmStripeCheckout,
  openBillingPortal,
  cancelCryptoIntent,
  cancelSubscription,
  resumeSubscription,
} from "../../lib/billing"

const statusTone = (status) => {
  if (status === 'active') return 'bg-accent-soft text-accent-ink'
  if (status === 'trialing') return 'bg-amber-100 text-amber-800'
  return 'bg-paper-3 text-ink-600'
}

const providerName = (provider) => (provider === "stripe" ? "Card" : "Crypto")

const amountLabel = (invoice) =>
  invoice.asset === "USD"
    ? `$${Number(invoice.amount ?? 0).toFixed(2)}`
    : `${invoice.amount} ${invoice.asset}`

function Label({ children }) {
  return <p className="eyebrow">{children}</p>
}

/** Shared by students and institutions — the only difference is the plan set. */
export default function BillingPanel() {
  const [billing, setBilling] = useState(null)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [copied, setCopied] = useState(false)
  const [now, setNow] = useState(0)
  const [providerChoice, setProviderChoice] = useState("")
  const pollRef = useRef(null)
  const location = useLocation()
  const navigate = useNavigate()

  const load = useCallback(async () => {
    try {
      const data = await fetchBilling()
      setBilling(data)
      setNow(Date.now())
      setError("")
    } catch (err) {
      setError(err.message)
    }
  }, [])

  useEffect(() => { load() }, [load])

  // Handle the return from hosted Stripe Checkout, then clean the query string.
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const checkout = params.get("checkout")
    if (!checkout) return

    let active = true

    async function settle() {
      if (checkout === "success") {
        const sessionId = params.get("session_id")
        if (sessionId) {
          setBusy("stripe-confirm")
          try {
            const res = await confirmStripeCheckout(sessionId)
            if (!active) return
            setNotice(
              res.settled
                ? "Card payment confirmed. Your plan is active."
                : "Stripe is still processing the payment. This page will update when it settles."
            )
            await load()
          } catch (err) {
            if (active) setError(err.message)
          } finally {
            if (active) setBusy("")
          }
        }
      } else if (checkout === "cancelled") {
        setNotice("Card checkout canceled. Nothing was charged.")
      }

      if (!active) return
      params.delete("checkout")
      params.delete("session_id")
      const query = params.toString()
      navigate(`${location.pathname}${query ? `?${query}` : ""}`, { replace: true })
    }

    settle()
    return () => { active = false }
  }, [location.pathname, location.search, load, navigate])

  // Tick so the payment-window countdown moves.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(id)
  }, [])

  const openIntent = billing?.openIntent

  // Derive the selected method from the current payload so it stays valid
  // when the provider list changes, without an extra synchronising effect.
  const availableProviders = (billing?.providers ?? []).filter((p) => p.available)
  const provider = availableProviders.some((p) => p.id === providerChoice)
    ? providerChoice
    : availableProviders[0]?.id ?? ""

  // While an intent is open, ask the server to check the chain periodically.
  useEffect(() => {
    if (!openIntent) return
    const check = async () => {
      try {
        const res = await confirmPayment(openIntent.id)
        if (res.settled) await load()
      } catch { /* keep polling */ }
    }
    pollRef.current = setInterval(check, 20000)
    return () => clearInterval(pollRef.current)
  }, [openIntent, load])

  async function choosePlan(planId) {
    setBusy(planId)
    setError("")
    setNotice("")
    try {
      if (provider === "stripe") {
        const res = await startCheckout(planId, "stripe")
        if (res.url) {
          window.location.assign(res.url)
          return
        }
        setNotice(
          res.mode === "updated"
            ? "Your card plan was updated."
            : "Card subscription updated."
        )
        await load()
      } else {
        await startCheckout(planId, "crypto")
        await load()
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  async function checkNow() {
    setBusy("check")
    setError("")
    try {
      const res = await confirmPayment(openIntent.id)
      if (res.settled) await load()
      else setBilling((b) => ({ ...b, openIntent: res.intent }))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(openIntent.address)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* clipboard blocked */ }
  }

  async function cancelWaitingPayment() {
    setBusy("cancel-intent")
    setError("")
    try {
      await cancelCryptoIntent()
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  async function manageBilling() {
    setBusy("portal")
    setError("")
    try {
      const res = await openBillingPortal()
      if (res.url) window.location.assign(res.url)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  async function toggleCancel() {
    setBusy("cancel")
    setError("")
    setNotice("")
    try {
      const scheduled =
        billing.subscription.cancelAtPeriodEnd || billing.subscription.status === "canceled"
      if (scheduled) {
        await resumeSubscription()
        setNotice("Your subscription will renew automatically.")
      } else {
        await cancelSubscription()
        setNotice("Cancellation scheduled. Access continues until the period ends.")
      }
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  if (!billing) {
    return (
      <div role="status" className="flex items-center gap-2 text-step--1 text-ink-500">
        <CircleNotch size={16} weight="bold" className="animate-spin" aria-hidden="true" />
        Loading billing
      </div>
    )
  }

  const { subscription, live, plans, invoices } = billing
  const showProviderChoice = availableProviders.length > 1
  const selectedProvider = availableProviders.find((p) => p.id === provider) ?? null
  const payWithCard = provider === "stripe"
  const cancelScheduled = subscription.cancelAtPeriodEnd || subscription.status === "canceled"
  const minutesLeft = openIntent
    ? Math.max(0, Math.round((Date.parse(openIntent.expiresAt) - now) / 60000))
    : 0

  return (
    <div className="space-y-8">
      {error && (
        <p role="alert" className="flex items-start gap-2 border border-red-200 bg-red-50 px-4 py-3 text-step--1 text-red-700">
          <Warning size={16} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="flex items-start gap-2 border border-emerald-200 bg-emerald-50 px-4 py-3 text-step--1 text-emerald-900">
          <Check size={16} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
          {notice}
        </p>
      )}

      {/* Current plan */}
      <section className="border border-line p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <Label>Current plan</Label>
            <p className="display mt-3 text-step-3 text-ink-950">{subscription.planName}</p>
            <p className="mt-2 text-step--1 text-ink-500">
              {subscription.cancelAtPeriodEnd
                ? `Cancels ${new Date(subscription.currentPeriodEnd).toLocaleDateString()}`
                : subscription.status === "canceled"
                  ? subscription.currentPeriodEnd
                    ? `Access ends ${new Date(subscription.currentPeriodEnd).toLocaleDateString()}`
                    : "Canceled"
                  : subscription.status === "trialing" && subscription.trialEndsAt
                    ? `Trial ends ${new Date(subscription.trialEndsAt).toLocaleDateString()}`
                    : subscription.currentPeriodEnd
                      ? `Renews ${new Date(subscription.currentPeriodEnd).toLocaleDateString()}`
                      : "Free forever"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className={`rounded-full px-3 py-1 text-[0.7rem] uppercase tracking-[0.14em] ${statusTone(subscription.status)}`}>
              {subscription.status}
            </span>
            <span className={`rounded-full px-3 py-1 text-[0.7rem] uppercase tracking-[0.14em] ${live ? "bg-accent-soft text-accent-ink" : "bg-paper-3 text-ink-600"}`}>
              {live ? "premium live" : "basic"}
            </span>
            {billing.stripe?.configured && billing.stripe?.mode === "test" && (
              <span className="rounded-full bg-amber-100 px-3 py-1 text-[0.7rem] uppercase tracking-[0.14em] text-amber-800">
                stripe test
              </span>
            )}
          </div>
        </div>

        {subscription.stripeStatus === "past_due" && (
          <p className="mt-4 border-l-2 border-amber-500 bg-amber-50 px-3 py-2 text-step--1 leading-relaxed text-amber-900">
            Stripe is retrying the last card payment. Update your card in the billing portal to avoid interruption.
          </p>
        )}

        <ul className="mt-5 flex flex-wrap gap-x-6 gap-y-2 border-t border-line pt-5">
          {(billing.features?.length ? billing.features : []).map((f) => (
            <li key={f} className="flex items-center gap-2 text-step--1 text-ink-700">
              <Check size={14} weight="bold" className="text-accent-ink" aria-hidden="true" /> {f}
            </li>
          ))}
          {!billing.features?.length && (
            <li className="text-step--1 text-ink-500">
              No premium features on this plan. Choose one below to unlock orchestration and the video agent.
            </li>
          )}
        </ul>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          {(subscription.status === "active" || subscription.status === "trialing" || subscription.status === "canceled") && (
            <button onClick={toggleCancel} disabled={busy === "cancel"} className="btn btn-quiet">
              {busy === "cancel" && <CircleNotch size={15} weight="bold" className="animate-spin" aria-hidden="true" />}
              {cancelScheduled ? "Resume subscription" : "Cancel subscription"}
            </button>
          )}
          {billing.stripe?.portalAvailable && (
            <button onClick={manageBilling} disabled={busy === "portal"} className="btn btn-ghost">
              {busy === "portal"
                ? <CircleNotch size={15} weight="bold" className="animate-spin" aria-hidden="true" />
                : <ArrowSquareOut size={15} weight="bold" aria-hidden="true" />}
              Manage card billing
            </button>
          )}
        </div>
      </section>

      {/* Payment method */}
      {showProviderChoice && (
        <section className="border border-line p-6">
          <Label>Payment method</Label>
          <fieldset className="mt-4">
            <legend className="sr-only">Payment method</legend>
            <div className="flex flex-wrap gap-2">
              {availableProviders.map((p) => {
                const selected = selectedProvider?.id === p.id
                return (
                  <label
                    key={p.id}
                    className={`flex cursor-pointer items-center gap-2 border px-4 py-3 text-step--1 transition-colors focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent-ink ${
                      selected
                        ? "border-ink-950 bg-ink-950 text-paper"
                        : "border-line bg-paper text-ink-700 hover:border-line-2"
                    }`}
                  >
                    <input
                      type="radio"
                      name="billing-provider"
                      value={p.id}
                      checked={selected}
                      onChange={() => setProviderChoice(p.id)}
                      className="sr-only"
                    />
                    {p.id === "stripe"
                      ? <CreditCard size={16} weight="bold" aria-hidden="true" />
                      : <CurrencyCircleDollar size={16} weight="bold" aria-hidden="true" />}
                    <span>{p.label}</span>
                    {p.id === "stripe" && p.mode === "test" && (
                      <span className={`ml-1 rounded-full px-2 py-0.5 font-mono text-[0.58rem] uppercase tracking-[0.12em] ${
                        selected ? "bg-paper/20 text-paper" : "bg-amber-100 text-amber-800"
                      }`}>
                        test
                      </span>
                    )}
                  </label>
                )
              })}
            </div>
          </fieldset>
          <p className="mt-3 max-w-[62ch] text-[0.8rem] leading-relaxed text-ink-500">
            {payWithCard
              ? "You'll continue to Stripe's secure checkout. Card details are handled by Stripe and never stored by Fablet."
              : `Send ${selectedProvider?.asset ?? "USDT"} on the ${selectedProvider?.network ?? "TRX"} network. This page checks the chain and activates automatically.`}
          </p>
        </section>
      )}

      {/* Crypto payment in flight */}
      {openIntent && (
        <section className="border border-accent-ink bg-accent-soft/40 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Label>Pay with {openIntent.asset} ({openIntent.network})</Label>
            <span className="font-mono text-[0.7rem] uppercase tracking-[0.14em] text-ink-500">
              {minutesLeft > 0 ? `${minutesLeft} min left` : "window closed"}
            </span>
          </div>

          <p className="mt-4 max-w-[54ch] text-step--1 leading-relaxed text-ink-700">
            Send exactly <strong className="tabular text-ink-950">{openIntent.expectedAmount} {openIntent.asset}</strong> on
            the <strong>{openIntent.network}</strong> network to the address below. This page confirms itself
            automatically once the deposit arrives.
          </p>

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <code className="min-w-0 flex-1 break-all border border-line bg-paper px-4 py-3 font-mono text-[0.78rem] text-ink-900">
              {openIntent.address}
            </code>
            <button onClick={copyAddress} className="btn btn-ghost h-11 shrink-0">
              {copied ? <Check size={15} weight="bold" /> : <Copy size={15} weight="bold" />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-4">
            <button onClick={checkNow} disabled={busy === "check"} className="btn btn-primary h-10">
              {busy === "check"
                ? <><CircleNotch size={15} weight="bold" className="animate-spin" /> Checking</>
                : <><ArrowClockwise size={15} weight="bold" /> I have paid — check now</>}
            </button>
            <button onClick={cancelWaitingPayment} disabled={busy === "cancel-intent"} className="btn btn-quiet h-10">
              {busy === "cancel-intent"
                ? <CircleNotch size={15} weight="bold" className="animate-spin" />
                : <X size={15} weight="bold" />}
              Cancel this payment
            </button>
            <p className="text-[0.78rem] text-ink-500">Reference {openIntent.reference}</p>
          </div>
          {openIntent.statusMessage && (
            <p className="mt-4 text-[0.8rem] leading-relaxed text-ink-600">{openIntent.statusMessage}</p>
          )}
        </section>
      )}

      {/* Plans */}
      {!openIntent && (
        <section>
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <Label>Plans</Label>
            {selectedProvider && (
              <span className="font-mono text-[0.66rem] uppercase tracking-[0.14em] text-ink-500">
                {payWithCard ? "Card · USD" : `Crypto · ${selectedProvider.asset}`}
              </span>
            )}
          </div>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {plans.map((plan) => {
              const current = plan.id === subscription.planId && live
              return (
                <article
                  key={plan.id}
                  className={`flex flex-col border p-6 ${plan.highlighted ? "border-ink-950" : "border-line"}`}
                >
                  <div className="flex items-baseline justify-between">
                    <h3 className="display text-step-2 text-ink-950">{plan.name}</h3>
                    {current && <span className="eyebrow text-accent-ink">current</span>}
                  </div>
                  <p className="display mt-4 text-step-3 tabular text-ink-950">
                    {plan.amountUsdt === 0
                      ? "Free"
                      : payWithCard
                        ? `$${plan.amountUsdt}`
                        : `${plan.amountUsdt} USDT`}
                  </p>
                  <p className="mt-1 text-step--1 text-ink-500">
                    {plan.amountUsdt === 0
                      ? plan.period
                      : payWithCard
                        ? "per month, billed by card"
                        : plan.period}
                  </p>
                  <p className="mt-4 text-step--1 leading-relaxed text-ink-600">{plan.summary}</p>
                  <ul className="mt-5 flex-1 space-y-2 border-t border-line pt-5">
                    {plan.features.map((f) => (
                      <li key={f} className="flex items-baseline gap-2 text-step--1 text-ink-700">
                        <Check size={13} weight="bold" className="shrink-0 translate-y-[2px] text-accent-ink" aria-hidden="true" />
                        {f}
                      </li>
                    ))}
                  </ul>
                  <button
                    onClick={() => choosePlan(plan.id)}
                    disabled={plan.amountUsdt === 0 || current || busy === plan.id || !selectedProvider}
                    className={`btn mt-6 w-full ${plan.highlighted ? "btn-accent" : "btn-ghost"}`}
                  >
                    {busy === plan.id ? (
                      <><CircleNotch size={15} weight="bold" className="animate-spin" /> Opening</>
                    ) : plan.amountUsdt === 0 ? "Included" : current ? "Active" : !selectedProvider ? "Payments unavailable" : payWithCard ? (
                      <><CreditCard size={15} weight="bold" /> Pay by card</>
                    ) : (
                      <><CurrencyCircleDollar size={15} weight="bold" /> Pay with crypto</>
                    )}
                  </button>
                </article>
              )
            })}
          </div>
        </section>
      )}

      {/* Invoices */}
      <section>
        <Label>Invoices</Label>
        <div className="mt-5 overflow-x-auto border border-line">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-paper-2">
                {["Reference", "Plan", "Method", "Amount", "Status", "Created"].map((h) => (
                  <th key={h} scope="col" className="px-4 py-3 font-mono text-[0.66rem] uppercase tracking-[0.14em] text-ink-500">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {invoices.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-step--1 text-ink-500">
                    No payments yet.
                  </td>
                </tr>
              )}
              {invoices.map((inv) => (
                <tr key={inv.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-3 font-mono text-[0.74rem] text-ink-700">{inv.reference}</td>
                  <td className="px-4 py-3 text-step--1 text-ink-900">{inv.planName}</td>
                  <td className="px-4 py-3 text-step--1 text-ink-600">
                    <span className="inline-flex items-center gap-1.5">
                      {inv.provider === "stripe"
                        ? <CreditCard size={13} weight="bold" aria-hidden="true" />
                        : <CurrencyCircleDollar size={13} weight="bold" aria-hidden="true" />}
                      {providerName(inv.provider)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-step--1 tabular text-ink-900">{amountLabel(inv)}</td>
                  <td className="px-4 py-3 text-step--1 text-ink-600">{inv.status}</td>
                  <td className="px-4 py-3 text-step--1 text-ink-500">
                    {new Date(inv.createdAt).toLocaleDateString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

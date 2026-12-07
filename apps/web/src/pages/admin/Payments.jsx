/**
 * @file The payments ledger — crypto intents and card invoices.
 *
 * @remarks
 * **Two sources, one page, and they are deliberately separate.** The crypto table
 * reads `/api/admin/payments` (the intent ledger); the card table reads
 * `/api/admin/stripe/payments` (live Stripe invoices). They are fetched with
 * `Promise.allSettled`, so a Stripe outage shows an explanation in that section
 * instead of blanking the crypto ledger, which has nothing to do with Stripe.
 *
 * **"Settle" is an operator override, not a payment.** It marks an intent paid
 * without a chain deposit and activates the subscription, recording `demo: true` —
 * for support and demos. It exists because a stuck intent otherwise requires a
 * database edit.
 *
 * The readiness block at the top (`configured`, `webhookConfigured`, `mode`) is
 * rendered even when Stripe is unset, so an operator can tell "no payments yet"
 * from "not configured".
 */
import { useCallback, useEffect, useState } from "react"
import { Link } from "react-router-dom"
import {
  CircleNotch,
  Warning,
  Lightning,
  CreditCard,
  ArrowSquareOut,
} from "@phosphor-icons/react"
import { fetchPayments, fetchStripePayments, settlePayment } from "../../lib/admin"
import SubscriptionsNav from "../../components/admin/SubscriptionsNav"

const tone = (s) =>
  s === "confirmed" || s === "overpaid"
    ? "bg-accent-soft text-accent-ink"
    : s === "mismatch" || s === "expired"
      ? "bg-red-50 text-red-700"
      : "bg-paper-3 text-ink-600"

const money = (invoice) =>
  invoice.asset === "USD"
    ? `$${Number(invoice.amount ?? 0).toFixed(2)}`
    : `${invoice.amount} ${invoice.asset}`

export default function AdminPayments() {
  const [rows, setRows] = useState(null)
  const [stripe, setStripe] = useState(null)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")

  const load = useCallback(async () => {
    const [payments, cards] = await Promise.allSettled([
      fetchPayments(),
      fetchStripePayments(),
    ])
    if (payments.status === "fulfilled") setRows(payments.value.payments)
    if (cards.status === "fulfilled") setStripe(cards.value)
    const failed = [payments, cards].find((result) => result.status === "rejected")
    if (failed) setError(failed.reason?.message || "Could not load payments")
  }, [])

  useEffect(() => { load() }, [load])

  async function settle(id) {
    setBusy(id)
    setError("")
    try {
      await settlePayment(id)
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  return (
    <>
      <div>
        <p className="eyebrow">Subscriptions</p>
        <h1 className="display mt-3 text-step-3 text-ink-950">Payments</h1>
        <p className="mt-4 max-w-[62ch] leading-relaxed text-ink-600">
          Card payments through Stripe and USDT deposits through Binance, side by side.
          Crypto deposits are matched read-only against deposit history; card invoices are
          read live from Stripe.
        </p>
      </div>

      <SubscriptionsNav />

      {error && (
        <p role="alert" className="mt-5 flex items-start gap-2 text-step--1 text-red-700">
          <Warning size={16} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}

      <section className="mt-8">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="display text-step-2 text-ink-950">Crypto payment intents</h2>
          <span className="font-mono text-[0.66rem] uppercase tracking-[0.14em] text-ink-500">
            USDT · TRX
          </span>
        </div>
        <p className="mt-2 max-w-[62ch] text-step--1 leading-relaxed text-ink-500">
          "Settle" marks an intent paid without waiting for a chain deposit — for demos and
          support.
        </p>

        <div className="mt-5 overflow-x-auto border border-line">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-paper-2">
                {["Reference", "Account", "Plan", "Expected", "Matched", "Status", ""].map((h, i) => (
                  <th key={i} scope="col" className="px-4 py-3 font-mono text-[0.66rem] uppercase tracking-[0.14em] text-ink-500">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!rows && <tr><td colSpan={7} className="px-4 py-10 text-center text-step--1 text-ink-500">Loading…</td></tr>}
              {rows?.length === 0 && <tr><td colSpan={7} className="px-4 py-10 text-center text-step--1 text-ink-500">No payment intents yet.</td></tr>}
              {rows?.map((p) => {
                const settled = p.status === "confirmed" || p.status === "overpaid"
                return (
                  <tr key={p.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-3 font-mono text-[0.72rem] text-ink-700">{p.reference}{p.demo && <span className="ml-2 text-[0.62rem] uppercase text-ink-400">demo</span>}</td>
                    <td className="px-4 py-3 font-mono text-[0.72rem] text-ink-600">
                      <Link
                        to={`/admin/subscriptions/${encodeURIComponent(p.accountId)}`}
                        className="underline decoration-line-2 underline-offset-4 hover:decoration-accent-ink"
                      >
                        {p.accountId}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-step--1 text-ink-900">{p.planId}</td>
                    <td className="px-4 py-3 text-step--1 tabular text-ink-700">{p.expectedAmount} {p.asset}</td>
                    <td className="px-4 py-3 text-step--1 tabular text-ink-700">{p.matchedTotal} {p.asset}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-3 py-1 text-[0.66rem] uppercase tracking-[0.12em] ${tone(p.status)}`}>{p.status}</span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {!settled && (
                        <button onClick={() => settle(p.id)} disabled={busy === p.id} className="btn btn-ghost h-9">
                          {busy === p.id ? <CircleNotch size={14} weight="bold" className="animate-spin" /> : <Lightning size={14} weight="fill" />}
                          Settle
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mt-14">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="flex items-center gap-2">
            <CreditCard size={18} weight="bold" className="text-ink-500" aria-hidden="true" />
            <h2 className="display text-step-2 text-ink-950">Card payments</h2>
          </div>
          {stripe?.mode && (
            <span className="rounded-full bg-paper-3 px-3 py-1 font-mono text-[0.62rem] uppercase tracking-[0.12em] text-ink-600">
              stripe {stripe.mode}
            </span>
          )}
        </div>
        <p className="mt-2 max-w-[62ch] text-step--1 leading-relaxed text-ink-500">
          Stripe Checkout and Billing Portal. Invoices are read live from Stripe; customer and
          subscription ids are redacted.
        </p>

        {!stripe && (
          <p className="mt-6 border border-line bg-paper-2 px-4 py-6 text-step--1 text-ink-500">
            Loading card payments…
          </p>
        )}

        {stripe && !stripe.configured && (
          <p className="mt-6 border border-line bg-paper-2 px-4 py-6 text-step--1 text-ink-500">
            Stripe is not configured. Set <code className="font-mono">STRIPE_SECRET_KEY</code> and{" "}
            <code className="font-mono">STRIPE_WEBHOOK_SECRET</code> on the API to enable card
            payments.
          </p>
        )}

        {stripe?.configured && !stripe.webhookConfigured && (
          <p role="alert" className="mt-6 border border-amber-200 bg-amber-50 px-4 py-3 text-step--1 text-amber-900">
            Stripe keys are present but the webhook secret is missing. Renewals and cancellations
            will not sync until <code className="font-mono">STRIPE_WEBHOOK_SECRET</code> is set.
          </p>
        )}

        {stripe?.configured && (
          <div className="mt-6 overflow-x-auto border border-line">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-line bg-paper-2">
                  {["Reference", "Customer", "Plan", "Amount", "Status", "Created", ""].map((h, i) => (
                    <th key={i} scope="col" className="px-4 py-3 font-mono text-[0.66rem] uppercase tracking-[0.14em] text-ink-500">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {stripe.invoices?.length === 0 && (
                  <tr><td colSpan={7} className="px-4 py-10 text-center text-step--1 text-ink-500">No card invoices yet.</td></tr>
                )}
                {stripe.invoices?.map((inv) => (
                  <tr key={inv.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-3 font-mono text-[0.72rem] text-ink-700">{inv.reference}</td>
                    <td className="px-4 py-3 text-step--1 text-ink-700">
                      {inv.customer?.email || inv.customer?.name || inv.customer?.id || "—"}
                    </td>
                    <td className="px-4 py-3 text-step--1 text-ink-900">{inv.planName}</td>
                    <td className="px-4 py-3 text-step--1 tabular text-ink-700">{money(inv)}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-3 py-1 text-[0.66rem] uppercase tracking-[0.12em] ${tone(inv.status)}`}>{inv.status}</span>
                    </td>
                    <td className="px-4 py-3 text-step--1 text-ink-500">
                      {new Date(inv.createdAt).toLocaleDateString()}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {inv.hostedInvoiceUrl && (
                        <a
                          href={inv.hostedInvoiceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-step--1 text-ink-600 underline decoration-line-2 underline-offset-4 hover:decoration-accent-ink"
                        >
                          Open <ArrowSquareOut size={13} weight="bold" aria-hidden="true" />
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  )
}

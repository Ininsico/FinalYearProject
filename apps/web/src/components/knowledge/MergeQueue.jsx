import { CircleNotch, Check, X } from "@phosphor-icons/react"
import { Meta, EmptyState } from "./ui"

/**
 * Review queue for uncertain merges. Everything scoring between the review and
 * auto-merge thresholds lands here, so the operator decides whether two labels are
 * really the same concept.
 */
export default function MergeQueue({ candidates, loading, busy, onMerge, onReject }) {
  if (loading && !candidates?.length) {
    return (
      <p className="flex items-center gap-2 text-step--1 text-ink-500">
        <CircleNotch size={16} weight="bold" className="animate-spin" aria-hidden="true" /> Loading review queue
      </p>
    )
  }

  if (!candidates?.length) {
    return <EmptyState>Nothing to review. Uncertain merges will appear here.</EmptyState>
  }

  return (
    <ul className="divide-y divide-line">
      {candidates.map((candidate) => (
        <li key={candidate.id} className="py-4 first:pt-0 last:pb-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="display text-step-1 text-ink-950">{candidate.aLabel}</span>
                <span className="text-ink-400" aria-hidden="true">↔</span>
                <span className="display text-step-1 text-ink-950">{candidate.bLabel}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-3">
                <Meta>
                  score <span className="tabular text-ink-950">{Number(candidate.score).toFixed(2)}</span>
                </Meta>
                <Meta>{candidate.method}</Meta>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => onMerge(candidate)}
                disabled={busy === `merge-${candidate.id}`}
                className="btn btn-primary h-9 px-3 text-step--1"
              >
                {busy === `merge-${candidate.id}` ? (
                  <CircleNotch size={14} weight="bold" className="animate-spin" aria-hidden="true" />
                ) : (
                  <Check size={14} weight="bold" aria-hidden="true" />
                )}
                Same concept
              </button>
              <button
                type="button"
                onClick={() => onReject(candidate)}
                disabled={busy === `reject-${candidate.id}`}
                className="btn btn-ghost h-9 px-3 text-step--1"
              >
                {busy === `reject-${candidate.id}` ? (
                  <CircleNotch size={14} weight="bold" className="animate-spin" aria-hidden="true" />
                ) : (
                  <X size={14} weight="bold" aria-hidden="true" />
                )}
                Keep separate
              </button>
            </div>
          </div>
        </li>
      ))}
    </ul>
  )
}

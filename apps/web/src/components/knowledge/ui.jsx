import { Link } from "react-router-dom"

/** Console panel: square corners, hairline border, titled header. */
export function Panel({ title, action, children, className = "", bodyClassName = "p-5" }) {
  return (
    <section className={`border border-line bg-paper ${className}`}>
      {title && (
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
          <h2 className="display text-step-1 text-ink-950">{title}</h2>
          {action}
        </header>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  )
}

/** Tab strip, copied from the SubscriptionsNav convention. */
export function KnowledgeTabs({ tabs, active, base }) {
  return (
    <nav aria-label="Knowledge graph sections" className="mt-6 flex flex-wrap gap-1 border-b border-line">
      {tabs.map((tab) => {
        const isActive = tab.key === active
        return (
          <Link
            key={tab.key}
            to={`${base}${tab.search ?? ""}`}
            aria-current={isActive ? "page" : undefined}
            className={`-mb-px border-b-2 px-4 py-2.5 text-step--1 transition-colors ${
              isActive
                ? "border-accent-ink text-ink-950"
                : "border-transparent text-ink-600 hover:text-ink-950"
            }`}
          >
            {tab.label}
            {tab.count > 0 && (
              <span className="ml-2 inline-flex min-w-[1.15rem] justify-center rounded-full bg-accent-soft px-1.5 py-0.5 font-mono text-[0.58rem] tabular text-accent-ink">
                {tab.count}
              </span>
            )}
          </Link>
        )
      })}
    </nav>
  )
}

const STATUS_TONE = {
  ready: "bg-accent-soft text-accent-ink",
  failed: "bg-red-100 text-red-800",
  queued: "bg-paper-3 text-ink-600",
  extracting: "bg-amber-100 text-amber-800",
  chunking: "bg-amber-100 text-amber-800",
  indexing: "bg-amber-100 text-amber-800",
  graphing: "bg-amber-100 text-amber-800",
  merging: "bg-amber-100 text-amber-800",
}

export function StatusChip({ status }) {
  return (
    <span
      className={`inline-block rounded-full px-2.5 py-0.5 font-mono text-[0.6rem] uppercase tracking-[0.12em] ${
        STATUS_TONE[status] ?? "bg-paper-3 text-ink-600"
      }`}
    >
      {status ?? "unknown"}
    </span>
  )
}

export function ShareChip({ shareState }) {
  const pooled = shareState === "pooled"
  return (
    <span
      className={`inline-block border px-2 py-0.5 font-mono text-[0.6rem] uppercase tracking-[0.12em] ${
        pooled
          ? "border-accent-ink text-accent-ink"
          : "border-line-2 text-ink-500"
      }`}
    >
      {pooled ? "pooled" : "private"}
    </span>
  )
}

export function Meta({ children, className = "" }) {
  return (
    <span className={`font-mono text-[0.62rem] uppercase tracking-[0.12em] text-ink-500 ${className}`}>
      {children}
    </span>
  )
}

/** The provenance list — this is the explainability surface. */
export function ProvenanceList({ sources }) {
  if (!sources?.length) {
    return <p className="text-step--1 text-ink-500">No citations recorded for this concept.</p>
  }

  return (
    <ul className="divide-y divide-line">
      {sources.map((source, index) => (
        <li key={source.chunkId ?? `${source.documentId}-${index}`} className="py-3 first:pt-0 last:pb-0">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-step--1 text-ink-950">{source.documentTitle ?? "Source document"}</p>
            <Meta>{source.page ? `page ${source.page}` : "text"}</Meta>
          </div>
          {source.snippet && (
            <p className="mt-1.5 border-l-2 border-accent-soft pl-3 text-[0.78rem] leading-relaxed text-ink-600">
              “{source.snippet}”
            </p>
          )}
        </li>
      ))}
    </ul>
  )
}

export function EmptyState({ children }) {
  return (
    <p className="border border-dashed border-line-2 px-4 py-6 text-center text-step--1 text-ink-500">
      {children}
    </p>
  )
}

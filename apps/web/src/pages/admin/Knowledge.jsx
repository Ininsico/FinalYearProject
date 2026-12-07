/**
 * @file The operator's cross-tenant knowledge console.
 *
 * @remarks
 * The same layout as the institution console, with two differences that follow
 * from `adminKnowledge`:
 *
 * - the tabs are **documents, pool, corroboration, review** — there is no
 *   institution-scoped graph here, because an operator reads the canonical pool
 *   and the evidence counts behind it
 * - the documents table is **read-only** (`showInstitution`, with open, reingest
 *   and delete handlers passed as no-ops) so an operator can look without
 *   silently editing a tenant's corpus
 *
 * Corroboration is the payoff of the shared pool: for each pooled concept, how
 * many institutions and documents stand behind it. Labels and counts only — never
 * another tenant's text.
 */
import { useCallback, useEffect, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { CircleNotch, Warning, MagnifyingGlass } from "@phosphor-icons/react"
import { adminKnowledge } from "../../lib/knowledge"
import GraphCanvas from "../../components/knowledge/GraphCanvas"
import DocumentsTable from "../../components/knowledge/DocumentsTable"
import MergeQueue from "../../components/knowledge/MergeQueue"
import {
  Panel,
  KnowledgeTabs,
  Meta,
  ProvenanceList,
  EmptyState,
} from "../../components/knowledge/ui"

const BASE = "/admin/knowledge"

const TABS = [
  { key: "documents", label: "Documents" },
  { key: "pool", label: "Shared pool" },
  { key: "corroboration", label: "Corroboration" },
  { key: "review", label: "Review queue" },
]

export default function AdminKnowledge() {
  const [params, setParams] = useSearchParams()
  const tab = TABS.some((item) => item.key === params.get("tab")) ? params.get("tab") : "documents"

  const api = adminKnowledge

  const [stats, setStats] = useState(null)
  const [documents, setDocuments] = useState(null)
  const [pool, setPool] = useState(null)
  const [corroboration, setCorroboration] = useState(null)
  const [candidates, setCandidates] = useState(null)
  const [selected, setSelected] = useState(null)

  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")

  const loadStats = useCallback(async () => {
    try {
      setStats(await api.stats())
    } catch (err) {
      setError(err.message)
    }
  }, [api])

  const loadDocuments = useCallback(async () => {
    setLoading(true)
    try {
      const data = await api.documents({ limit: 50 })
      setDocuments(data.documents)
      setError("")
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [api])

  const loadPool = useCallback(async () => {
    setLoading(true)
    try {
      setPool(await api.pool({ limit: 300 }))
      setError("")
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [api])

  const loadCorroboration = useCallback(async () => {
    setLoading(true)
    try {
      setCorroboration(await api.corroboration())
      setError("")
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [api])

  const loadCandidates = useCallback(async () => {
    setLoading(true)
    try {
      const data = await api.candidates()
      setCandidates(data.candidates)
      setError("")
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    loadStats()
  }, [loadStats])

  useEffect(() => {
    setError("")
    setNotice("")
    setSelected(null)
    if (tab === "documents") loadDocuments()
    else if (tab === "pool") loadPool()
    else if (tab === "corroboration") loadCorroboration()
    else if (tab === "review") loadCandidates()
  }, [tab, loadDocuments, loadPool, loadCorroboration, loadCandidates])

  const setTab = (key) => {
    const next = new URLSearchParams(params)
    if (key === "documents") next.delete("tab")
    else next.set("tab", key)
    setParams(next, { replace: true })
  }

  async function openPoolNode(id) {
    setBusy(`node-${id}`)
    try {
      const data = await api.poolNode(id)
      setSelected(data.node)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  async function handleUpload(file) {
    setBusy("upload")
    setError("")
    setNotice("")
    try {
      const data = await api.upload(file)
      setNotice(
        data.duplicate
          ? "That file is already in the platform corpus."
          : "Queued for ingestion. Platform documents are pooled by default."
      )
      await loadDocuments()
      await loadStats()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  async function handleMerge(candidate) {
    if (!window.confirm(`Merge “${candidate.aLabel}” and “${candidate.bLabel}”?`)) return
    setBusy(`merge-${candidate.id}`)
    try {
      await api.merge(candidate.id)
      setNotice("Concepts merged.")
      await loadCandidates()
      await loadStats()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  async function handleReject(candidate) {
    setBusy(`reject-${candidate.id}`)
    try {
      await api.reject(candidate.id)
      await loadCandidates()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  const tabs = TABS.map((item) => ({
    ...item,
    count: item.key === "review" ? stats?.pendingMerges ?? 0 : 0,
  }))

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Knowledge graph</p>
          <h1 className="display mt-3 text-step-3 text-ink-950">Cross-institution concepts</h1>
        </div>
        {stats && (
          <dl className="flex flex-wrap gap-x-8 gap-y-2">
            <div>
              <dt className="eyebrow">Documents</dt>
              <dd className="display mt-1 text-step-2 tabular text-ink-950">{stats.documents.total}</dd>
            </div>
            <div>
              <dt className="eyebrow">Pool concepts</dt>
              <dd className="display mt-1 text-step-2 tabular text-ink-950">{stats.pool.nodes}</dd>
            </div>
            <div>
              <dt className="eyebrow">Pool edges</dt>
              <dd className="display mt-1 text-step-2 tabular text-ink-950">{stats.pool.edges}</dd>
            </div>
          </dl>
        )}
      </div>

      <p className="mt-4 max-w-[72ch] leading-relaxed text-ink-600">
        Every institution's documents, the canonical shared pool, and how many institutions
        independently corroborate each pooled concept.
      </p>

      <KnowledgeTabs tabs={tabs} active={tab} base={BASE} />

      {error && (
        <p role="alert" className="mt-5 flex items-start gap-2 border border-red-200 bg-red-50 px-4 py-3 text-step--1 text-red-700">
          <Warning size={16} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-5 border border-emerald-200 bg-emerald-50 px-4 py-3 text-step--1 text-emerald-900">
          {notice}
        </p>
      )}

      {tab === "documents" && (
        <div className="mt-6">
          <DocumentsTable
            documents={documents}
            loading={loading || busy === "upload"}
            error=""
            busy={busy}
            onUpload={handleUpload}
            onOpen={() => {}}
            onReingest={() => {}}
            onDelete={() => {}}
            onToggleShare={() => {}}
            showInstitution
          />
        </div>
      )}

      {tab === "pool" && (
        <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <Panel
            title="Shared pool"
            bodyClassName="p-2"
            action={<Meta>{pool ? `${pool.nodes.length} nodes · ${pool.edges.length} edges` : ""}</Meta>}
          >
            {loading && !pool ? (
              <p className="flex items-center gap-2 p-4 text-step--1 text-ink-500">
                <CircleNotch size={16} weight="bold" className="animate-spin" aria-hidden="true" /> Loading pool
              </p>
            ) : (
              <GraphCanvas
                nodes={pool?.nodes ?? []}
                edges={pool?.edges ?? []}
                selectedId={selected?.id}
                onSelect={openPoolNode}
                emptyLabel="No pooled concepts yet. An institution must share a document first."
              />
            )}
          </Panel>

          <Panel title="Pooled concept detail">
            {!selected && (
              <p className="text-step--1 text-ink-500">Select a pooled concept to see its corroborating sources.</p>
            )}
            {selected && (
              <div>
                <h3 className="display text-step-2 text-ink-950">{selected.label}</h3>
                {selected.summary && (
                  <p className="mt-2 text-step--1 leading-relaxed text-ink-600">{selected.summary}</p>
                )}
                <h4 className="eyebrow mt-5">Citations across institutions</h4>
                <div className="mt-3">
                  <ProvenanceList sources={selected.sources} />
                </div>
              </div>
            )}
          </Panel>
        </div>
      )}

      {tab === "corroboration" && (
        <div className="mt-6">
          {loading && !corroboration && (
            <p className="flex items-center gap-2 text-step--1 text-ink-500">
              <CircleNotch size={16} weight="bold" className="animate-spin" aria-hidden="true" /> Loading
            </p>
          )}
          {corroboration?.nodes?.length === 0 && (
            <EmptyState>No pooled concepts yet.</EmptyState>
          )}
          {corroboration?.nodes?.length > 0 && (
            <div className="overflow-x-auto border border-line">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-line bg-paper-2">
                    {["Concept", "Institutions", "Documents", "Citations"].map((heading) => (
                      <th
                        key={heading}
                        scope="col"
                        className="px-4 py-3 font-mono text-[0.66rem] uppercase tracking-[0.14em] text-ink-500"
                      >
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {corroboration.nodes.map((row) => (
                    <tr key={row.id} className="border-b border-line last:border-0">
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => openPoolNode(row.id)}
                          className="text-left text-step--1 text-ink-950 underline decoration-line-2 underline-offset-4 hover:decoration-accent-ink"
                        >
                          {row.label}
                        </button>
                        {row.summary && (
                          <span className="mt-0.5 block max-w-[60ch] truncate text-[0.72rem] text-ink-500">
                            {row.summary}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded-full px-2.5 py-0.5 font-mono text-[0.62rem] tabular ${
                            row.institutionCount > 1
                              ? "bg-accent-soft text-accent-ink"
                              : "bg-paper-3 text-ink-600"
                          }`}
                        >
                          {row.institutionCount}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-step--1 tabular text-ink-700">{row.documentCount}</td>
                      <td className="px-4 py-3 text-step--1 tabular text-ink-700">{row.sourceCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === "review" && (
        <div className="mt-6">
          <Panel title="Uncertain merges">
            <MergeQueue
              candidates={candidates}
              loading={loading}
              busy={busy}
              onMerge={handleMerge}
              onReject={handleReject}
            />
          </Panel>
        </div>
      )}
    </>
  )
}

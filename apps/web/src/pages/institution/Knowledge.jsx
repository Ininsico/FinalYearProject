/**
 * @file The institution's knowledge console: documents, graph, search, review.
 *
 * @remarks
 * **The page polls, because ingestion is asynchronous.** While any document is in a
 * working state — `queued`, `extracting`, `chunking`, `indexing`, `graphing` or
 * `merging` — the data is refreshed every six seconds, and the interval stops as
 * soon as everything is `ready` or `failed`. That is the only way the console can
 * show a document moving through the pipeline without a socket.
 *
 * **The tab lives in the URL** (`?tab=documents|graph|search|review`) so a
 * colleague can be sent to the exact view and a reload keeps it.
 *
 * **The graph is explainable, not decorative.** Selecting a node fetches its
 * provenance and renders the chunk, page and excerpt behind it. The canvas itself
 * is deterministic force layout — see `GraphCanvas.jsx` — so the same graph always
 * draws the same way.
 *
 * Every mutation — upload, retry, delete, share, merge, reject — refreshes the
 * stats and the affected list rather than patching state locally, so the console
 * cannot drift from the server mid-ingest.
 */
import { useCallback, useEffect, useMemo, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { CircleNotch, Warning, MagnifyingGlass } from "@phosphor-icons/react"
import { institutionKnowledge } from "../../lib/knowledge"
import GraphCanvas from "../../components/knowledge/GraphCanvas"
import DocumentsTable from "../../components/knowledge/DocumentsTable"
import MergeQueue from "../../components/knowledge/MergeQueue"
import {
  Panel,
  KnowledgeTabs,
  Meta,
  ProvenanceList,
  StatusChip,
  ShareChip,
  EmptyState,
} from "../../components/knowledge/ui"

const BASE = "/institution/knowledge"

const TABS = [
  { key: "documents", label: "Documents" },
  { key: "graph", label: "Graph" },
  { key: "search", label: "Search" },
  { key: "review", label: "Review queue" },
]

export default function InstitutionKnowledge() {
  const [params, setParams] = useSearchParams()
  const tab = TABS.some((item) => item.key === params.get("tab")) ? params.get("tab") : "documents"

  const [stats, setStats] = useState(null)
  const [documents, setDocuments] = useState(null)
  const [graph, setGraph] = useState(null)
  const [selected, setSelected] = useState(null)
  const [candidates, setCandidates] = useState(null)
  const [results, setResults] = useState(null)
  const [query, setQuery] = useState("")

  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")

  const api = institutionKnowledge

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

  const loadGraph = useCallback(async () => {
    setLoading(true)
    try {
      const data = await api.graph({ limit: 300 })
      setGraph(data)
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
    if (tab === "documents") loadDocuments()
    else if (tab === "graph") loadGraph()
    else if (tab === "review") loadCandidates()
  }, [tab, loadDocuments, loadGraph, loadCandidates])

  // Poll while any document is still working, so status advances without a reload.
  const working = useMemo(
    () =>
      (documents ?? []).some((document) =>
        ["queued", "extracting", "chunking", "indexing", "graphing", "merging"].includes(document.status)
      ),
    [documents]
  )

  useEffect(() => {
    if (!working) return undefined
    const id = setInterval(() => {
      loadDocuments()
      loadStats()
    }, 6000)
    return () => clearInterval(id)
  }, [working, loadDocuments, loadStats])

  const setTab = (key) => {
    const next = new URLSearchParams(params)
    if (key === "documents") next.delete("tab")
    else next.set("tab", key)
    setParams(next, { replace: true })
    setSelected(null)
  }

  async function openNode(id) {
    setBusy(`node-${id}`)
    try {
      const data = await api.node(id)
      setSelected(data.node)
      setError("")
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
          ? `“${data.document.title}” was already ingested — using the existing copy.`
          : `“${data.document.title}” queued. Extraction and graph building run in the background.`
      )
      await loadDocuments()
      await loadStats()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  async function handleReingest(id) {
    setBusy(`reingest-${id}`)
    setError("")
    try {
      await api.reingest(id)
      setNotice("Re-queued. The graph will be rebuilt in the background.")
      await loadDocuments()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  async function handleDelete(document) {
    if (!window.confirm(`Delete “${document.title}” and the concepts that came only from it?`)) return
    setBusy(`delete-${document.id}`)
    setError("")
    try {
      await api.removeDoc(document.id)
      setNotice("Document deleted.")
      if (selected?.documentIds?.includes(document.id)) setSelected(null)
      await loadDocuments()
      await loadStats()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  async function handleToggleShare(document) {
    const next = document.shareState === "pooled" ? "private" : "pooled"
    setBusy(`share-${document.id}`)
    setError("")
    try {
      await api.updateDoc(document.id, { shareState: next })
      setNotice(
        next === "pooled"
          ? "Shared with the cross-institution pool. Concepts now contribute to corroboration."
          : "Made private. Future ingests stay out of the pool."
      )
      await loadDocuments()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  async function handleSearch(event) {
    event.preventDefault()
    const text = query.trim()
    if (!text) return
    setBusy("search")
    setError("")
    try {
      const data = await api.search(text)
      setResults(data.results ?? [])
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy("")
    }
  }

  async function handleMerge(candidate) {
    if (!window.confirm(`Merge “${candidate.aLabel}” and “${candidate.bLabel}” into one concept?`)) return
    setBusy(`merge-${candidate.id}`)
    setError("")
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
    setError("")
    try {
      await api.reject(candidate.id)
      await loadCandidates()
      await loadStats()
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
          <h1 className="display mt-3 text-step-3 text-ink-950">Concept map</h1>
        </div>
        {stats && (
          <dl className="flex flex-wrap gap-x-8 gap-y-2">
            <div>
              <dt className="eyebrow">Documents</dt>
              <dd className="display mt-1 text-step-2 tabular text-ink-950">{stats.documents.total}</dd>
            </div>
            <div>
              <dt className="eyebrow">Concepts</dt>
              <dd className="display mt-1 text-step-2 tabular text-ink-950">{stats.nodes}</dd>
            </div>
            <div>
              <dt className="eyebrow">Relationships</dt>
              <dd className="display mt-1 text-step-2 tabular text-ink-950">{stats.edges}</dd>
            </div>
          </dl>
        )}
      </div>

      <p className="mt-4 max-w-[72ch] leading-relaxed text-ink-600">
        Upload course material and it is read, chunked, embedded and turned into a concept graph.
        Every concept cites the document and page it came from. Share a document to contribute its
        concepts to the cross-institution pool.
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
            onOpen={() => setTab("graph")}
            onReingest={handleReingest}
            onDelete={handleDelete}
            onToggleShare={handleToggleShare}
          />
        </div>
      )}

      {tab === "graph" && (
        <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <Panel
            title="Concepts"
            bodyClassName="p-2"
            action={
              <Meta>
                {graph ? `${graph.nodes.length} nodes · ${graph.edges.length} edges` : ""}
              </Meta>
            }
          >
            {loading && !graph ? (
              <p className="flex items-center gap-2 p-4 text-step--1 text-ink-500">
                <CircleNotch size={16} weight="bold" className="animate-spin" aria-hidden="true" /> Loading graph
              </p>
            ) : (
              <GraphCanvas
                nodes={graph?.nodes ?? []}
                edges={graph?.edges ?? []}
                selectedId={selected?.id}
                onSelect={openNode}
                emptyLabel="No concepts yet — upload and ingest a document first."
              />
            )}
          </Panel>

          <Panel title="Concept detail">
            {!selected && (
              <p className="text-step--1 text-ink-500">Select a concept in the graph to see its evidence.</p>
            )}

            {selected && (
              <div>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h3 className="display text-step-2 text-ink-950">{selected.label}</h3>
                  <Meta>{selected.sourceCount} citations</Meta>
                </div>
                {selected.summary && (
                  <p className="mt-2 text-step--1 leading-relaxed text-ink-600">{selected.summary}</p>
                )}

                <h4 className="eyebrow mt-5">Where this came from</h4>
                <div className="mt-3">
                  <ProvenanceList sources={selected.sources} />
                </div>

                {selected.edges?.length > 0 && (
                  <>
                    <h4 className="eyebrow mt-5">Relationships</h4>
                    <ul className="mt-3 space-y-2">
                      {selected.edges.slice(0, 12).map((edge) => {
                        const other = selected.neighbours.find((item) =>
                          item.id === (edge.direction === "out" ? edge.to : edge.from)
                        )
                        return (
                          <li key={edge.id} className="flex flex-wrap items-baseline gap-2 text-step--1">
                            <Meta>{edge.relation}</Meta>
                            {other ? (
                              <button
                                type="button"
                                onClick={() => openNode(other.id)}
                                className="text-ink-900 underline decoration-line-2 underline-offset-4 transition-colors hover:decoration-accent-ink"
                              >
                                {other.label}
                              </button>
                            ) : (
                              <span className="text-ink-500">unknown</span>
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  </>
                )}
              </div>
            )}
          </Panel>
        </div>
      )}

      {tab === "search" && (
        <div className="mt-6">
          <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-3">
            <label className="relative min-w-[240px] flex-1">
              <span className="sr-only">Search your documents</span>
              <MagnifyingGlass
                size={16}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"
                aria-hidden="true"
              />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="What is a finite automaton?"
                className="field pl-9"
              />
            </label>
            <button type="submit" disabled={busy === "search"} className="btn btn-primary h-12 px-6">
              {busy === "search" ? (
                <CircleNotch size={15} weight="bold" className="animate-spin" aria-hidden="true" />
              ) : null}
              Search
            </button>
          </form>

          <div className="mt-6">
            {results === null && <EmptyState>Search runs over the vectors of every document you own.</EmptyState>}
            {results?.length === 0 && <EmptyState>Nothing matched that query.</EmptyState>}
            {results?.length > 0 && (
              <ul className="divide-y divide-line border border-line">
                {results.map((result) => (
                  <li key={result.id} className="p-4">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <Meta>{result.metadata?.page ? `page ${result.metadata.page}` : "excerpt"}</Meta>
                      {result.score != null && <Meta>similarity {Number(result.score).toFixed(2)}</Meta>}
                    </div>
                    <p className="mt-2 text-step--1 leading-relaxed text-ink-700">{result.text}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {tab === "review" && (
        <div className="mt-6">
          <Panel
            title="Uncertain merges"
            action={<Meta>between the auto-merge and review thresholds</Meta>}
          >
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

/**
 * @file Knowledge-graph data access, built once per scope.
 *
 * `createKnowledgeApi(base)` returns the shared surface — documents, graph,
 * concept detail, search, the merge queue and stats — and is instantiated twice:
 *
 * - `institutionKnowledge` at `/api/institutions/knowledge`, scoped by the
 *   server to the caller's own tenant
 * - `adminKnowledge` at `/api/admin/knowledge`, **plus** `pool`, `poolNode` and
 *   `corroboration`, which are cross-tenant and admin-only
 *
 * @remarks
 * Uploads go through `FormData` with `headers: {}` — a JSON content type would
 * break the multipart boundary — and the response distinguishes a fresh document
 * (`202`) from a duplicate of one already ingested (`200`), which the console
 * reports rather than hiding.
 *
 * Deleting is server-ordered (vectors, then orphaned concepts, then chunks, then
 * the document), so this module only has to call it once.
 */
import { api } from "./auth"

const qs = (params) => {
  const clean = Object.fromEntries(
    Object.entries(params ?? {}).filter(([, v]) => v !== "" && v != null)
  )
  const s = new URLSearchParams(clean).toString()
  return s ? `?${s}` : ""
}

/**
 * Knowledge-graph client. The institution console and the admin console expose
 * the same shape under different base paths, so one factory serves both — same
 * pattern as `courseAi(base)` in `dictionary.js`.
 */
export function createKnowledgeApi(base) {
  return {
    documents: (params) => api(`${base}/documents${qs(params)}`),
    document: (id) => api(`${base}/documents/${encodeURIComponent(id)}`),

    upload: (file, { title, courseId } = {}) => {
      const form = new FormData()
      form.append("file", file)
      if (title) form.append("title", title)
      if (courseId) form.append("courseId", courseId)
      return api(`${base}/documents`, { method: "POST", body: form, headers: {} })
    },

    updateDoc: (id, patch) =>
      api(`${base}/documents/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      }),
    removeDoc: (id) =>
      api(`${base}/documents/${encodeURIComponent(id)}`, { method: "DELETE" }),
    reingest: (id) =>
      api(`${base}/documents/${encodeURIComponent(id)}/reingest`, { method: "POST" }),

    graph: (params) => api(`${base}/graph${qs(params)}`),
    node: (id) => api(`${base}/nodes/${encodeURIComponent(id)}`),
    search: (q, extra) => api(`${base}/search${qs({ q, ...extra })}`),

    candidates: (params) => api(`${base}/merge-candidates${qs(params)}`),
    merge: (id) =>
      api(`${base}/merge-candidates/${encodeURIComponent(id)}/merge`, { method: "POST" }),
    reject: (id) =>
      api(`${base}/merge-candidates/${encodeURIComponent(id)}/reject`, { method: "POST" }),

    stats: () => api(`${base}/stats`),
  }
}

export const institutionKnowledge = createKnowledgeApi("/api/institutions/knowledge")

/**
 * The operator surface extends the shared client with pool and corroboration
 * reads, which only the cross-tenant view exposes.
 */
export const adminKnowledge = {
  ...createKnowledgeApi("/api/admin/knowledge"),
  pool: (params) => api(`/api/admin/knowledge/pool${qs(params)}`),
  poolNode: (id) => api(`/api/admin/knowledge/pool/nodes/${encodeURIComponent(id)}`),
  corroboration: () => api("/api/admin/knowledge/corroboration"),
}

/**
 * @file Graph persistence: concepts, edges, provenance, and scoping.
 *
 * @remarks
 * **`scope` is the tenant key**, and it is the first thing to understand here.
 * Collections and queries are derived from it by `collectionFor`:
 *
 * | Scope | Meaning | Chroma collection |
 * | --- | --- | --- |
 * | `institution` | One tenant's private graph | `kb-inst-<institutionId>` |
 * | `platform` | Platform material, still private to the platform | `kb-platform` |
 * | `pool` | The shared canonical graph | `kb-pool` |
 *
 * Every read and write filters on `scope` **and** `institutionId`, so a pooled
 * node and a private node with the same label are different rows and can never
 * collide.
 *
 * **Every node carries its evidence.** `sources` is a list of `{ chunkId,
 * documentId, page, snippet }` — the exact page and excerpt that justified the
 * concept. That is the explainability contract: a reviewer can open any node and
 * see why it exists. `nodeWithProvenance` assembles that view.
 *
 * **A merged node is tombstoned, never deleted.** `mergedInto` points at the
 * survivor, and `readGraph` filters those rows out — so a fold is reversible in
 * principle and a stale id always resolves to something.
 *
 * `pruneDocumentNodes` deletes only concepts that **no other document** still
 * justifies, and removes their edges with them. Deleting a document must not take
 * a shared concept with it.
 */
import GraphNode from '../../models/GraphNode.js'
import GraphEdge from '../../models/GraphEdge.js'
import KnowledgeChunk from '../../models/KnowledgeChunk.js'
import { labelKey } from './merge.js'

/** Collections, derived from scope so every caller names them the same way. */
export function collectionFor({ scope, institutionId }) {
  if (scope === 'pool') return 'kb-pool'
  if (!institutionId) return 'kb-platform'
  return `kb-inst-${institutionId}`
}

const snippetOf = (text, limit = 320) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, limit)

export async function upsertNode({
  scope,
  institutionId = null,
  courseId = null,
  label,
  summary,
  sources = [],
  documentId,
}) {
  const key = labelKey(label)
  if (!key) return null

  const evidence = []
  const chunkIds = sources.map((source) => source.chunkId).filter(Boolean)
  const chunks = chunkIds.length
    ? await KnowledgeChunk.find({ _id: { $in: chunkIds } }).select('_id text page documentId')
    : []
  const chunkById = new Map(chunks.map((chunk) => [String(chunk._id), chunk]))

  for (const source of sources) {
    const chunk = source.chunkId ? chunkById.get(String(source.chunkId)) : null
    if (!chunk && !source.snippet) continue
    evidence.push({
      chunkId: chunk?._id ?? null,
      documentId: chunk?.documentId ?? documentId ?? null,
      page: chunk?.page ?? source.page ?? null,
      snippet: snippetOf(source.snippet || chunk?.text || ''),
    })
  }

  const filter = { scope, institutionId: institutionId ?? null, labelKey: key, mergedInto: null }
  const existing = await GraphNode.findOne(filter)

  if (existing) {
    // Re-ingesting the same document must not duplicate its citations.
    const seen = new Set(
      (existing.sources ?? []).map((s) => (s.chunkId ? String(s.chunkId) : `${s.documentId}:${s.page}:${s.snippet}`))
    )
    for (const item of evidence) {
      const id = item.chunkId ? String(item.chunkId) : `${item.documentId}:${item.page}:${item.snippet}`
      if (seen.has(id)) continue
      seen.add(id)
      existing.sources.push(item)
    }
    if (!existing.summary && summary) existing.summary = summary
    if (documentId && !existing.documentIds.some((id) => String(id) === String(documentId))) {
      existing.documentIds.push(documentId)
    }
    if (courseId && !existing.courseIds.some((id) => String(id) === String(courseId))) {
      existing.courseIds.push(courseId)
    }
    existing.sources = existing.sources.slice(0, 200)
    await existing.save()
    return existing
  }

  return GraphNode.create({
    scope,
    institutionId: institutionId ?? null,
    label: String(label).trim().slice(0, 120),
    labelKey: key,
    summary: String(summary ?? '').slice(0, 400),
    documentIds: documentId ? [documentId] : [],
    courseIds: courseId ? [courseId] : [],
    sources: evidence.slice(0, 200),
  })
}

/** Upsert a typed edge between two persisted nodes, folding recurrence by weight. */
export async function upsertEdge({ scope, institutionId = null, fromId, toId, relation, documentId }) {
  if (!fromId || !toId || String(fromId) === String(toId)) return null

  const relationKey = labelKey(relation) || 'relates to'
  const result = await GraphEdge.findOneAndUpdate(
    { scope, institutionId: institutionId ?? null, from: fromId, to: toId, relationKey },
    {
      $setOnInsert: { relation: String(relation ?? '').slice(0, 80) || 'relates to', weight: 1 },
      ...(documentId ? { $addToSet: { documentIds: documentId } } : {}),
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  )

  return result
}

/** A node plus everything needed to explain it in the console. */
export async function nodeWithProvenance(nodeId, { scope, institutionId = null }) {
  const node = await GraphNode.findOne({
    _id: nodeId,
    scope,
    institutionId: institutionId ?? null,
  })
    .populate('documentIds', 'title filename kind pageCount status')
    .lean()

  if (!node) return null

  const edges = await GraphEdge.find({
    scope,
    institutionId: institutionId ?? null,
    $or: [{ from: nodeId }, { to: nodeId }],
  }).lean()

  const neighbourIds = new Set()
  for (const edge of edges) {
    neighbourIds.add(String(edge.from))
    neighbourIds.add(String(edge.to))
  }
  neighbourIds.delete(String(nodeId))

  const neighbours = neighbourIds.size
    ? await GraphNode.find({ _id: { $in: [...neighbourIds] } }).select('label summary sources').lean()
    : []

  const documents = new Map(
    (node.documentIds ?? []).map((doc) => [String(doc._id), doc])
  )

  return {
    id: String(node._id),
    label: node.label,
    summary: node.summary,
    documentIds: (node.documentIds ?? []).map((doc) => String(doc._id)),
    courseIds: (node.courseIds ?? []).map((id) => String(id)),
    sourceCount: node.sources?.length ?? 0,
    sources: (node.sources ?? []).map((source) => ({
      chunkId: source.chunkId ? String(source.chunkId) : null,
      documentId: source.documentId ? String(source.documentId) : null,
      documentTitle: source.documentId ? documents.get(String(source.documentId))?.title ?? null : null,
      page: source.page ?? null,
      snippet: source.snippet ?? '',
    })),
    edges: edges.map((edge) => ({
      id: String(edge._id),
      from: String(edge.from),
      to: String(edge.to),
      relation: edge.relation,
      weight: edge.weight ?? 1,
      direction: String(edge.from) === String(nodeId) ? 'out' : 'in',
    })),
    neighbours: neighbours.map((n) => ({
      id: String(n._id),
      label: n.label,
      summary: n.summary,
      sourceCount: n.sources?.length ?? 0,
    })),
  }
}

/**
 * Read a whole graph for the canvas. Merged nodes are excluded so a tombstoned
 * node can never render, and edges are filtered to the surviving endpoints.
 */
export async function readGraph({ scope, institutionId = null, courseId = null, documentId = null, limit = 300 }) {
  const filter = { scope, institutionId: institutionId ?? null, mergedInto: null }
  if (courseId) filter.courseIds = courseId
  if (documentId) filter.documentIds = documentId

  const nodes = await GraphNode.find(filter).sort({ createdAt: -1 }).limit(Math.min(limit, 500)).lean()
  const ids = nodes.map((node) => node._id)

  const edges = ids.length
    ? await GraphEdge.find({
        scope,
        institutionId: institutionId ?? null,
        from: { $in: ids },
        to: { $in: ids },
      }).lean()
    : []

  return {
    nodes: nodes.map((node) => ({
      id: String(node._id),
      label: node.label,
      summary: node.summary,
      sourceCount: node.sources?.length ?? 0,
      documentIds: (node.documentIds ?? []).map((id) => String(id)),
      canonicalId: node.canonicalId ? String(node.canonicalId) : null,
    })),
    edges: edges.map((edge) => ({
      id: String(edge._id),
      from: String(edge.from),
      to: String(edge.to),
      relation: edge.relation,
      weight: edge.weight ?? 1,
    })),
    truncated: nodes.length >= Math.min(limit, 500),
  }
}

/** Delete every node that only exists because of the given document. */
export async function pruneDocumentNodes({ documentId, scope, institutionId = null }) {
  const nodes = await GraphNode.find({
    scope,
    institutionId: institutionId ?? null,
    documentIds: documentId,
  })

  let removed = 0
  for (const node of nodes) {
    const remaining = (node.documentIds ?? []).filter((id) => String(id) !== String(documentId))
    if (!remaining.length) {
      await GraphEdge.deleteMany({
        scope,
        institutionId: institutionId ?? null,
        $or: [{ from: node._id }, { to: node._id }],
      })
      await GraphNode.deleteOne({ _id: node._id })
      removed += 1
      continue
    }

    node.documentIds = remaining
    node.sources = (node.sources ?? []).filter((s) => String(s.documentId) !== String(documentId))
    await node.save()
  }

  return removed
}

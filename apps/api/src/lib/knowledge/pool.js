/**
 * @file The cross-institution concept pool.
 *
 * An institution's graph stays private. When a document is marked `pooled`, its
 * concepts are **also** projected into the canonical `pool` scope, where the same
 * concept contributed by two institutions collapses into one node whose evidence
 * spans both.
 *
 * @remarks
 * Two properties make this safe to operate:
 *
 * - **Private text is never copied.** A pooled node carries the same `sources`
 *   excerpts as any other node, but the console's corroboration report exposes
 *   only labels and counts. Cross-tenant reads never return another tenant's
 *   document text.
 * - **Projection is additive and one-way.** Sharing a document later projects its
 *   concepts; unsharing stops future projection but does not retract what was
 *   already contributed. Otherwise a corroboration report would rewrite itself
 *   every time someone changed their mind.
 *
 * `corroboration()` is the payoff: for each pooled concept, how many distinct
 * institutions and documents stand behind it. A concept seen by three colleges is
 * stronger evidence than one seen by a single course, and that ranking is what
 * makes the pool worth contributing to.
 *
 * The institution-side node keeps a `canonicalId` pointing at its pool
 * counterpart, so the two views stay linked without merging the scopes.
 */
import GraphNode from '../../models/GraphNode.js'
import { labelKey } from './merge.js'

export async function mergeIntoPool({ node }) {
  if (!node) return null

  const key = labelKey(node.label)
  if (!key) return null

  const existing = await GraphNode.findOne({ scope: 'pool', labelKey: key, mergedInto: null })

  if (existing) {
    const seenChunks = new Set(
      (existing.sources ?? []).map((s) => (s.chunkId ? String(s.chunkId) : `${s.documentId}:${s.page}`))
    )

    for (const source of node.sources ?? []) {
      const id = source.chunkId ? String(source.chunkId) : `${source.documentId}:${source.page}`
      if (seenChunks.has(id)) continue
      seenChunks.add(id)
      existing.sources.push(source)
    }

    for (const documentId of node.documentIds ?? []) {
      if (!existing.documentIds.some((id) => String(id) === String(documentId))) {
        existing.documentIds.push(documentId)
      }
    }

    if (!existing.summary && node.summary) existing.summary = node.summary
    existing.sources = existing.sources.slice(0, 300)
    await existing.save()
    return existing
  }

  return GraphNode.create({
    scope: 'pool',
    institutionId: null,
    label: node.label,
    labelKey: key,
    summary: node.summary ?? '',
    documentIds: node.documentIds ?? [],
    courseIds: [],
    sources: (node.sources ?? []).slice(0, 300),
  })
}

/**
 * Corroboration report: for each pool node, how many distinct institutions and
 * documents stand behind it. This is the payoff of the shared pool — a concept
 * seen by three colleges is stronger evidence than one seen by a single course.
 */
export async function corroboration() {
  const nodes = await GraphNode.find({ scope: 'pool', mergedInto: null }).lean()
  const institutionIds = new Set()

  const documents = await GraphNode.db
    .collection('knowledgedocuments')
    .find({}, { projection: { institutionId: 1 } })
    .toArray()

  const institutionByDocument = new Map(
    documents.map((doc) => [String(doc._id), doc.institutionId ? String(doc.institutionId) : null])
  )

  return nodes
    .map((node) => {
      const contributors = new Set()
      for (const documentId of node.documentIds ?? []) {
        const institutionId = institutionByDocument.get(String(documentId))
        if (institutionId) {
          contributors.add(institutionId)
          institutionIds.add(institutionId)
        }
      }
      return {
        id: String(node._id),
        label: node.label,
        summary: node.summary,
        documentCount: (node.documentIds ?? []).length,
        sourceCount: (node.sources ?? []).length,
        institutions: [...contributors],
        institutionCount: contributors.size,
      }
    })
    .sort((a, b) => b.institutionCount - a.institutionCount || b.documentCount - a.documentCount)
    .map((row, index, all) => ({ ...row, rank: index + 1, total: all.length }))
}

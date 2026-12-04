import GraphNode from '../../models/GraphNode.js'
import { labelKey } from './merge.js'

/**
 * The cross-institution pool.
 *
 * An institution's graph stays private. When a document is marked `pooled`, its
 * nodes are also projected into the canonical `pool` scope, where the same
 * concept contributed by two institutions collapses into one node whose sources
 * span both. The institution node keeps a `canonicalId` pointing at the pool
 * node, so corroboration can be counted without exposing private text.
 */

/** Find or create the pool node for a concept, preserving the contributing label. */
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

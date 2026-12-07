/**
 * @file The ingestion state machine.
 *
 * A document moves `queued → extracting → chunking → indexing → graphing →
 * merging → ready`, and any failure parks it back at `queued` (to retry) or at
 * `failed` once `maxAttempts` is spent.
 *
 * @remarks
 * **The stage is written before the work runs.** `advance()` updates Mongo, then
 * the step executes. That ordering is what turns a crash into a visible stage
 * instead of a document that silently never finishes — and it is what lets the
 * worker tell a stuck job from a finished one.
 *
 * **Chunking is deliberately duplicated with `services/ai/kb.py`.** The service
 * chunks at 180/30 for its own store; this one does the same so the chunk ids the
 * model cites (by index) line up with the rows persisted here. If one changes,
 * the other must.
 *
 * **The graph is built in batches** (`KNOWLEDGE_GRAPH_BATCH`), then folded
 * together. One huge PDF would otherwise blow the prompt window. Batching is also
 * why node sources are indices into the batch: they are mapped back to the global
 * chunk list before persistence.
 *
 * **Re-ingesting is safe.** Chunks are replaced wholesale, and node upserts dedupe
 * their citations by chunk id, so a retry cannot double-count evidence.
 *
 * **A failed document is not deleted.** It keeps its extracted text, so a retry
 * costs no re-upload and no extraction call.
 */
import crypto from 'node:crypto'
import KnowledgeDocument from '../../models/KnowledgeDocument.js'
import KnowledgeChunk from '../../models/KnowledgeChunk.js'
import GraphNode from '../../models/GraphNode.js'
import { env } from '../../config/env.js'
import { callAi, callAiUpload } from '../aiService.js'
import { recordAudit } from '../audit.js'
import { collectionFor, upsertEdge, upsertNode } from './graph.js'
import { resolveNode } from './merge.js'
import { mergeIntoPool } from './pool.js'

/**
 * The ingestion state machine.
 *
 * A document moves queued → extracting → chunking → indexing → graphing →
 * merging → ready, and any failure parks it at `failed` with the stage recorded.
 * Each transition is written to Mongo before the work runs, so a crash leaves the
 * last stage visible instead of a silent stall.
 */

const WORKING = ['extracting', 'chunking', 'indexing', 'graphing', 'merging']

/** SHA-256 of the original bytes — the dedupe key. */
export function checksumOf(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

async function advance(documentId, stage, extra = {}) {
  return KnowledgeDocument.findByIdAndUpdate(
    documentId,
    {
      $set: {
        status: stage,
        'job.stage': stage,
        'job.startedAt': new Date().toISOString(),
        ...extra,
      },
    },
    { returnDocument: 'after' }
  )
}

/** Split the extracted text, clipping to the configured chunk ceiling. */
function chunkText(text, blocks) {
  const words = String(text ?? '').split(/\s+/).filter(Boolean)
  const perChunk = 180
  const overlap = 30
  const step = perChunk - overlap
  const maxChunks = env.knowledge.maxChunksPerDoc

  const pageFor = (charIndex) => {
    for (const block of blocks ?? []) {
      if (block.charStart <= charIndex && charIndex < block.charEnd) return block.page
    }
    return blocks?.length ? blocks[blocks.length - 1].page : null
  }

  const chunks = []
  for (let start = 0; start < words.length && chunks.length < maxChunks; start += step) {
    const window = words.slice(start, start + perChunk)
    if (!window.length) break

    const body = window.join(' ')
    const charStart = Math.max(0, text.indexOf(window[0], start === 0 ? 0 : undefined))

    chunks.push({
      order: chunks.length,
      text: body,
      charStart,
      charEnd: Math.min(text.length, charStart + body.length),
      page: pageFor(charStart),
    })

    if (start + perChunk >= words.length) break
  }

  return chunks
}

/**
 * Ask the model for a concept graph, in chunks of `graphBatchSize`, then fold the
 * batches together. Batching keeps one huge PDF from blowing the prompt window
 * while still producing a single graph for the document.
 */
async function extractGraph({ document, chunks }) {
  const size = Math.max(1, env.knowledge.graphBatchSize)
  const batchCount = Math.ceil(chunks.length / size)

  const nodesByLabel = new Map()
  const edges = []

  for (let index = 0; index < batchCount; index += 1) {
    const slice = chunks.slice(index * size, index * size + size)
    const data = await callAi(
      '/kb/graph',
      {
        brief: { title: document.title, subject: document.courseId ? 'course' : 'general' },
        chunks: slice.map((chunk) => ({
          id: chunk.key,
          text: chunk.text,
          page: chunk.page,
        })),
      },
      90000
    )

    const graph = data?.knowledgeGraph ?? {}
    const localNodes = Array.isArray(graph.nodes) ? graph.nodes : []

    for (const node of localNodes) {
      const label = String(node.label ?? '').trim()
      if (!label) continue

      // Map local source indices back to the global chunk list.
      const sources = []
      for (const offset of node.sources ?? []) {
        const sliceChunk = slice[offset]
        if (sliceChunk) sources.push({ chunkKey: sliceChunk.key, page: sliceChunk.page })
      }

      const existing = nodesByLabel.get(label.toLowerCase())
      if (existing) {
        for (const source of sources) {
          if (!existing.sources.some((s) => s.chunkKey === source.chunkKey)) {
            existing.sources.push(source)
          }
        }
      } else {
        nodesByLabel.set(label.toLowerCase(), {
          label,
          summary: String(node.summary ?? '').slice(0, 400),
          sources,
        })
      }
    }

    for (const edge of graph.edges ?? []) {
      const from = localNodes[edge.from]
      const to = localNodes[edge.to]
      if (!from || !to) continue
      edges.push({
        fromLabel: String(from.label ?? '').trim(),
        toLabel: String(to.label ?? '').trim(),
        relation: String(edge.relation ?? 'relates to').slice(0, 80),
      })
    }
  }

  return { nodes: [...nodesByLabel.values()], edges }
}

/**
 * Run one document through the pipeline. Idempotent enough to be retried: chunks
 * are replaced wholesale, and node upserts dedupe their citations by chunk.
 */
export async function runIngest(documentId, { rethrow = false } = {}) {
  const document = await KnowledgeDocument.findById(documentId)
  if (!document) return null

  const scope = document.institutionId ? 'institution' : 'pool'
  const collection = collectionFor({
    scope: document.institutionId ? 'institution' : 'platform',
    institutionId: document.institutionId,
  })

  try {
    // --- extract happens at upload time; text is already on the document ---
    if (!document.text) {
      throw Object.assign(new Error('This document has no extracted text'), { status: 400 })
    }

    await advance(documentId, 'chunking')
    const chunks = chunkText(document.text, document.blocks)

    await KnowledgeChunk.deleteMany({ documentId: document._id })
    const chunkRows = await KnowledgeChunk.insertMany(
      chunks.map((chunk) => ({
        documentId: document._id,
        institutionId: document.institutionId ?? null,
        courseId: document.courseId ?? null,
        order: chunk.order,
        key: `${String(document._id)}-${chunk.order}`,
        text: chunk.text,
        charStart: chunk.charStart,
        charEnd: chunk.charEnd,
        page: chunk.page,
      }))
    )
    const chunkByKey = new Map(chunkRows.map((row) => [row.key, row]))

    await advance(documentId, 'indexing', { chunkCount: chunkRows.length })
    await callAi(
      '/kb/index',
      {
        collection,
        documents: chunkRows.map((row) => ({
          id: row.key,
          text: row.text,
          metadata: {
            documentId: String(document._id),
            page: row.page ?? 0,
            order: row.order,
          },
        })),
      },
      120000
    )

    await advance(documentId, 'graphing')
    const graph = await extractGraph({ document, chunks: chunkRows.map((row) => ({
      key: row.key,
      text: row.text,
      page: row.page,
    })) })

    await advance(documentId, 'merging')

    const persisted = new Map()
    let merged = 0
    let queued = 0

    for (const node of graph.nodes) {
      const sources = node.sources
        .map((source) => {
          const chunk = chunkByKey.get(source.chunkKey)
          return chunk
            ? { chunkId: chunk._id, documentId: document._id, page: chunk.page, snippet: chunk.text.slice(0, 320) }
            : null
        })
        .filter(Boolean)

      if (!sources.length) continue

      const created = await upsertNode({
        scope,
        institutionId: document.institutionId ?? null,
        courseId: document.courseId ?? null,
        label: node.label,
        summary: node.summary,
        sources,
        documentId: document._id,
      })
      if (!created) continue

      const outcome = await resolveNode({
        node: created,
        scope,
        institutionId: document.institutionId ?? null,
      })
      merged += outcome.merged
      queued += outcome.review

      // Keep a handle on the surviving id for edge creation below.
      persisted.set(node.label.toLowerCase(), outcome.survivorId ?? created._id)

      if (document.shareState === 'pooled') {
        const canonical = await mergeIntoPool({
          node: outcome.survivorId ? await GraphNode.findById(outcome.survivorId) : created,
        })
        if (canonical) {
          await GraphNode.updateOne(
            { _id: outcome.survivorId ?? created._id },
            { $set: { canonicalId: canonical._id } }
          )
        }
      }
    }

    let edgeCount = 0
    for (const edge of graph.edges) {
      const fromId = persisted.get(edge.fromLabel.toLowerCase())
      const toId = persisted.get(edge.toLabel.toLowerCase())
      if (!fromId || !toId) continue
      const created = await upsertEdge({
        scope,
        institutionId: document.institutionId ?? null,
        fromId,
        toId,
        relation: edge.relation,
        documentId: document._id,
      })
      if (created) edgeCount += 1
    }

    const nodeCount = await GraphNode.countDocuments({
      scope,
      institutionId: document.institutionId ?? null,
      mergedInto: null,
      documentIds: document._id,
    })

    await KnowledgeDocument.findByIdAndUpdate(documentId, {
      $set: {
        status: 'ready',
        'job.stage': 'ready',
        'job.finishedAt': new Date().toISOString(),
        'job.error': null,
        nodeCount,
        edgeCount,
        chunkCount: chunkRows.length,
      },
    })

    await recordAudit({
      actor: { id: document.uploadedBy ? String(document.uploadedBy) : null },
      action: 'knowledge.ingested',
      targetType: 'knowledge_document',
      targetId: String(document._id),
      after: {
        title: document.title,
        chunks: chunkRows.length,
        nodes: nodeCount,
        edges: edgeCount,
        merged,
        queuedForReview: queued,
      },
    })

    return { nodes: nodeCount, edges: edgeCount, chunks: chunkRows.length, merged, queued }
  } catch (error) {
    const message = error?.message || 'Ingestion failed'
    console.error(`[knowledge] ingest ${documentId} failed:`, message)

    const failed = await KnowledgeDocument.findById(documentId)
    const attempts = failed?.attempts ?? 0
    const canRetry = attempts < (failed?.maxAttempts ?? 3)

    await KnowledgeDocument.findByIdAndUpdate(documentId, {
      $set: {
        status: canRetry ? 'queued' : 'failed',
        job: {
          stage: failed?.job?.stage ?? 'unknown',
          startedAt: failed?.job?.startedAt ?? null,
          finishedAt: new Date().toISOString(),
          error: message.slice(0, 500),
        },
      },
    })

    await recordAudit({
      actor: { id: document.uploadedBy ? String(document.uploadedBy) : null },
      action: 'knowledge.ingest_failed',
      targetType: 'knowledge_document',
      targetId: String(document._id),
      after: { stage: failed?.job?.stage ?? 'unknown', error: message.slice(0, 500), willRetry: canRetry },
    })

    if (rethrow) throw error
    return null
  }
}

/** Extract a document's text from its bytes and park it in the queue. */
export async function extractAndQueue({ buffer, filename, mimetype, title, institutionId, courseId, uploadedBy }) {
  const result = await callAiUpload('/extract', buffer, filename, mimetype)

  const document = await KnowledgeDocument.create({
    institutionId: institutionId ?? null,
    courseId: courseId ?? null,
    uploadedBy: uploadedBy ?? null,
    title: (title || result.title || filename || 'Untitled source').slice(0, 160),
    filename: String(filename ?? '').slice(0, 200),
    mimeType: String(mimetype ?? ''),
    sizeBytes: buffer.length,
    checksum: checksumOf(buffer),
    kind: result.kind ?? 'unknown',
    text: String(result.text ?? ''),
    charCount: String(result.text ?? '').length,
    pageCount: Number(result.pages ?? 0) || 0,
    blocks: (result.blocks ?? []).map((block) => ({
      page: block.page ?? null,
      charStart: block.charStart ?? 0,
      charEnd: block.charEnd ?? 0,
    })),
    status: 'queued',
    job: { stage: 'queued', startedAt: new Date().toISOString(), finishedAt: null, error: null },
  })

  return document
}

export const WORKING_STAGES = WORKING

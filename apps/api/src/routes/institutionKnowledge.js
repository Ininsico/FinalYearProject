/**
 * @file The institution's private knowledge corpus and concept graph.
 *
 * Chained at `/api/institutions/knowledge` by `institutions.js`, **after**
 * `requireAuth, resolveAccount, attachEntitlements` — this router adds no auth of
 * its own. Every read is implicitly scoped to `req.user.institutionId`; there is
 * no parameter that can widen it.
 *
 * @route POST   /documents                     Upload and queue a document
 * @route GET    /documents                     List, filterable by course and status
 * @route GET    /documents/:id                 One document with text, chunks, concepts
 * @route PATCH  /documents/:id                 Retitle, re-scope, or share to the pool
 * @route DELETE /documents/:id                 Delete the document and its vectors
 * @route POST   /documents/:id/reingest        Requeue a failed or stale document
 * @route GET    /graph                         Nodes and edges for the canvas
 * @route GET    /nodes/:id                     One concept with its provenance
 * @route GET    /edges                         Flat edge list, capped at 2000
 * @route GET    /search                        Vector search over this corpus
 * @route GET    /merge-candidates              The review queue
 * @route POST   /merge-candidates/:id/merge    Confirm a merge
 * @route POST   /merge-candidates/:id/reject   Keep the concepts separate
 * @route GET    /stats                         Counters for the console header
 *
 * @remarks
 * **Dedup is per tenant.** The same file uploaded twice by one institution
 * returns the existing document with `duplicate: true` instead of creating a
 * second copy and a duplicate set of graph nodes. The checksum is SHA-256 of the
 * original bytes, so a re-upload after any edit is a genuinely new document.
 *
 * **Sharing is one-way and honest about it.** Setting `shareState: 'pooled'`
 * projects this document's concepts into the cross-institution pool. Setting it
 * back to `private` stops future projection but does not retract what was already
 * contributed — the admin `corroboration` report would otherwise change
 * retroactively every time a document was unshared.
 *
 * **Deletion is ordered for a reason.** Vectors first (best-effort — Chroma is
 * derived), then graph nodes only this document justified, then chunks, then the
 * document. Mongo is the authority; a failure to clean Chroma logs and continues.
 */
import { Router } from 'express'
import multer from 'multer'
import { z } from 'zod'
import KnowledgeDocument from '../models/KnowledgeDocument.js'
import KnowledgeChunk from '../models/KnowledgeChunk.js'
import GraphNode from '../models/GraphNode.js'
import GraphEdge from '../models/GraphEdge.js'
import GraphMergeCandidate from '../models/GraphMergeCandidate.js'
import { env } from '../config/env.js'
import { callAi } from '../lib/aiService.js'
import { recordAudit } from '../lib/audit.js'
import { extractAndQueue, checksumOf } from '../lib/knowledge/ingest.js'
import { collectionFor, nodeWithProvenance, readGraph, pruneDocumentNodes } from '../lib/knowledge/graph.js'
import { mergeNodes } from '../lib/knowledge/merge.js'
import { mergeIntoPool } from '../lib/knowledge/pool.js'
import {
  serializeDocument,
  serializeChunk,
  serializeCandidate,
  serializeNode,
  serializeEdge,
} from '../lib/knowledge/payload.js'

const router = Router()

const ALLOWED = new Set([
  '.pdf', '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff', '.gif',
  '.docx', '.txt', '.md', '.csv',
])

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Math.max(1, env.knowledge.maxUploadMb) * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const name = String(file.originalname || '').toLowerCase()
    const dot = name.lastIndexOf('.')
    const extension = dot >= 0 ? name.slice(dot) : ''
    if (!ALLOWED.has(extension)) {
      return cb(new Error('Use a PDF, DOCX, image, TXT, MD or CSV file'))
    }
    cb(null, true)
  },
})

const managerOnly = (req, res, next) => {
  if (!req.user?.institutionId) {
    return res.status(404).json({ error: 'You do not belong to an institution' })
  }
  if (!['owner', 'admin'].includes(req.user.institutionRole)) {
    return res.status(403).json({ error: 'Only an institution owner or admin can manage the knowledge graph' })
  }
  next()
}

const scopeOf = (req) => ({
  scope: 'institution',
  institutionId: req.user.institutionId,
})

/** Resolve a document the caller owns, or null. */
async function ownedDocument(req) {
  if (!req.params.id) return null
  return KnowledgeDocument.findOne({
    _id: req.params.id,
    institutionId: req.user.institutionId,
  })
}

// --- upload ------------------------------------------------------------------

router.post('/documents', managerOnly, async (req, res) => {
  upload.single('file')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message })
    if (!req.file) return res.status(400).json({ error: 'Attach a file in the "file" field' })

    try {
      const checksum = checksumOf(req.file.buffer)

      // Same file, same institution: return the existing document rather than
      // creating a second copy and a duplicate set of graph nodes.
      const existing = await KnowledgeDocument.findOne({
        institutionId: req.user.institutionId,
        checksum,
      })
      if (existing) {
        return res.status(200).json({
          document: serializeDocument(existing),
          duplicate: true,
        })
      }

      const document = await extractAndQueue({
        buffer: req.file.buffer,
        filename: req.file.originalname,
        mimetype: req.file.mimetype,
        title: req.body?.title,
        institutionId: req.user.institutionId,
        courseId: req.body?.courseId || null,
        uploadedBy: req.user._id,
      })

      await recordAudit({
        actor: { id: String(req.user._id), email: req.user.email },
        action: 'knowledge.uploaded',
        targetType: 'knowledge_document',
        targetId: String(document._id),
        after: { title: document.title, kind: document.kind, chars: document.charCount },
      })

      return res.status(202).json({ document: serializeDocument(document), duplicate: false })
    } catch (error) {
      const status = error?.status || 500
      return res.status(status).json({ error: error.message || 'Could not ingest that file' })
    }
  })
})

// --- documents ---------------------------------------------------------------

router.get('/documents', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1)
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20))

    const filter = { institutionId: req.user.institutionId }
    if (req.query.courseId) filter.courseId = req.query.courseId
    if (req.query.status) filter.status = req.query.status

    const [documents, total] = await Promise.all([
      KnowledgeDocument.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      KnowledgeDocument.countDocuments(filter),
    ])

    res.json({
      documents: documents.map((document) => serializeDocument(document)),
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
      total,
    })
  } catch (error) {
    next(error)
  }
})

router.get('/documents/:id', async (req, res, next) => {
  try {
    const document = await ownedDocument(req)
    if (!document) return res.status(404).json({ error: 'Document not found' })

    const chunks = await KnowledgeChunk.find({ documentId: document._id }).sort({ order: 1 }).limit(200)
    const nodes = await GraphNode.find({
      institutionId: req.user.institutionId,
      scope: 'institution',
      documentIds: document._id,
      mergedInto: null,
    }).limit(200)

    res.json({
      document: serializeDocument(document, { includeText: true }),
      chunks: chunks.map(serializeChunk),
      nodes: nodes.map(serializeNode),
    })
  } catch (error) {
    next(error)
  }
})

const patchSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  courseId: z.string().trim().nullable().optional(),
  shareState: z.enum(['private', 'pooled']).optional(),
})

router.patch('/documents/:id', managerOnly, async (req, res, next) => {
  try {
    const parsed = patchSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ error: 'Invalid update' })

    const document = await ownedDocument(req)
    if (!document) return res.status(404).json({ error: 'Document not found' })

    if (parsed.data.title !== undefined) document.title = parsed.data.title
    if (parsed.data.courseId !== undefined) document.courseId = parsed.data.courseId || null

    const pooling =
      parsed.data.shareState === 'pooled' && document.shareState !== 'pooled'
    if (parsed.data.shareState !== undefined) document.shareState = parsed.data.shareState

    await document.save()

    // Opting into the pool projects this document's concepts into the shared
    // graph. Going private stops future projection but does not retract what was
    // already contributed.
    if (pooling) {
      const nodes = await GraphNode.find({
        institutionId: req.user.institutionId,
        scope: 'institution',
        documentIds: document._id,
        mergedInto: null,
      })
      for (const node of nodes) {
        const canonical = await mergeIntoPool({ node })
        if (canonical) {
          node.canonicalId = canonical._id
          await node.save()
        }
      }
    }

    await recordAudit({
      actor: { id: String(req.user._id), email: req.user.email },
      action: 'knowledge.updated',
      targetType: 'knowledge_document',
      targetId: String(document._id),
      after: parsed.data,
    })

    res.json({ document: serializeDocument(document) })
  } catch (error) {
    next(error)
  }
})

router.delete('/documents/:id', managerOnly, async (req, res, next) => {
  try {
    const document = await ownedDocument(req)
    if (!document) return res.status(404).json({ error: 'Document not found' })

    const chunks = await KnowledgeChunk.find({ documentId: document._id }).select('key')
    const collection = collectionFor({
      scope: 'institution',
      institutionId: req.user.institutionId,
    })

    try {
      await callAi('/kb/delete', { collection, ids: chunks.map((chunk) => chunk.key) }, 30000)
    } catch (error) {
      // Vector cleanup is best-effort; the Mongo record is the authority.
      console.error('[knowledge] vector delete failed:', error?.message || error)
    }

    await pruneDocumentNodes({
      documentId: document._id,
      scope: 'institution',
      institutionId: req.user.institutionId,
    })
    await KnowledgeChunk.deleteMany({ documentId: document._id })
    await KnowledgeDocument.deleteOne({ _id: document._id })

    await recordAudit({
      actor: { id: String(req.user._id), email: req.user.email },
      action: 'knowledge.deleted',
      targetType: 'knowledge_document',
      targetId: String(document._id),
      after: { title: document.title },
    })

    res.json({ ok: true })
  } catch (error) {
    next(error)
  }
})

router.post('/documents/:id/reingest', managerOnly, async (req, res, next) => {
  try {
    const document = await ownedDocument(req)
    if (!document) return res.status(404).json({ error: 'Document not found' })

    document.status = 'queued'
    document.attempts = 0
    document.job = { stage: 'queued', startedAt: new Date().toISOString(), finishedAt: null, error: null }
    await document.save()

    res.json({ document: serializeDocument(document) })
  } catch (error) {
    next(error)
  }
})

// --- graph -------------------------------------------------------------------

router.get('/graph', async (req, res, next) => {
  try {
    const graph = await readGraph({
      ...scopeOf(req),
      courseId: req.query.courseId || null,
      documentId: req.query.documentId || null,
      limit: Number(req.query.limit) || 300,
    })
    res.json(graph)
  } catch (error) {
    next(error)
  }
})

router.get('/nodes/:id', async (req, res, next) => {
  try {
    const node = await nodeWithProvenance(req.params.id, scopeOf(req))
    if (!node) return res.status(404).json({ error: 'Concept not found' })
    res.json({ node })
  } catch (error) {
    next(error)
  }
})

router.get('/edges', async (req, res, next) => {
  try {
    const { scope, institutionId } = scopeOf(req)
    const edges = await GraphEdge.find({ scope, institutionId }).limit(2000)
    res.json({ edges: edges.map(serializeEdge) })
  } catch (error) {
    next(error)
  }
})

// --- search ------------------------------------------------------------------

router.get('/search', async (req, res) => {
  const query = String(req.query.q || '').trim()
  if (!query) return res.status(400).json({ error: 'Enter something to search for' })

  try {
    const collection = collectionFor({
      scope: 'institution',
      institutionId: req.user.institutionId,
    })
    const data = await callAi('/kb/query', { collection, query, k: Number(req.query.k) || 10 }, 45000)

    res.json({ query, results: data.results ?? [] })
  } catch (error) {
    res.status(error?.status || 502).json({ error: error.message || 'Search failed' })
  }
})

// --- merge review ------------------------------------------------------------

router.get('/merge-candidates', async (req, res, next) => {
  try {
    const { scope, institutionId } = scopeOf(req)
    const candidates = await GraphMergeCandidate.find({
      scope,
      institutionId,
      status: req.query.status === 'all' ? undefined : 'pending',
    })
      .sort({ score: -1 })
      .limit(100)

    res.json({ candidates: candidates.map(serializeCandidate) })
  } catch (error) {
    next(error)
  }
})

router.post('/merge-candidates/:id/merge', managerOnly, async (req, res, next) => {
  try {
    const { scope, institutionId } = scopeOf(req)
    const candidate = await GraphMergeCandidate.findOne({
      _id: req.params.id,
      scope,
      institutionId,
      status: 'pending',
    })
    if (!candidate) return res.status(404).json({ error: 'Merge candidate not found' })

    const nodeA = await GraphNode.findById(candidate.aId)
    const nodeB = await GraphNode.findById(candidate.bId)
    if (!nodeA || !nodeB) return res.status(404).json({ error: 'One of the concepts no longer exists' })

    // Keep the node with more evidence as the survivor.
    const survivor = (nodeA.sources?.length ?? 0) >= (nodeB.sources?.length ?? 0) ? nodeA : nodeB
    const loser = survivor === nodeA ? nodeB : nodeA

    await mergeNodes({
      survivorId: survivor._id,
      loserId: loser._id,
      scope,
      institutionId,
    })

    candidate.status = 'merged'
    candidate.reviewedBy = req.user._id
    candidate.reviewedAt = new Date().toISOString()
    await candidate.save()

    await recordAudit({
      actor: { id: String(req.user._id), email: req.user.email },
      action: 'knowledge.merged',
      targetType: 'graph_node',
      targetId: String(survivor._id),
      after: { absorbed: candidate.aLabel === survivor.label ? candidate.bLabel : candidate.aLabel, score: candidate.score },
    })

    res.json({ ok: true, survivorId: String(survivor._id) })
  } catch (error) {
    next(error)
  }
})

router.post('/merge-candidates/:id/reject', managerOnly, async (req, res, next) => {
  try {
    const { scope, institutionId } = scopeOf(req)
    const candidate = await GraphMergeCandidate.findOne({
      _id: req.params.id,
      scope,
      institutionId,
      status: 'pending',
    })
    if (!candidate) return res.status(404).json({ error: 'Merge candidate not found' })

    candidate.status = 'rejected'
    candidate.reviewedBy = req.user._id
    candidate.reviewedAt = new Date().toISOString()
    await candidate.save()

    await recordAudit({
      actor: { id: String(req.user._id), email: req.user.email },
      action: 'knowledge.merge_rejected',
      targetType: 'graph_node',
      targetId: String(candidate.aId),
      after: { a: candidate.aLabel, b: candidate.bLabel, score: candidate.score },
    })

    res.json({ ok: true })
  } catch (error) {
    next(error)
  }
})

// --- stats -------------------------------------------------------------------

router.get('/stats', async (req, res, next) => {
  try {
    const { scope, institutionId } = scopeOf(req)

    const [documents, ready, failed, nodes, edges, pending] = await Promise.all([
      KnowledgeDocument.countDocuments({ institutionId }),
      KnowledgeDocument.countDocuments({ institutionId, status: 'ready' }),
      KnowledgeDocument.countDocuments({ institutionId, status: 'failed' }),
      GraphNode.countDocuments({ scope, institutionId, mergedInto: null }),
      GraphEdge.countDocuments({ scope, institutionId }),
      GraphMergeCandidate.countDocuments({ scope, institutionId, status: 'pending' }),
    ])

    res.json({
      documents: { total: documents, ready, failed },
      nodes,
      edges,
      pendingMerges: pending,
    })
  } catch (error) {
    next(error)
  }
})

export default router

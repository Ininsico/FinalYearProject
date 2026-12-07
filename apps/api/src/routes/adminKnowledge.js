/**
 * @file The operator's cross-tenant view of the knowledge graph.
 *
 * Mounted at `/api/admin/knowledge` by `admin.js`, which guards the mount with
 * `requireAdmin` itself rather than relying on the parent mount — so the router
 * stays safe if it is ever mounted somewhere else.
 *
 * @route POST   /documents                     Upload platform material
 * @route GET    /documents                     Every institution's documents
 * @route GET    /documents/:id                 One document with text, chunks, concepts
 * @route GET    /pool                          The canonical cross-institution graph
 * @route GET    /pool/nodes/:id                One pooled concept with provenance
 * @route GET    /corroboration                 How many institutions back each concept
 * @route GET    /merge-candidates              The review queue, all scopes
 * @route POST   /merge-candidates/:id/merge    Confirm a merge
 * @route POST   /merge-candidates/:id/reject   Keep the concepts separate
 * @route GET    /search                        Vector search over platform or pool
 * @route GET    /stats                         Platform-wide counters
 *
 * @remarks
 * This is the only surface that can see across tenants, and it does so without
 * leaking private text: `corroboration` returns labels, counts and institution
 * ids, never the source excerpts behind a pooled concept.
 *
 * Uploads here are platform material (`institutionId: null`) and are marked
 * `pooled` on creation — material shared with everyone is pooled by definition.
 * They dedupe against each other, not against an institution's copy of the same
 * file.
 */
import { Router } from 'express'
import multer from 'multer'
import KnowledgeDocument from '../models/KnowledgeDocument.js'
import KnowledgeChunk from '../models/KnowledgeChunk.js'
import GraphNode from '../models/GraphNode.js'
import GraphEdge from '../models/GraphEdge.js'
import GraphMergeCandidate from '../models/GraphMergeCandidate.js'
import Institution from '../models/Institution.js'
import { env } from '../config/env.js'
import { callAi } from '../lib/aiService.js'
import { recordAudit } from '../lib/audit.js'
import { extractAndQueue, checksumOf } from '../lib/knowledge/ingest.js'
import { collectionFor, nodeWithProvenance, readGraph } from '../lib/knowledge/graph.js'
import { mergeNodes } from '../lib/knowledge/merge.js'
import { corroboration } from '../lib/knowledge/pool.js'
import {
  serializeDocument,
  serializeChunk,
  serializeCandidate,
  serializeNode,
} from '../lib/knowledge/payload.js'

/**
 * Operator surface for the knowledge graph. Unlike the institution router this is
 * cross-tenant: an admin can see every institution's documents, the canonical
 * pool, and how many institutions corroborate each pooled concept.
 */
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
    if (!ALLOWED.has(dot >= 0 ? name.slice(dot) : '')) {
      return cb(new Error('Use a PDF, DOCX, image, TXT, MD or CSV file'))
    }
    cb(null, true)
  },
})

// --- documents ---------------------------------------------------------------

router.post('/documents', (req, res) => {
  upload.single('file')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message })
    if (!req.file) return res.status(400).json({ error: 'Attach a file in the "file" field' })

    try {
      const checksum = checksumOf(req.file.buffer)
      // Platform documents have no institution, so they dedupe against each other.
      const existing = await KnowledgeDocument.findOne({ institutionId: null, checksum })
      if (existing) {
        return res.status(200).json({ document: serializeDocument(existing), duplicate: true })
      }

      const document = await extractAndQueue({
        buffer: req.file.buffer,
        filename: req.file.originalname,
        mimetype: req.file.mimetype,
        title: req.body?.title,
        institutionId: null,
        courseId: req.body?.courseId || null,
        uploadedBy: req.userId,
      })

      // Platform material is shared by definition.
      document.shareState = 'pooled'
      await document.save()

      await recordAudit({
        actor: { id: req.userId, email: req.admin?.email },
        action: 'knowledge.uploaded',
        targetType: 'knowledge_document',
        targetId: String(document._id),
        after: { title: document.title, platform: true },
      })

      return res.status(202).json({ document: serializeDocument(document), duplicate: false })
    } catch (error) {
      return res.status(error?.status || 500).json({ error: error.message || 'Could not ingest that file' })
    }
  })
})

router.get('/documents', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1)
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20))

    const filter = {}
    if (req.query.institutionId === 'null') filter.institutionId = null
    else if (req.query.institutionId) filter.institutionId = req.query.institutionId
    if (req.query.status) filter.status = req.query.status

    const [documents, total] = await Promise.all([
      KnowledgeDocument.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
      KnowledgeDocument.countDocuments(filter),
    ])

    const institutionIds = [...new Set(documents.map((d) => d.institutionId).filter(Boolean).map(String))]
    const institutions = institutionIds.length
      ? await Institution.find({ _id: { $in: institutionIds } }).select('name')
      : []
    const nameById = new Map(institutions.map((i) => [String(i._id), i.name]))

    res.json({
      documents: documents.map((document) => ({
        ...serializeDocument(document),
        institutionName: document.institutionId
          ? nameById.get(String(document.institutionId)) ?? 'Unknown institution'
          : 'Fablet',
      })),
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
    const document = await KnowledgeDocument.findById(req.params.id)
    if (!document) return res.status(404).json({ error: 'Document not found' })

    const chunks = await KnowledgeChunk.find({ documentId: document._id }).sort({ order: 1 }).limit(200)
    const scope = document.institutionId ? 'institution' : 'pool'
    const nodes = await GraphNode.find({
      scope,
      institutionId: document.institutionId ?? null,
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

// --- pool --------------------------------------------------------------------

router.get('/pool', async (req, res, next) => {
  try {
    const graph = await readGraph({
      scope: 'pool',
      institutionId: null,
      limit: Number(req.query.limit) || 300,
    })
    res.json(graph)
  } catch (error) {
    next(error)
  }
})

router.get('/corroboration', async (req, res, next) => {
  try {
    const rows = await corroboration()
    res.json({ nodes: rows, total: rows.length })
  } catch (error) {
    next(error)
  }
})

router.get('/pool/nodes/:id', async (req, res, next) => {
  try {
    const node = await nodeWithProvenance(req.params.id, { scope: 'pool', institutionId: null })
    if (!node) return res.status(404).json({ error: 'Concept not found' })
    res.json({ node })
  } catch (error) {
    next(error)
  }
})

// --- merge review ------------------------------------------------------------

router.get('/merge-candidates', async (req, res, next) => {
  try {
    const candidates = await GraphMergeCandidate.find({
      status: req.query.status === 'all' ? undefined : 'pending',
    })
      .sort({ score: -1 })
      .limit(100)

    res.json({ candidates: candidates.map(serializeCandidate) })
  } catch (error) {
    next(error)
  }
})

router.post('/merge-candidates/:id/merge', async (req, res, next) => {
  try {
    const candidate = await GraphMergeCandidate.findOne({ _id: req.params.id, status: 'pending' })
    if (!candidate) return res.status(404).json({ error: 'Merge candidate not found' })

    const nodeA = await GraphNode.findById(candidate.aId)
    const nodeB = await GraphNode.findById(candidate.bId)
    if (!nodeA || !nodeB) return res.status(404).json({ error: 'One of the concepts no longer exists' })

    const survivor = (nodeA.sources?.length ?? 0) >= (nodeB.sources?.length ?? 0) ? nodeA : nodeB
    const loser = survivor === nodeA ? nodeB : nodeA

    await mergeNodes({
      survivorId: survivor._id,
      loserId: loser._id,
      scope: candidate.scope,
      institutionId: candidate.institutionId,
    })

    candidate.status = 'merged'
    candidate.reviewedBy = req.userId
    candidate.reviewedAt = new Date().toISOString()
    await candidate.save()

    await recordAudit({
      actor: { id: req.userId, email: req.admin?.email },
      action: 'knowledge.merged',
      targetType: 'graph_node',
      targetId: String(survivor._id),
      after: { a: candidate.aLabel, b: candidate.bLabel, score: candidate.score },
    })

    res.json({ ok: true, survivorId: String(survivor._id) })
  } catch (error) {
    next(error)
  }
})

router.post('/merge-candidates/:id/reject', async (req, res, next) => {
  try {
    const candidate = await GraphMergeCandidate.findOne({ _id: req.params.id, status: 'pending' })
    if (!candidate) return res.status(404).json({ error: 'Merge candidate not found' })

    candidate.status = 'rejected'
    candidate.reviewedBy = req.userId
    candidate.reviewedAt = new Date().toISOString()
    await candidate.save()

    await recordAudit({
      actor: { id: req.userId, email: req.admin?.email },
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

// --- search + stats ----------------------------------------------------------

router.get('/search', async (req, res) => {
  const query = String(req.query.q || '').trim()
  if (!query) return res.status(400).json({ error: 'Enter something to search for' })

  const collection = req.query.pool === 'true' ? 'kb-pool' : 'kb-platform'
  try {
    const data = await callAi('/kb/query', { collection, query, k: Number(req.query.k) || 10 }, 45000)
    res.json({ query, collection, results: data.results ?? [] })
  } catch (error) {
    res.status(error?.status || 502).json({ error: error.message || 'Search failed' })
  }
})

router.get('/stats', async (req, res, next) => {
  try {
    const [documents, ready, failed, poolNodes, poolEdges, pending, perInstitution] = await Promise.all([
      KnowledgeDocument.countDocuments(),
      KnowledgeDocument.countDocuments({ status: 'ready' }),
      KnowledgeDocument.countDocuments({ status: 'failed' }),
      GraphNode.countDocuments({ scope: 'pool', mergedInto: null }),
      GraphEdge.countDocuments({ scope: 'pool' }),
      GraphMergeCandidate.countDocuments({ status: 'pending' }),
      KnowledgeDocument.countDocuments({ institutionId: { $ne: null } }),
    ])

    res.json({
      documents: { total: documents, ready, failed, institutionOwned: perInstitution },
      pool: { nodes: poolNodes, edges: poolEdges },
      pendingMerges: pending,
    })
  } catch (error) {
    next(error)
  }
})

export default router

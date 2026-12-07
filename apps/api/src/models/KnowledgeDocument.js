/**
 * @file One ingested source document and its extraction state.
 *
 * @remarks
 * **The extracted text is the durable artifact.** The uploaded bytes are discarded
 * after extraction unless object storage is configured, which is why a failed
 * document can be retried without a re-upload.
 *
 * **`status` is a state machine, and it is written before each stage runs**, so a
 * crash leaves the last stage visible instead of a silent stall. A job stuck in a
 * working stage past `KNOWLEDGE_STALE_MINUTES` is requeued by the worker.
 *
 * **Dedup is `(institutionId, checksum)`.** The same bytes uploaded twice by one
 * tenant return the existing document rather than creating a second copy and a
 * duplicate set of graph nodes; platform documents (`institutionId: null`) dedupe
 * against each other through the same key.
 *
 * **`blocks` is the page map**, not the content: a character span per page, so a
 * chunk can be traced back to page N for the citation UI.
 *
 * `shareState` is opt-in and one-way in effect — see `lib/knowledge/pool.js`.
 */
import mongoose from 'mongoose'

const blockSchema = new mongoose.Schema(
  {
    page: { type: Number, default: null },
    charStart: { type: Number, default: 0 },
    charEnd: { type: Number, default: 0 },
  },
  { _id: false }
)

const knowledgeDocumentSchema = new mongoose.Schema(
  {
    institutionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Institution',
      default: null,
      index: true,
    },
    courseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Course',
      default: null,
      index: true,
    },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },

    title: { type: String, required: true, trim: true, maxlength: 160 },
    filename: { type: String, default: '', maxlength: 200 },
    mimeType: { type: String, default: '' },
    sizeBytes: { type: Number, default: 0 },
    checksum: { type: String, default: '', index: true },

    kind: {
      type: String,
      enum: ['pdf', 'image', 'docx', 'text', 'unknown'],
      default: 'unknown',
    },
    text: { type: String, default: '' },
    charCount: { type: Number, default: 0 },
    pageCount: { type: Number, default: 0 },
    // Page map: which character span of `text` came from which page.
    blocks: { type: [blockSchema], default: [] },

    storage: {
      provider: { type: String, enum: ['cloudinary', 'none'], default: 'none' },
      url: { type: String, default: null },
      publicId: { type: String, default: null },
    },

    // Opt-in sharing with the cross-institution pool.
    shareState: { type: String, enum: ['private', 'pooled'], default: 'private' },

    status: {
      type: String,
      enum: [
        'queued',
        'extracting',
        'chunking',
        'indexing',
        'graphing',
        'merging',
        'ready',
        'failed',
      ],
      default: 'queued',
      index: true,
    },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 3 },
    job: {
      stage: { type: String, default: null },
      startedAt: { type: String, default: null },
      finishedAt: { type: String, default: null },
      error: { type: String, default: null },
    },
    nodeCount: { type: Number, default: 0 },
    edgeCount: { type: Number, default: 0 },
    chunkCount: { type: Number, default: 0 },
  },
  { timestamps: true }
)

// One copy of a given file per institution; platform documents (institutionId
// null) dedupe against each other through the same key.
knowledgeDocumentSchema.index({ institutionId: 1, checksum: 1 }, { unique: true })
knowledgeDocumentSchema.index({ institutionId: 1, status: 1 })

export default mongoose.model('KnowledgeDocument', knowledgeDocumentSchema)

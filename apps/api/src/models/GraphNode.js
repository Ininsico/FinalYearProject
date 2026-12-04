import mongoose from 'mongoose'

const sourceSchema = new mongoose.Schema(
  {
    chunkId: { type: mongoose.Schema.Types.ObjectId, ref: 'KnowledgeChunk', default: null },
    documentId: { type: mongoose.Schema.Types.ObjectId, ref: 'KnowledgeDocument', default: null },
    page: { type: Number, default: null },
    // The excerpt the extraction was grounded in. This is what makes the node
    // explainable: the console renders this text next to the document and page.
    snippet: { type: String, default: '', maxlength: 400 },
  },
  { _id: false }
)

/**
 * A concept in the graph. The same concept can arrive from several documents and
 * several institutions; `sources` accumulates every citation while the node stays
 * a single vertex, so the graph is a graph and not a pile of near-duplicates.
 *
 * `scope` separates an institution's private graph from the shared pool.
 * `mergedInto` tombstones a node that lost a merge resolution, so its edges can be
 * repointed without mutating history.
 */
const graphNodeSchema = new mongoose.Schema(
  {
    scope: { type: String, enum: ['institution', 'pool'], required: true, index: true },
    institutionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Institution',
      default: null,
      index: true,
    },

    label: { type: String, required: true, trim: true, maxlength: 120 },
    labelKey: { type: String, required: true, index: true },
    summary: { type: String, default: '', maxlength: 400 },

    documentIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'KnowledgeDocument' }],
      default: [],
    },
    courseIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Course' }],
      default: [],
    },
    sources: { type: [sourceSchema], default: [] },

    // Pool canonical mapping: an institution node points at the pool node it was
    // merged into, so corroboration can be counted across institutions.
    canonicalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'GraphNode',
      default: null,
      index: true,
    },
    mergedInto: { type: mongoose.Schema.Types.ObjectId, ref: 'GraphNode', default: null },
  },
  { timestamps: true }
)

graphNodeSchema.index({ scope: 1, institutionId: 1, labelKey: 1 })
graphNodeSchema.index({ scope: 1, institutionId: 1, mergedInto: 1 })

export default mongoose.model('GraphNode', graphNodeSchema)

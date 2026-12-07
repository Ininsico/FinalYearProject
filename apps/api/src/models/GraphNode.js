/**
 * @file A concept in the knowledge graph.
 *
 * @remarks
 * **`labelKey` is the identity, `label` is the display.** Every comparison,
 * dedupe and pool mapping keys on the normalised `labelKey` (lowercase,
 * alphanumerics only), so "Pushdown Automaton" and "pushdown  automaton" are the
 * same node while the original capitalisation survives for the UI.
 *
 * **`scope` separates the private graph from the shared pool.** A node is
 * `institution` (one tenant), `platform`, or `pool` (cross-institution), and every
 * query filters on it. `canonicalId` links an institution node to its pool
 * counterpart without merging the scopes.
 *
 * **`mergedInto` is a tombstone, not a delete.** A node that lost a merge points
 * at the survivor; readers filter these out (`mergedInto: null`), and history is
 * preserved if a fold ever needs explaining.
 *
 * **`sources` is the explainability contract.** Each entry names the chunk, the
 * document, the page and the excerpt that justified this concept, which is what
 * lets a reviewer audit the graph instead of trusting it.
 */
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

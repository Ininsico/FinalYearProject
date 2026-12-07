/**
 * @file A typed relationship between two graph nodes.
 *
 * @remarks
 * Recurrence is folded into `weight` rather than duplicated as parallel edges, so
 * "is-a" seen in three documents is one edge with weight 3. The unique index on
 * `(scope, institutionId, from, to, relationKey)` enforces that by construction —
 * `relationKey` is the normalised relation, so two phrasings of the same
 * relationship fold together.
 */
import mongoose from 'mongoose'

const graphEdgeSchema = new mongoose.Schema(
  {
    scope: { type: String, enum: ['institution', 'pool'], required: true, index: true },
    institutionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Institution',
      default: null,
      index: true,
    },

    from: { type: mongoose.Schema.Types.ObjectId, ref: 'GraphNode', required: true, index: true },
    to: { type: mongoose.Schema.Types.ObjectId, ref: 'GraphNode', required: true, index: true },

    relation: { type: String, default: 'relates to', maxlength: 80 },
    relationKey: { type: String, default: 'relates to', maxlength: 80 },

    documentIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'KnowledgeDocument' }],
      default: [],
    },
    weight: { type: Number, default: 1, min: 1 },
  },
  { timestamps: true }
)

graphEdgeSchema.index(
  { scope: 1, institutionId: 1, from: 1, to: 1, relationKey: 1 },
  { unique: true }
)

export default mongoose.model('GraphEdge', graphEdgeSchema)

/**
 * @file A proposed concept merge awaiting a human decision.
 *
 * @remarks
 * Anything scoring between `KNOWLEDGE_REVIEW_MERGE` and `KNOWLEDGE_AUTO_MERGE`
 * lands here, so an uncertain adjudication never silently fuses two different
 * concepts. Above the auto threshold the merge happens without a row here; below
 * the review threshold nothing is recorded at all.
 *
 * **Labels are denormalised** (`aLabel`, `bLabel`) so the review queue renders
 * without joining two graph nodes per row.
 *
 * **The pair is ordered canonically** (`aId` < `bId`) and uniquely indexed, so the
 * same two nodes cannot queue twice no matter which order they were scored in.
 */
import mongoose from 'mongoose'

const graphMergeCandidateSchema = new mongoose.Schema(
  {
    scope: { type: String, enum: ['institution', 'pool'], required: true, index: true },
    institutionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Institution',
      default: null,
      index: true,
    },

    aId: { type: mongoose.Schema.Types.ObjectId, ref: 'GraphNode', required: true },
    bId: { type: mongoose.Schema.Types.ObjectId, ref: 'GraphNode', required: true },
    // Denormalised labels so the review queue renders without a join.
    aLabel: { type: String, default: '', maxlength: 120 },
    bLabel: { type: String, default: '', maxlength: 120 },

    score: { type: Number, default: 0, min: 0, max: 1 },
    method: { type: String, enum: ['exact', 'token', 'llm'], default: 'token' },

    status: {
      type: String,
      enum: ['pending', 'merged', 'rejected'],
      default: 'pending',
      index: true,
    },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: String, default: null },
  },
  { timestamps: true }
)

// Canonical ordering of the pair so the same two nodes cannot queue twice.
graphMergeCandidateSchema.index({ aId: 1, bId: 1, scope: 1 }, { unique: true })
graphMergeCandidateSchema.index({ status: 1, scope: 1, institutionId: 1 })

export default mongoose.model('GraphMergeCandidate', graphMergeCandidateSchema)

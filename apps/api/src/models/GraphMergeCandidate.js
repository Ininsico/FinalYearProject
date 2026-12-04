import mongoose from 'mongoose'

/**
 * A proposed merge the model was not confident enough to apply on its own.
 * Anything scoring between the review and auto-merge thresholds lands here for a
 * human to accept or reject, so an uncertain adjudication never silently fuses
 * two different concepts.
 */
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

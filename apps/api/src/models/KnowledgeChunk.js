import mongoose from 'mongoose'

/**
 * A retrievable slice of a document, mirrored into a Chroma collection under the
 * same `key`. The Mongo copy is the authority for provenance — a graph node cites
 * a chunk id, and the chunk carries the page and character span that produced the
 * citation — while Chroma only holds the vectors for similarity search.
 */
const knowledgeChunkSchema = new mongoose.Schema(
  {
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'KnowledgeDocument',
      required: true,
      index: true,
    },
    institutionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Institution',
      default: null,
      index: true,
    },
    courseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', default: null },

    order: { type: Number, required: true },
    key: { type: String, required: true, index: true },
    text: { type: String, required: true },

    charStart: { type: Number, default: 0 },
    charEnd: { type: Number, default: 0 },
    page: { type: Number, default: null },
  },
  { timestamps: true }
)

knowledgeChunkSchema.index({ documentId: 1, order: 1 }, { unique: true })

export default mongoose.model('KnowledgeChunk', knowledgeChunkSchema)

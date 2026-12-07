/**
 * @file A retrievable slice of a document, mirrored into Chroma.
 *
 * @remarks
 * The Mongo copy is the **authority for provenance**: a graph node cites a chunk
 * id, and this row carries the page and character span that produced the
 * citation. Chroma holds only the vectors under the same `key`, so losing Chroma
 * loses search but not the ability to rebuild it.
 *
 * `key` is `<documentId>-<order>`, the same id the AI service indexes under, which
 * is what makes a citation from the model resolvable here. `order` is the position
 * in the document, so the console can render chunks in reading order.
 */
import mongoose from 'mongoose'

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

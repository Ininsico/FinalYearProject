/**
 * @file A Fablet newsletter post.
 *
 * @remarks
 * Written and published from the operator console, shown in every student
 * account. `body` is markdown and is rendered by the client's own renderer, not by
 * a third-party library — so the accepted subset is deliberately small.
 *
 * `publishedAt` records when the post first became visible. Unpublishing clears
 * it, and re-publishing sets it again, which means the feed order follows the
 * latest publication rather than the original draft date.
 */
import mongoose from 'mongoose'

const newsPostSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 160 },
    tag: { type: String, trim: true, maxlength: 40, default: '' },
    body: { type: String, required: true, maxlength: 8000 },
    published: { type: Boolean, default: false },
    publishedAt: { type: Date, default: null },
    authorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
)

export default mongoose.model('NewsPost', newsPostSchema)

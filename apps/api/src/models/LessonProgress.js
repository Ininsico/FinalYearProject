/**
 * @file One student's progress through one course.
 *
 * @remarks
 * **The unique index on `(userId, courseId)` is the whole design.** There is
 * exactly one row per pair, which is why the writers are upserts:
 * `$addToSet`/`$pull` for completed lessons and `$push` for attempts.
 *
 * `completedLessons` stores lesson ids as strings, not refs. Lessons are embedded
 * subdocuments of a course and are addressed by index in the editor, so a ref
 * would imply a collection that does not exist. The consequence is that progress
 * must be reconciled against the live curriculum when it is read — which is
 * exactly what `GET /api/students/progress` does, and why an unpublished course
 * drops out of the report.
 *
 * `attempts` keeps **every** submission, not the best one. The dashboard derives
 * an average from them; a future chart can show improvement over time.
 */
import mongoose from 'mongoose'

const attemptSchema = new mongoose.Schema(
  {
    lessonId: { type: String, required: true },
    score: { type: Number, required: true, min: 0 },
    total: { type: Number, required: true, min: 1 },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
)

const lessonProgressSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    courseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', required: true, index: true },
    completedLessons: { type: [String], default: [] },
    attempts: { type: [attemptSchema], default: [] },
  },
  { timestamps: true }
)

lessonProgressSchema.index({ userId: 1, courseId: 1 }, { unique: true })

export default mongoose.model('LessonProgress', lessonProgressSchema)

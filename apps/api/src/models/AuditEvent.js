/**
 * @file The append-only audit record.
 *
 * @remarks
 * `recordAudit` in `lib/audit.js` is the only writer, and no route updates or
 * deletes an event — that is what makes the trail trustworthy. `actorId` and
 * `actorEmail` are stored separately from the user row so the record survives a
 * rename or a deletion.
 *
 * `before` and `after` are `Mixed`: different resources have different
 * interesting fields, and a union type would be worse than two snapshots.
 */
import mongoose from 'mongoose'

const auditEventSchema = new mongoose.Schema(
  {
    actorId: { type: String, default: null },
    actorEmail: { type: String, default: null },
    action: { type: String, required: true },
    targetType: { type: String, default: null },
    targetId: { type: String, default: null },
    before: { type: mongoose.Schema.Types.Mixed, default: null },
    after: { type: mongoose.Schema.Types.Mixed, default: null },
    at: { type: String, required: true },
  },
  { timestamps: true }
)

export default mongoose.model('AuditEvent', auditEventSchema)

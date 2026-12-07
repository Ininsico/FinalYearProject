/**
 * @file The B2B tenant.
 *
 * @remarks
 * `seats` here is the **stored** allowance; the live one comes from the plan's
 * entitlements (`req.entitlements.seats`). The two can disagree after a plan
 * change, and the entitlement wins — invite enforcement reads it, not this field.
 * `seats` is kept so an operator can see what was originally provisioned.
 *
 * `status` tracks the tenant's own lifecycle and is separate from the
 * subscription's. An institution can be `suspended` here while its subscription is
 * still nominally active; the console is where an operator restores it.
 *
 * `ownerId` is the user who registered the tenant. It is never reassigned
 * implicitly — ownership changes are an operator action.
 */
import mongoose from 'mongoose'

const institutionSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 140 },
    domain: { type: String, trim: true, lowercase: true, default: '' },
    contactEmail: { type: String, trim: true, lowercase: true, default: '' },
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    seats: { type: Number, default: 10, min: 1 },
    planId: { type: String, default: 'institution-starter' },
    status: {
      type: String,
      enum: ['trialing', 'active', 'canceled', 'suspended'],
      default: 'trialing',
    },
  },
  { timestamps: true }
)

institutionSchema.methods.toPublicJSON = function () {
  return {
    id: this._id.toString(),
    name: this.name,
    domain: this.domain,
    contactEmail: this.contactEmail,
    ownerId: this.ownerId.toString(),
    seats: this.seats,
    planId: this.planId,
    status: this.status,
    createdAt: this.createdAt,
  }
}

export default mongoose.model('Institution', institutionSchema)

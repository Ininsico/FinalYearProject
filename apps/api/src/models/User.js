/**
 * @file The user document: identity, role, institution membership, sessions.
 *
 * @remarks
 * **Two fields are `select: false`** — `passwordHash` and `refreshTokens`. A query
 * will not return them unless it opts in explicitly, so a route that forgets to
 * think about secrets still cannot leak one by accident. Every place that needs
 * them asks with `.select('+passwordHash')` or `.select('+refreshTokens')`.
 *
 * **Roles are flat, membership is not.** `role` decides which console a user
 * lands in (`student`, `institution`, `admin`); `institutionId` and
 * `institutionRole` then decide what they may do inside an institution. An
 * institution owner is `role: 'institution'` **plus**
 * `institutionRole: 'owner'` — the two are not interchangeable, and the
 * institution routes check both.
 *
 * **`refreshTokens` holds hashes, not tokens.** At most five are kept, each the
 * sha256 of a signed refresh token; revocation is a filter on this array. See
 * `lib/session.js` for the rotation rules.
 *
 * **`toPublicJSON` is the only safe way out.** It drops the hash, the token set
 * and the plan internals, and is what every route returns. `serializeUser` in the
 * admin router is a deliberately wider shape for the console.
 *
 * `isVerified` gates sign-in: a student who has not clicked the activation link
 * cannot log in, while admins are provisioned verified. B2B onboarding also
 * starts verified, because it is gated by the subscription rather than email.
 */
import mongoose from 'mongoose'
import bcrypt from 'bcryptjs'

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 80,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    // Never store a raw password. Only the bcrypt hash lives here, and it is
    // excluded from query results by default (select: false).
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    // Hashed refresh tokens currently valid for this user. Lets us revoke
    // sessions on logout and detect reused/leaked tokens.
    refreshTokens: {
      type: [String],
      default: [],
      select: false,
    },
    role: {
      type: String,
      enum: ['student', 'institution', 'admin'],
      default: 'student',
    },
    // Institution (B2B) membership. Null for students and platform admins.
    institutionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Institution',
      default: null,
    },
    institutionRole: {
      type: String,
      enum: ['owner', 'admin', 'member', null],
      default: null,
    },
    // The individual plan for a student account (institutions are billed by
    // Institution.planId instead).
    planId: {
      type: String,
      default: 'student-basic',
    },
    // Email verification / account activation. Signups start unverified and
    // cannot login until they click the activation link.
    isVerified: {
      type: Boolean,
      default: false,
    },
    // Profile picture (Cloudinary). The publicId lets us replace and remove
    // the underlying asset instead of orphaning it.
    avatarUrl: {
      type: String,
      default: null,
    },
    avatarPublicId: {
      type: String,
      default: null,
    },
  },
  { timestamps: true }
)

userSchema.methods.verifyPassword = function (plain) {
  return bcrypt.compare(plain, this.passwordHash)
}

userSchema.methods.toPublicJSON = function () {
  return {
    id: this._id.toString(),
    name: this.name,
    email: this.email,
    role: this.role,
    institutionId: this.institutionId ? this.institutionId.toString() : null,
    institutionRole: this.institutionRole ?? null,
    planId: this.planId ?? null,
    avatarUrl: this.avatarUrl ?? null,
  }
}

export async function hashPassword(plain) {
  return bcrypt.hash(plain, 12)
}

const User = mongoose.model('User', userSchema)

export default User

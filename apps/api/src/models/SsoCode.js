import mongoose from 'mongoose'

/**
 * Short-lived, single-use authorization codes for Fablet ID SSO.
 * Only the SHA-256 hash of the code is stored, so a database read cannot
 * replay a code that is still in flight.
 */
const ssoCodeSchema = new mongoose.Schema(
  {
    codeHash: { type: String, required: true, unique: true, index: true },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    clientId: { type: String, required: true },
    redirectUri: { type: String, required: true },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
    usedAt: { type: Date, default: null },
  },
  { timestamps: true }
)

export default mongoose.model('SsoCode', ssoCodeSchema)

/**
 * @file Short-lived, single-use authorization codes for Fablet ID SSO.
 *
 * @remarks
 * Only the **sha256 hash** of a code is stored, so a database read cannot replay
 * a code that is still in flight. `usedAt` is the consumption marker: the exchange
 * is an atomic `findOneAndUpdate` on `{ usedAt: null, expiresAt: { $gt: now } }`,
 * which is what makes two concurrent exchanges impossible.
 *
 * The TTL index on `expiresAt` lets Mongo reap codes on its own; the two-minute
 * lifetime is short enough that a stolen code is worthless almost immediately.
 *
 * The redirect URI and client id are stored **on the code**, so the exchange must
 * present the same pair it authorised with — a code issued for one client cannot
 * be redeemed by another.
 */
import mongoose from 'mongoose'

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

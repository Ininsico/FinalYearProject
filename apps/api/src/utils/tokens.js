/**
 * @file JWT signing and verification, and the token hashing used for revocation.
 *
 * @remarks
 * **Two secrets, four token families.** Access and refresh tokens use separate
 * secrets so a leaked access secret cannot mint a refresh token. Reset and
 * verification tokens use a third family and **fall back to the reset secret** when
 * `JWT_VERIFY_SECRET` is unset, so a deployment that only configured one still
 * works.
 *
 * | Token | Secret | Default TTL | Carries |
 * | --- | --- | --- | --- |
 * | access | `JWT_ACCESS_SECRET` | 15m | `sub`, `role` |
 * | refresh | `JWT_REFRESH_SECRET` | 7d | `sub` |
 * | reset | `JWT_RESET_SECRET` | 15m | `sub` |
 * | verify | `JWT_VERIFY_SECRET` | 15m | `sub` |
 *
 * **Only access tokens carry a role.** The refresh token is deliberately
 * role-free so a demotion takes effect on the next rotation, and nothing is
 * trusted from it beyond "this user had a session".
 *
 * **`hashToken` is sha256, not bcrypt.** These are high-entropy JWTs, not
 * passwords: there is nothing to slow down, and the hash is only compared for
 * membership in the stored set. Bcrypt is reserved for passwords (cost 12).
 *
 * TTLs are expressed in seconds from the millisecond values in `config/env.js`.
 */
import jwt from 'jsonwebtoken'
import crypto from 'crypto'
import { env } from '../config/env.js'

export function signAccessToken(userId, role = 'user') {
  return jwt.sign({ sub: userId, role }, env.jwtAccessSecret, {
    expiresIn: Math.floor(env.accessTokenMs / 1000),
  })
}

export function signRefreshToken(userId) {
  return jwt.sign({ sub: userId }, env.jwtRefreshSecret, {
    expiresIn: Math.floor(env.refreshTokenMs / 1000),
  })
}

export function verifyAccessToken(token) {
  return jwt.verify(token, env.jwtAccessSecret)
}

export function verifyRefreshToken(token) {
  return jwt.verify(token, env.jwtRefreshSecret)
}

// Refresh tokens are stored hashed (sha256) so a DB leak can't be reused.
export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

export function signResetToken(userId) {
  return jwt.sign({ sub: userId }, env.jwtResetSecret, {
    expiresIn: Math.floor(env.resetTokenMs / 1000),
  })
}

export function verifyResetToken(token) {
  return jwt.verify(token, env.jwtResetSecret)
}

// Email verification / account-activation tokens reuse the reset secret family.
export function signVerificationToken(userId) {
  return jwt.sign({ sub: userId }, env.jwtVerifySecret, {
    expiresIn: Math.floor(env.resetTokenMs / 1000),
  })
}

export function verifyVerificationToken(token) {
  return jwt.verify(token, env.jwtVerifySecret)
}

/**
 * @file The Mongo connection.
 *
 * @remarks
 * `strictQuery` is on, so a query naming a field that is not in the schema throws
 * instead of being silently dropped — a typo in a filter should be loud.
 *
 * There is exactly one connection per process, opened before the server listens.
 * A failure to connect is fatal in `index.js` (`process.exit(1)`) because an API
 * with no database can only answer errors.
 */
import mongoose from 'mongoose'
import { env } from './config/env.js'

export async function connectDB() {
  mongoose.set('strictQuery', true)
  await mongoose.connect(env.mongoUri)
  console.log('[db] Connected to MongoDB')
}

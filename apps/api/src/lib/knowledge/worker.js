import KnowledgeDocument from '../../models/KnowledgeDocument.js'
import { env } from '../../config/env.js'
import { runIngest } from './ingest.js'

/**
 * Background ingestion worker.
 *
 * Follows `paymentWatcher.js` exactly: module-level singletons, an idempotent
 * `start`, `unref()` so it never holds the process open, an immediate first tick,
 * and a per-tick try/catch that logs and continues. The difference is the claim:
 * a document is taken with an atomic `findOneAndUpdate`, so two API instances
 * cannot ingest the same document twice.
 */

let timer = null
let running = false

const WORKING = ['extracting', 'chunking', 'indexing', 'graphing', 'merging']

/** A job that has sat in a working stage past the stale window was abandoned. */
export async function requeueStale() {
  const cutoff = new Date(Date.now() - env.knowledge.staleMinutes * 60_000).toISOString()

  const result = await KnowledgeDocument.updateMany(
    {
      status: { $in: WORKING },
      'job.startedAt': { $lt: cutoff },
    },
    {
      $set: {
        status: 'queued',
        'job.stage': 'queued',
        'job.error': 'Requeued after the previous attempt stopped responding.',
      },
    }
  )

  if (result.modifiedCount) {
    console.log(`[knowledge] requeued ${result.modifiedCount} stale document(s)`)
  }
  return result.modifiedCount ?? 0
}

async function claimNext() {
  return KnowledgeDocument.findOneAndUpdate(
    { status: 'queued' },
    {
      $set: { status: 'extracting', 'job.stage': 'extracting', 'job.startedAt': new Date().toISOString() },
      $inc: { attempts: 1 },
    },
    { sort: { createdAt: 1 }, returnDocument: 'after' }
  )
}

async function tick() {
  if (running) return
  running = true

  try {
    await requeueStale()

    // Drain the queue one document at a time — the AI service paces itself at one
    // call every few seconds, so parallel ingestion would only queue internally.
    for (let index = 0; index < 5; index += 1) {
      const next = await claimNext()
      if (!next) break

      const result = await runIngest(next._id)
      if (result) {
        console.log(
          `[knowledge] ${next.title} ready — ${result.nodes} nodes, ${result.edges} edges ` +
            `(${result.merged} merged, ${result.queued} for review)`
        )
      }
    }
  } catch (error) {
    console.error(`[knowledge] worker tick failed: ${error.message}`)
  } finally {
    running = false
  }
}

export function startKnowledgeWorker() {
  if (timer) return

  const everyMs = Math.max(5, env.knowledge.pollSeconds) * 1000
  timer = setInterval(tick, everyMs)

  if (typeof timer.unref === 'function') timer.unref()

  console.log(`[knowledge] ingestion worker polling every ${everyMs / 1000}s`)
  void tick()
}

export function stopKnowledgeWorker() {
  if (timer) clearInterval(timer)
  timer = null
}

export { tick as knowledgeTick }

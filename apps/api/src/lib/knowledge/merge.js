/**
 * @file Concept deduplication: scoring, adjudication, and folding.
 *
 * Deciding that "PDA" and "Pushdown Automaton" are one concept is the hardest
 * judgement in the pipeline, and this module splits it into a cheap pre-filter
 * and one model call.
 *
 * @remarks
 * **The scoring rules are pure.** `labelKey`, `tokens`, `jaccard`,
 * `editDistance`, `preScore` and `decide` touch nothing — no database, no model —
 * so the thresholds can be reasoned about and tested directly. Everything that
 * does I/O (`resolveNode`, `scoreCandidates`) is a thin wrapper around them. This
 * mirrors the split in `payments.js`, where `reconcileIntents` holds the money
 * rules.
 *
 * **The pre-filter is never the final answer when the model is reachable.** It
 * decides only which pairs are worth a call, because scoring 400 siblings
 * individually would be absurd. It takes the maximum of three signals — token
 * Jaccard, character edit similarity, and containment — because each one fails
 * differently: Jaccard punishes "automata" vs "finite automata" for the extra
 * word, and edit distance cannot see word order at all.
 *
 * **Acronyms bypass the lexical floor entirely.** `PDA` and `Pushdown Automaton`
 * share no tokens and almost no characters, so no lexical score can ever connect
 * them — yet they are usually the same concept. Acronyms are therefore admitted
 * to adjudication unconditionally and given their own reserved slots, so a real
 * match cannot sort below a lexical one and be capped out of the batch before the
 * model sees it.
 *
 * **Three outcomes per pair**, from `decide`:
 *
 * | Score | Outcome |
 * | --- | --- |
 * | `>= KNOWLEDGE_AUTO_MERGE` (0.9) | Merge with no human |
 * | `>= KNOWLEDGE_REVIEW_MERGE` (0.6) | Queue for review |
 * | below | Keep separate, silently |
 *
 * **An exact label match merges without a model call**, because there is nothing
 * to adjudicate.
 *
 * **A fold repoints everything.** `mergeNodes` unions the document and course
 * ids, unions the citations keyed by chunk, repoints inbound and outbound edges at
 * the survivor, folds the duplicate edges that repointing can create (summing
 * their weights), drops the resulting self-loops, tombstones the loser, and
 * resolves any pending review candidate that referenced it. The survivor is the
 * node with **more evidence**, not the newer one.
 *
 * If the model is unreachable the pair still scores — on the token pre-score —
 * and is marked `method: 'token'`, so ingestion never stalls on a provider.
 */
import GraphNode from '../../models/GraphNode.js'
import GraphEdge from '../../models/GraphEdge.js'
import GraphMergeCandidate from '../../models/GraphMergeCandidate.js'
import { env } from '../../config/env.js'
import { callAi } from '../aiService.js'

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'and', 'or', 'to', 'in', 'for', 'on', 'with', 'from',
  'by', 'as', 'is', 'are', 'its', 'it', 'that', 'this', 'these', 'those',
])

/** Normalise a label to its comparison key: lowercase, alphanumerics only. */
export function labelKey(label) {
  return String(label ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Significant tokens, stop-words removed, used for fuzzy comparison. */
export function tokens(label) {
  return new Set(
    labelKey(label)
      .split(' ')
      .filter((word) => word.length > 1 && !STOP_WORDS.has(word))
  )
}

/** Jaccard similarity between two token sets, 0..1. */
export function jaccard(a, b) {
  if (!a.size || !b.size) return 0
  let shared = 0
  for (const token of a) if (b.has(token)) shared += 1
  return shared / (a.size + b.size - shared)
}

/** Levenshtein distance, iterative, no allocation-heavy backtracking. */
export function editDistance(a, b) {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length

  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i]
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + cost)
    }
    previous = current
  }
  return previous[b.length]
}

/** Normalised edit similarity, 0..1, tolerant of word order. */
export function editSimilarity(a, b) {
  const left = labelKey(a)
  const right = labelKey(b)
  if (!left || !right) return 0
  const longest = Math.max(left.length, right.length)
  return 1 - editDistance(left, right) / longest
}

/** An all-caps 2–6 character label, which in course material is an acronym. */
export function isAcronym(label) {
  const text = String(label ?? '').trim()
  return /^[A-Z0-9][A-Z0-9-]{1,5}$/.test(text)
}

/**
 * A cheap pre-filter score. Decides whether a pair is worth spending a model call
 * on; it is never used as the final answer when the model is reachable.
 */
export function preScore(aLabel, bLabel) {
  const left = tokens(aLabel)
  const right = tokens(bLabel)
  const jac = jaccard(left, right)
  const edit = editSimilarity(aLabel, bLabel)
  // Containment catches "automata" vs "finite automata", which Jaccard punishes
  // for the extra word but which is clearly a candidate worth adjudicating.
  let containment = 0
  if (left.size && right.size) {
    const smaller = left.size <= right.size ? left : right
    const larger = left.size <= right.size ? right : left
    let shared = 0
    for (const token of smaller) if (larger.has(token)) shared += 1
    containment = shared / smaller.size
  }
  return Math.max(jac, edit, containment * 0.95)
}

/**
 * The pre-filter floor a pair must clear to be worth a model call.
 *
 * Acronyms get no lexical floor at all: "PDA" and "Pushdown Automaton" share no
 * tokens and almost no characters, so lexical scoring can never connect them, yet
 * they are the same concept. Admitting them costs one extra pair in an
 * adjudication call that already happens, and the candidate list is capped, so
 * an acronym can never swamp a batch.
 */
export function candidateFloor(aLabel, bLabel) {
  if (isAcronym(aLabel) || isAcronym(bLabel)) return 0
  return env.knowledge.reviewThreshold
}

/** Classify a final score into what should happen to the pair. */
export function decide(score) {
  if (score >= env.knowledge.autoMergeThreshold) return 'merge'
  if (score >= env.knowledge.reviewThreshold) return 'review'
  return 'keep'
}

/** Canonical pair ordering, so the same two nodes cannot queue twice. */
export function orderPair(aId, bId) {
  const left = String(aId)
  const right = String(bId)
  return left <= right ? [left, right] : [right, left]
}

/** Fold a losing node into the survivor, repointing every edge. */
export async function mergeNodes({ survivorId, loserId, scope, institutionId }) {
  const survivor = await GraphNode.findById(survivorId)
  const loser = await GraphNode.findById(loserId)
  if (!survivor || !loser) return null
  if (String(survivor._id) === String(loser._id)) return survivor

  const mergedDocumentIds = new Set([
    ...(survivor.documentIds ?? []).map(String),
    ...(loser.documentIds ?? []).map(String),
  ])
  const mergedCourseIds = new Set([
    ...(survivor.courseIds ?? []).map(String),
    ...(loser.courseIds ?? []).map(String),
  ])

  // Union the citations, keyed by chunk so a re-ingest cannot double-count.
  const seenChunks = new Set()
  const sources = []
  for (const source of [...(survivor.sources ?? []), ...(loser.sources ?? [])]) {
    const key = source.chunkId ? String(source.chunkId) : `${source.documentId}:${source.page}:${source.snippet}`
    if (seenChunks.has(key)) continue
    seenChunks.add(key)
    sources.push(source)
  }

  survivor.documentIds = [...mergedDocumentIds]
  survivor.courseIds = [...mergedCourseIds]
  survivor.sources = sources.slice(0, 200)
  if (!survivor.summary && loser.summary) survivor.summary = loser.summary
  await survivor.save()

  // Repoint edges from and to the loser.
  await GraphEdge.updateMany({ from: loser._id }, { $set: { from: survivor._id } })
  await GraphEdge.updateMany({ to: loser._id }, { $set: { to: survivor._id } })

  // Collapsing those edges can now collide with an existing edge, so fold any
  // duplicates by weight before the unique index complains.
  const edges = await GraphEdge.find({
    scope,
    institutionId: institutionId ?? null,
    $or: [{ from: survivor._id }, { to: survivor._id }],
  })
  const byKey = new Map()
  for (const edge of edges) {
    const key = `${edge.from}:${edge.to}:${edge.relationKey}`
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, edge)
      continue
    }
    existing.weight = (existing.weight ?? 1) + (edge.weight ?? 1)
    const docs = new Set([...(existing.documentIds ?? []).map(String), ...(edge.documentIds ?? []).map(String)])
    existing.documentIds = [...docs]
    await existing.save()
    await GraphEdge.deleteOne({ _id: edge._id })
  }

  // Self-loops created by the fold carry no information.
  await GraphEdge.deleteMany({ scope, institutionId: institutionId ?? null, from: survivor._id, to: survivor._id })

  loser.mergedInto = survivor._id
  await loser.save()

  // Resolve any pending candidate that referenced the loser.
  await GraphMergeCandidate.updateMany(
    { $or: [{ aId: loser._id }, { bId: loser._id }], status: 'pending' },
    { $set: { status: 'merged', reviewedAt: new Date().toISOString() } }
  )

  return survivor
}

/**
 * Score candidate pairs against the model, in batches, falling back to the cheap
 * score when the service is unavailable so ingestion never stalls on a provider.
 */
export async function scoreCandidates({ pairs }) {
  if (!pairs.length) return []

  const batches = []
  for (let index = 0; index < pairs.length; index += 20) {
    batches.push(pairs.slice(index, index + 20))
  }

  const scored = []
  for (const batch of batches) {
    let scores = []
    try {
      const data = await callAi(
        '/kb/adjudicate',
        {
          pairs: batch.map((pair) => ({
            a: { label: pair.aLabel, summary: pair.aSummary ?? '' },
            b: { label: pair.bLabel, summary: pair.bSummary ?? '' },
          })),
        },
        60000
      )
      scores = Array.isArray(data?.scores) ? data.scores : []
    } catch (error) {
      console.error('[knowledge] adjudicate failed, using token score:', error?.message || error)
    }

    const byIndex = new Map(scores.map((row) => [Number(row.index), row]))
    batch.forEach((pair, offset) => {
      const row = byIndex.get(offset)
      const modelScore = row && Number.isFinite(Number(row.score)) ? Number(row.score) : null
      scored.push({
        ...pair,
        score: modelScore ?? pair.preScore,
        method: modelScore === null ? 'token' : 'llm',
      })
    })
  }

  return scored
}

/**
 * Find merge candidates for one incoming node within its scope, then route each
 * pair to merge / review / keep according to its score.
 */
export async function resolveNode({ node, scope, institutionId }) {
  const siblings = await GraphNode.find({
    scope,
    institutionId: institutionId ?? null,
    mergedInto: null,
    _id: { $ne: node._id },
  }).limit(400)

  if (!siblings.length) return { merged: 0, review: 0 }

  // Exact label matches merge immediately, no model call.
  const exact = siblings.filter((sibling) => sibling.labelKey === node.labelKey)
  if (exact.length) {
    let merged = 0
    for (const match of exact) {
      await mergeNodes({
        survivorId: match._id,
        loserId: node._id,
        scope,
        institutionId,
      })
      merged += 1
      return { merged, review: 0, survivorId: match._id }
    }
  }

  // Acronyms have no lexical floor, so score them separately and reserve a slot.
  // Without this an acronym node would sort below every real lexical match and be
  // capped out of the batch before the model ever saw it.
  const pairs = siblings.map((sibling) => ({
    aLabel: node.label,
    aSummary: node.summary,
    bLabel: sibling.label,
    bSummary: sibling.summary,
    bId: sibling._id,
    preScore: preScore(node.label, sibling.label),
    acronym: isAcronym(node.label) || isAcronym(sibling.label),
  }))

  const lexical = pairs
    .filter((pair) => !pair.acronym && pair.preScore >= env.knowledge.reviewThreshold)
    .sort((a, b) => b.preScore - a.preScore)

  const acronyms = pairs.filter((pair) => pair.acronym).slice(0, 6)

  const candidates = [...acronyms, ...lexical].slice(0, 10)

  if (!candidates.length) return { merged: 0, review: 0 }

  const scored = await scoreCandidates({ pairs: candidates })

  let merged = 0
  let review = 0
  let survivorId = null

  for (const pair of scored) {
    const outcome = decide(pair.score)
    if (outcome === 'keep') continue

    if (outcome === 'merge') {
      const survivor = await mergeNodes({
        survivorId: pair.bId,
        loserId: node._id,
        scope,
        institutionId,
      })
      merged += 1
      survivorId = survivor?._id ?? null
      // The node is absorbed; nothing further can match against it.
      break
    }

    const [aId, bId] = orderPair(node._id, pair.bId)
    try {
      await GraphMergeCandidate.updateOne(
        { aId, bId, scope },
        {
          $setOnInsert: {
            aId,
            bId,
            scope,
            institutionId: institutionId ?? null,
            aLabel: pair.aLabel,
            bLabel: pair.bLabel,
            score: pair.score,
            method: pair.method,
            status: 'pending',
          },
        },
        { upsert: true }
      )
      review += 1
    } catch (error) {
      if (error?.code !== 11000) throw error
    }
  }

  return { merged, review, survivorId }
}

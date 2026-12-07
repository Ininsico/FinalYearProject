/**
 * @file The instructor voice assistant.
 *
 * Chained at `/api/institutions/assistant` by `institutions.js`, after the auth
 * chain. The browser records audio and plays it back; **this router is the only
 * thing that talks to Whisper, Groq and Piper.** That keeps the AI key
 * server-side and lets every turn be counted against the institution's quota.
 *
 * @route GET  /status       Capability flags for the mic and the voice
 * @route POST /transcribe   Audio → validated transcript (no LLM budget spent)
 * @route POST /chat         One conversational turn (counts against the budget)
 * @route POST /speak        Text → WAV from the local Piper voice (no budget)
 *
 * @remarks
 * **Every route here degrades instead of failing.** The assistant is a
 * convenience, so no route is allowed to break the console:
 *
 * - `/status` reads the AI service directly and answers a negative fallback if it
 *   is unreachable, so the panel still opens with typing enabled.
 * - `/speak` answers `503` with `fallback: "browser"` when Piper or the voice
 *   model is missing; the client then uses `speechSynthesis` and the assistant
 *   never goes silent.
 * - `/transcribe` forwards to the AI service, which validates the transcript
 *   before returning it. Whisper invents fluent text for noise; sending that on
 *   would produce a confident answer to a question nobody asked, so unusable
 *   audio answers `422` rather than a guess.
 *
 * `courseId` is `nullish`, not merely optional: the client sends an explicit
 * `null` when "General knowledge" is selected, and `.optional()` would reject it
 * while permitting only `undefined`.
 *
 * Only an institution account holds the assistant, so a student session gets
 * `403` on every route here.
 */
import { Router } from 'express'
import multer from 'multer'
import { z } from 'zod'
import { callAi, callAiUpload } from '../lib/aiService.js'
import { consumeAiQuota } from '../lib/aiQuota.js'
import { env } from '../config/env.js'
import { recordAudit } from '../lib/audit.js'

/**
 * The voice assistant for instructors.
 *
 * The browser records audio and plays it back; this router is the only thing
 * that talks to Whisper / Groq / Piper. That keeps the AI key server-side and
 * lets every turn be counted against the institution's daily quota.
 *
 * Every route here degrades instead of failing: if the AI service is down the
 * status route still answers, and the client falls back to the browser voice.
 */
const router = Router()

const MAX_AUDIO_BYTES = 15 * 1024 * 1024

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AUDIO_BYTES },
})

const AI_BASE = (process.env.AI_SERVICE_URL || 'http://127.0.0.1:8001').replace(/\/+$/, '')
const AI_KEY = process.env.AI_SERVICE_KEY || ''

/** Only an institution account holds the assistant. */
function requireInstructor(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' })
  if (req.account?.type !== 'institution') {
    return res.status(403).json({ error: 'The voice assistant is an instructor tool' })
  }
  next()
}

async function intercept(req, res) {
  const scope = req.account.type
  const id = scope === 'institution' ? req.user.institutionId : req.userId
  const limit =
    scope === 'institution' ? env.ai.dailyLimitInstitution : env.ai.dailyLimitUser

  const quota = await consumeAiQuota(scope, id, limit)
  if (!quota.allowed) {
    res.status(429).json({
      error: `Daily assistant limit reached (${quota.limit} turns). Try again tomorrow.`,
    })
    return false
  }
  return true
}

/**
 * What the UI needs to decide whether to show the mic at all.
 *
 * Reads the Flask status route directly, because the shared `callAi` helper only
 * speaks POST and `/speech/status` is a GET. A failure here is never fatal: the
 * panel still opens with typing enabled and the browser voice for playback.
 */
router.get('/status', requireInstructor, async (req, res) => {
  const fallback = {
    enabled: true,
    stt: { configured: false, provider: null },
    tts: { configured: false, provider: null },
    aiService: 'unreachable',
  }

  try {
    const response = await fetch(`${AI_BASE}/speech/status`, {
      headers: { ...(AI_KEY ? { 'X-AI-Key': AI_KEY } : {}) },
      signal: AbortSignal.timeout(8000),
    })

    if (!response.ok) return res.json(fallback)

    const data = await response.json().catch(() => null)
    return res.json({
      enabled: true,
      stt: data?.stt ?? fallback.stt,
      tts: data?.tts ?? fallback.tts,
      aiService: 'ok',
    })
  } catch {
    return res.json(fallback)
  }
})

/** Speech → text. Free of LLM quota, like the existing document extraction. */
router.post('/transcribe', requireInstructor, (req, res) => {
  audioUpload.single('audio')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message })
    if (!req.file) return res.status(400).json({ error: 'Attach a recording in the "audio" field' })

    try {
      const result = await callAiUpload(
        '/speech/transcribe',
        req.file.buffer,
        req.file.originalname || 'speech.webm',
        req.file.mimetype
      )
      return res.json(result)
    } catch (error) {
      return res
        .status(error?.status || 502)
        .json({ error: error?.message || 'Could not transcribe that recording' })
    }
  })
})

const chatSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  // `null` is what the client sends when "General knowledge" is selected, so the
  // field must be nullish, not merely optional — optional permits only undefined.
  courseId: z.string().trim().max(64).nullish(),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(4000),
      })
    )
    .max(20)
    .nullish(),
})

/** Text → assistant reply. Counts against the daily quota. */
router.post('/chat', requireInstructor, async (req, res) => {
  const parsed = chatSchema.safeParse(req.body ?? {})
  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message ?? 'Ask a question first',
      field: parsed.error.issues[0]?.path?.join('.'),
    })
  }

  try {
    if (!(await intercept(req, res))) return

    const reply = await callAi(
      '/assistant/chat',
      {
        message: parsed.data.message,
        courseId: parsed.data.courseId || '',
        history: parsed.data.history ?? [],
      },
      90000
    )

    if (!reply?.reply) {
      return res.status(502).json({ error: 'The assistant did not answer — try again' })
    }

    await recordAudit({
      actor: { id: String(req.user._id), email: req.user.email },
      action: 'assistant.turn',
      targetType: 'institution',
      targetId: String(req.user.institutionId ?? req.user._id),
      after: { grounded: reply.grounded, courseId: reply.courseId ?? null },
    })

    return res.json(reply)
  } catch (error) {
    return res
      .status(error?.status || 502)
      .json({ error: error?.message || 'The assistant could not answer' })
  }
})

/** Text → WAV audio from the local Piper voice. Spends no model budget. */
router.post('/speak', requireInstructor, async (req, res) => {
  const text = String(req.body?.text ?? '').trim()
  if (!text) return res.status(400).json({ error: 'There is nothing to speak' })

  try {
    const response = await fetch(`${AI_BASE}/speech/synthesize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(AI_KEY ? { 'X-AI-Key': AI_KEY } : {}),
      },
      body: JSON.stringify({ text: text.slice(0, 1200), voice: req.body?.voice }),
      signal: AbortSignal.timeout(60000),
    })

    if (!response.ok) {
      const detail = await response.json().catch(() => ({}))
      return res
        .status(response.status)
        .json({ error: detail.error || 'Could not synthesize speech', fallback: 'browser' })
    }

    const buffer = Buffer.from(await response.arrayBuffer())
    res.setHeader('Content-Type', 'audio/wav')
    res.setHeader('Content-Length', String(buffer.length))
    res.setHeader('Cache-Control', 'no-store')
    return res.send(buffer)
  } catch {
    // A missing Piper voice is not an error the user should see — the client
    // switches to the browser voice on this response.
    return res.status(503).json({ error: 'Text-to-speech is unavailable', fallback: 'browser' })
  }
})

export default router

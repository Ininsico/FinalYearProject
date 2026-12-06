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
 */
const router = Router()

const MAX_AUDIO_BYTES = 15 * 1024 * 1024

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AUDIO_BYTES },
})

/** Both instructors and students may talk to the assistant. */
function requireVoiceAccess(req, res, next) {
  if (!req.account || !['user', 'institution'].includes(req.account.type)) {
    return res.status(403).json({ error: 'The assistant is not available for this account' })
  }
  next()
}

/** Only an instructor can spend the feature; students get a read-only status. */
function requireInstructor(req, res, next) {
  if (req.account?.type !== 'institution') {
    return res.status(403).json({ error: 'The voice assistant is an instructor tool' })
  }
  if (!['owner', 'admin', 'member'].includes(req.user?.institutionRole)) {
    return res.status(403).json({ error: 'You do not belong to an institution' })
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

/** What the UI needs to decide whether to show the mic at all. */
router.get('/status', requireVoiceAccess, async (req, res) => {
  try {
    const data = await callAi('/speech/status', {}, 15000).catch(() => null)
    res.json({
      enabled: req.account.type === 'institution',
      stt: data?.stt ?? { configured: false, provider: null },
      tts: data?.tts ?? { configured: false, provider: null },
    })
  } catch (error) {
    res.status(error?.status || 502).json({ error: error.message })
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
      res.json(result)
    } catch (error) {
      res.status(error?.status || 502).json({ error: error.message })
    }
  })
})

const chatSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  courseId: z.string().trim().max(64).optional(),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(4000),
      })
    )
    .max(20)
    .optional(),
})

/** Text → assistant reply. Counts against the daily quota. */
router.post('/chat', requireInstructor, async (req, res) => {
  const parsed = chatSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ error: 'Ask a question first' })

  if (!(await intercept(req, res))) return

  try {
    const reply = await callAi(
      '/assistant/chat',
      {
        message: parsed.data.message,
        courseId: parsed.data.courseId,
        history: parsed.data.history ?? [],
      },
      90000
    )

    await recordAudit({
      actor: { id: String(req.user._id), email: req.user.email },
      action: 'assistant.turn',
      targetType: 'institution',
      targetId: String(req.user.institutionId ?? req.user._id),
      after: { grounded: reply.grounded, courseId: reply.courseId ?? null },
    })

    res.json(reply)
  } catch (error) {
    res.status(error?.status || 502).json({ error: error.message })
  }
})

/** Text → WAV audio. Local Piper synthesis, so no model budget is spent. */
router.post('/speak', requireInstructor, async (req, res) => {
  const text = String(req.body?.text ?? '').trim()
  if (!text) return res.status(400).json({ error: 'There is nothing to speak' })

  try {
    const response = await fetch(
      `${(process.env.AI_SERVICE_URL || 'http://127.0.0.1:8001').replace(/\/+$/, '')}/speech/synthesize`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.AI_SERVICE_KEY ? { 'X-AI-Key': process.env.AI_SERVICE_KEY } : {}),
        },
        body: JSON.stringify({ text, voice: req.body?.voice }),
        signal: AbortSignal.timeout(60000),
      }
    )

    if (!response.ok) {
      const detail = await response.json().catch(() => ({}))
      return res.status(response.status).json({ error: detail.error || 'Could not synthesize speech' })
    }

    const buffer = Buffer.from(await response.arrayBuffer())
    res.setHeader('Content-Type', 'audio/wav')
    res.setHeader('Content-Length', String(buffer.length))
    res.setHeader('Cache-Control', 'no-store')
    res.send(buffer)
  } catch (error) {
    res.status(502).json({ error: error.message || 'Could not synthesize speech' })
  }
})

export default router

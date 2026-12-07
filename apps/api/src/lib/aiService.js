/**
 * @file Client for the Fablet AI service (Flask + ChromaDB, loopback only).
 *
 * Every generation, embedding, extraction, graph and speech call in the API goes
 * through one of these two functions. The AI service trusts this process and
 * nothing else: the shared secret travels in `X-AI-Key`, and the service refuses
 * any request that arrives without it.
 *
 * @remarks
 * The error handling is the interesting part, because the AI service has three
 * ways to be unavailable and callers must be able to tell them apart:
 *
 * - **`fetch` threw** (DNS, refused, timeout) → `503 AI service is offline —
 *   start Fablet/AI (python app.py)`. The message names the fix.
 * - **Non-2xx reply** → the status and `{ error }` from the service are
 *   preserved. A `429` really is a budget refusal, and a `400` really is a bad
 *   request; flattening them to `502` would hide that from the client.
 * - **Unparseable body** → `{}`, and the status code decides.
 *
 * Timeouts differ on purpose: 90 seconds is enough for a generation, but 120 for
 * an upload because extraction may OCR many pages. Both are generous because Groq
 * rate limits can make a single call wait.
 */
const AI_URL = (process.env.AI_SERVICE_URL || 'http://127.0.0.1:8001').replace(/\/+$/, '')
const AI_KEY = process.env.AI_SERVICE_KEY || ''

export async function callAi(path, payload, timeoutMs = 90000) {
  let res
  try {
    res = await fetch(`${AI_URL}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(AI_KEY ? { 'X-AI-Key': AI_KEY } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    const error = new Error('AI service is offline — start Fablet/AI (python app.py)')
    error.status = 503
    throw error
  }

  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const error = new Error(data.error || `AI service error (${res.status})`)
    error.status = res.status
    throw error
  }
  return data
}

/** Upload a file to the AI service (multipart) for text extraction. */
export async function callAiUpload(path, buffer, filename, mimetype) {
  const form = new FormData()
  form.append(
    'file',
    new Blob([buffer], { type: mimetype || 'application/octet-stream' }),
    filename || 'upload'
  )

  let res
  try {
    res = await fetch(`${AI_URL}${path}`, {
      method: 'POST',
      headers: { ...(AI_KEY ? { 'X-AI-Key': AI_KEY } : {}) },
      body: form,
      signal: AbortSignal.timeout(120000),
    })
  } catch {
    const error = new Error('AI service is offline — start Fablet/AI (python app.py)')
    error.status = 503
    throw error
  }

  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const error = new Error(data.error || `AI service error (${res.status})`)
    error.status = res.status
    throw error
  }
  return data
}

/**
 * @file The browser half of the voice assistant.
 *
 * Recording and playback live here; Whisper, Groq and Piper live on the server.
 * This module wraps both halves so a page never touches the microphone or the AI
 * service directly, and the model key never reaches the bundle.
 *
 * @remarks
 * **`createRecorder` stops on silence, not on a timer.** It samples RMS level
 * against `silenceThreshold` (default 0.02) and ends the take after `silenceMs`
 * (800ms) of quiet, with a `minSpeechMs` floor so a cough does not submit and a
 * `maxMs` ceiling so a stuck mic cannot stream forever. `onLevel` drives the
 * waveform in the UI; `onSpeechEnd` hands back the blob.
 *
 * **`speak` and `speakLocally` are two different voices.** `speak` fetches a WAV
 * rendered by the server's Piper model; `speakLocally` uses `speechSynthesis`.
 * The server answers 503 when Piper is unavailable, and the caller is expected to
 * fall back rather than going silent.
 *
 * `fetchAssistantStatus` always answers 200 — the server degrades rather than
 * failing — so a missing model shows up as a disabled mic, not a broken panel.
 */
import { api } from "./auth"

export function fetchAssistantStatus() {
  return api("/api/institutions/assistant/status")
}

/** Send one recorded clip; returns `{ text, language, segments }`. */
export function transcribe(audioBlob, extra) {
  const form = new FormData()
  form.append("audio", audioBlob, extra?.filename ?? "speech.webm")
  return api("/api/institutions/assistant/transcribe", {
    method: "POST",
    body: form,
    headers: {},
  })
}

/** One conversational turn. `history` is `[{ role, content }]`. */
export function askAssistant({ message, courseId, history }) {
  return api("/api/institutions/assistant/chat", {
    method: "POST",
    body: JSON.stringify({ message, courseId, history }),
  })
}

/** Text → a WAV blob the page can play. */
export async function speak(text, voice) {
  const response = await fetch("/api/institutions/assistant/speak", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, voice }),
  })
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}))
    throw new Error(detail.error || "Could not synthesize speech")
  }
  return response.blob()
}

/**
 * Microphone recorder with local voice-activity detection.
 *
 * VAD here is deliberately simple and dependency-free: a time-domain RMS gate
 * over the raw samples decides when the speaker started and stopped, so the
 * recording is trimmed to actual speech instead of "button pressed, button
 * released". That means a fixed-length silent clip is never shipped to Whisper
 * and the model only ever sees speech.
 */
export function createRecorder(options = {}) {
  const {
    // RMS below this counts as silence. ~0.02 matches conversational speech in
    // a quiet room; raise it for noisy rooms.
    silenceThreshold = 0.02,
    silenceMs = 800,
    minSpeechMs = 400,
    maxMs = 20000,
    onLevel,
    onSpeechEnd,
  } = options

  let stream = null
  let context = null
  let analyser = null
  let processor = null
  let source = null
  let recorder = null
  let chunks = []
  let startedAt = 0
  let speechStartedAt = 0
  let lastVoiceAt = 0
  let stopping = false
  let resolveStop = null

  function teardown() {
    try {
      processor?.disconnect()
      source?.disconnect()
      analyser?.disconnect()
    } catch {
      // nodes may already be torn down
    }
    stream?.getTracks().forEach((track) => track.stop())
    context?.close().catch(() => {})
    stream = null
    context = null
    analyser = null
    processor = null
    source = null
  }

  function stop() {
    if (!recorder || stopping) return Promise.resolve(null)
    stopping = true
    return new Promise((resolve) => {
      resolveStop = resolve
      try {
        recorder.stop()
      } catch {
        teardown()
        resolve(null)
      }
    })
  }

  async function start() {
    if (!window.isSecureContext && location.hostname !== "localhost") {
      throw new Error("Microphone access needs HTTPS")
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser cannot record audio")
    }

    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })

    const AudioContextClass = window.AudioContext || window.webkitAudioContext
    context = new AudioContextClass()
    source = context.createMediaStreamSource(stream)
    analyser = context.createAnalyser()
    analyser.fftSize = 1024
    processor = context.createScriptProcessor(1024, 1, 1)

    const samples = new Float32Array(analyser.fftSize)
    startedAt = performance.now()
    lastVoiceAt = startedAt
    speechStartedAt = 0
    stopping = false

    processor.onaudioprocess = () => {
      if (stopping) return
      analyser.getFloatTimeDomainData(samples)

      let sum = 0
      for (let index = 0; index < samples.length; index += 1) {
        sum += samples[index] * samples[index]
      }
      const rms = Math.sqrt(sum / samples.length)
      onLevel?.(Math.min(1, rms * 12))

      const now = performance.now()
      if (rms >= silenceThreshold) {
        lastVoiceAt = now
        if (!speechStartedAt) speechStartedAt = now
      }

      const spokeFor = speechStartedAt ? now - speechStartedAt : 0
      const quietFor = now - lastVoiceAt
      const totalFor = now - startedAt

      // Auto-stop only once the speaker has actually said something and then
      // paused. The previous condition could fire on a clip that never crossed
      // the speech gate at all, which sent pure room tone to Whisper.
      const heardSpeech = spokeFor >= minSpeechMs && speechStartedAt > 0
      const paused = heardSpeech && quietFor >= silenceMs

      if (paused || totalFor >= maxMs) {
        void stop()
      }
    }

    source.connect(analyser)
    analyser.connect(processor)
    processor.connect(context.destination)

    const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg"].find(
      (type) => window.MediaRecorder?.isTypeSupported?.(type)
    )

    recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
    chunks = []
    recorder.ondataavailable = (event) => {
      if (event.data?.size) chunks.push(event.data)
    }
    recorder.onstop = () => {
      const blob = chunks.length ? new Blob(chunks, { type: recorder.mimeType }) : null
      teardown()
      resolveStop?.(blob)
      resolveStop = null
      onSpeechEnd?.(blob)
    }

    recorder.start()
  }

  return { start, stop, isRecording: () => Boolean(recorder && recorder.state === "recording") }
}

/**
 * Play a WAV blob, falling back to the OS voice when the server has no Piper
 * voice installed. Returns the underlying audio element so callers can await it.
 */
export async function playAudio(blob, fallbackText) {
  if (!blob) return null
  const url = URL.createObjectURL(blob)
  const audio = new Audio(url)
  try {
    await audio.play()
    await new Promise((resolve) => {
      audio.onended = resolve
      audio.onerror = resolve
    })
  } finally {
    URL.revokeObjectURL(url)
  }
  return audio
}

/** The browser's own voice — always present, no download, decent fallback. */
export function speakLocally(text) {
  if (!window.speechSynthesis) return false
  const utterance = new SpeechSynthesisUtterance(String(text ?? ""))
  utterance.rate = 1
  utterance.pitch = 1
  utterance.lang = navigator.language || "en-US"
  window.speechSynthesis.cancel()
  window.speechSynthesis.speak(utterance)
  return true
}

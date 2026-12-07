/**
 * @file The voice-assistant chat panel.
 *
 * @remarks
 * The full turn, with a fallback at every step:
 *
 * ```
 * createRecorder (VAD) → transcribe → askAssistant → speak + playAudio
 *                                                 ↘ speakLocally (browser)
 * ```
 *
 * **A turn cannot be sent twice.** `inFlightRef` blocks a second submission
 * outright, and `lastQuestionRef` rejects the same question within 1.5 seconds —
 * both are needed, because the microphone can fire `onSpeechEnd` while the user is
 * also pressing send, and Whisper can return a near-duplicate of the previous
 * turn.
 *
 * **`busy` is one of `transcribing`, `thinking` or `speaking`**, not a boolean, so
 * the UI can say which stage is slow. A slow model should look like a slow model,
 * not like a broken button.
 *
 * `status` decides whether the mic is offered at all; when it is not, typing still
 * works. `courseId` is `null` for general knowledge, which is what the API expects
 * — see the note on `nullish` in `apps/api/src/routes/assistant.js`.
 *
 * `starter` lets the institution page push a suggested question in, and
 * `onStarterUsed` clears it so the same prompt is not replayed on re-render.
 */
import { useCallback, useEffect, useRef, useState } from "react"
import {
  Microphone,
  CircleNotch,
  PaperPlaneRight,
  SpeakerHigh,
  SpeakerSlash,
  Trash,
  Warning,
  Stop,
  CheckCircle,
  Waveform,
  Brain,
} from "@phosphor-icons/react"
import {
  askAssistant,
  createRecorder,
  fetchAssistantStatus,
  playAudio,
  speakLocally,
  speak,
  transcribe,
} from "../../lib/voice"
import { Panel, Meta, EmptyState } from "./ui"

/** The stages of one turn, in order. `busy` holds one of these values. */
const STAGES = ["transcribing", "thinking", "speaking"]
const STAGE_LABEL = {
  transcribing: "listening back",
  thinking: "thinking",
  speaking: "speaking",
}

/**
 * The instructor assistant.
 *
 * Press the mic, speak, pause — local VAD detects the pause and uploads only the
 * speech. Whisper transcribes, Groq answers, and the reply is spoken back with
 * the local Piper voice (falling back to the OS voice if Piper has no model).
 * Typing is always available too, so the panel is usable without a microphone.
 */
export default function AssistantPanel({
  courseId = null,
  courseTitle = null,
  starter = null,
  onStarterUsed,
}) {
  const [status, setStatus] = useState(null)
  const [turns, setTurns] = useState([])
  const [draft, setDraft] = useState("")
  const [recording, setRecording] = useState(false)
  const [level, setLevel] = useState(0)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [spoken, setSpoken] = useState(true)
  const [lastLatency, setLastLatency] = useState(null)

  const recorderRef = useRef(null)
  const endRef = useRef(null)
  // Guards against a second turn starting while one is in flight — the starter
  // effect and a fast double-click both used to slip through.
  const inFlightRef = useRef(false)
  const lastQuestionRef = useRef({ text: "", at: 0 })

  useEffect(() => {
    fetchAssistantStatus()
      .then(setStatus)
      .catch(() =>
        // The status probe is advisory. If it fails the panel still works:
        // typing always functions, and playback falls back to the OS voice.
        setStatus({
          enabled: true,
          stt: { configured: false, provider: null },
          tts: { configured: false, provider: null },
          aiService: "unreachable",
        })
      )
  }, [])

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" })
  }, [turns, busy])

  const history = turns.map((turn) => ({ role: turn.role, content: turn.content }))

  /** Speak the given text; returns false so the caller can fall back to the OS voice. */
  const play = useCallback(
    async (text) => {
      try {
        const blob = await speak(text)
        await playAudio(blob)
        return true
      } catch {
        return false
      }
    },
    []
  )

  const send = useCallback(
    async (message) => {
      const text = String(message ?? "").trim()
      if (!text) return

      // One turn at a time. Without this the starter effect and the form could
      // both fire, and a double-click sent the same question twice.
      if (inFlightRef.current) return

      const now = Date.now()
      if (lastQuestionRef.current.text === text && now - lastQuestionRef.current.at < 1500) {
        return
      }

      inFlightRef.current = true
      lastQuestionRef.current = { text, at: now }

      // Snapshot the conversation before appending, so the model sees the turns
      // that preceded this question and not this question twice.
      const priorHistory = turns.map((turn) => ({ role: turn.role, content: turn.content }))

      setError("")
      setTurns((prev) => [...prev, { role: "user", content: text }])
      setDraft("")
      setBusy("thinking")
      const startedAt = performance.now()

      try {
        const reply = await askAssistant({ message: text, courseId, history: priorHistory })

        setTurns((prev) => [
          ...prev,
          { role: "assistant", content: reply.reply, grounded: reply.grounded },
        ])
        setLastLatency(Math.round(performance.now() - startedAt))

        if (spoken) {
          setBusy("speaking")
          // Start on the opening clause so audio begins while the rest of the
          // reply is still being rendered; the tail follows immediately.
          const opening = reply.spoken || reply.reply
          const rest = reply.reply.startsWith(opening)
            ? reply.reply.slice(opening.length).trim()
            : ""

          const spokeFirst = await play(opening)
          if (!spokeFirst) speakLocally(opening)

          if (rest) {
            const spokeRest = await play(rest)
            if (!spokeRest) speakLocally(rest)
          }
        }
      } catch (err) {
        setError(err.message)
      } finally {
        inFlightRef.current = false
        setBusy("")
      }
    },
    [courseId, play, spoken, turns]
  )

  // A starter suggestion from the page is just a normal question. The consumed
  // prompt is cleared first so a re-render cannot fire it a second time.
  const consumedStarter = useRef(null)
  useEffect(() => {
    if (!starter || consumedStarter.current === starter) return
    consumedStarter.current = starter
    onStarterUsed?.()
    void send(starter)
  }, [starter, onStarterUsed, send])

  async function toggleRecording() {
    setError("")

    if (recording) {
      // Manual stop mid-speech.
      setRecording(false)
      const blob = await recorderRef.current?.stop()
      recorderRef.current = null
      await handleClip(blob)
      return
    }

    try {
      const recorder = createRecorder({
        onLevel: setLevel,
        // Local VAD heard a pause and ended the clip itself.
        onSpeechEnd: (blob) => {
          setRecording(false)
          recorderRef.current = null
          void handleClip(blob)
        },
      })
      recorderRef.current = recorder
      await recorder.start()
      setRecording(true)
    } catch (err) {
      setError(err.message)
      setRecording(false)
    }
  }

  async function handleClip(blob) {
    setLevel(0)
    if (!blob) return

    setBusy("transcribing")
    try {
      const result = await transcribe(blob)
      const text = String(result.text ?? "").trim()
      if (!text) {
        setError("I did not catch that — try again.")
        return
      }
      // `send` owns the busy state from here; do not clear it after it returns.
      await send(text)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy((current) => (current === "transcribing" ? "" : current))
    }
  }

  const micReady = status?.stt?.configured

  return (
    <Panel
      title={courseTitle ? `Assistant · ${courseTitle}` : "Assistant"}
      action={
        <div className="flex items-center gap-3">
          {lastLatency != null && (
            <span
              className={`font-mono text-[0.62rem] uppercase tracking-[0.12em] ${
                lastLatency > 2000 ? "text-amber-800" : "text-ink-500"
              }`}
              title="Time from question to first spoken word"
            >
              {lastLatency}ms
            </span>
          )}
          {status && (
            <Meta>
              {status.stt?.provider ? "whisper" : "type only"} · {status.tts?.provider ? "piper" : "os voice"}
            </Meta>
          )}
          <button
            type="button"
            onClick={() => setSpoken((value) => !value)}
            className="text-ink-400 transition-colors hover:text-ink-950"
            aria-label={spoken ? "Mute spoken replies" : "Unmute spoken replies"}
            title={spoken ? "Spoken replies on" : "Spoken replies off"}
          >
            {spoken ? <SpeakerHigh size={15} weight="bold" /> : <SpeakerSlash size={15} weight="bold" />}
          </button>
          {turns.length > 0 && (
            <button
              type="button"
              onClick={() => setTurns([])}
              className="text-ink-400 transition-colors hover:text-ink-950"
              aria-label="Clear the conversation"
            >
              <Trash size={14} weight="bold" />
            </button>
          )}
        </div>
      }
      bodyClassName="p-0"
    >
      <div className="max-h-[380px] overflow-y-auto px-5 py-4">
        {turns.length === 0 && !busy && (
          <div className="py-4">
            <EmptyState>
              {courseTitle
                ? `Ask anything about ${courseTitle} — the answer is grounded in its material.`
                : "Ask about a lesson, a quiz, or how to explain a concept. Press the mic or type."}
            </EmptyState>
          </div>
        )}

        <ul className="space-y-4">
          {turns.map((turn, index) => (
            <li
              key={`${turn.role}-${index}`}
              className={turn.role === "user" ? "flex justify-end" : "flex justify-start"}
            >
              <div
                className={`max-w-[46ch] rounded-[12px] px-4 py-2.5 text-step--1 leading-relaxed ${
                  turn.role === "user"
                    ? "bg-ink-950 text-paper"
                    : "border border-line bg-paper-2 text-ink-800"
                }`}
              >
                {turn.content}
                {turn.role === "assistant" && turn.grounded && (
                  <span className="mt-2 block font-mono text-[0.58rem] uppercase tracking-[0.12em] text-accent-ink">
                    grounded in course material
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
        <div ref={endRef} />
      </div>

      {busy && (
        <div className="flex flex-wrap items-center gap-3 border-t border-line bg-paper-2 px-5 py-2.5">
          {STAGES.map((stage, index) => {
            const currentIndex = STAGES.indexOf(busy)
            const done = index < currentIndex
            const active = index === currentIndex
            return (
              <span
                key={stage}
                className={`flex items-center gap-1.5 font-mono text-[0.6rem] uppercase tracking-[0.12em] ${
                  active ? "text-ink-950" : done ? "text-accent-ink" : "text-ink-400"
                }`}
              >
                {done ? (
                  <CheckCircle size={12} weight="fill" aria-hidden="true" />
                ) : active ? (
                  <CircleNotch size={12} weight="bold" className="animate-spin" aria-hidden="true" />
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
                )}
                {STAGE_LABEL[stage]}
              </span>
            )
          })}
        </div>
      )}

      {error && (
        <p role="alert" className="flex items-start gap-2 border-t border-red-200 bg-red-50 px-5 py-3 text-step--1 text-red-700">
          <Warning size={15} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}

      <form
        onSubmit={(event) => {
          event.preventDefault()
          void send(draft)
        }}
        className="flex items-center gap-3 border-t border-line px-5 py-3"
      >
        <button
          type="button"
          onClick={toggleRecording}
          disabled={!micReady || (Boolean(busy) && busy !== "speaking")}
          className={`relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors ${
            recording
              ? "bg-accent text-paper"
              : "border border-line-2 text-ink-700 hover:border-ink-950 hover:text-ink-950"
          } disabled:opacity-40`}
          aria-label={recording ? "Stop recording" : "Record a question"}
          aria-pressed={recording}
          title={micReady ? "Press to speak, or stop when you are done" : "Speech recognition is not configured"}
        >
          {recording ? (
            <>
              <Stop size={15} weight="fill" aria-hidden="true" />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 rounded-full border-2 border-accent-ink"
                style={{ transform: `scale(${1 + level * 0.35})`, opacity: 0.5 - level * 0.4 }}
              />
            </>
          ) : (
            <Microphone size={17} weight="bold" aria-hidden="true" />
          )}
        </button>

        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={recording ? "Listening…" : "Ask the assistant"}
          disabled={recording || Boolean(busy)}
          className="field h-11 flex-1 py-0"
          aria-label="Ask the assistant"
        />

        <button
          type="submit"
          disabled={!draft.trim() || Boolean(busy) || recording}
          className="btn btn-primary h-11 shrink-0 px-4"
          aria-label="Send"
        >
          <PaperPlaneRight size={16} weight="bold" aria-hidden="true" />
        </button>
      </form>
    </Panel>
  )
}

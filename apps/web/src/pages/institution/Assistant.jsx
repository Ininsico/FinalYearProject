import { useEffect, useState } from "react"
import { CircleNotch, Warning } from "@phosphor-icons/react"
import AssistantPanel from "../../components/knowledge/AssistantPanel"
import { Panel, Meta } from "../../components/knowledge/ui"
import { fetchInstitutionModules } from "../../lib/dictionary"

/**
 * The instructor's voice assistant.
 *
 * The course selector scopes the assistant to one course's material, so answers
 * are grounded in the module the instructor is actually working on rather than
 * in general knowledge.
 */
export default function InstitutionAssistant() {
  const [modules, setModules] = useState(null)
  const [courseId, setCourseId] = useState("")
  const [error, setError] = useState("")

  useEffect(() => {
    fetchInstitutionModules({ page: 1, limit: 50 })
      .then((data) => setModules(data.modules ?? []))
      .catch(() =>
        // The course list only scopes grounding. If it fails, the assistant
        // still works against general knowledge, so never block the page.
        setModules([])
      )
  }, [])

  const selected = modules?.find((course) => course.id === courseId)

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Assistant</p>
          <h1 className="display mt-3 text-step-3 text-ink-950">Talk to the course</h1>
        </div>
        <label className="flex items-center gap-2 text-step--1 text-ink-600">
          Ground in
          <select
            value={courseId}
            onChange={(event) => setCourseId(event.target.value)}
            className="field w-[240px] py-2"
          >
            <option value="">General knowledge</option>
            {modules?.map((course) => (
              <option key={course.id} value={course.id}>
                {course.title}
              </option>
            ))}
          </select>
        </label>
      </div>

      <p className="mt-4 max-w-[72ch] leading-relaxed text-ink-600">
        Press the mic and speak. Recording stops on its own when you pause, Whisper
        transcribes it, and the reply is spoken back. Typing works too.
      </p>

      {error && (
        <p role="alert" className="mt-5 flex items-start gap-2 text-step--1 text-red-700">
          <Warning size={16} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}

      {!modules && !error && (
        <p className="mt-6 flex items-center gap-2 text-step--1 text-ink-500">
          <CircleNotch size={16} weight="bold" className="animate-spin" aria-hidden="true" />
          Loading courses
        </p>
      )}

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <AssistantPanel courseId={courseId || null} courseTitle={selected?.title ?? null} />

        <Panel title="How it works">
          <dl className="space-y-3">
            <div className="border-t border-line pt-3">
              <dt className="eyebrow">Listening</dt>
              <dd className="mt-1 text-step--1 leading-relaxed text-ink-600">
                The microphone runs a local voice-activity gate, so only actual speech is
                uploaded. Nothing is streamed continuously.
              </dd>
            </div>
            <div className="border-t border-line pt-3">
              <dt className="eyebrow">Transcribing</dt>
              <dd className="mt-1 text-step--1 leading-relaxed text-ink-600">
                Whisper turns the clip into text. The audio is discarded afterwards; only the
                transcript reaches the model.
              </dd>
            </div>
            <div className="border-t border-line pt-3">
              <dt className="eyebrow">Answering</dt>
              <dd className="mt-1 text-step--1 leading-relaxed text-ink-600">
                If you pick a course, the answer is grounded in that course's material
                through the same retrieval store the lesson generator uses.
              </dd>
            </div>
            <div className="border-t border-line pt-3">
              <dt className="eyebrow">Speaking</dt>
              <dd className="mt-1 text-step--1 leading-relaxed text-ink-600">
                Piper, running locally, reads the reply. If no voice is installed the
                browser's own voice is used instead.
              </dd>
            </div>
          </dl>
          <p className="mt-5 border-t border-line pt-3">
            <Meta>Each turn counts against the institution's daily AI budget.</Meta>
          </p>
        </Panel>
      </div>
    </>
  )
}

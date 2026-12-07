/**
 * @file The instructor voice assistant.
 *
 * @remarks
 * The page's only real job is to choose what the assistant is **grounded in**: it
 * fetches the institution's course modules for the "Ground in" select, and holds
 * the four starter prompts. Everything else — recording, transcription, the
 * conversation, playback and the browser-voice fallback — lives in
 * `components/knowledge/AssistantPanel.jsx` so the student-facing side could reuse
 * it if one is ever added.
 *
 * **A failed module fetch does not block the page.** It falls back to an empty
 * list and the panel opens anyway; the assistant still works in general-knowledge
 * mode, which is strictly better than an error screen for a convenience feature.
 */
import { useEffect, useState } from "react"
import { CircleNotch, Warning } from "@phosphor-icons/react"
import AssistantPanel from "../../components/knowledge/AssistantPanel"
import { Meta } from "../../components/knowledge/ui"
import { fetchInstitutionModules } from "../../lib/dictionary"

const STARTERS = [
  "Explain finite automata like I am teaching it tomorrow",
  "What is the difference between a DFA and an NFA?",
  "Give me three quiz questions on this topic",
  "Why does a regular language need a pumping lemma proof?",
]

/**
 * The instructor's voice assistant.
 *
 * The course selector scopes the assistant to one course's material, so answers
 * are grounded in the module the instructor is actually working on.
 */
export default function InstitutionAssistant() {
  const [modules, setModules] = useState(null)
  const [courseId, setCourseId] = useState("")
  const [starter, setStarter] = useState(null)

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

      {!modules && (
        <p className="mt-6 flex items-center gap-2 text-step--1 text-ink-500">
          <CircleNotch size={16} weight="bold" className="animate-spin" aria-hidden="true" />
          Loading courses
        </p>
      )}

      <div className="mt-6">
        <AssistantPanel
          courseId={courseId || null}
          courseTitle={selected?.title ?? null}
          starter={starter}
          onStarterUsed={() => setStarter(null)}
        />
      </div>

      <div className="mt-6">
        <Meta>Try asking</Meta>
        <div className="mt-3 flex flex-wrap gap-2">
          {STARTERS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => setStarter(prompt)}
              className="border border-line-2 px-3.5 py-2 text-step--1 text-ink-700 transition-colors hover:border-ink-950 hover:text-ink-950"
            >
              {prompt}
            </button>
          ))}
        </div>
      </div>
    </>
  )
}

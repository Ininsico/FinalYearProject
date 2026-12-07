/**
 * @file Course AI operations — the API side of generation.
 *
 * All real work happens inside the AI service: chunking, embedding, retrieval and
 * prompting. This module's only job is to build a **course snapshot** the service
 * can ground in, then shape the reply for the editor.
 *
 * @remarks
 * Four operations, and exactly one of them writes:
 *
 * | Export | Persists? | Notes |
 * | --- | --- | --- |
 * | `generateDescription` | No | Returns a draft; the editor decides to apply it |
 * | `generateLessonContent` | No | Grounded in the section, lesson and optional instruction |
 * | `generateQuiz` | No | Questions are validated by the service before they arrive |
 * | `generateKnowledgeGraph` | **Yes** | Stores on the course with a `generatedAt` stamp |
 *
 * `payloadFor` is the shared snapshot: brief, sources, description and lesson
 * text. It is deliberately the same for every operation so the service always
 * sees the same course shape and a change to one prompt cannot silently starve
 * another of context.
 *
 * Errors carry an HTTP `status` on the error object, which `sendAiError` in the
 * routers turns into the response. A `404` means "that lesson does not exist";
 * a `502` means the service failed.
 */
import { callAi } from './aiService.js'

function briefFor(course) {
  return {
    title: course.title,
    subject: course.subject,
    level: course.level,
    topics: course.topics ?? [],
  }
}

function sourcesFor(course) {
  return (course.knowledge ?? []).map((source) => ({
    title: source.title || 'Source',
    text: source.text || '',
  }))
}

function lessonsFor(course) {
  const lessons = []
  for (const section of course.curriculum ?? []) {
    for (const lesson of section.lessons ?? []) {
      lessons.push({
        title: lesson.title,
        content: lesson.content?.trim() || `${lesson.title} (${lesson.type} lesson)`,
      })
    }
  }
  return lessons
}

function payloadFor(course) {
  return {
    courseId: course._id.toString(),
    brief: briefFor(course),
    sources: sourcesFor(course),
    description: course.description || '',
    lessons: lessonsFor(course),
  }
}

/** Generate a course description + learning outcomes (not saved; editor applies). */
export async function generateDescription(course) {
  const data = await callAi('/generate', { ...payloadFor(course), mode: 'describe' })
  return {
    description: String(data.description ?? '').trim(),
    outcomes: Array.isArray(data.outcomes) ? data.outcomes.slice(0, 6) : [],
  }
}

/** Generate the text content for one lesson, grounded in the vector store. */
export async function generateLessonContent(course, sectionIndex, lessonIndex, instruction = '') {
  const section = course.curriculum?.[sectionIndex]
  const lesson = section?.lessons?.[lessonIndex]
  if (!lesson) {
    const error = new Error('Lesson not found')
    error.status = 404
    throw error
  }

  const brief = {
    ...briefFor(course),
    sectionTitle: section.title,
    lessonTitle: lesson.title,
  }

  const data = await callAi('/generate', {
    ...payloadFor(course),
    brief,
    mode: 'lesson',
    lessonType: lesson.type,
    instruction,
    query: `${course.title} ${section.title} ${lesson.title} ${instruction}`,
  })

  return { content: String(data.content ?? '').trim() }
}

/** Generate structured quiz questions for one lesson via the AI service. */
export async function generateQuiz(course, sectionIndex, lessonIndex, types = null) {
  const section = course.curriculum?.[sectionIndex]
  const lesson = section?.lessons?.[lessonIndex]
  if (!lesson) {
    const error = new Error('Lesson not found')
    error.status = 404
    throw error
  }

  const data = await callAi('/generate', {
    ...payloadFor(course),
    brief: {
      ...briefFor(course),
      sectionTitle: section.title,
      lessonTitle: lesson.title,
    },
    mode: 'quiz',
    lessonType: 'quiz',
    types: Array.isArray(types) && types.length ? types : undefined,
    query: `${course.title} ${section.title} ${lesson.title} quiz questions`,
  })

  const questions = Array.isArray(data.questions) ? data.questions : []
  if (!questions.length) {
    const error = new Error('The AI could not build quiz questions — add richer sources and retry')
    error.status = 502
    throw error
  }
  return { quiz: questions }
}

/** Extract a concept graph via the AI service and persist it on the course. */
export async function generateKnowledgeGraph(course) {
  const data = await callAi('/graph', payloadFor(course))
  const graph = data.knowledgeGraph ?? { nodes: [], edges: [] }

  if (!graph.nodes?.length) {
    const error = new Error('The AI returned an empty graph — add richer knowledge sources and retry')
    error.status = 502
    throw error
  }

  const stored = { ...graph, generatedAt: new Date().toISOString() }
  course.set('knowledgeGraph', stored)
  await course.save()
  return stored
}

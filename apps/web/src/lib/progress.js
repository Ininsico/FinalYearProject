/**
 * @file The signed-in student's own progress.
 *
 * @remarks
 * Three calls, all scoped to the caller by the server — there is no user id to
 * pass, and the client cannot read anyone else's progress.
 *
 * `fetchMyProgress` returns the per-course report joined with the curriculum, so
 * the dashboard does not have to walk courses itself. The two writes are
 * idempotent (a lesson set complete twice is still complete) and the quiz call
 * appends a new attempt every time, which is what makes the score history real.
 */
import { api } from "./auth"

/** The signed-in student's own progress, with per-course percentages and scores. */
export const fetchMyProgress = () => api("/api/students/progress")

/** Mark a lesson complete or undo it. */
export const setLessonComplete = (courseId, lessonId, completed) =>
  api("/api/students/progress/lesson", {
    method: "POST",
    body: JSON.stringify({ courseId, lessonId, completed }),
  })

/** Record one quiz attempt. */
export const recordQuizAttempt = (courseId, lessonId, score, total) =>
  api("/api/students/progress/quiz", {
    method: "POST",
    body: JSON.stringify({ courseId, lessonId, score, total }),
  })

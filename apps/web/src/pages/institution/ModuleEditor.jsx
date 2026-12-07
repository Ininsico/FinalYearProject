/**
 * @file Institution module editor — a thin binding of the shared editor.
 *
 * @remarks
 * `CourseEditorPage` is shared by the operator console and this one; all that
 * differs is which API the editor talks to. So the three institution wrappers
 * (`ModuleEditor`, `ModuleSection`, `ModuleLesson`) exist only to supply that
 * binding:
 *
 * - `courses` — the institution CRUD from `lib/dictionary.js`
 * - `ai` — `courseAi("/api/institutions/modules")`
 * - `extract` — `institutionExtractFile`
 * - `structure` — `courseStructure("/api/institutions/modules")`
 * - `basePath="/institution/modules"` for the back links
 *
 * That is why there is almost no code here: the behaviour lives in
 * `components/courses/`, and the admin wrappers under `pages/admin/` do exactly
 * the same thing with the admin paths.
 */
import CourseEditorPage from "../../components/courses/CourseEditorPage"
import {
  fetchInstitutionModules,
  fetchInstitutionModule,
  createCourseModule,
  updateCourseModule,
  deleteCourseModule,
  courseAi,
  courseStructure,
  institutionExtractFile,
} from "../../lib/dictionary"

const institutionCoursesApi = {
  list: fetchInstitutionModules,
  get: fetchInstitutionModule,
  create: createCourseModule,
  update: updateCourseModule,
  remove: deleteCourseModule,
}

const institutionAiApi = courseAi("/api/institutions/modules")
const institutionStructureApi = courseStructure("/api/institutions/modules")

export default function InstitutionModuleEditor() {
  return (
    <CourseEditorPage
      courses={institutionCoursesApi}
      ai={institutionAiApi}
      extract={institutionExtractFile}
      structure={institutionStructureApi}
      basePath="/institution/modules"
      backLabel="Course modules"
    />
  )
}

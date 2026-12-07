/**
 * @file Newsletter posts: the student feed and the operator editor.
 *
 * @remarks
 * `fetchNews` is the signed-in student read and returns published posts only.
 * `fetchAdminNews` returns drafts too, which is why the two are separate
 * functions rather than one with a flag.
 *
 * Publishing is a field on the post, not a separate call: `createNewsPost` and
 * `updateNewsPost` both accept `published`, and the server stamps or clears
 * `publishedAt` accordingly.
 */
import { api } from "./auth"

/** Published newsletter posts for the signed-in student. */
export const fetchNews = () => api("/api/news")

/** Operator list, drafts included. */
export const fetchAdminNews = () => api("/api/news/admin")

export const createNewsPost = (payload) =>
  api("/api/news/admin", { method: "POST", body: JSON.stringify(payload) })

export const updateNewsPost = (id, patch) =>
  api(`/api/news/admin/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })

export const deleteNewsPost = (id) =>
  api(`/api/news/admin/${encodeURIComponent(id)}`, { method: "DELETE" })

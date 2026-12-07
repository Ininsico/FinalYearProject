/**
 * @file The role gate that protects the three consoles.
 *
 * Wraps `/dashboard`, `/institution` and `/admin` in `App.jsx`. Three states, in
 * order:
 *
 * 1. `loading` — render `LoadingScreen`, because the session has not resolved and
 *    guessing would flash the wrong thing
 * 2. no user — redirect to `/signin`
 * 3. the user's role is not in `roles` — redirect to **their own** home, not to
 *    an error page
 *
 * @remarks
 * The last branch is the one worth keeping: a student who types `/admin` should
 * land back in their dashboard, not on a 403. `homeForRole` supplies the target so
 * there is one mapping from role to console, shared by routing, the navbar and
 * this guard.
 *
 * `components/ProtectedRoute.jsx` is an earlier, unused variant of this idea. It
 * is kept for completeness; `App.jsx` uses this one.
 */
import { Navigate } from "react-router-dom"
import { useAuth } from "../lib/auth"
import LoadingScreen from "./LoadingScreen"

/** Where each role's home is, so a wrong-role visit lands somewhere sensible. */
const HOME = {
  student: "/dashboard",
  institution: "/institution",
  admin: "/admin",
}

export default function RequireRole({ roles, children }) {
  const { user, loading } = useAuth()

  if (loading) return <LoadingScreen label="Checking your session" />

  if (!user) return <Navigate to="/signin" replace />
  if (!roles.includes(user.role)) return <Navigate to={HOME[user.role] ?? "/"} replace />

  return children
}

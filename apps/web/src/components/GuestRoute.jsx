/**
 * @file The inverse of `RequireRole`: public-only routes.
 *
 * Wraps sign-in, sign-up, institution signup, forgot-password and reset-password.
 * While the session resolves it shows a loading screen; if a user is signed in it
 * sends them to their own console. Rendering the form to someone who is already
 * authenticated would only invite them to sign in twice.
 *
 * @remarks
 * `/auth/verify` is deliberately **not** wrapped: a signed-out user is exactly
 * who needs to activate an account.
 */
import { Navigate } from "react-router-dom"
import { useAuth } from "../lib/auth"
import LoadingScreen from "./LoadingScreen"

/** Where each role belongs, used to bounce signed-in users off the auth pages. */
const HOME = {
  student: "/dashboard",
  institution: "/institution",
  admin: "/admin",
}

export default function GuestRoute({ children }) {
  const { user, loading } = useAuth()
  if (loading) return <LoadingScreen label="Checking your session" />
  if (user) return <Navigate to={HOME[user.role] ?? "/"} replace />
  return children
}

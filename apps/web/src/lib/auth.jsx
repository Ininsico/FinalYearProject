/**
 * @file Session state and the HTTP client every authenticated call uses.
 *
 * @remarks
 * **`api()` is a small fetch wrapper with one trick**: on a `401` it rotates the
 * session once, then replays the original call. That is what lets the UI ignore
 * the 15-minute access-token lifetime entirely — a request that happens to land
 * after expiry succeeds anyway instead of bouncing the user to the sign-in page.
 *
 * Rotation is deduplicated (`refreshInFlight`) because several components mount
 * at once; without it, one page load could fire a dozen concurrent refreshes and
 * rotate the refresh token eleven times too many.
 *
 * `NO_RETRY` is the important exception. Credential submissions must never be
 * retried: a wrong password should read as a wrong password, not as "your session
 * expired" after a silent refresh, and a replay of signup could create a second
 * account attempt on a different error path.
 *
 * **The session is kept warm in the background.** While a user exists, a timer
 * rotates ahead of expiry every ten minutes and on focus/visibility change, so a
 * tab that sat idle overnight resumes without a visible sign-in.
 *
 * `AuthProvider` owns `{user, loading}` and the four verbs; every screen reads
 * them through `useAuth()`. `HOME_FOR_ROLE` is the single mapping from a role to
 * its console, used by routing, the navbar and every guard — so a new role only
 * needs adding in one place.
 */
import { createContext, useCallback, useContext, useEffect, useState } from "react"

const AuthContext = createContext(null)

/** Auth calls that must never trigger the silent-refresh retry. */
const NO_RETRY = [
  "/api/auth/login",
  "/api/auth/signup",
  "/api/auth/refresh",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/auth/resend-verification",
]

let refreshInFlight = null

/** Rotate the session once, deduplicated across concurrent callers. */
function refreshSession() {
  if (!refreshInFlight) {
    refreshInFlight = fetch("/api/auth/refresh", { method: "POST", credentials: "include" })
      .then((res) => res.ok)
      .catch(() => false)
      .finally(() => {
        refreshInFlight = null
      })
  }
  return refreshInFlight
}

export async function api(path, options = {}) {
  const { __retried, ...init } = options
  const res = await fetch(path, {
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    ...init,
  })

  // Expired 15-minute access token: rotate the session, then replay the call.
  // This never fires for credential submissions (login/signup/reset), so a
  // wrong password cannot be retried or masked.
  if (res.status === 401 && !__retried && !NO_RETRY.some((p) => path.includes(p))) {
    if (await refreshSession()) {
      return api(path, { ...init, __retried: true })
    }
  }

  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(data.error || "Request failed")
    err.status = res.status
    err.data = data
    throw err
  }
  return data
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    try {
      const data = await api("/api/auth/me")
      setUser(data.user)
    } catch {
      setUser(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  // Keep the session warm: rotate ahead of the 15-minute access-token expiry
  // while the tab is visible, and again whenever it regains focus.
  useEffect(() => {
    if (!user) return
    const tick = () => {
      if (!document.hidden) refreshSession()
    }
    const id = setInterval(tick, 10 * 60 * 1000)
    window.addEventListener("focus", tick)
    document.addEventListener("visibilitychange", tick)
    return () => {
      clearInterval(id)
      window.removeEventListener("focus", tick)
      document.removeEventListener("visibilitychange", tick)
    }
  }, [user])

  const signIn = useCallback(async (email, password) => {
    const data = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    })
    setUser(data.user)
    return data.user
  }, [])

  const signUp = useCallback(
    (payload) => api("/api/auth/signup", { method: "POST", body: JSON.stringify(payload) }),
    []
  )

  const signOut = useCallback(async () => {
    try { await api("/api/auth/logout", { method: "POST" }) } catch { /* ignore */ }
    setUser(null)
  }, [])

  return (
    <AuthContext.Provider value={{ user, loading, signIn, signUp, signOut, refresh }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider")
  return ctx
}

/** Where each role belongs, so routing never sends anyone to the wrong area. */
export const HOME_FOR_ROLE = {
  student: "/dashboard",
  institution: "/institution",
  admin: "/admin",
}

export function homeForRole(role) {
  return HOME_FOR_ROLE[role] ?? "/"
}

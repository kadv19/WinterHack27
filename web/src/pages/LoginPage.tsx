import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import type { Role } from "@shared/contract";
import { useAuth } from "../auth/AuthContext";
import { roleHome, roleLabel } from "../auth/role";
import { ROLES } from "@shared/contract";

export function LoginPage() {
  const { user, signIn, isMock } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>("volunteer");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to={roleHome(user.role)} replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const u = await signIn(email || `${role}@blanketrun.demo`, password || "demo-password", role);
      const from = (location.state as { from?: string } | null)?.from;
      navigate(from || roleHome(u.role), { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-sand-50 px-4 py-8">
      <div className="mx-auto flex min-h-[calc(100vh-4rem)] w-full max-w-md items-center">
        <div className="w-full">
          <div className="mb-8 text-center">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-700 text-white shadow-sm">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M4 8h16v4c0 4.4-3.6 8-8 8s-8-3.6-8-8V8z" fill="currentColor" opacity=".9"/>
                <path d="M4 14h16v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2z" fill="#f9b87c"/>
              </svg>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-brand-900">Blanket Run</h1>
            <p className="mt-1 text-sm text-slate-600">The dispatcher that heals itself.</p>
          </div>

          <div className="card">
            <h2 className="text-lg font-semibold text-brand-900">Sign in</h2>
            <p className="mt-1 text-sm text-slate-600">
              {isMock ? "Mock mode is on — pick a role to explore the app." : "Use your Blanket Run account."}
            </p>

            <form onSubmit={onSubmit} className="mt-5 space-y-4">
              {isMock && (
                <div>
                  <label className="label" htmlFor="role">Demo role</label>
                  <div className="grid grid-cols-2 gap-2">
                    {ROLES.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setRole(r)}
                        className={`min-h-[44px] rounded-xl border px-3 py-2 text-sm font-semibold transition ${
                          role === r
                            ? "border-brand-600 bg-brand-50 text-brand-800 ring-2 ring-brand-200"
                            : "border-sand-200 bg-white text-slate-700 hover:bg-sand-50"
                        }`}
                      >
                        {roleLabel(r)}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="label" htmlFor="email">Email</label>
                <input
                  id="email"
                  className="input"
                  type="email"
                  autoComplete="email"
                  placeholder={isMock ? `${role}@blanketrun.demo` : "you@example.org"}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <div>
                <label className="label" htmlFor="password">Password</label>
                <input
                  id="password"
                  className="input"
                  type="password"
                  autoComplete="current-password"
                  placeholder={isMock ? "Any password (mock)" : "Enter password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>

              {error && (
                <div className="rounded-xl border border-red-100 bg-red-50 px-3 py-2 text-sm text-red-800">
                  {error}
                </div>
              )}

              <button type="submit" disabled={busy} className="btn-primary w-full">
                {busy ? "Signing in..." : isMock ? `Enter as ${roleLabel(role)}` : "Sign in"}
              </button>
            </form>

            <p className="mt-4 text-center text-sm text-slate-600">
              No account?{" "}
              <Link to="/signup" className="font-semibold text-brand-700 underline decoration-brand-200 underline-offset-2">
                Sign up
              </Link>
            </p>
          </div>

          <p className="mt-4 text-center text-xs text-slate-600">
            Volunteer groups, shelters, and collection leads coordinate in one place.
          </p>
        </div>
      </div>
    </main>
  );
}

import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import type { Role } from "@shared/contract";
import { useAuth } from "../auth/AuthContext";
import { roleHome, roleLabel } from "../auth/role";
import { ROLES } from "@shared/contract";

const ROLE_BLURB: Record<Role, string> = {
  shelter: "Post needs",
  volunteer: "Drive a run",
  lead: "Log bundles",
  admin: "See the map",
};

function RoleGlyph({ role }: { role: Role }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.9,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (role) {
    case "shelter":
      return (
        <svg {...common}>
          <path d="M3 11.5 12 4l9 7.5" />
          <path d="M5.5 10v10h13V10" />
          <path d="M10 20v-5h4v5" />
        </svg>
      );
    case "volunteer":
      return (
        <svg {...common}>
          <path d="M5 17h14M7 17l1.6-6h6.8l1.6 6" />
          <circle cx="8" cy="17" r="1.6" />
          <circle cx="16" cy="17" r="1.6" />
        </svg>
      );
    case "lead":
      return (
        <svg {...common}>
          <path d="M3 9.5 12 4l9 5.5v5L12 20l-9-5.5v-5z" />
          <path d="m3 9.5 9 5.5 9-5.5M12 15v5" />
        </svg>
      );
    case "admin":
      return (
        <svg {...common}>
          <path d="M4 20h16" />
          <path d="M7 16V9m5 7V5m5 11v-7" />
        </svg>
      );
  }
}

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

  function quickFill(r: Role) {
    setRole(r);
    if (isMock) {
      setEmail(`${r}@blanketrun.demo`);
      setPassword("demo-password");
    }
  }

  return (
    <main className="hero-surface min-h-screen px-4 py-8">
      <div className="mx-auto flex min-h-[calc(100vh-4rem)] w-full max-w-md items-center">
        <div className="w-full">
          <header className="mb-8 text-center">
            <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-3xl bg-brand-700 text-white shadow-lift ring-1 ring-inset ring-white/10">
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M4 8h16v4c0 4.4-3.6 8-8 8s-8-3.6-8-8V8z" fill="currentColor" opacity=".9"/>
                <path d="M4 14h16v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2z" fill="#f9b87c"/>
              </svg>
            </div>
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-warm-700">
              Winter relief dispatch
            </p>
            <h1 className="mt-2 font-display text-3xl font-extrabold tracking-tight text-brand-900">
              Blanket Run
            </h1>
            <p className="mt-1.5 text-sm text-slate-600">The dispatcher that heals itself.</p>
          </header>

          <div className="rounded-3xl border border-sand-200 bg-white p-5 shadow-lift sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-bold text-brand-900">Sign in</h2>
                <p className="mt-1 text-sm text-slate-600">
                  {isMock ? "Mock mode is on — pick a role to explore the app." : "Use your Blanket Run account."}
                </p>
              </div>
              {isMock && (
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-warm-50 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-warm-800 ring-1 ring-inset ring-warm-200">
                  <span className="h-1.5 w-1.5 rounded-full bg-warm-500" aria-hidden="true" />
                  Demo
                </span>
              )}
            </div>

            <form onSubmit={onSubmit} className="mt-5 space-y-4">
              {isMock && (
                <fieldset>
                  <legend className="label">Demo role</legend>
                  <div className="grid grid-cols-2 gap-2">
                    {ROLES.map((r) => {
                      const selected = role === r;
                      return (
                        <button
                          key={r}
                          type="button"
                          onClick={() => quickFill(r)}
                          aria-pressed={selected}
                          className={`flex min-h-[52px] items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition ${
                            selected
                              ? "border-brand-700 bg-brand-700 text-white shadow-sm"
                              : "border-sand-200 bg-white text-brand-900 hover:border-brand-200 hover:bg-sand-50"
                          }`}
                        >
                          <span
                            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                              selected ? "bg-white/15 text-white" : "bg-sand-100 text-brand-800"
                            }`}
                          >
                            <RoleGlyph role={r} />
                          </span>
                          <span className="min-w-0">
                            <span className="block text-sm font-semibold leading-tight">{roleLabel(r)}</span>
                            <span className={`block text-[11px] leading-tight ${selected ? "text-white/75" : "text-slate-600"}`}>
                              {ROLE_BLURB[r]}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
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

              <button type="submit" disabled={busy} className="btn-primary min-h-[48px] w-full">
                {busy ? "Signing in..." : isMock ? `Enter as ${roleLabel(role)}` : "Sign in"}
              </button>
            </form>

            <ul className="mt-5 grid grid-cols-3 gap-2 border-t border-sand-100 pt-4 text-center text-[11px] font-semibold text-slate-600">
              <li>Atomic stock</li>
              <li>Reroute aware</li>
              <li>Voice + tap</li>
            </ul>

            <p className="mt-4 text-center text-sm text-slate-600">
              No account?{" "}
              <Link to="/signup" className="font-semibold text-brand-700 underline decoration-brand-200 underline-offset-2">
                Sign up
              </Link>
            </p>
          </div>

          <p className="mt-5 text-center text-xs text-slate-600">
            Volunteer groups, shelters, and collection leads coordinate in one place.
          </p>
        </div>
      </div>
    </main>
  );
}

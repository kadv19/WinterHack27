import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";

export function SignUpPage() {
  const { signUp, isMock } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await signUp(email, password);
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign up.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-sand-50 px-4 py-8">
      <div className="mx-auto flex min-h-[calc(100vh-4rem)] w-full max-w-md items-center">
        <div className="w-full card">
          <h1 className="text-xl font-bold text-brand-900">Create account</h1>
          <p className="mt-1 text-sm text-slate-600">
            {isMock
              ? "Mock mode: sign-up is not required. You can sign in directly."
              : "Sign up with your email. An admin will assign your role."}
          </p>

          {done ? (
            <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-4 text-sm text-emerald-900">
              <p className="font-semibold">Account created.</p>
              <p className="mt-1">Check your email for confirmation, then sign in. An admin must add you to the right role group.</p>
              <Link to="/login" className="btn-primary mt-4 w-full">Go to sign in</Link>
            </div>
          ) : (
            <form onSubmit={onSubmit} className="mt-5 space-y-4">
              <div>
                <label className="label" htmlFor="email">Email</label>
                <input id="email" className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required={!isMock} />
              </div>
              <div>
                <label className="label" htmlFor="password">Password</label>
                <input id="password" className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required={!isMock} />
              </div>
              {error && <div className="rounded-xl border border-red-100 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</div>}
              <button type="submit" disabled={busy} className="btn-primary w-full">{busy ? "Creating account..." : "Sign up"}</button>
            </form>
          )}

          <p className="mt-4 text-center text-sm text-slate-600">
            Already have an account? <Link to="/login" className="font-semibold text-brand-700 underline decoration-brand-200 underline-offset-2">Sign in</Link>
          </p>
        </div>
      </div>
    </main>
  );
}

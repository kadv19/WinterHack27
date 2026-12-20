import { Link } from "react-router-dom";

export function NotFoundPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-sand-50 px-4">
      <div className="card max-w-md text-center">
        <h1 className="text-xl font-bold text-brand-900">Page not found</h1>
        <p className="mt-2 text-sm text-slate-600">The page you’re looking for doesn’t exist.</p>
        <Link to="/" className="btn-primary mt-4">Go home</Link>
      </div>
    </main>
  );
}

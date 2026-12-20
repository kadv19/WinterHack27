import { NavLink, Outlet } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { roleLabel } from "../auth/role";
import { navForRole } from "./nav";
import { DemoPanel } from "../components/DemoPanel";
import { InstallPrompt } from "../components/InstallPrompt";

function Icon({ name }: { name: "home" | "map" | "list" | "stats" }) {
  const common = { width: 22, height: 22, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  if (name === "home") return <svg {...common}><path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.8V21h13V9.8"/></svg>;
  if (name === "map") return <svg {...common}><path d="M9 18 3 20V6l6-2 6 2 6-2v14l-6 2-6-2z"/><path d="M9 4v14M15 6v14"/></svg>;
  if (name === "stats") return <svg {...common}><path d="M4 20h16"/><path d="M7 16V9m5 7V5m5 11v-7"/></svg>;
  return <svg {...common}><path d="M8 6h13M8 12h13M8 18h13"/><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>;
}

export function AppShell() {
  const { user, signOut } = useAuth();
  if (!user) return null;
  const nav = navForRole(user.role);

  return (
    <div className="min-h-screen bg-sand-50 text-brand-900">
      <div className="mx-auto flex min-h-screen w-full max-w-6xl flex-col">
        <header className="sticky top-0 z-30 border-b border-sand-200/80 bg-sand-50/95 backdrop-blur">
          <div className="flex min-h-[60px] items-center justify-between gap-3 px-4 py-2">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-700 text-white shadow-sm">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path d="M4 8h16v4c0 4.4-3.6 8-8 8s-8-3.6-8-8V8z" fill="currentColor" opacity=".9"/>
                  <path d="M4 14h16v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2z" fill="#f9b87c"/>
                </svg>
              </div>
              <div>
                <p className="whitespace-nowrap text-sm font-bold leading-tight tracking-tight text-brand-900">Blanket Run</p>
                <p className="hidden text-[11px] text-slate-600 sm:block">The dispatcher that heals itself</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <nav className="hidden items-center gap-1 md:flex" aria-label="Primary desktop">
                {nav.map((item) => (
                  <NavLink
                    key={`desktop-${item.to}-${item.label}`}
                    to={item.to}
                    end={item.to === "/admin" || item.to === "/lead" || item.to === "/shelter" || item.to === "/volunteer"}
                    className={({ isActive }) =>
                      `inline-flex min-h-[44px] items-center rounded-xl px-3 text-sm font-semibold transition ${
                        isActive ? "bg-brand-50 text-brand-800" : "text-slate-600 hover:bg-sand-100 hover:text-brand-900"
                      }`
                    }
                  >
                    {item.label}
                  </NavLink>
                ))}
              </nav>
              <span className="inline-flex items-center whitespace-nowrap rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-brand-800 ring-1 ring-inset ring-brand-200">
                {roleLabel(user.role)}
              </span>
              <button
                onClick={() => void signOut()}
                className="inline-flex min-h-[44px] items-center whitespace-nowrap rounded-xl px-2 py-2 text-sm font-medium text-slate-600 hover:bg-sand-100 hover:text-brand-900 sm:px-3"
              >
                Sign out
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 px-4 pb-24 pt-4 md:pb-8">
          <InstallPrompt />
          <Outlet />
        </main>

        <DemoPanel />

        <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-sand-200 bg-white/95 backdrop-blur md:hidden" aria-label="Primary">
          <div
            className={`mx-auto grid max-w-lg ${nav.length >= 3 ? "grid-cols-3" : "grid-cols-2"} gap-1 px-4 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]`}
          >
            {nav.map((item) => (
              <NavLink
                key={`${item.to}-${item.label}`}
                to={item.to}
                end={item.to === "/admin" || item.to === "/lead" || item.to === "/shelter" || item.to === "/volunteer"}
                className={({ isActive }) =>
                  `flex min-h-[52px] flex-col items-center justify-center rounded-xl px-2 py-1 text-xs font-medium transition ${
                    isActive ? "bg-brand-50 text-brand-800" : "text-slate-600 hover:bg-sand-50"
                  }`
                }
              >
                <Icon name={item.icon} />
                <span className="mt-1">{item.label}</span>
              </NavLink>
            ))}
          </div>
        </nav>
      </div>
    </div>
  );
}

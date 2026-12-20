import { NavLink, Outlet } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { roleLabel } from "../auth/role";
import { navForRole } from "./nav";
import { DemoPanel } from "../components/DemoPanel";
import { InstallPrompt } from "../components/InstallPrompt";
import { TourButton, TourHost } from "../components/TourHost";

function Icon({ name }: { name: "home" | "map" | "list" | "stats" }) {
  const common = { width: 22, height: 22, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  if (name === "home") return <svg {...common}><path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.8V21h13V9.8"/></svg>;
  if (name === "map") return <svg {...common}><path d="M9 18 3 20V6l6-2 6 2 6-2v14l-6 2-6-2z"/><path d="M9 4v14M15 6v14"/></svg>;
  if (name === "stats") return <svg {...common}><path d="M4 20h16"/><path d="M7 16V9m5 7V5m5 11v-7"/></svg>;
  return <svg {...common}><path d="M8 6h13M8 12h13M8 18h13"/><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>;
}

const ROLE_DOT: Record<string, string> = {
  shelter: "bg-warm-500",
  volunteer: "bg-brand-500",
  lead: "bg-emerald-500",
  admin: "bg-violet-500",
};

function isRootNav(to: string): boolean {
  return to === "/admin" || to === "/lead" || to === "/shelter" || to === "/volunteer";
}

export function AppShell() {
  const { user, signOut } = useAuth();
  if (!user) return null;
  const nav = navForRole(user.role);

  return (
    <div className="min-h-screen bg-sand-50 text-brand-900">
      <TourHost role={user.role} />
      <div className="mx-auto flex min-h-screen w-full max-w-6xl flex-col">
        <header className="sticky top-0 z-30 border-b border-sand-200/80 bg-sand-50/90 backdrop-blur-md">
          <div className="flex min-h-[64px] items-center justify-between gap-3 px-4 py-2">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-brand-700 text-white shadow-card ring-1 ring-inset ring-white/10">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path d="M4 8h16v4c0 4.4-3.6 8-8 8s-8-3.6-8-8V8z" fill="currentColor" opacity=".9"/>
                  <path d="M4 14h16v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2z" fill="#f9b87c"/>
                </svg>
              </div>
              <div>
                <p className="whitespace-nowrap font-display text-[15px] font-bold leading-tight tracking-tight text-brand-900">Blanket Run</p>
                <p className="hidden text-[11px] text-slate-600 sm:block">The dispatcher that heals itself</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <nav className="hidden items-center gap-1 rounded-2xl border border-sand-200/80 bg-white/70 p-1 shadow-sm md:flex" aria-label="Primary desktop">
                {nav.map((item) => (
                  <NavLink
                    key={`desktop-${item.to}-${item.label}`}
                    to={item.to}
                    end={isRootNav(item.to)}
                    className={({ isActive }) =>
                      `relative inline-flex min-h-[40px] items-center rounded-xl px-3 text-sm font-semibold transition ${
                        isActive
                          ? "bg-brand-700 text-white shadow-sm"
                          : "text-slate-600 hover:bg-sand-100 hover:text-brand-900"
                      }`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <span className={`mr-2 h-1.5 w-1.5 rounded-full ${isActive ? "bg-warm-400" : "bg-sand-200"}`} aria-hidden="true" />
                        {item.label}
                      </>
                    )}
                  </NavLink>
                ))}
              </nav>
              <TourButton className="btn-secondary inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap px-2.5 py-2 text-sm max-sm:gap-0 max-sm:px-2 max-sm:text-[0px]" />
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-sand-200 bg-white px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-brand-800 shadow-sm">
                <span className={`h-1.5 w-1.5 rounded-full ${ROLE_DOT[user.role] ?? "bg-brand-500"}`} aria-hidden="true" />
                {roleLabel(user.role)}
              </span>
              <button
                onClick={() => void signOut()}
                className="inline-flex min-h-[44px] items-center whitespace-nowrap rounded-xl px-2 py-2 text-sm font-medium text-slate-600 transition hover:bg-sand-100 hover:text-brand-900 sm:px-3"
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
                end={isRootNav(item.to)}
                className={({ isActive }) =>
                  `relative flex min-h-[52px] flex-col items-center justify-center rounded-xl px-2 py-1 text-xs font-medium transition ${
                    isActive ? "bg-brand-50 text-brand-800" : "text-slate-600 hover:bg-sand-50"
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    {isActive && <span className="absolute top-0 h-0.5 w-6 rounded-full bg-warm-500" aria-hidden="true" />}
                    <Icon name={item.icon} />
                    <span className="mt-1">{item.label}</span>
                  </>
                )}
              </NavLink>
            ))}
          </div>
        </nav>
      </div>
    </div>
  );
}

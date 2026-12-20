import { useEffect, useState } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

const DISMISS_KEY = "blanket_run_install_dismissed_v1";

function wasDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const media = typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches;
  return media || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/**
 * PWA install prompt. The browser fires `beforeinstallprompt` when the app
 * meets installability criteria (manifest + icons + service worker); we show a
 * small in-app banner with Install / Not now buttons and honor dismissal.
 */
export function InstallPrompt() {
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState(wasDismissed);
  const [installed, setInstalled] = useState(isStandalone);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setPromptEvent(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setPromptEvent(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (dismissed || installed || !promptEvent) return null;

  async function install() {
    if (!promptEvent || busy) return;
    setBusy(true);
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice.outcome === "accepted") setInstalled(true);
      else setDismissed(true);
    } catch {
      setDismissed(true);
    } finally {
      setPromptEvent(null);
      setBusy(false);
    }
  }

  function notNow() {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // Storage may be blocked; dismissing for this session is enough.
    }
  }

  return (
    <section
      aria-label="Install Blanket Run"
      className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-brand-200 bg-brand-50 px-3 py-2 sm:px-4 sm:py-3"
    >
      <div className="min-w-0 flex-1">
        <p className="whitespace-nowrap text-sm font-semibold text-brand-900">Install Blanket Run</p>
        <p className="hidden text-sm text-brand-800 sm:block">
          Add it to your home screen for faster access on the night shift.
        </p>
      </div>
      <div className="flex shrink-0 gap-2">
        <button
          type="button"
          aria-label="Install Blanket Run"
          className="btn-primary min-h-[44px] px-3 py-2 text-sm"
          onClick={() => void install()}
          disabled={busy}
        >
          {busy ? "Opening..." : "Install"}
        </button>
        <button
          type="button"
          className="btn-secondary min-h-[44px] px-3 py-2 text-sm"
          onClick={notNow}
        >
          Not now
        </button>
      </div>
    </section>
  );
}

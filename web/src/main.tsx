import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { configureAmplify } from "./auth/amplify";
import { setAuthTokenProvider } from "./api";
import { fetchAuthSession } from "aws-amplify/auth";
import { isMockMode } from "./auth/amplify";
import { applyDemoModeClass } from "./lib/demo";

// Configure Amplify early (no-op safe if outputs/env missing).
void configureAmplify();
applyDemoModeClass();

// Provide ID token for real API calls. In mock mode api.ts bypasses network.
setAuthTokenProvider(() => {
  // Token is pulled lazily by API in real mode via Amplify session when needed.
  // We keep a sync provider returning null here; api.ts will still work in mock mode.
  // For real mode, AuthContext sets token in memory and pages call after sign-in;
  // this provider is a fallback.
  void fetchAuthSession; // keep import (used by AuthContext)
  return (globalThis as unknown as { __blanketRunToken?: string | null }).__blanketRunToken ?? null;
});

// Keep token in sync from AuthContext by listening to a custom event.
window.addEventListener("blanket-run-token", (e) => {
  const detail = (e as CustomEvent<string | null>).detail;
  (globalThis as unknown as { __blanketRunToken?: string | null }).__blanketRunToken = detail ?? null;
  if (isMockMode()) {
    (globalThis as unknown as { __blanketRunToken?: string | null }).__blanketRunToken = "mock-id-token";
  }
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

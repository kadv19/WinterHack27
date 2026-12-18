import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { ToastViewport } from "./Toast";
import { ConflictError } from "../api/types";

export type ToastTone = "success" | "error" | "info" | "warning";
export interface ToastItem {
  id: string;
  tone: ToastTone;
  title: string;
  message?: string;
}

interface ToastContextValue {
  push: (toast: Omit<ToastItem, "id">) => void;
  notifyError: (err: unknown, fallback?: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback((toast: Omit<ToastItem, "id">) => {
    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
    window.setTimeout(() => dismiss(id), 4200);
  }, [dismiss]);

  const notifyError = useCallback((err: unknown, fallback = "Something went wrong") => {
    if (err instanceof ConflictError) {
      const suggestion = typeof err.suggestion === "string" ? err.suggestion : undefined;
      push({ tone: "warning", title: "Conflict: refreshed needed", message: suggestion ? `${err.message} ${suggestion}` : err.message });
      return;
    }
    push({ tone: "error", title: "Error", message: err instanceof Error ? err.message : fallback });
  }, [push]);

  const value = useMemo(() => ({ push, notifyError }), [push, notifyError]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <ToastViewport toasts={toasts} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}

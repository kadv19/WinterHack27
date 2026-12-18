import type { DecisionOptionId, Locale } from "@shared/contract";
import { t } from "../i18n";
import { parsedItemWord } from "./reroute";

export interface RerouteHistoryEntry {
  decisionId: string;
  outcome: "DECIDED" | "TIMEOUT";
  option: DecisionOptionId;
  qty: number;
  itemKey: string;
  shelterName?: string;
  hubName?: string;
  at: number;
}

const HISTORY_KEY = "blanket_run_reroute_history_v1";
const MAX_ENTRIES = 10;

function isEntry(value: unknown): value is RerouteHistoryEntry {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.decisionId === "string" &&
    (v.outcome === "DECIDED" || v.outcome === "TIMEOUT") &&
    (v.option === "A" || v.option === "B" || v.option === "C") &&
    typeof v.qty === "number" &&
    typeof v.itemKey === "string" &&
    typeof v.at === "number"
  );
}

export function getRerouteHistory(): RerouteHistoryEntry[] {
  try {
    const raw = sessionStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isEntry).slice(0, MAX_ENTRIES);
  } catch {
    return [];
  }
}

export function recordRerouteOutcome(entry: RerouteHistoryEntry): RerouteHistoryEntry[] {
  const previous = getRerouteHistory().filter((item) => item.decisionId !== entry.decisionId);
  const next = [entry, ...previous].slice(0, MAX_ENTRIES);
  try {
    sessionStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    // ignore storage failures
  }
  return next;
}

export function historyEntrySummary(locale: Locale, entry: RerouteHistoryEntry): string {
  const itemPlural = parsedItemWord(locale, entry.itemKey, entry.qty);
  if (entry.option === "B") {
    return t(locale, "historyOutcomeReturn", {
      qty: entry.qty,
      itemPlural,
      destination: entry.hubName ?? "Central Hub",
    });
  }
  return t(locale, "historyOutcomeTo", {
    qty: entry.qty,
    itemPlural,
    destination: entry.shelterName ?? "another shelter",
  });
}

export function historyStripText(locale: Locale, history: RerouteHistoryEntry[]): string {
  const last = history[0];
  if (!last) return t(locale, "historyNone");
  const summary = historyEntrySummary(locale, last);
  if (last.outcome === "TIMEOUT") {
    return t(locale, "historyTimeout", { summary });
  }
  return t(locale, "historyLast", { summary });
}

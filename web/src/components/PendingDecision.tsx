import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  Decision,
  DecisionOption,
  DecisionOptionId,
  Locale,
  RerouteDecisionRequest,
} from "@shared/contract";
import { api, ConflictError } from "../api";
import type { MockOptions } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { useCountdown } from "../hooks/useCountdown";
import { usePoll } from "../hooks/usePoll";
import { getStoredLocale, setStoredLocale, t, matchVoiceOption } from "../i18n";
import { speak, SpeechListener, stopSpeaking } from "../lib/speech";
import { findLocation, getPoints, getShelters, shortLocationId } from "../lib/locations";
import type { LatLng } from "../lib/geo";
import {
  buildSpokenPrompt,
  findOption,
  formatDistanceEta,
  optionDestinationId,
  optionDestinationName,
  optionQty,
  optionTitle,
  originalShelterName,
  parsedItemWord,
} from "../lib/reroute";
import {
  historyEntrySummary,
  recordRerouteOutcome,
  type RerouteHistoryEntry,
} from "../lib/rerouteHistory";
import { expireMockDecision } from "../mock/mockApi";
import { isDemoMode } from "../lib/demo";
import { LazyMapView as MapView, type MapMarker, type MapRoute } from "./LazyMapView";

const DECISION_WINDOW_MS = 90_000;

type Phase = "idle" | "submitting" | "confirmed" | "timeout";
type MockSubmitMode = "normal" | "conflict" | "network";

interface ConfirmedState {
  option: DecisionOption;
  qty: number;
  chosenShelterId?: string;
}

export interface PendingDecisionProps {
  decision: Decision;
  pickupPointId?: string;
  driverPosition?: LatLng | null;
  onResolved: () => void;
  onRequestRefresh: () => Promise<void> | void;
}

function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `idem_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function sameRequestBody(a: RerouteDecisionRequest, b: RerouteDecisionRequest): boolean {
  return a.option === b.option && a.shelterId === b.shelterId && a.qty === b.qty;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function PendingDecision({
  decision,
  pickupPointId,
  driverPosition = null,
  onResolved,
  onRequestRefresh,
}: PendingDecisionProps) {
  const { isMock } = useAuth();
  const [locale, setLocale] = useState<Locale>(() => getStoredLocale());
  const [phase, setPhase] = useState<Phase>("idle");
  const phaseRef = useRef<Phase>("idle");
  const resolvedRef = useRef(false);
  const didTimeoutRef = useRef(false);
  const voiceCommandLockRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);
  const listenerRef = useRef<SpeechListener | null>(null);
  const recommendedRef = useRef<HTMLButtonElement | null>(null);
  const cSelectRef = useRef<HTMLSelectElement | null>(null);

  const [networkError, setNetworkError] = useState(false);
  const [showCForm, setShowCForm] = useState(false);
  const [cShelterId, setCShelterId] = useState("");
  const [cQty, setCQty] = useState(0);
  const [confirmed, setConfirmed] = useState<ConfirmedState | null>(null);
  const [transcript, setTranscript] = useState("");
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [voiceAvailable, setVoiceAvailable] = useState(false);
  const [voiceRunNonce, setVoiceRunNonce] = useState(0);
  const [mockMode, setMockMode] = useState<MockSubmitMode>("normal");
  const mockModeRef = useRef<MockSubmitMode>("normal");
  const [mockExpired, setMockExpired] = useState(false);

  const submitAttemptRef = useRef<{
    body: RerouteDecisionRequest;
    key: string;
  } | null>(null);
  const performSubmitRef = useRef<
    (body: RerouteDecisionRequest, opts?: { auto?: boolean }) => Promise<void>
  >(async () => undefined);

  const updatePhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const updateMockMode = useCallback((next: MockSubmitMode) => {
    mockModeRef.current = next;
    setMockMode(next);
  }, []);

  const recommendedOption = useMemo(
    () => findOption(decision, decision.recommendation) ?? decision.options[0],
    [decision],
  );

  const prompt = useMemo(() => buildSpokenPrompt(locale, decision), [locale, decision]);
  const effectiveExpiresAt = mockExpired ? 1 : decision.expiresAt;
  const countdown = useCountdown(effectiveExpiresAt);

  const needsQ = usePoll(() => api.listNeeds({}), 15_000);

  const shelterChoices = useMemo(() => {
    const needs = needsQ.data?.needs ?? [];
    const unmet = new Map<string, number>();
    for (const need of needs) {
      if (need.itemKey !== decision.itemKey) continue;
      const remaining = Math.max(0, need.qtyNeeded - need.qtyAllocated);
      if (remaining > 0) unmet.set(need.shelterId, (unmet.get(need.shelterId) ?? 0) + remaining);
    }
    const byId = new Map<string, { id: string; name: string }>();
    for (const shelter of getShelters()) {
      if (shelter.id !== decision.shelterId) byId.set(shelter.id, { id: shelter.id, name: shelter.name });
    }
    for (const need of needs) {
      if (need.shelterId === decision.shelterId || byId.has(need.shelterId)) continue;
      byId.set(need.shelterId, {
        id: need.shelterId,
        name: `Shelter ${shortLocationId(need.shelterId)}`,
      });
    }
    return Array.from(byId.values())
      .map((shelter) => {
        const needQty = unmet.get(shelter.id) ?? 0;
        return {
          ...shelter,
          unmet: needQty,
          label:
            needQty > 0
              ? `${shelter.name} — ${t(locale, "shelterNeeds", { qty: needQty })}`
              : `${shelter.name} — ${t(locale, "noListedNeed")}`,
        };
      })
      .sort((a, b) => b.unmet - a.unmet);
  }, [decision.itemKey, decision.shelterId, locale, needsQ.data]);

  const orderedOptions = useMemo(
    () =>
      (["A", "B", "C"] as const)
        .map((id) => findOption(decision, id))
        .filter((option): option is DecisionOption => !!option),
    [decision],
  );

  const finishResolved = useCallback(() => {
    if (resolvedRef.current) return;
    resolvedRef.current = true;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    listenerRef.current?.stop();
    stopSpeaking();
    onResolved();
  }, [onResolved]);

  const scheduleClose = useCallback(
    (outcome: "DECIDED" | "TIMEOUT") => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
      const reduced = prefersReducedMotion();
      const base = outcome === "DECIDED" ? 1_900 : 2_800;
      closeTimerRef.current = window.setTimeout(finishResolved, reduced ? base + 600 : base);
    },
    [finishResolved],
  );

  const recordHistory = useCallback(
    (
      outcome: "DECIDED" | "TIMEOUT",
      option: DecisionOption,
      qty: number,
      chosenShelterId?: string,
    ) => {
      const destination = optionDestinationName(option, chosenShelterId);
      const entry: RerouteHistoryEntry = {
        decisionId: decision.decisionId,
        outcome,
        option: option.id,
        qty,
        itemKey: decision.itemKey,
        shelterName: option.kind === "HUB" ? undefined : destination,
        hubName: option.kind === "HUB" ? destination : undefined,
        at: Date.now(),
      };
      recordRerouteOutcome(entry);
    },
    [decision],
  );

  const handleTimeoutApplied = useCallback(async () => {
    if (resolvedRef.current) return;
    listenerRef.current?.stop();
    setListening(false);
    setSpeaking(false);
    stopSpeaking();
    if (recommendedOption) {
      const qty = optionQty(decision, recommendedOption);
      const shelterId =
        recommendedOption.kind === "HUB" ? undefined : recommendedOption.shelterId;
      recordHistory("TIMEOUT", recommendedOption, qty, shelterId);
    }
    updatePhase("timeout");
    try {
      await onRequestRefresh();
    } catch {
      // Refresh is best-effort; polling will catch up.
    }
    scheduleClose("TIMEOUT");
  }, [decision, onRequestRefresh, recommendedOption, recordHistory, scheduleClose, updatePhase]);

  const performSubmit = useCallback(
    async (body: RerouteDecisionRequest, opts?: { auto?: boolean }) => {
      if (resolvedRef.current) return;
      if (phaseRef.current === "submitting") return;
      phaseRef.current = "submitting";
      setPhase("submitting");
      setNetworkError(false);
      listenerRef.current?.stop();
      setListening(false);
      setSpeaking(false);
      stopSpeaking();

      const existing = submitAttemptRef.current;
      let key: string;
      if (existing && sameRequestBody(existing.body, body)) {
        key = existing.key;
      } else {
        key = newIdempotencyKey();
        submitAttemptRef.current = { body, key };
      }

      const isAuto = opts?.auto === true;
      const mockOptions: MockOptions | undefined =
        isMock && !isAuto
          ? {
              simulateConflict: mockModeRef.current === "conflict" ? true : undefined,
              simulateNetworkError: mockModeRef.current === "network" ? true : undefined,
            }
          : undefined;

      try {
        const result = await api.submitDecision(decision.allocationId, body, mockOptions, key);
        if (resolvedRef.current) return;
        const option = findOption(decision, body.option) ?? decision.options[0];
        if (!option) throw new Error("No decision option");
        const chosenShelterId =
          body.option === "C"
            ? body.shelterId
            : option.kind === "SHELTER"
              ? option.shelterId
              : undefined;
        const qty =
          body.option === "C" ? (body.qty ?? decision.surplusQty) : optionQty(decision, option);
        recordHistory("DECIDED", option, qty, chosenShelterId);
        setConfirmed({ option, qty, chosenShelterId });
        void result;
        updatePhase("confirmed");
        scheduleClose("DECIDED");
      } catch (err) {
        if (resolvedRef.current) return;
        if (err instanceof ConflictError) {
          await handleTimeoutApplied();
        } else {
          if (isMock && mockModeRef.current === "network") updateMockMode("normal");
          updatePhase("idle");
          setNetworkError(true);
        }
      }
    },
    [decision, handleTimeoutApplied, isMock, recordHistory, scheduleClose, updateMockMode, updatePhase],
  );

  performSubmitRef.current = performSubmit;

  // Auto-pick the recommended option when the 90 second window expires.
  useEffect(() => {
    if (!countdown.expired) return;
    if (phaseRef.current !== "idle" || resolvedRef.current || didTimeoutRef.current) return;
    didTimeoutRef.current = true;
    const recommended = recommendedOption;
    if (!recommended) return;
    const needsInput =
      recommended.kind === "MANUAL" ||
      recommended.id === "C" ||
      (recommended.requiresInput?.length ?? 0) > 0;
    if (needsInput) {
      void handleTimeoutApplied();
      return;
    }
    void performSubmitRef.current(
      { decisionId: decision.decisionId, option: recommended.id },
      { auto: true },
    );
  }, [countdown.expired, decision.decisionId, handleTimeoutApplied, recommendedOption]);

  // Speak the prompt, then start listening. Toggling language or replay restarts both.
  useEffect(() => {
    const listener = new SpeechListener();
    listenerRef.current = listener;
    voiceCommandLockRef.current = false;
    setTranscript("");
    setListening(false);
    setSpeaking(false);

    if (phaseRef.current !== "idle" || resolvedRef.current) {
      return () => {
        listener.stop();
      };
    }
    if (!listener.supported) {
      setVoiceAvailable(false);
      return () => {
        listener.stop();
      };
    }

    setVoiceAvailable(true);
    setSpeaking(true);
    let cancelled = false;

    void speak(prompt, locale).then(() => {
      if (cancelled || resolvedRef.current || phaseRef.current !== "idle") return;
      setSpeaking(false);
      listener.start(locale, {
        onTranscript: (text) => {
          if (cancelled || resolvedRef.current || phaseRef.current !== "idle") return;
          setTranscript(text);
          const option = matchVoiceOption(text);
          if (!option || voiceCommandLockRef.current) return;
          voiceCommandLockRef.current = true;
          listener.stop();
          setListening(false);
          if (option === "C") {
            setShowCForm(true);
            window.setTimeout(() => {
              cSelectRef.current?.focus();
              voiceCommandLockRef.current = false;
            }, 400);
          } else {
            void performSubmitRef.current({
              decisionId: decision.decisionId,
              option,
            });
          }
        },
        onListeningChange: (isListening) => {
          if (!cancelled) setListening(isListening);
        },
        onUnavailable: () => {
          if (cancelled) return;
          setVoiceAvailable(false);
          setListening(false);
          setSpeaking(false);
          setTranscript("");
          listener.stop();
        },
      });
    });

    return () => {
      cancelled = true;
      listener.stop();
      stopSpeaking();
    };
  }, [decision.decisionId, locale, prompt, voiceRunNonce]);

  // Pre-focus the recommended option card.
  useEffect(() => {
    const id = window.setTimeout(() => {
      recommendedRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(id);
  }, [decision.decisionId]);

  useEffect(() => {
    if (!showCForm) return;
    const id = window.setTimeout(() => cSelectRef.current?.focus(), 40);
    return () => window.clearTimeout(id);
  }, [showCForm]);

  useEffect(
    () => () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
      listenerRef.current?.stop();
      stopSpeaking();
    },
    [],
  );

  function changeLocale(next: Locale) {
    if (next === locale) return;
    setStoredLocale(next);
    setLocale(next);
    setTranscript("");
    voiceCommandLockRef.current = false;
  }

  function handleOptionClick(option: DecisionOption) {
    if (phaseRef.current !== "idle") return;
    if (option.kind === "MANUAL" || option.id === "C") {
      setShowCForm(true);
      return;
    }
    void performSubmit({ decisionId: decision.decisionId, option: option.id });
  }

  function submitOptionC() {
    if (!cShelterId || cQty < 1 || cQty > decision.surplusQty) return;
    void performSubmit({
      decisionId: decision.decisionId,
      option: "C",
      shelterId: cShelterId,
      qty: cQty,
    });
  }

  function retryLastSubmit() {
    const attempt = submitAttemptRef.current;
    if (!attempt) return;
    void performSubmit(attempt.body);
  }

  function clampCQty(value: number): number {
    if (Number.isNaN(value)) return 0;
    return Math.min(decision.surplusQty, Math.max(0, Math.round(value)));
  }

  const progress = Math.max(
    0,
    Math.min(1, countdown.remainingMs / DECISION_WINDOW_MS),
  );
  const countdownText = countdown.expired
    ? t(locale, "autoPicking")
    : t(locale, "autoPickIn", { n: Math.max(1, Math.ceil(countdown.remainingMs / 1000)) });

  const headlineItem = parsedItemWord(locale, decision.itemKey, 2);
  const affectedItem = parsedItemWord(locale, decision.itemKey, decision.surplusQty);

  const timeoutSummary = useMemo(() => {
    if (!recommendedOption || phase !== "timeout") return "";
    const qty = optionQty(decision, recommendedOption);
    const destination = optionDestinationName(recommendedOption, recommendedOption.shelterId);
    return historyEntrySummary(locale, {
      decisionId: decision.decisionId,
      outcome: "TIMEOUT",
      option: recommendedOption.id,
      qty,
      itemKey: decision.itemKey,
      shelterName: recommendedOption.kind === "HUB" ? undefined : destination,
      hubName: recommendedOption.kind === "HUB" ? destination : undefined,
      at: Date.now(),
    });
  }, [decision, locale, phase, recommendedOption]);

  const confirmationMarkers = useMemo<MapMarker[]>(() => {
    if (!confirmed) return [];
    const markers: MapMarker[] = [];
    const pickup = findLocation(pickupPointId) ?? getPoints()[0];
    const destId = optionDestinationId(confirmed.option, confirmed.chosenShelterId);
    const destination = findLocation(destId);
    if (pickup) {
      markers.push({
        id: `reroute-pickup-${pickup.id}`,
        kind: "point",
        lat: pickup.lat,
        lng: pickup.lng,
        label: pickup.name,
      });
    }
    if (destination) {
      markers.push({
        id: `reroute-destination-${destination.id}`,
        kind: confirmed.option.kind === "HUB" ? "hub" : "shelter",
        lat: destination.lat,
        lng: destination.lng,
        label: optionDestinationName(confirmed.option, confirmed.chosenShelterId),
      });
    }
    if (driverPosition) {
      markers.push({
        id: "reroute-driver",
        kind: "driver",
        lat: driverPosition.lat,
        lng: driverPosition.lng,
        label: t(locale, "youLabel"),
      });
    }
    return markers;
  }, [confirmed, driverPosition, pickupPointId]);

  const confirmationRoute = useMemo<MapRoute | undefined>(() => {
    if (!confirmed) return undefined;
    const pickup = findLocation(pickupPointId) ?? getPoints()[0];
    const destId = optionDestinationId(confirmed.option, confirmed.chosenShelterId);
    const destination = findLocation(destId);
    if (!destination) return undefined;
    const start = driverPosition ?? (pickup ? { lat: pickup.lat, lng: pickup.lng } : undefined);
    if (!start) return undefined;
    return {
      coordinates: [
        [start.lng, start.lat],
        [destination.lng, destination.lat],
      ],
    };
  }, [confirmed, driverPosition, pickupPointId]);

  const showChoices = phase === "idle" || phase === "submitting";

  return (
    <div
      data-tour="reroute-card"
      className="fixed inset-0 z-[70] overflow-y-auto bg-sand-50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reroute-headline"
    >
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col gap-4 px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))] sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-bold uppercase tracking-wider text-warm-800">
            {t(locale, "dialogTitle")}
          </p>
          <div
            role="group"
            aria-label={t(locale, "languageLabel")}
            className="flex rounded-xl border border-sand-200 bg-white p-1"
          >
            <button
              type="button"
              aria-pressed={locale === "en-IN"}
              onClick={() => changeLocale("en-IN")}
              className={`min-h-[44px] rounded-lg px-3 text-xs font-semibold ${
                locale === "en-IN"
                  ? "bg-brand-700 text-white"
                  : "text-brand-800 hover:bg-brand-50"
              }`}
            >
              {t(locale, "localeEn")}
            </button>
            <button
              type="button"
              aria-pressed={locale === "hi-IN"}
              onClick={() => changeLocale("hi-IN")}
              className={`min-h-[44px] rounded-lg px-3 text-xs font-semibold ${
                locale === "hi-IN"
                  ? "bg-brand-700 text-white"
                  : "text-brand-800 hover:bg-brand-50"
              }`}
            >
              {t(locale, "localeHi")}
            </button>
          </div>
        </header>

        <div>
          <h1
            id="reroute-headline"
            className="text-2xl font-bold leading-tight text-brand-900 sm:text-3xl"
          >
            {t(locale, "headline", {
              shelter: originalShelterName(decision),
              itemPlural: headlineItem,
            })}
          </h1>
          <p className="mt-2 inline-flex items-center rounded-full border border-warm-200 bg-white px-3 py-1 text-sm font-bold text-warm-900">
            {t(locale, "affected", {
              qty: decision.surplusQty,
              itemPlural: affectedItem,
            })}
          </p>
        </div>

        <div className="rounded-2xl border border-sand-200 bg-white p-3">
          <div
            className="h-3 w-full overflow-hidden rounded-full bg-sand-200"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={90}
            aria-valuenow={Math.ceil(countdown.remainingMs / 1000)}
            aria-label={countdownText}
          >
            <div
              className="reroute-bar h-full rounded-full bg-brand-700 motion-safe:transition-[width] motion-safe:duration-1000 motion-safe:ease-linear"
              style={{ width: `${progress * 100}%` }}
            />
          </div>
          <p className="mt-2 text-sm font-semibold text-brand-900" role="status">
            {countdownText}
          </p>
        </div>

        {voiceAvailable && phase === "idle" && (
          <div
            className="rounded-2xl border border-brand-200 bg-brand-50 px-3 py-3"
            role="status"
            aria-live="polite"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-center gap-2 text-sm font-semibold text-brand-900">
                <span aria-hidden="true">{listening ? "🎙️" : "🔈"}</span>
                <span>
                  {listening
                    ? t(locale, "micListening")
                    : speaking
                      ? t(locale, "speakingPrompt")
                      : t(locale, "micStarting")}
                </span>
              </p>
              <button
                type="button"
                className="btn-secondary min-h-[44px] px-3 py-2 text-xs"
                onClick={() => setVoiceRunNonce((n) => n + 1)}
                disabled={speaking || phase !== "idle"}
              >
                {t(locale, "replayPrompt")}
              </button>
            </div>
            {transcript && (
              <p className="mt-2 text-sm italic text-slate-700">
                {t(locale, "micHeard", { transcript })}
              </p>
            )}
            <p className="mt-2 text-xs text-slate-600">{t(locale, "voiceHint")}</p>
          </div>
        )}

        {phase === "confirmed" && confirmed && (
          <section className="reroute-pop rounded-3xl border-2 border-emerald-200 bg-white p-4 sm:p-5">
            <div className="flex flex-col items-center text-center">
              <div
                className="reroute-pop inline-flex h-16 w-16 items-center justify-center rounded-full bg-emerald-700 text-3xl font-bold text-white"
                aria-hidden="true"
              >
                ✓
              </div>
              <h2 className="mt-3 text-xl font-bold text-brand-900">
                {t(locale, "confirmedTitle")}
              </h2>
              <p className="mt-1 text-sm text-slate-700">
                {confirmed.option.kind === "HUB"
                  ? t(locale, "confirmedBodyReturn", {
                      qty: confirmed.qty,
                      itemPlural: parsedItemWord(locale, decision.itemKey, confirmed.qty),
                      destination: optionDestinationName(
                        confirmed.option,
                        confirmed.chosenShelterId,
                      ),
                    })
                  : t(locale, "confirmedBodyTo", {
                      qty: confirmed.qty,
                      itemPlural: parsedItemWord(locale, decision.itemKey, confirmed.qty),
                      destination: optionDestinationName(
                        confirmed.option,
                        confirmed.chosenShelterId,
                      ),
                    })}
              </p>
            </div>
            {confirmationMarkers.length > 0 && (
              <div className="mt-4">
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-600">
                  {t(locale, "updatedRoute")}
                </p>
                <MapView
                  markers={confirmationMarkers}
                  route={confirmationRoute}
                  height={220}
                />
              </div>
            )}
            <button
              type="button"
              className="btn-primary mt-4 min-h-[52px] w-full"
              onClick={finishResolved}
            >
              {t(locale, "continueLabel")}
            </button>
          </section>
        )}

        {phase === "timeout" && (
          <section
            className="rounded-3xl border-2 border-warm-300 bg-white p-5 text-center"
            role="alert"
          >
            <div
              className="mx-auto inline-flex h-14 w-14 items-center justify-center rounded-full bg-warm-100 text-2xl text-warm-800"
              aria-hidden="true"
            >
              ⏱
            </div>
            <h2 className="mt-3 text-lg font-bold text-brand-900">
              {t(locale, "timeRanOut")}
            </h2>
            {timeoutSummary && (
              <p className="mt-2 text-sm text-slate-700">
                {t(locale, "timeRanOutDetail", { summary: timeoutSummary })}
              </p>
            )}
            <button
              type="button"
              className="btn-primary mt-4 min-h-[52px] w-full"
              onClick={finishResolved}
            >
              {t(locale, "continueLabel")}
            </button>
          </section>
        )}

        {showChoices && (
          <>
            <p className="text-sm font-medium text-slate-700">
              {phase === "submitting" ? t(locale, "submitting") : t(locale, "tapInstruction")}
            </p>

            {networkError && (
              <div
                className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3"
                role="alert"
              >
                <p className="text-sm font-semibold text-red-900">
                  {t(locale, "networkError")}
                </p>
                <button
                  type="button"
                  className="btn-secondary mt-2 min-h-[44px]"
                  onClick={retryLastSubmit}
                  disabled={phase === "submitting"}
                >
                  {t(locale, "retry")}
                </button>
              </div>
            )}

            <div className="space-y-3">
              {orderedOptions.map((option) => {
                const isRecommended = option.id === decision.recommendation;
                const isManual = option.kind === "MANUAL" || option.id === "C";
                const distanceEta = formatDistanceEta(locale, option);
                const busy = phase === "submitting";
                return (
                  <div key={option.id} className="space-y-2">
                    <button
                      type="button"
                      ref={isRecommended ? recommendedRef : undefined}
                      onClick={() => handleOptionClick(option)}
                      disabled={busy}
                      className={`flex min-h-[76px] w-full items-start gap-3 rounded-2xl border-2 px-4 py-3 text-left transition active:translate-y-px disabled:opacity-60 ${
                        isRecommended
                          ? "border-brand-600 bg-white shadow-card ring-2 ring-brand-100"
                          : "border-sand-200 bg-white hover:border-brand-300"
                      } ${showCForm && option.id === "C" ? "border-brand-400" : ""}`}
                    >
                      <span
                        className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-base font-bold ${
                          isRecommended
                            ? "bg-brand-700 text-white"
                            : "bg-sand-100 text-brand-800"
                        }`}
                        aria-hidden="true"
                      >
                        {option.id}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-base font-bold leading-snug text-brand-900 sm:text-lg">
                          {optionTitle(locale, decision, option)}
                        </span>
                        {distanceEta && (
                          <span className="mt-1 block text-sm font-semibold text-brand-700">
                            {distanceEta}
                          </span>
                        )}
                        {isManual && !showCForm && (
                          <span className="mt-1 block text-xs text-slate-600">
                            {t(locale, "chooseShelter")}
                          </span>
                        )}
                      </span>
                      {isRecommended && (
                        <span className="shrink-0 rounded-full bg-emerald-700 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-white">
                          {t(locale, "recommended")}
                        </span>
                      )}
                    </button>

                    {isManual && showCForm && (
                      <div className="space-y-3 rounded-2xl border-2 border-brand-300 bg-white p-3">
                        <div>
                          <label
                            className="label"
                            htmlFor={`reroute-shelter-${decision.decisionId}`}
                          >
                            {t(locale, "chooseShelter")}
                          </label>
                          <select
                            id={`reroute-shelter-${decision.decisionId}`}
                            ref={cSelectRef}
                            className="input min-h-[48px] w-full"
                            value={cShelterId}
                            onChange={(e) => setCShelterId(e.target.value)}
                            aria-label={t(locale, "chooseShelter")}
                          >
                            <option value="">{t(locale, "selectShelterPlaceholder")}</option>
                            {shelterChoices.map((shelter) => (
                              <option key={shelter.id} value={shelter.id}>
                                {shelter.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label
                            className="label"
                            htmlFor={`reroute-qty-${decision.decisionId}`}
                          >
                            {t(locale, "chooseQty")}
                          </label>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-sand-200 bg-white text-xl font-bold text-brand-800 disabled:opacity-50"
                              aria-label={t(locale, "qtyDecrease")}
                              onClick={() => setCQty((q) => clampCQty(q - 1))}
                              disabled={cQty <= 0}
                            >
                              −
                            </button>
                            <input
                              id={`reroute-qty-${decision.decisionId}`}
                              type="number"
                              inputMode="numeric"
                              min={0}
                              max={decision.surplusQty}
                              value={cQty}
                              onChange={(e) =>
                                setCQty(clampCQty(e.target.value === "" ? 0 : Number(e.target.value)))
                              }
                              className="input h-12 w-20 text-center text-lg font-bold"
                              aria-label={t(locale, "chooseQty")}
                            />
                            <button
                              type="button"
                              className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-sand-200 bg-white text-xl font-bold text-brand-800 disabled:opacity-50"
                              aria-label={t(locale, "qtyIncrease")}
                              onClick={() => setCQty((q) => clampCQty(q + 1))}
                              disabled={cQty >= decision.surplusQty}
                            >
                              +
                            </button>
                            <span className="text-xs font-medium text-slate-600">
                              {t(locale, "qtyHelper", { max: decision.surplusQty })}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn-primary min-h-[52px] w-full"
                          onClick={submitOptionC}
                          disabled={
                            !cShelterId ||
                            cQty < 1 ||
                            cQty > decision.surplusQty ||
                            phase === "submitting"
                          }
                        >
                          {phase === "submitting" ? t(locale, "submitting") : t(locale, "submitOptionC")}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {isMock && !isDemoMode() && (
          <div className="mt-auto rounded-2xl border border-dashed border-sand-200 bg-white p-3">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-600">
              {t(locale, "mockControlsTitle")}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-slate-600">
                {t(locale, "mockNextSubmit")}:
              </span>
              {(
                [
                  ["normal", "mockNormal"],
                  ["conflict", "mockConflict"],
                  ["network", "mockNetwork"],
                ] as const
              ).map(([mode, key]) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={mockMode === mode}
                  onClick={() => updateMockMode(mode)}
                  disabled={phase !== "idle" && phase !== "submitting"}
                  className={`min-h-[44px] rounded-xl border px-3 text-xs font-semibold ${
                    mockMode === mode
                      ? "border-brand-500 bg-brand-700 text-white"
                      : "border-sand-200 bg-white text-brand-800"
                  } disabled:opacity-50`}
                >
                  {t(locale, key)}
                </button>
              ))}
              <button
                type="button"
                className="min-h-[44px] rounded-xl border border-warm-300 bg-warm-50 px-3 text-xs font-semibold text-warm-900 disabled:opacity-50"
                onClick={() => {
                  expireMockDecision(decision.decisionId);
                  setMockExpired(true);
                }}
                disabled={phase !== "idle"}
              >
                {t(locale, "mockExpireNow")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

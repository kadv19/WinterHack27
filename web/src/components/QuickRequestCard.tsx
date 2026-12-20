import { useCallback, useEffect, useRef, useState } from "react";
import {
  ParsedRequestSchema,
  itemKey,
  type Locale,
  type ParsedRequest,
  type ParsedRequestItem,
} from "@shared/contract";
import { api, ApiHttpError, ConflictError } from "../api";
import { useToast } from "./ToastProvider";
import { Card } from "./Card";
import { Spinner } from "./Spinner";
import { getStoredLocale, setStoredLocale, t } from "../i18n";
import { itemTypeLabel, sizeLabel } from "../lib/bundles";
import {
  ITEM_TYPE_OPTIONS,
  SIZE_OPTIONS,
  VOICE_PLACEHOLDER_TEXT,
  clampDeadlineHours,
  clampQty,
  deadlineFromHours,
  formatDeadlineHours,
  mergeItemsForSubmit,
} from "../lib/quickRequest";

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function parseDeadlineInput(raw: string, previous: number): number {
  if (raw.trim() === "") return previous;
  const value = Number(raw);
  return Number.isFinite(value) ? clampDeadlineHours(value, previous) : previous;
}

function parseQtyInput(raw: string, previous: number): number {
  if (raw.trim() === "") return previous;
  const value = Number(raw);
  return Number.isFinite(value) ? clampQty(value, previous) : previous;
}

export function QuickRequestCard({
  shelterId,
  onSubmitted,
}: {
  shelterId: string;
  onSubmitted?: () => void | Promise<void>;
}) {
  const { push, notifyError } = useToast();
  const [locale, setLocale] = useState<Locale>(() => getStoredLocale());
  const [text, setText] = useState("");
  const [audioBase64, setAudioBase64] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [parsing, setParsing] = useState(false);
  const [result, setResult] = useState<ParsedRequest | null>(null);
  const [editableItems, setEditableItems] = useState<ParsedRequestItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submittedCount, setSubmittedCount] = useState<number | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const holdActiveRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  const stopTracks = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      holdActiveRef.current = false;
      clearTimer();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      }
      recorderRef.current = null;
      stopTracks();
    };
  }, [clearTimer, stopTracks]);

  function changeLocale(next: Locale) {
    setLocale(next);
    setStoredLocale(next);
  }

  const startRecording = useCallback(async () => {
    if (recording || parsing) return;
    setError(null);
    setSubmittedCount(null);
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setError("Voice recording is not available on this device. Please type your request instead.");
      textareaRef.current?.focus();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!holdActiveRef.current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      streamRef.current = stream;
      chunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        clearTimer();
        setRecording(false);
        setRecordingSeconds(0);
        stopTracks();
        const chunks = chunksRef.current;
        chunksRef.current = [];
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        if (blob.size === 0) {
          setError("That recording was too short. Hold the mic button while you speak, or type instead.");
          return;
        }
        blob
          .arrayBuffer()
          .then((buffer) => {
            setAudioBase64(arrayBufferToBase64(buffer));
          })
          .catch(() => {
            setError("Could not read the recording. Please type your request instead.");
          });
      };
      recorder.start();
      setRecording(true);
      setRecordingSeconds(0);
      clearTimer();
      timerRef.current = window.setInterval(() => {
        setRecordingSeconds((prev) => Math.min(30, prev + 1));
        if (holdActiveRef.current && recorder.state === "recording") {
          // Keep recording held by the user; display counter only.
        }
      }, 1000);
    } catch {
      stopTracks();
      setRecording(false);
      setError("Microphone permission was denied or unavailable. Please type your request instead.");
      textareaRef.current?.focus();
    }
  }, [clearTimer, parsing, recording, stopTracks]);

  const stopRecording = useCallback(() => {
    holdActiveRef.current = false;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    } else {
      clearTimer();
      setRecording(false);
      stopTracks();
    }
  }, [clearTimer, stopTracks]);

  function onMicPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    if (holdActiveRef.current) return;
    holdActiveRef.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    void startRecording();
  }

  function onMicPointerUp() {
    if (!holdActiveRef.current) return;
    stopRecording();
  }

  async function onParse() {
    const typed = text.trim();
    if (!typed && !audioBase64) {
      setError("Type what you need, or hold the mic to record a quick voice note.");
      textareaRef.current?.focus();
      return;
    }
    setParsing(true);
    setError(null);
    setSubmittedCount(null);
    try {
      const body = {
        text: typed || VOICE_PLACEHOLDER_TEXT,
        locale,
        ...(audioBase64 ? { audioBase64 } : {}),
      };
      const parsed = ParsedRequestSchema.parse(await api.parseRequest(body));
      setResult(parsed);
      setEditableItems(parsed.parsed.items.map((item) => ({ ...item })));
    } catch (err) {
      if (err instanceof ApiHttpError && err.code === "TRANSCRIBE_FAILED") {
        setAudioBase64(null);
        setError("Couldn't hear that voice note. Please type your request instead.");
        textareaRef.current?.focus();
      } else {
        setError(err instanceof Error ? err.message : "Could not understand that request. Please try again or type it.");
      }
    } finally {
      setParsing(false);
    }
  }

  function updateItem(index: number, patch: Partial<ParsedRequestItem>) {
    setEditableItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  }

  function removeItem(index: number) {
    setEditableItems((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  }

  function addItem() {
    setEditableItems((prev) => [
      ...prev,
      { itemType: "blanket", size: "adult", qty: 1, deadlineHours: 12 },
    ]);
  }

  function resetRequest() {
    setResult(null);
    setEditableItems([]);
    setText("");
    setAudioBase64(null);
    setError(null);
    setSubmittedCount(null);
  }

  async function onConfirm() {
    if (!result || editableItems.length === 0 || submitting) return;
    setSubmitting(true);
    setError(null);
    const merged = mergeItemsForSubmit(editableItems);
    const now = Date.now();
    const failures: string[] = [];
    let saved = 0;
    for (const item of merged) {
      const key = itemKey(item.itemType, item.size);
      try {
        await api.updateNeed(shelterId, key, {
          qtyNeeded: item.qty,
          deadline: deadlineFromHours(item.deadlineHours, now),
        });
        saved += 1;
      } catch (err) {
        failures.push(`${itemTypeLabel(item.itemType)} · ${sizeLabel(item.size)}`);
        if (err instanceof ConflictError) {
          notifyError(err);
        } else {
          notifyError(err);
        }
      }
    }
    setSubmitting(false);
    if (failures.length === 0) {
      push({
        tone: "success",
        title: "Needs updated",
        message: `${saved} ${saved === 1 ? "need" : "needs"} saved. Drivers can now see them.`,
      });
      setSubmittedCount(saved);
      setResult(null);
      setEditableItems([]);
      setText("");
      setAudioBase64(null);
      await onSubmitted?.();
    } else {
      setError(`Could not save: ${failures.join(", ")}. The fresh state has been refreshed — please review and try again.`);
      await onSubmitted?.();
    }
  }

  const needsConfirmation =
    result !== null &&
    (result.status === "needs_confirmation" || result.parsed.confidence < 0.6);

  return (
    <Card
      title="Quick request"
      subtitle="Say or type what your shelter needs. We'll show what we understood before anything is saved."
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Request language">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-600">Language</span>
          {(["en-IN", "hi-IN"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => changeLocale(value)}
              className={`min-h-[40px] rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                locale === value
                  ? "border-brand-300 bg-brand-50 text-brand-800 ring-1 ring-inset ring-brand-300"
                  : "border-sand-200 bg-white text-slate-700 hover:bg-sand-50"
              }`}
              aria-pressed={locale === value}
            >
              {value === "en-IN" ? "English" : "हिंदी"}
            </button>
          ))}
        </div>

        <div>
          <label htmlFor="quick-request-text" className="label">
            What does your shelter need?
          </label>
          <textarea
            id="quick-request-text"
            data-tour="quick-request-input"
            ref={textareaRef}
            className="input min-h-[96px] resize-y"
            placeholder="e.g. 30 people arriving tonight, mostly kids, no blankets left"
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={4000}
            disabled={parsing || submitting}
          />
          {audioBase64 && (
            <p className="mt-1 text-xs font-semibold text-emerald-700">
              Voice note ready. It will be used when you tap “Understand request”.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-tour="voice-record"
            className={`inline-flex min-h-[52px] touch-none select-none items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-semibold shadow-sm transition active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 ${
              recording ? "bg-red-600 text-white" : "bg-brand-700 text-white hover:bg-brand-800"
            }`}
            onPointerDown={onMicPointerDown}
            onPointerUp={onMicPointerUp}
            onPointerCancel={onMicPointerUp}
            onContextMenu={(event) => event.preventDefault()}
            onKeyDown={(event) => {
              if (event.key === " " || event.key === "Enter") {
                if (event.repeat) return;
                event.preventDefault();
                holdActiveRef.current = true;
                void startRecording();
              }
            }}
            onKeyUp={(event) => {
              if (event.key === " " || event.key === "Enter") {
                event.preventDefault();
                onMicPointerUp();
              }
            }}
            disabled={parsing || submitting}
            aria-label="Hold to record a voice note"
            aria-pressed={recording}
          >
            <span aria-hidden="true">{recording ? "●" : "🎙️"}</span>
            {recording ? `Recording… ${recordingSeconds}s — release to stop` : "Hold to record"}
          </button>
          <button
            type="button"
            data-tour="parse-request"
            className="btn-primary min-h-[52px]"
            onClick={() => void onParse()}
            disabled={parsing || submitting || recording}
          >
            {parsing ? "Understanding…" : "Understand request"}
          </button>
          {(text || audioBase64 || result) && !submitting && (
            <button type="button" className="btn-secondary min-h-[52px]" onClick={resetRequest}>
              Clear
            </button>
          )}
        </div>

        <p className="text-xs text-slate-600">
          Hold the mic button while you speak. If the mic or voice note fails, just type above — everything is editable.
        </p>

        {error && (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
            {error}
          </div>
        )}

        {parsing && <Spinner label="Understanding your request..." />}

        {result && (
          <div className="space-y-4 rounded-2xl border border-sand-200 bg-sand-50 p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-brand-900">Here's what I understood</h3>
                <p className="mt-0.5 text-xs text-slate-600">
                  Nothing is saved yet. Edit any chip, then tap “Looks right” to post needs.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-slate-700 ring-1 ring-inset ring-slate-200"
                  title={t(
                    locale,
                    result.parser === "bedrock" ? "aiAssistedHelp" : "assistedParsingHelp",
                  )}
                  data-parser={result.parser ?? "unknown"}
                >
                  {t(locale, result.parser === "bedrock" ? "aiAssisted" : "assistedParsing")}
                </span>
                <span
                  className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide ring-1 ring-inset ${
                    needsConfirmation
                      ? "bg-amber-50 text-amber-900 ring-amber-300"
                      : "bg-emerald-50 text-emerald-800 ring-emerald-200"
                  }`}
                >
                  {needsConfirmation ? "Needs confirmation" : "Looks clear"} · {Math.round(result.parsed.confidence * 100)}%
                </span>
              </div>
            </div>

            {needsConfirmation && (
              <div
                className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950"
                role="status"
              >
                A few fields are uncertain (highlighted). Please check them before saving.
              </div>
            )}

            <div className="space-y-3">
              {editableItems.map((item, index) => {
                const highlightCls = needsConfirmation
                  ? "border-amber-400 bg-amber-50/60 ring-1 ring-amber-200"
                  : "border-sand-200 bg-white";
                return (
                  <div
                    key={`${index}-${item.itemType}-${item.size}`}
                    className={`rounded-xl border p-3 ${highlightCls}`}
                    data-uncertain={needsConfirmation ? "true" : "false"}
                  >
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <div>
                        <label htmlFor={`qr-item-${index}`} className="label">
                          Item
                        </label>
                        <select
                          id={`qr-item-${index}`}
                          className="input"
                          value={item.itemType}
                          onChange={(event) =>
                            updateItem(index, {
                              itemType: event.target.value as ParsedRequestItem["itemType"],
                            })
                          }
                        >
                          {ITEM_TYPE_OPTIONS.map((option) => (
                            <option key={option} value={option}>
                              {itemTypeLabel(option)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor={`qr-size-${index}`} className="label">
                          Size
                        </label>
                        <select
                          id={`qr-size-${index}`}
                          className="input"
                          value={item.size}
                          onChange={(event) =>
                            updateItem(index, {
                              size: event.target.value as ParsedRequestItem["size"],
                            })
                          }
                        >
                          {SIZE_OPTIONS.map((option) => (
                            <option key={option} value={option}>
                              {sizeLabel(option)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor={`qr-qty-${index}`} className="label">
                          Quantity (1–500)
                        </label>
                        <input
                          id={`qr-qty-${index}`}
                          type="number"
                          inputMode="numeric"
                          min={1}
                          max={500}
                          className="input"
                          value={item.qty}
                          onChange={(event) =>
                            updateItem(index, {
                              qty: parseQtyInput(event.target.value, item.qty),
                            })
                          }
                        />
                      </div>
                      <div>
                        <label htmlFor={`qr-deadline-${index}`} className="label">
                          Deadline (hours) · {formatDeadlineHours(item.deadlineHours)}
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            id={`qr-deadline-${index}`}
                            type="number"
                            inputMode="numeric"
                            min={1}
                            max={720}
                            step={1}
                            className="input"
                            value={item.deadlineHours}
                            onChange={(event) =>
                              updateItem(index, {
                                deadlineHours: parseDeadlineInput(
                                  event.target.value,
                                  item.deadlineHours,
                                ),
                              })
                            }
                          />
                          {editableItems.length > 1 && (
                            <button
                              type="button"
                              className="min-h-[44px] rounded-xl border border-sand-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-sand-50"
                              onClick={() => removeItem(index)}
                              aria-label={`Remove ${itemTypeLabel(item.itemType)} ${sizeLabel(item.size)}`}
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <button type="button" className="btn-secondary min-h-[44px]" onClick={addItem}>
              + Add another item
            </button>

            {result.assumptions.length > 0 && (
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Assumptions
                </h4>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-slate-700">
                  {result.assumptions.map((assumption, index) => (
                    <li key={`${index}-${assumption}`}>{assumption}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-primary min-h-[52px]"
                onClick={() => void onConfirm()}
                disabled={submitting || editableItems.length === 0}
              >
                {submitting ? "Saving needs…" : "Looks right — post needs"}
              </button>
              <button
                type="button"
                className="btn-secondary min-h-[52px]"
                onClick={() => {
                  setResult(null);
                  textareaRef.current?.focus();
                }}
                disabled={submitting}
              >
                Edit request text
              </button>
            </div>
            <p className="text-xs text-slate-600">
              This saves each item with PUT /needs for your shelter. It never changes stock or allocations.
            </p>
          </div>
        )}

        {submittedCount !== null && !result && (
          <p className="text-sm font-semibold text-emerald-700">
            Saved {submittedCount} {submittedCount === 1 ? "need" : "needs"}. You can still adjust quantities in the table below.
          </p>
        )}
      </div>
    </Card>
  );
}

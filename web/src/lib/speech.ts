import type { Locale } from "@shared/contract";

/* ------------------------------------------------------------------ */
/* Text to speech (Polly endpoint with browser SpeechSynthesis fallback) */
/* ------------------------------------------------------------------ */

let speakSeq = 0;
let currentAudio: HTMLAudioElement | null = null;
let cancelCurrentSpeech: (() => void) | null = null;

export function stopSpeaking(): void {
  speakSeq += 1;
  const cancel = cancelCurrentSpeech;
  cancelCurrentSpeech = null;
  try {
    cancel?.();
  } catch {
    // ignore
  }
  if (currentAudio) {
    try {
      currentAudio.pause();
      currentAudio.removeAttribute("src");
      currentAudio.load();
    } catch {
      // ignore
    }
    currentAudio = null;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

function pickVoice(voices: SpeechSynthesisVoice[], locale: Locale): SpeechSynthesisVoice | undefined {
  const target = locale.toLowerCase();
  const languagePrefix = target.split("-")[0] ?? target;
  // Exact locale match (en-IN / hi-IN), then same language.
  const exact = voices.find((v) => v.lang.toLowerCase().replace("_", "-") === target);
  if (exact) return exact;
  const languageMatch = voices.find((v) => v.lang.toLowerCase().replace("_", "-").startsWith(languagePrefix));
  return languageMatch;
}

function speakWithBrowser(text: string, locale: Locale, seq: number): Promise<void> {
  if (
    typeof window === "undefined" ||
    !("speechSynthesis" in window) ||
    typeof SpeechSynthesisUtterance === "undefined"
  ) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const synth = window.speechSynthesis;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = locale;
    utterance.rate = 0.96;
    utterance.pitch = 1;
    const voice = pickVoice(synth.getVoices(), locale);
    if (voice) utterance.voice = voice;

    let timer: number | null = null;
    const cleanup = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      if (cancelCurrentSpeech === cancelThis) cancelCurrentSpeech = null;
    };
    const settle = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const cancelThis = () => {
      try {
        synth.cancel();
      } catch {
        // ignore
      }
      settle();
    };
    cancelCurrentSpeech = cancelThis;
    utterance.onend = settle;
    utterance.onerror = settle;
    if (seq !== speakSeq) {
      settle();
      return;
    }
    // Safety net if the browser blocks or never reports playback end.
    timer = window.setTimeout(settle, 12_000);
    try {
      synth.cancel();
      synth.speak(utterance);
    } catch {
      settle();
    }
  });
}

async function tryPolly(
  endpoint: string,
  text: string,
  locale: Locale,
  seq: number,
): Promise<boolean> {
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, languageCode: locale }),
    });
  } catch {
    return false;
  }
  if (seq !== speakSeq) return true;
  if (!res.ok) return false;

  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
  let audio: HTMLAudioElement | null = null;
  let objectUrl: string | null = null;

  try {
    if (contentType.includes("application/json")) {
      const data = (await res.json()) as {
        audioBase64?: unknown;
        audioUrl?: unknown;
        contentType?: unknown;
      };
      if (seq !== speakSeq) return true;
      if (typeof data.audioUrl === "string" && data.audioUrl.trim()) {
        audio = new Audio(data.audioUrl);
      } else if (typeof data.audioBase64 === "string" && data.audioBase64.trim()) {
        const mime =
          typeof data.contentType === "string" && data.contentType
            ? data.contentType
            : "audio/mpeg";
        audio = new Audio(`data:${mime};base64,${data.audioBase64}`);
      } else {
        return false;
      }
    } else {
      const blob = await res.blob();
      if (seq !== speakSeq) return true;
      if (!blob.size) return false;
      objectUrl = URL.createObjectURL(blob);
      audio = new Audio(objectUrl);
    }
  } catch {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    return false;
  }

  const element = audio;
  if (!element) return false;

  return await new Promise<boolean>((resolve) => {
    let settled = false;
    const cleanup = () => {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
      if (currentAudio === element) currentAudio = null;
      if (cancelCurrentSpeech === cancelThis) cancelCurrentSpeech = null;
    };
    const settle = (value: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const cancelThis = () => {
      try {
        element.pause();
        element.removeAttribute("src");
        element.load();
      } catch {
        // ignore
      }
      settle(true);
    };
    cancelCurrentSpeech = cancelThis;
    currentAudio = element;
    element.onended = () => settle(true);
    element.onerror = () => settle(false);
    element.play().catch(() => settle(false));
  });
}

/**
 * Speak text in the given locale. Uses VITE_POLLY_URL when configured and falls
 * back silently to browser SpeechSynthesis. Resolves when playback finishes,
 * fails, or is cancelled.
 */
export async function speak(text: string, locale: Locale): Promise<void> {
  stopSpeaking();
  const seq = speakSeq;
  const pollyUrl = (import.meta.env.VITE_POLLY_URL ?? "").trim();
  if (pollyUrl) {
    const played = await tryPolly(pollyUrl, text, locale, seq);
    if (seq !== speakSeq) return;
    if (played) return;
  }
  if (seq !== speakSeq) return;
  await speakWithBrowser(text, locale, seq);
}

/* ------------------------------------------------------------------ */
/* Speech recognition (Web Speech API)                                 */
/* ------------------------------------------------------------------ */

interface RecognitionAlternativeLike {
  transcript?: string;
  confidence?: number;
}

interface RecognitionResultLike {
  length: number;
  isFinal?: boolean;
  0?: RecognitionAlternativeLike;
  [index: number]: RecognitionAlternativeLike | undefined;
}

interface RecognitionEventLike {
  results: {
    length: number;
    [index: number]: RecognitionResultLike | undefined;
  };
}

interface RecognitionErrorEventLike {
  error?: string;
  message?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onstart: (() => void) | null;
  onresult: ((event: RecognitionEventLike) => void) | null;
  onerror: ((event: RecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export interface SpeechListenerHandlers {
  onTranscript: (transcript: string) => void;
  onListeningChange: (listening: boolean) => void;
  /** Called quietly when recognition is unsupported, denied, or fails. */
  onUnavailable: () => void;
}

export class SpeechListener {
  readonly supported: boolean;
  private recognition: SpeechRecognitionLike | null = null;
  private active = false;
  private failed = false;
  private handlers: SpeechListenerHandlers | null = null;
  private locale: Locale = "en-IN";
  private restartTimer: number | null = null;
  private errorCount = 0;

  constructor() {
    this.supported = getRecognitionCtor() !== null;
  }

  start(locale: Locale, handlers: SpeechListenerHandlers): boolean {
    if (!this.supported) {
      handlers.onUnavailable();
      return false;
    }
    this.stop();
    this.locale = locale;
    this.handlers = handlers;
    this.active = true;
    this.failed = false;
    this.errorCount = 0;
    this.spawn();
    return true;
  }

  private spawn(): void {
    if (!this.active || this.failed) return;
    const Ctor = getRecognitionCtor();
    if (!Ctor) {
      this.fail();
      return;
    }
    let rec: SpeechRecognitionLike;
    try {
      rec = new Ctor();
    } catch {
      this.fail();
      return;
    }
    this.recognition = rec;
    rec.lang = this.locale;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      if (this.active) this.handlers?.onListeningChange(true);
    };

    rec.onresult = (event) => {
      if (!this.active) return;
      this.errorCount = 0;
      let transcript = "";
      try {
        const results = event.results;
        for (let i = 0; i < results.length; i += 1) {
          const result = results[i];
          if (!result) continue;
          const alternative = result[0];
          if (alternative?.transcript) transcript += `${alternative.transcript} `;
        }
      } catch {
        return;
      }
      const trimmed = transcript.trim();
      if (trimmed) this.handlers?.onTranscript(trimmed);
    };

    rec.onerror = (event) => {
      if (!this.active) return;
      const code = event.error ?? "";
      if (code === "not-allowed" || code === "service-not-allowed" || code === "audio-capture") {
        this.fail();
        return;
      }
      if (code === "aborted" || code === "no-speech") return;
      this.errorCount += 1;
      if (this.errorCount >= 2) this.fail();
    };

    rec.onend = () => {
      if (!this.active || this.failed) return;
      this.handlers?.onListeningChange(false);
      this.clearRestartTimer();
      this.restartTimer = window.setTimeout(() => {
        this.restartTimer = null;
        if (this.active && !this.failed) this.spawn();
      }, 300);
    };

    try {
      rec.start();
    } catch {
      this.fail();
    }
  }

  private fail(): void {
    if (this.failed) return;
    this.failed = true;
    this.active = false;
    this.clearRestartTimer();
    const rec = this.recognition;
    this.recognition = null;
    if (rec) {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // ignore
      }
    }
    this.handlers?.onListeningChange(false);
    this.handlers?.onUnavailable();
  }

  stop(): void {
    this.active = false;
    this.clearRestartTimer();
    const rec = this.recognition;
    this.recognition = null;
    if (!rec) return;
    rec.onstart = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try {
      rec.stop();
    } catch {
      // ignore
    }
    try {
      rec.abort();
    } catch {
      // ignore
    }
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== null) {
      window.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }
}

import type { DecisionOptionId, ItemType, Locale } from "@shared/contract";

const en = {
  languageLabel: "Language",
  localeEn: "English (India)",
  localeHi: "हिंदी",
  assistedParsing: "Assisted parsing",
  aiAssisted: "AI-assisted",
  assistedParsingHelp: "Parsed with simple rules. Please confirm before saving.",
  aiAssistedHelp: "Parsed with AI assistance. Please confirm before saving.",
  dialogTitle: "Reroute decision",
  headline: "Plan changed: {shelter} needs fewer {itemPlural}",
  affected: "{qty} {itemPlural} affected",
  optionA: "Take the extra {qty} to {shelterName}",
  optionB: "Return to {hubName}",
  optionC: "Deliver to another shelter you choose",
  recommended: "Recommended",
  distanceEta: "{distanceKm} km · about {etaMinutes} min",
  distanceOnly: "{distanceKm} km",
  etaOnly: "about {etaMinutes} min",
  autoPickIn: "Auto-picks the recommended option in {n}s",
  autoPicking: "Auto-picking the recommended option…",
  tapInstruction: "Tap an option, or answer by voice.",
  voiceHint: "Say yes, return, or choose.",
  replayPrompt: "Replay prompt",
  speakingPrompt: "Playing prompt…",
  micStarting: "Starting mic…",
  micListening: "Listening…",
  micHeard: "Heard: “{transcript}”",
  voicePromptA:
    "{origin} no longer needs {qty} {itemPlural}. I suggest taking them to {dest}, {distanceKm} kilometres away. Say yes, return, or choose.",
  voicePromptANoDistance:
    "{origin} no longer needs {qty} {itemPlural}. I suggest taking them to {dest}. Say yes, return, or choose.",
  voicePromptB:
    "{origin} no longer needs {qty} {itemPlural}. I suggest returning them to {dest}. Say yes, return, or choose.",
  voicePromptC: "{origin} no longer needs {qty} {itemPlural}. Please choose an option on screen.",
  chooseShelter: "Choose a shelter",
  selectShelterPlaceholder: "Select a shelter",
  chooseQty: "Quantity to deliver",
  qtyDecrease: "Decrease quantity to deliver",
  qtyIncrease: "Increase quantity to deliver",
  qtyHelper: "Up to {max}",
  shelterNeeds: "Needs {qty}",
  noListedNeed: "No listed need for this item",
  submitOptionC: "Deliver to this shelter",
  submitting: "Sending…",
  networkError: "Could not reach the dispatcher. Check your connection and try again.",
  retry: "Retry",
  timeRanOut: "Time ran out. The recommended option was applied",
  timeRanOutDetail: "Recommended: {summary}",
  confirmedTitle: "Reroute confirmed",
  confirmedBodyTo: "{qty} {itemPlural} will go to {destination}.",
  confirmedBodyReturn: "{qty} {itemPlural} will return to {destination}.",
  updatedRoute: "Updated route",
  continueLabel: "Continue",
  historyTitle: "Reroute history",
  historyNone: "No reroutes yet.",
  historyLast: "Last decision: {summary}",
  historyOutcomeTo: "{qty} {itemPlural} to {destination}",
  historyOutcomeReturn: "{qty} {itemPlural} returned to {destination}",
  historyTimeout: "Time ran out — {summary}",
  simulateReroute: "Simulate reroute",
  simulateRerouteHelp: "Injects an in-transit run and a 90-second decision card.",
  youLabel: "You",
  mockControlsTitle: "Mock test controls",
  mockNextSubmit: "Next submit",
  mockNormal: "Normal",
  mockConflict: "409 conflict",
  mockNetwork: "Network error",
  mockExpireNow: "Expire now",
  blanketSingular: "blanket",
  blanketPlural: "blankets",
  jacketSingular: "jacket",
  jacketPlural: "jackets",
} as const;

type TranslationKey = keyof typeof en;

const hi: Record<TranslationKey, string> = {
  languageLabel: "भाषा",
  localeEn: "English (India)",
  localeHi: "हिंदी",
  assistedParsing: "सहायक पार्सिंग",
  aiAssisted: "AI-सहायता प्राप्त",
  assistedParsingHelp: "सरल नियमों से पढ़ा गया। सेव करने से पहले पुष्टि करें।",
  aiAssistedHelp: "AI की सहायता से पढ़ा गया। सेव करने से पहले पुष्टि करें।",
  dialogTitle: "रूट बदलाव निर्णय",
  headline: "योजना बदल गई: {shelter} को अब कम {itemPlural} चाहिए",
  affected: "{qty} {itemPlural} प्रभावित",
  optionA: "अतिरिक्त {qty} {shelterName} ले जाएँ",
  optionB: "{hubName} वापस लौटें",
  optionC: "अपनी पसंद के दूसरे आश्रय स्थल पर पहुँचाएँ",
  recommended: "सुझाया गया",
  distanceEta: "{distanceKm} किमी · लगभग {etaMinutes} मिनट",
  distanceOnly: "{distanceKm} किमी",
  etaOnly: "लगभग {etaMinutes} मिनट",
  autoPickIn: "सुझाया गया विकल्प {n} सेकंड में अपने आप चुना जाएगा",
  autoPicking: "सुझाया गया विकल्प अपने आप चुना जा रहा है…",
  tapInstruction: "विकल्प चुनें, या आवाज़ में जवाब दें।",
  voiceHint: "'हाँ', 'वापस', या 'चुनो' कहें।",
  replayPrompt: "प्रॉम्प्ट फिर से सुनें",
  speakingPrompt: "प्रॉम्प्ट चल रहा है…",
  micStarting: "माइक शुरू हो रहा है…",
  micListening: "सुन रहे हैं…",
  micHeard: "सुना: “{transcript}”",
  voicePromptA:
    "{origin} को अब {qty} {itemPlural} की ज़रूरत नहीं है। मेरा सुझाव है कि इन्हें {distanceKm} किलोमीटर दूर {dest} ले जाएँ। 'हाँ', 'वापस', या 'चुनो' कहें।",
  voicePromptANoDistance:
    "{origin} को अब {qty} {itemPlural} की ज़रूरत नहीं है। मेरा सुझाव है कि इन्हें {dest} ले जाएँ। 'हाँ', 'वापस', या 'चुनो' कहें।",
  voicePromptB:
    "{origin} को अब {qty} {itemPlural} की ज़रूरत नहीं है। मेरा सुझाव है कि इन्हें {dest} वापस लौटाएँ। 'हाँ', 'वापस', या 'चुनो' कहें।",
  voicePromptC:
    "{origin} को अब {qty} {itemPlural} की ज़रूरत नहीं है। कृपया स्क्रीन पर एक विकल्प चुनें।",
  chooseShelter: "आश्रय स्थल चुनें",
  selectShelterPlaceholder: "आश्रय स्थल चुनें",
  chooseQty: "पहुँचाने की संख्या",
  qtyDecrease: "पहुँचाने की संख्या घटाएँ",
  qtyIncrease: "पहुँचाने की संख्या बढ़ाएँ",
  qtyHelper: "अधिकतम {max}",
  shelterNeeds: "ज़रूरत: {qty}",
  noListedNeed: "इस वस्तु की कोई दर्ज ज़रूरत नहीं",
  submitOptionC: "इस आश्रय स्थल पर पहुँचाएँ",
  submitting: "भेजा जा रहा है…",
  networkError: "डिस्पैचर से संपर्क नहीं हो सका। कनेक्शन जाँचें और फिर कोशिश करें।",
  retry: "फिर कोशिश करें",
  timeRanOut: "समय समाप्त हो गया। सुझाया गया विकल्प लागू कर दिया गया",
  timeRanOutDetail: "सुझाया गया: {summary}",
  confirmedTitle: "रूट बदलाव की पुष्टि",
  confirmedBodyTo: "{qty} {itemPlural} अब {destination} जाएँगे।",
  confirmedBodyReturn: "{qty} {itemPlural} अब {destination} वापस जाएँगे।",
  updatedRoute: "अद्यतन मार्ग",
  continueLabel: "आगे बढ़ें",
  historyTitle: "रूट बदलाव इतिहास",
  historyNone: "अभी तक कोई रूट बदलाव नहीं।",
  historyLast: "पिछला निर्णय: {summary}",
  historyOutcomeTo: "{qty} {itemPlural} → {destination}",
  historyOutcomeReturn: "{qty} {itemPlural} → {destination} (वापस)",
  historyTimeout: "समय समाप्त — {summary}",
  simulateReroute: "रूट बदलाव सिम्युलेट करें",
  simulateRerouteHelp: "एक चालू रन और 90 सेकंड का निर्णय कार्ड जोड़ता है।",
  youLabel: "आप",
  mockControlsTitle: "मॉक टेस्ट कंट्रोल",
  mockNextSubmit: "अगला सबमिट",
  mockNormal: "सामान्य",
  mockConflict: "409 टकराव",
  mockNetwork: "नेटवर्क त्रुटि",
  mockExpireNow: "अभी समाप्त करें",
  blanketSingular: "कंबल",
  blanketPlural: "कंबल",
  jacketSingular: "जैकेट",
  jacketPlural: "जैकेट",
};

const DICTIONARIES: Record<Locale, Record<TranslationKey, string>> = {
  "en-IN": en,
  "hi-IN": hi,
};

export type TranslationVars = Record<string, string | number>;

export function t(locale: Locale, key: TranslationKey, vars?: TranslationVars): string {
  const template = DICTIONARIES[locale][key] ?? en[key];
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}

export function itemWord(locale: Locale, itemType: ItemType, qty = 2): string {
  const singular = qty === 1;
  if (itemType === "blanket") return t(locale, singular ? "blanketSingular" : "blanketPlural");
  return t(locale, singular ? "jacketSingular" : "jacketPlural");
}

export function itemWordFromKey(locale: Locale, itemKey: string, qty = 2): string {
  const type: ItemType = itemKey.startsWith("jacket") ? "jacket" : "blanket";
  return itemWord(locale, type, qty);
}

export const VOICE_KEYWORDS: Record<Locale, Record<DecisionOptionId, readonly string[]>> = {
  "en-IN": {
    A: ["yes", "yeah", "yep", "haan", "haan ji", "theek hai", "theek", "ok", "okay", "हाँ", "हां", "ठीक है"],
    B: ["return", "vapas", "wapas", "hub", "go back", "वापस", "लौटो", "लौटें"],
    C: ["choose", "other", "chuno", "another", "चुनो", "चुनें", "अन्य", "दूसरा"],
  },
  "hi-IN": {
    A: ["haan", "haan ji", "theek hai", "yes", "हाँ", "हां", "ठीक है", "जी हाँ"],
    B: ["vapas", "wapas", "return", "hub", "वापस", "लौटो", "लौटें"],
    C: ["chuno", "choose", "other", "चुनो", "चुनें", "अन्य", "दूसरा"],
  },
};

function normalizeSpeechText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFC")
    .replace(/[.,!?;:'"“”‘’()\-_/\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Match a spoken transcript to a decision option using English and Hindi keywords.
 * Works with interim recognition results too.
 */
export function matchVoiceOption(transcript: string): DecisionOptionId | null {
  const normalized = normalizeSpeechText(transcript);
  if (!normalized) return null;
  const padded = ` ${normalized} `;

  let best: { option: DecisionOptionId; length: number } | null = null;
  for (const locale of ["en-IN", "hi-IN"] as const) {
    const groups = VOICE_KEYWORDS[locale];
    for (const option of ["A", "B", "C"] as const) {
      for (const keyword of groups[option]) {
        const normalizedKeyword = normalizeSpeechText(keyword);
        if (!normalizedKeyword) continue;
        if (!padded.includes(` ${normalizedKeyword} `)) continue;
        if (!best || normalizedKeyword.length > best.length) {
          best = { option, length: normalizedKeyword.length };
        }
      }
    }
  }
  return best?.option ?? null;
}

const LOCALE_STORAGE_KEY = "blanket_run_locale_v1";

export function getStoredLocale(): Locale {
  try {
    const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (stored === "hi-IN" || stored === "en-IN") return stored;
  } catch {
    // ignore storage failures
  }
  return "en-IN";
}

export function setStoredLocale(locale: Locale): void {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // ignore storage failures
  }
}

import {
  itemKey,
  type ItemType,
  type Locale,
  type ParsedRequest,
  type ParsedRequestItem,
  type Size,
} from "../../shared/contract";

export const RULES_FIRST_ASSUMPTION = "Parsed with simple rules, please confirm.";
export const DEFAULT_TIMEZONE = "Asia/Kolkata";

const MIN_QTY = 1;
const MAX_QTY = 500;
const MIN_DEADLINE_HOURS = 1;
const MAX_DEADLINE_HOURS = 720;
const DEFAULT_DEADLINE_HOURS = 24;
const LOW_CONFIDENCE_THRESHOLD = 0.6;

const FALLBACK_ITEM: ParsedRequestItem = {
  itemType: "blanket",
  size: "adult",
  qty: 1,
  deadlineHours: DEFAULT_DEADLINE_HOURS,
};

const DEVANAGARI_DIGITS: Record<string, string> = {
  "०": "0",
  "१": "1",
  "२": "2",
  "३": "3",
  "४": "4",
  "५": "5",
  "६": "6",
  "७": "7",
  "८": "8",
  "९": "9",
};

const NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  hundred: 100,
  dozen: 12,
  ek: 1,
  do: 2,
  teen: 3,
  char: 4,
  chaar: 4,
  panch: 5,
  paanch: 5,
  pach: 5,
  chhe: 6,
  che: 6,
  cheh: 6,
  chhah: 6,
  saat: 7,
  aath: 8,
  nau: 9,
  das: 10,
  dus: 10,
  bees: 20,
  bis: 20,
  pachas: 50,
  pachaas: 50,
  sau: 100,
  hazaar: 1000,
  hajar: 1000,
  "एक": 1,
  "दो": 2,
  "तीन": 3,
  "चार": 4,
  "पाँच": 5,
  "पांच": 5,
  "छह": 6,
  "छे": 6,
  "सात": 7,
  "आठ": 8,
  "नौ": 9,
  "दस": 10,
  "ग्यारह": 11,
  "बारह": 12,
  "तेरह": 13,
  "चौदह": 14,
  "पंद्रह": 15,
  "सोलह": 16,
  "सत्रह": 17,
  "अठारह": 18,
  "उन्नीस": 19,
  "बीस": 20,
  "तीस": 30,
  "चालीस": 40,
  "पचास": 50,
  "साठ": 60,
  "सत्तर": 70,
  "अस्सी": 80,
  "नब्बे": 90,
  "सौ": 100,
  "दर्जन": 12,
};

const ITEM_ALIASES: ReadonlyArray<{ readonly itemType: ItemType; readonly tokens: readonly string[] }> = [
  { itemType: "blanket", tokens: ["blanket"] },
  { itemType: "blanket", tokens: ["blankets"] },
  { itemType: "blanket", tokens: ["kambal"] },
  { itemType: "blanket", tokens: ["razai"] },
  { itemType: "blanket", tokens: ["rajai"] },
  { itemType: "blanket", tokens: ["quilt"] },
  { itemType: "blanket", tokens: ["quilts"] },
  { itemType: "blanket", tokens: ["कंबल"] },
  { itemType: "blanket", tokens: ["कम्बल"] },
  { itemType: "blanket", tokens: ["रजाई"] },
  { itemType: "jacket", tokens: ["jacket"] },
  { itemType: "jacket", tokens: ["jackets"] },
  { itemType: "jacket", tokens: ["coat"] },
  { itemType: "jacket", tokens: ["coats"] },
  { itemType: "jacket", tokens: ["sweater"] },
  { itemType: "jacket", tokens: ["sweaters"] },
  { itemType: "jacket", tokens: ["hoodie"] },
  { itemType: "jacket", tokens: ["hoodies"] },
  { itemType: "jacket", tokens: ["jersey"] },
  { itemType: "jacket", tokens: ["jerseys"] },
  { itemType: "jacket", tokens: ["warm", "clothes"] },
  { itemType: "jacket", tokens: ["warm", "clothing"] },
  { itemType: "jacket", tokens: ["jaket"] },
  { itemType: "jacket", tokens: ["जैकेट"] },
  { itemType: "jacket", tokens: ["स्वेटर"] },
];

const SIZE_PHRASES: ReadonlyArray<{ readonly size: Size; readonly tokens: readonly string[] }> = [
  { size: "child", tokens: ["kid"] },
  { size: "child", tokens: ["kids"] },
  { size: "child", tokens: ["child"] },
  { size: "child", tokens: ["children"] },
  { size: "child", tokens: ["bachcha"] },
  { size: "child", tokens: ["bachche"] },
  { size: "child", tokens: ["baccha"] },
  { size: "child", tokens: ["bacche"] },
  { size: "child", tokens: ["बच्चे"] },
  { size: "child", tokens: ["बच्चा"] },
  { size: "child", tokens: ["बच्चों"] },
  { size: "adult", tokens: ["adult"] },
  { size: "adult", tokens: ["adults"] },
  { size: "adult", tokens: ["bade"] },
  { size: "adult", tokens: ["बड़े"] },
  { size: "adult", tokens: ["वयस्क"] },
  { size: "xl", tokens: ["xl"] },
  { size: "xl", tokens: ["extra", "large"] },
  { size: "one-size", tokens: ["one", "size"] },
  { size: "one-size", tokens: ["free", "size"] },
];

const ITEM_ADJECTIVES = new Set([
  "new",
  "old",
  "used",
  "extra",
  "large",
  "more",
  "additional",
  "clean",
  "dry",
  "warm",
  "woolen",
  "woollen",
  "thick",
  "heavy",
  "light",
  "big",
  "small",
  "good",
  "fresh",
  "kid",
  "kids",
  "child",
  "children",
  "bachcha",
  "bachche",
  "baccha",
  "bacche",
  "बच्चे",
  "बच्चा",
  "बच्चों",
  "adult",
  "adults",
  "bade",
  "बड़े",
  "वयस्क",
  "xl",
]);

const PEOPLE_NOUNS = new Set([
  "people",
  "person",
  "persons",
  "log",
  "logo",
  "logon",
  "members",
  "member",
  "residents",
  "resident",
  "adults",
  "adult",
  "व्यक्ति",
  "लोग",
  "लोगों",
  "सदस्य",
  "निवासी",
  "वयस्क",
]);

const CHILD_PEOPLE_NOUNS = new Set([
  "kids",
  "kid",
  "children",
  "child",
  "bachcha",
  "bachche",
  "baccha",
  "bacche",
  "बच्चे",
  "बच्चा",
  "बच्चों",
]);

const CONJUNCTIONS = new Set([
  "but",
  "lekin",
  "magar",
  "however",
  "and",
  "aur",
  "also",
  "plus",
  "par",
]);

const PRE_NEGATIONS: ReadonlyArray<readonly string[]> = [
  ["dont", "need"],
  ["do", "not", "need"],
  ["doesnt", "need"],
  ["does", "not", "need"],
  ["not", "need"],
  ["no", "need"],
  ["no", "need", "for"],
  ["no", "need", "of"],
  ["need", "no"],
  ["want", "no"],
  ["dont", "want"],
  ["do", "not", "want"],
  ["dont", "require"],
  ["do", "not", "require"],
  ["no", "require"],
  ["nahi", "chahiye"],
  ["nahin", "chahiye"],
  ["nai", "chahiye"],
  ["nahi", "chahie"],
  ["nahi", "chahiye", "hai"],
  ["नहीं", "चाहिए"],
  ["नही", "चाहिए"],
  ["नहीं", "चाहिये"],
];

const POST_NEGATIONS: ReadonlyArray<readonly string[]> = [
  ["not", "needed"],
  ["not", "required"],
  ["not", "need"],
  ["no", "need"],
  ["nahi", "chahiye"],
  ["nahin", "chahiye"],
  ["nai", "chahiye"],
  ["nahi", "chahie"],
  ["ki", "zaroorat", "nahi"],
  ["ki", "zarurat", "nahi"],
  ["zaroorat", "nahi"],
  ["zarurat", "nahi"],
  ["नहीं", "चाहिए"],
  ["नही", "चाहिए"],
  ["नहीं", "चाहिये"],
  ["जरूरत", "नहीं"],
  ["ज़रूरत", "नहीं"],
  ["की", "जरूरत", "नहीं"],
];

const SHORTAGE_BEFORE: ReadonlyArray<readonly string[]> = [
  ["out", "of"],
  ["short", "of"],
  ["shortage", "of"],
  ["ran", "out", "of"],
  ["run", "out", "of"],
  ["dont", "have"],
  ["do", "not", "have"],
  ["doesnt", "have"],
  ["does", "not", "have"],
  ["खत्म"],
  ["समाप्त"],
];

const SHORTAGE_AFTER: ReadonlyArray<readonly string[]> = [
  ["khatam"],
  ["khatm"],
  ["khatam", "ho"],
  ["खत्म"],
  ["समाप्त"],
  ["nahi", "bache"],
  ["nahi", "bacha"],
  ["नहीं", "बचे"],
  ["नहीं", "बचा"],
  ["left"],
  ["available"],
  ["remaining"],
];

const URGENT_TOKENS = new Set(["now", "urgent", "asap", "abhi", "turant", "jaldi"]);
const URGENT_PHRASES: ReadonlyArray<readonly string[]> = [
  ["right", "away"],
  ["immediately"],
];

const TIME_UNITS = new Set([
  "hour",
  "hours",
  "hr",
  "hrs",
  "ghanta",
  "ghante",
  "ghanton",
  "घंटा",
  "घंटे",
  "घंटों",
]);

const AMBIGUOUS_TOKENS = new Set([
  "some",
  "few",
  "several",
  "maybe",
  "might",
  "probably",
  "perhaps",
  "approx",
  "approximately",
  "about",
  "around",
  "stuff",
  "things",
  "etc",
  "kuch",
  "kuchh",
  "thoda",
  "shayad",
  "lagbhag",
  "कुछ",
  "थोड़ा",
  "शायद",
  "लगभग",
]);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampQty(value: number): number {
  return clamp(Math.round(value), MIN_QTY, MAX_QTY);
}

function clampDeadlineHours(value: number): number {
  return clamp(Math.round(value * 100) / 100, MIN_DEADLINE_HOURS, MAX_DEADLINE_HOURS);
}

function roundConfidence(value: number): number {
  return clamp(Math.round(value * 100) / 100, 0, 1);
}

function formatHours(hours: number): string {
  const rounded = Math.round(hours * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function normalizeText(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[०-९]/g, (digit) => DEVANAGARI_DIGITS[digit] ?? digit)
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(text: string): string[] {
  const normalized = normalizeText(text);
  return normalized === "" ? [] : normalized.split(" ");
}

function matchPhraseAt(
  tokens: readonly string[],
  index: number,
  phrase: readonly string[],
): boolean {
  if (index < 0 || index + phrase.length > tokens.length) return false;
  for (let i = 0; i < phrase.length; i += 1) {
    if (tokens[index + i] !== phrase[i]) return false;
  }
  return true;
}

function containsPhrase(
  tokens: readonly string[],
  phrase: readonly string[],
): boolean {
  if (phrase.length === 0) return false;
  for (let i = 0; i + phrase.length <= tokens.length; i += 1) {
    if (matchPhraseAt(tokens, i, phrase)) return true;
  }
  return false;
}

function isNumberWord(token: string): boolean {
  return token in NUMBER_WORDS;
}

interface NumberMatch {
  readonly value: number;
  readonly end: number;
}

function numberAt(tokens: readonly string[], start: number): NumberMatch | null {
  const first = tokens[start];
  if (first === undefined) return null;
  if (/^\d+$/.test(first)) {
    const value = Number(first);
    return Number.isFinite(value) ? { value, end: start + 1 } : null;
  }
  if (!isNumberWord(first)) return null;

  let total = 0;
  let current = 0;
  let index = start;
  let consumed = 0;

  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined) break;
    if (token === "and" && consumed > 0) {
      const next = tokens[index + 1];
      if (next !== undefined && (isNumberWord(next) || /^\d+$/.test(next))) {
        index += 1;
        continue;
      }
      break;
    }
    if (/^\d+$/.test(token)) break;
    const value = NUMBER_WORDS[token];
    if (value === undefined) break;
    consumed += 1;
    if (value === 100) {
      if (current === 0) current = 1;
      total += current * 100;
      current = 0;
    } else if (token === "dozen" || token === "दर्जन") {
      if (current === 0) current = 1;
      total += current * 12;
      current = 0;
    } else {
      current += value;
    }
    index += 1;
    const next = tokens[index];
    if (next === undefined) break;
    const nextIsNumber = isNumberWord(next) || /^\d+$/.test(next);
    if (!nextIsNumber) {
      const afterAnd = tokens[index + 1];
      if (
        next !== "and" ||
        afterAnd === undefined ||
        (!isNumberWord(afterAnd) && !/^\d+$/.test(afterAnd))
      ) {
        break;
      }
    }
  }

  if (consumed === 0) return null;
  return { value: total + current, end: index };
}

function findNumberBefore(tokens: readonly string[], itemStart: number): number | null {
  let index = itemStart - 1;
  while (index >= 0) {
    if (ITEM_ADJECTIVES.has(tokens[index] ?? "")) {
      index -= 1;
      continue;
    }
    let skippedLength = 0;
    for (const phrase of SIZE_PHRASES) {
      const start = index - phrase.tokens.length + 1;
      if (start >= 0 && matchPhraseAt(tokens, start, phrase.tokens)) {
        skippedLength = phrase.tokens.length;
        break;
      }
    }
    if (skippedLength > 0) {
      index -= skippedLength;
      continue;
    }
    break;
  }
  if (index < 0) return null;
  for (let start = Math.max(0, index - 3); start <= index; start += 1) {
    const match = numberAt(tokens, start);
    if (match !== null && match.end === index + 1) return match.value;
  }
  return null;
}

function findNumberAfter(tokens: readonly string[], itemEnd: number): number | null {
  let index = itemEnd;
  while (index < tokens.length && ITEM_ADJECTIVES.has(tokens[index] ?? "")) {
    index += 1;
  }
  const match = numberAt(tokens, index);
  return match === null ? null : match.value;
}

function sizeAt(
  tokens: readonly string[],
  index: number,
): { readonly size: Size; readonly length: number } | null {
  for (const phrase of SIZE_PHRASES) {
    if (matchPhraseAt(tokens, index, phrase.tokens)) {
      return { size: phrase.size, length: phrase.tokens.length };
    }
  }
  return null;
}

function findSizeNear(
  tokens: readonly string[],
  itemStart: number,
  itemEnd: number,
): Size | undefined {
  const beforeStart = Math.max(0, itemStart - 4);
  for (let index = itemStart - 1; index >= beforeStart; index -= 1) {
    const found = sizeAt(tokens, index);
    if (found !== null && index + found.length <= itemStart) return found.size;
  }
  const afterEnd = Math.min(tokens.length, itemEnd + 3);
  for (let index = itemEnd; index < afterEnd; index += 1) {
    const found = sizeAt(tokens, index);
    if (found !== null && index + found.length <= afterEnd) return found.size;
  }
  return undefined;
}

function globalSizes(tokens: readonly string[]): Set<Size> {
  const sizes = new Set<Size>();
  for (let index = 0; index < tokens.length; index += 1) {
    const found = sizeAt(tokens, index);
    if (found !== null) sizes.add(found.size);
  }
  return sizes;
}

interface ItemMention {
  readonly itemType: ItemType;
  readonly start: number;
  readonly end: number;
  readonly excluded: boolean;
  readonly shortage: boolean;
}

function findItemMentions(tokens: readonly string[]): ItemMention[] {
  const raw: Array<{ itemType: ItemType; start: number; end: number }> = [];
  const aliases = [...ITEM_ALIASES].sort((a, b) => b.tokens.length - a.tokens.length);
  let index = 0;
  while (index < tokens.length) {
    let matched: { itemType: ItemType; length: number } | null = null;
    for (const alias of aliases) {
      if (matchPhraseAt(tokens, index, alias.tokens)) {
        matched = { itemType: alias.itemType, length: alias.tokens.length };
        break;
      }
    }
    if (matched !== null) {
      raw.push({ itemType: matched.itemType, start: index, end: index + matched.length });
      index += matched.length;
    } else {
      index += 1;
    }
  }

  return raw.map((mention, mentionIndex) => {
    let beforeStart = Math.max(0, mention.start - 5);
    let afterEnd = Math.min(tokens.length, mention.end + 5);

    const previous = raw[mentionIndex - 1];
    if (previous !== undefined && previous.end > beforeStart) {
      beforeStart = previous.end;
    }
    const next = raw[mentionIndex + 1];
    if (next !== undefined && next.start < afterEnd) {
      afterEnd = next.start;
    }

    for (let i = mention.start - 1; i >= beforeStart; i -= 1) {
      if (CONJUNCTIONS.has(tokens[i] ?? "")) {
        beforeStart = i + 1;
        break;
      }
    }
    for (let i = mention.end; i < afterEnd; i += 1) {
      if (CONJUNCTIONS.has(tokens[i] ?? "")) {
        afterEnd = i;
        break;
      }
    }

    const before = tokens.slice(beforeStart, mention.start);
    const after = tokens.slice(mention.end, afterEnd);

    const shortageAfter = SHORTAGE_AFTER.some((phrase) => containsPhrase(after, phrase));
    const bareNoBefore = before[before.length - 1] === "no" && !shortageAfter;
    const exclusionBefore =
      PRE_NEGATIONS.some((phrase) => containsPhrase(before, phrase)) || bareNoBefore;
    const exclusionAfter = POST_NEGATIONS.some((phrase) => containsPhrase(after, phrase));
    const noNeededAfter =
      before[before.length - 1] === "no" &&
      (containsPhrase(after, ["needed"]) ||
        containsPhrase(after, ["required"]) ||
        containsPhrase(after, ["chahiye"]) ||
        containsPhrase(after, ["chahie"]));
    const excluded = exclusionBefore || exclusionAfter || noNeededAfter;

    const shortageBefore = SHORTAGE_BEFORE.some((phrase) => containsPhrase(before, phrase));

    return {
      ...mention,
      excluded,
      shortage: !excluded && (shortageBefore || shortageAfter),
    };
  });
}

function findPeopleCount(tokens: readonly string[]): {
  readonly value: number | undefined;
  readonly conflict: boolean;
  readonly childMentioned: boolean;
} {
  const values: number[] = [];
  let childMentioned = false;
  for (let index = 0; index < tokens.length; index += 1) {
    const match = numberAt(tokens, index);
    if (match === null) continue;
    const noun = tokens[match.end];
    if (noun === undefined) continue;
    if (PEOPLE_NOUNS.has(noun) || CHILD_PEOPLE_NOUNS.has(noun)) {
      const next = tokens[match.end + 1];
      const isSizeModifier =
        ITEM_ADJECTIVES.has(noun) ||
        SIZE_PHRASES.some(
          (phrase) => phrase.tokens.length === 1 && phrase.tokens[0] === noun,
        );
      const followedByItem =
        next !== undefined &&
        ITEM_ALIASES.some((alias) => matchPhraseAt(tokens, match.end + 1, alias.tokens));
      if (isSizeModifier && followedByItem) continue;
      values.push(match.value);
      if (CHILD_PEOPLE_NOUNS.has(noun)) childMentioned = true;
    }
  }
  const unique = [...new Set(values)];
  return {
    value: unique[0],
    conflict: unique.length > 1,
    childMentioned,
  };
}

function hasVagueWording(tokens: readonly string[]): boolean {
  return tokens.some(
    (token, index) =>
      AMBIGUOUS_TOKENS.has(token) ||
      (token === "not" && (tokens[index + 1] === "sure" || tokens[index + 1] === "certain")) ||
      (token === "unsure"),
  );
}

function safeTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
    return timeZone;
  } catch {
    return "UTC";
  }
}

interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

function zonedParts(ms: number, timeZone: string): ZonedParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(new Date(ms))) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function offsetMs(ms: number, timeZone: string): number {
  const parts = zonedParts(ms, timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return asUtc - Math.trunc(ms / 1000) * 1000;
}

function localDateTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  let candidate = guess;
  for (let i = 0; i < 4; i += 1) {
    const next = guess - offsetMs(candidate, timeZone);
    if (next === candidate) break;
    candidate = next;
  }
  return candidate;
}

function addLocalDay(parts: ZonedParts): { year: number; month: number; day: number } {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function hoursUntilLocalClock(
  now: number,
  timeZone: string,
  hour: number,
  minute: number,
): number {
  const current = zonedParts(now, timeZone);
  let target = localDateTimeToUtc(
    current.year,
    current.month,
    current.day,
    hour,
    minute,
    timeZone,
  );
  if (target <= now) {
    const next = addLocalDay(current);
    target = localDateTimeToUtc(next.year, next.month, next.day, hour, minute, timeZone);
  }
  return (target - now) / 3_600_000;
}

interface DeadlineResult {
  readonly hours: number;
  readonly assumption: string;
}

function computeDeadline(
  tokens: readonly string[],
  now: number,
  timeZone: string,
): DeadlineResult {
  for (let index = 0; index < tokens.length; index += 1) {
    const match = numberAt(tokens, index);
    if (match === null) continue;
    const unit = tokens[match.end];
    if (unit !== undefined && TIME_UNITS.has(unit)) {
      const hours = clampDeadlineHours(match.value);
      return {
        hours,
        assumption: `Deadline is in ${formatHours(hours)} ${hours === 1 ? "hour" : "hours"}.`,
      };
    }
  }

  const urgent =
    tokens.some((token) => URGENT_TOKENS.has(token)) ||
    URGENT_PHRASES.some((phrase) => containsPhrase(tokens, phrase));
  if (urgent) {
    return { hours: 3, assumption: "Marked urgent; assumed 3 hours." };
  }

  const tonight =
    containsPhrase(tokens, ["tonight"]) ||
    containsPhrase(tokens, ["aaj", "raat"]) ||
    containsPhrase(tokens, ["aaaj", "raat"]);
  if (tonight) {
    const hours = clampDeadlineHours(
      Math.max(6, hoursUntilLocalClock(now, timeZone, 6, 0)),
    );
    return {
      hours,
      assumption: `Deadline is tonight (about 6 AM, ${formatHours(hours)} hours).`,
    };
  }

  const morning =
    tokens.some((token) => ["morning", "subah", "savere", "सुबह"].includes(token));
  if (morning) {
    const hours = clampDeadlineHours(
      Math.max(1, hoursUntilLocalClock(now, timeZone, 7, 0)),
    );
    return {
      hours,
      assumption: `Deadline is by morning (about 7 AM, ${formatHours(hours)} hours).`,
    };
  }

  if (
    tokens.some((token) => ["tomorrow", "kal", "कल"].includes(token))
  ) {
    return { hours: 24, assumption: "Deadline is tomorrow (24 hours)." };
  }

  if (tokens.some((token) => ["today", "aaj", "आज"].includes(token))) {
    return { hours: 12, assumption: "Deadline is today (12 hours)." };
  }

  return {
    hours: DEFAULT_DEADLINE_HOURS,
    assumption: "No deadline was mentioned; assumed 24 hours.",
  };
}

function defaultSizeForGlobal(global: ReadonlySet<Size>): {
  readonly size: Size;
  readonly defaulted: boolean;
  readonly ambiguous: boolean;
} {
  if (global.size === 0) return { size: "adult", defaulted: true, ambiguous: false };
  if (global.size === 1) {
    const only = [...global][0] ?? "adult";
    return { size: only, defaulted: false, ambiguous: false };
  }
  if (global.has("adult")) return { size: "adult", defaulted: false, ambiguous: true };
  return { size: "adult", defaulted: true, ambiguous: true };
}

interface Draft {
  itemType: ItemType;
  size: Size;
  explicitQty: number | undefined;
  qty: number;
  sizeDefaulted: boolean;
}

function addUnique(list: string[], value: string): void {
  if (!list.includes(value)) list.push(value);
}

function fallbackResponse(
  locale: Locale,
  deadlineHours: number,
  assumptions: readonly string[],
): ParsedRequest {
  const all: string[] = [RULES_FIRST_ASSUMPTION];
  for (const assumption of assumptions) addUnique(all, assumption);
  return {
    status: "needs_confirmation",
    parsed: {
      items: [{ ...FALLBACK_ITEM, deadlineHours: clampDeadlineHours(deadlineHours) }],
      confidence: 0.2,
    },
    assumptions: all,
    locale,
    parser: "rules",
  };
}

/**
 * Deterministic, network-free quick-request parser. Same input + locale + now + tz
 * always produces the same ParsedRequest. Never throws.
 */
export function parseRules(
  text: string,
  locale: Locale,
  now: number,
  timeZone: string = DEFAULT_TIMEZONE,
): ParsedRequest {
  try {
    const raw = typeof text === "string" ? text : "";
    const tokens = tokenize(raw);
    const tz = safeTimeZone(timeZone || DEFAULT_TIMEZONE);
    const deadline = computeDeadline(tokens, now, tz);
    const assumptions: string[] = [];
    let derivedQty = false;
    let missingQty = false;
    let conflict = false;
    let ambiguous = hasVagueWording(tokens);

    const mentions = findItemMentions(tokens);
    const included = mentions.filter((mention) => !mention.excluded);
    const excluded = mentions.filter((mention) => mention.excluded);
    const excludedTypes = new Set(excluded.map((mention) => mention.itemType));
    const includedTypes = new Set(included.map((mention) => mention.itemType));
    for (const type of includedTypes) {
      if (excludedTypes.has(type)) conflict = true;
    }
    if (conflict) {
      addUnique(assumptions, "Conflicting items were mentioned; please check the request.");
    }

    const people = findPeopleCount(tokens);
    if (people.conflict) {
      conflict = true;
      addUnique(assumptions, "Conflicting people counts were mentioned; please check the numbers.");
    }

    const global = globalSizes(tokens);
    const childrenMentioned =
      global.has("child") || people.childMentioned || tokens.some((token) => CHILD_PEOPLE_NOUNS.has(token));

    const drafts: Draft[] = [];
    const explicitValues = new Map<string, Set<number>>();
    let anySizeDefaulted = false;
    let anySizeAmbiguous = false;

    const addDraft = (draft: Draft, explicitKey?: string, explicitValue?: number): void => {
      drafts.push(draft);
      if (draft.sizeDefaulted) anySizeDefaulted = true;
      if (explicitKey !== undefined && explicitValue !== undefined) {
        const set = explicitValues.get(explicitKey) ?? new Set<number>();
        set.add(explicitValue);
        explicitValues.set(explicitKey, set);
      }
    };

    for (const mention of included) {
      const nearSize = findSizeNear(tokens, mention.start, mention.end);
      let size: Size;
      let sizeDefaulted = false;
      if (nearSize !== undefined) {
        size = nearSize;
      } else {
        const fallbackSize = defaultSizeForGlobal(global);
        size = fallbackSize.size;
        sizeDefaulted = fallbackSize.defaulted;
        if (fallbackSize.ambiguous) anySizeAmbiguous = true;
      }

      const beforeQty = findNumberBefore(tokens, mention.start);
      const afterQty = findNumberAfter(tokens, mention.end);
      let explicitQty: number | undefined;
      if (beforeQty !== null && afterQty !== null && beforeQty !== afterQty) {
        conflict = true;
        addUnique(assumptions, "Conflicting quantities were mentioned for the same item; please check.");
        explicitQty = beforeQty;
      } else {
        explicitQty = beforeQty ?? afterQty ?? undefined;
      }

      const draft: Draft = {
        itemType: mention.itemType,
        size,
        explicitQty,
        qty: 0,
        sizeDefaulted,
      };
      addDraft(draft, explicitQty !== undefined ? itemKey(mention.itemType, size) : undefined, explicitQty);
    }

    if (drafts.length === 0 && excluded.length === 0 && people.value !== undefined) {
      const fallbackSize = defaultSizeForGlobal(global);
      const size: Size = childrenMentioned ? "child" : fallbackSize.size;
      const draft: Draft = {
        itemType: "blanket",
        size,
        explicitQty: undefined,
        qty: people.value,
        sizeDefaulted: fallbackSize.defaulted,
      };
      addDraft(draft);
      derivedQty = true;
      addUnique(assumptions, "No item was mentioned; assumed blankets for the people count.");
    }

    if (drafts.length === 0) {
      const placeholderAssumptions = [
        "No blanket or jacket was recognized; showing a placeholder you can edit.",
        deadline.assumption,
      ];
      return fallbackResponse(locale, deadline.hours, placeholderAssumptions);
    }

    if (anySizeDefaulted) {
      addUnique(assumptions, "No size was mentioned; assumed adult.");
    }
    if (anySizeAmbiguous) {
      ambiguous = true;
      addUnique(assumptions, "Multiple sizes were mentioned; please confirm the size.");
    }

    const explicitJacket = drafts.some(
      (draft) => draft.itemType === "jacket" && draft.explicitQty !== undefined,
    );

    for (const draft of drafts) {
      if (draft.explicitQty !== undefined) {
        draft.qty = draft.explicitQty;
        continue;
      }
      if (people.value !== undefined) {
        draft.qty = people.value;
        derivedQty = true;
        addUnique(
          assumptions,
          `Assumed 1 ${draft.itemType} per person from the people count.`,
        );
      } else {
        draft.qty = 1;
        derivedQty = true;
        missingQty = true;
        addUnique(
          assumptions,
          `No quantity was given for ${draft.itemType}; assumed 1.`,
        );
      }
    }

    if (childrenMentioned && !excludedTypes.has("jacket") && !explicitJacket) {
      const childBlanketQty = drafts
        .filter(
          (draft) =>
            draft.itemType === "blanket" &&
            draft.size === "child" &&
            draft.explicitQty !== undefined,
        )
        .reduce((sum, draft) => sum + (draft.explicitQty ?? 0), 0);
      const peopleBase = people.value ?? (childBlanketQty > 0 ? childBlanketQty : undefined);
      if (peopleBase !== undefined && peopleBase > 0) {
        const jacketQty = clampQty(Math.round(peopleBase / 2));
        const existingJacket = drafts.find(
          (draft) => draft.itemType === "jacket" && draft.explicitQty === undefined,
        );
        if (existingJacket !== undefined) {
          existingJacket.size = "child";
          existingJacket.qty = jacketQty;
        } else {
          drafts.push({
            itemType: "jacket",
            size: "child",
            explicitQty: undefined,
            qty: jacketQty,
            sizeDefaulted: false,
          });
        }
        derivedQty = true;
        addUnique(
          assumptions,
          people.value !== undefined
            ? "Children were mentioned without a jacket count; added child jackets for about half the people."
            : "Children were mentioned without a jacket count; added child jackets for about half the estimated people.",
        );
      }
    }

    const merged = new Map<string, ParsedRequestItem>();
    for (const draft of drafts) {
      const key = itemKey(draft.itemType, draft.size);
      const qty = clampQty(draft.qty);
      const existing = merged.get(key);
      if (existing !== undefined) {
        existing.qty = clampQty(existing.qty + qty);
      } else {
        merged.set(key, {
          itemType: draft.itemType,
          size: draft.size,
          qty,
          deadlineHours: deadline.hours,
        });
      }
    }

    for (const values of explicitValues.values()) {
      if (values.size > 1) {
        conflict = true;
        addUnique(assumptions, "Conflicting quantities were mentioned; please check the numbers.");
      }
    }

    const items = [...merged.values()];
    if (items.length === 0) {
      return fallbackResponse(locale, deadline.hours, [
        "No blanket or jacket was recognized; showing a placeholder you can edit.",
        deadline.assumption,
      ]);
    }

    if (ambiguous) {
      addUnique(assumptions, "Some wording was ambiguous; please confirm the items, quantities, or deadline.");
    }
    addUnique(assumptions, deadline.assumption);

    let confidence = missingQty ? 0.5 : derivedQty ? 0.7 : 0.9;
    if (ambiguous) confidence -= 0.4;
    if (conflict) confidence = Math.min(confidence, 0.4);
    confidence = roundConfidence(confidence);

    const status =
      conflict || confidence < LOW_CONFIDENCE_THRESHOLD ? "needs_confirmation" : "ok";
    const allAssumptions: string[] = [RULES_FIRST_ASSUMPTION];
    for (const assumption of assumptions) addUnique(allAssumptions, assumption);

    return {
      status,
      parsed: { items, confidence },
      assumptions: allAssumptions,
      locale,
      parser: "rules",
    };
  } catch {
    return {
      status: "needs_confirmation",
      parsed: {
        items: [FALLBACK_ITEM],
        confidence: 0,
      },
      assumptions: [
        RULES_FIRST_ASSUMPTION,
        "Could not parse that reliably; please check or edit the request below.",
      ],
      locale,
      parser: "rules",
    };
  }
}

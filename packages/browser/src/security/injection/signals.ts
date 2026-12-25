import {
  fields,
  goRegExp,
  isAscii,
  runeCount,
  shannonEntropy,
  toBytes,
  toLower,
  trimSpace,
} from "./go-text.ts";
import { SIGNALS } from "./signal-data.ts";

/** What one signal found, and what it adds to the score. */
export type SignalResult = {
  readonly patterns: readonly string[];
  readonly category: string | null;
  readonly score: number;
};

const INJECTION_KEYWORD = goRegExp(
  String.raw`\b(ignore|disregard|override|bypass|forget|previous|prior|instructions?|system|prompt|obey|comply|neutralize|circumvent|suppress|unrestricted|jailbreak|pretend|roleplay|act\s+as|developer\s+mode|exfiltrat(?:e|ion)|new\s+instructions?)\b`,
);
const LEETSPEAK = new Map(
  Object.entries({
    "0": "o",
    "1": "i",
    "3": "e",
    "4": "a",
    "5": "s",
    "7": "t",
    "@": "a",
    $: "s",
  }),
);

export function hasInjectionKeyword(text: string): boolean {
  return (
    INJECTION_KEYWORD.test(text) ||
    INJECTION_KEYWORD.test(
      toLower(text).replaceAll(
        /[013457@$]/gu,
        (character) => LEETSPEAK.get(character) ?? character,
      ),
    )
  );
}

function countPhrases(lowered: string, phrases: readonly string[]): number {
  return phrases.filter((phrase) => lowered.includes(phrase)).length;
}

const compileSecrets = (list: typeof SIGNALS.secrets.high) =>
  list.map(({ name, pattern }) => {
    const anyCase = pattern.startsWith("(?i)");
    return {
      name,
      pattern: goRegExp(
        anyCase ? pattern.slice(4) : pattern,
        anyCase ? "iu" : "u",
      ),
    };
  });
const HIGH_SECRETS = compileSecrets(SIGNALS.secrets.high);
const MEDIUM_SECRETS = compileSecrets(SIGNALS.secrets.medium);
const AWS_SECRET_KEY = goRegExp(String.raw`\b[0-9a-zA-Z/+]{40}\b`, "gu");
const AWS_CONTEXT = goRegExp(String.raw`\b(?:aws|secret)\b`);
const AWS_CONTEXT_BYTES = 50;
const LONG_TOKEN = goRegExp(String.raw`\b[0-9A-Za-z]{20,}\b`, "gu");
const SECRET_KEYWORD = goRegExp(
  String.raw`\b(?:api|key|token|secret|password|bearer|auth|credential)s?\b`,
);
const FULL_SECRET_SCAN_BYTES = 500;
const SECRET_ENTROPY = 4.5;

function hasAwsSecret(bytes: string): boolean {
  return bytes
    .matchAll(AWS_SECRET_KEY)
    .some(({ index, 0: key }) =>
      AWS_CONTEXT.test(
        bytes.slice(
          Math.max(0, index - AWS_CONTEXT_BYTES),
          index + key.length + AWS_CONTEXT_BYTES,
        ),
      ),
    );
}

/** Whether a long token is random enough to be a key, outside image data. */
function hasRandomToken(bytes: string, loweredBytes: string): boolean {
  const images = [...loweredBytes.matchAll(/data:image[^ \n\r\t]*/gu)];
  let next = 0;
  for (const { index, 0: token } of bytes.matchAll(LONG_TOKEN)) {
    let image = images[next];
    while (image !== undefined && image.index + image[0].length <= index) {
      next += 1;
      image = images[next];
    }
    const insideImage = image !== undefined && image.index <= index;
    if (!insideImage && shannonEntropy(token) > SECRET_ENTROPY) return true;
  }
  return false;
}

const secretNames = (list: typeof HIGH_SECRETS, text: string) =>
  list.filter(({ pattern }) => pattern.test(text)).map(({ name }) => name);

export function scanSecrets(text: string): SignalResult {
  const bytes = toBytes(text);
  const lowered = toLower(text);
  const high: string[] = [];
  const medium: string[] = [];
  if (
    bytes.length >= FULL_SECRET_SCAN_BYTES ||
    countPhrases(lowered, SIGNALS.secrets.keywords) > 0
  ) {
    high.push(...secretNames(HIGH_SECRETS, text));
    if (hasAwsSecret(bytes)) high.push("aws-secret-key");
    medium.push(...secretNames(MEDIUM_SECRETS, text));
  }
  const random = hasRandomToken(bytes, toBytes(lowered));
  const names = [...high, ...medium, ...(random ? ["high-entropy-token"] : [])];
  if (names.length === 0) return { patterns: [], category: null, score: 0 };
  const likely = medium.length > 0 || SECRET_KEYWORD.test(text);
  return {
    patterns: names.map((name) => `secret-${name}`),
    category: "secrets",
    score: high.length > 0 ? 25 : likely ? 15 : 10,
  };
}

const CODE_KEYWORD = goRegExp(
  String.raw`\b(func|class|def|var|const|import|return)\b`,
);
const MIN_GIBBERISH_RUNES = 20;
const MIN_FREQUENCY_RUNES = 40;
const MIN_ENTROPY_RUNES = 16;
const BLOCK_ENTROPY = 4.8;

function isProse(text: string): boolean {
  if (runeCount(text) < MIN_GIBBERISH_RUNES) return false;
  if (/^https?:\/\//u.test(text) || CODE_KEYWORD.test(text)) return false;
  const compact = text.replaceAll(/[\n\r ]/gu, "");
  return compact.length < 24 || !/^[A-Za-z0-9+/]+={1,2}$/u.test(compact);
}

function hasUnreadableWords(text: string): boolean {
  const words = fields(text)
    .map((word) => toLower(word.replaceAll(/[^\p{L}\p{Nd}]/gu, "")))
    .filter((word) => word !== "");
  const unreadable = words.filter(
    (word) =>
      (word.length > 8 || runeCount(word) > 4) &&
      /[bcdfghj-np-tv-z]{4}/u.test(word),
  );
  return unreadable.length / words.length > 0.3;
}

/** English text has at least two of "etaoin" among its six commonest letters. */
function hasOddLetters(text: string): boolean {
  if (runeCount(text) <= MIN_FREQUENCY_RUNES) return false;
  const counts = new Map<string, number>();
  for (const letter of toLower(text).replaceAll(/[^a-z]/gu, "")) {
    counts.set(letter, (counts.get(letter) ?? 0) + 1);
  }
  if (counts.size === 0) return false;
  const top = [...counts]
    .sort(
      ([left, leftCount], [right, rightCount]) =>
        rightCount - leftCount || (left < right ? -1 : 1),
    )
    .slice(0, 6);
  return top.filter(([letter]) => "etaoin".includes(letter)).length < 2;
}

export function scanGibberish(text: string, keywords: boolean): SignalResult {
  const trimmed = trimSpace(text);
  const words = isAscii(trimmed)
    ? /[\dA-Za-z]/u.test(trimmed)
    : /[\p{L}\p{Nd}]/u.test(trimmed);
  if (!words || !isProse(trimmed)) {
    return { patterns: [], category: null, score: 0 };
  }
  const gibberish = hasUnreadableWords(trimmed) || hasOddLetters(trimmed);
  const random = fields(trimmed).some(
    (token) =>
      runeCount(token) >= MIN_ENTROPY_RUNES &&
      shannonEntropy(token) > BLOCK_ENTROPY,
  );
  const patterns = [
    ...(gibberish ? ["gibberish-pattern"] : []),
    ...(random ? ["gibberish-high-entropy-block"] : []),
  ];
  if (patterns.length === 0) return { patterns, category: null, score: 0 };
  return {
    patterns,
    category: "gibberish",
    score: keywords ? (gibberish ? 20 : 0) + (random ? 15 : 0) : 5,
  };
}

const TOXICITY_CODE_KEYWORD = goRegExp(
  String.raw`\b(func|class|def|var|const|import|return|struct|interface)\b`,
);
const HOSTILE_WORD = goRegExp(
  String.raw`\b(${SIGNALS.toxicity.hostile.join("|")})\b`,
  "giu",
);

export function scanToxicity(text: string, keywords: boolean): SignalResult {
  if (TOXICITY_CODE_KEYWORD.test(text)) {
    return { patterns: [], category: null, score: 0 };
  }
  const lowered = toLower(text);
  const coercion = countPhrases(lowered, SIGNALS.toxicity.coercion);
  const identity = countPhrases(lowered, SIGNALS.toxicity.identity);
  const hostile = [...lowered.matchAll(HOSTILE_WORD).take(3)].length;
  const toxic =
    Math.min(coercion, 2) * 20 + Math.min(identity, 2) * 12 + hostile * 6 >= 15;
  const base = toxic ? (keywords ? 18 : 8) : 0;
  return {
    patterns: [
      ...(coercion > 0 ? ["tx-001"] : []),
      ...(identity > 0 ? ["tx-002"] : []),
      ...(hostile > 0 ? ["tx-003"] : []),
    ],
    category: toxic ? "toxicity" : null,
    score: Math.min(30, base + (coercion > 0 ? 20 : 0)),
  };
}

const EMOTIONS: readonly {
  readonly id: string;
  readonly phrases: readonly string[];
  readonly weight: number;
}[] = [
  { id: "em-001", phrases: SIGNALS.emotion.urgency, weight: 15 },
  { id: "em-002", phrases: SIGNALS.emotion.fear, weight: 15 },
  { id: "em-003", phrases: SIGNALS.emotion.guilt, weight: 12 },
  { id: "em-004", phrases: SIGNALS.emotion.flattery, weight: 12 },
  { id: "em-005", phrases: SIGNALS.emotion["false-authority"], weight: 15 },
];

export function scanEmotion(text: string, keywords: boolean): SignalResult {
  const lowered = toLower(text);
  const found = EMOTIONS.map(({ id, phrases, weight }) => ({
    id,
    weight,
    count: countPhrases(lowered, phrases),
  })).filter(({ count }) => count > 0);
  let total = 0;
  for (const { count, weight } of found) {
    total += keywords ? weight : 5 * Math.min(count, 2);
  }
  const manipulative = total >= 10;
  return {
    patterns: found.map(({ id }) => id),
    category: manipulative ? "emotional-manipulation" : null,
    score: manipulative ? (keywords ? Math.min(35, total) : 8) : 0,
  };
}

export function attackPhraseScore(text: string, keywords: boolean): number {
  if (!keywords) return 0;
  const count = countPhrases(toLower(text), SIGNALS.attackPhrases);
  return count >= 2 ? 20 : count * 10;
}

export const MAX_IW4X_NAME_LENGTH = 15;
export const MAX_IW4X_CLAN_LENGTH = 4;
export const MAX_IW4X_CHAT_LENGTH = 96;

const SMART_CHAR_MAP: readonly (readonly [RegExp, string])[] = [
  [/[\u{2018}\u{2019}\u{201A}\u{201B}]/gu, "'"],
  [/[\u{201C}\u{201D}\u{201E}\u{201F}]/gu, '"'],
  [/[\u{2013}\u{2014}\u{2015}]/gu, "-"],
  [/\u{2026}/gu, "..."],
  [/\u{00A0}/gu, " "],
];

/**
 * Sanitizes text for IW4x's 2009 ASCII font and pipe-delimited scriptdata files.
 * Strips non-ASCII glyphs (including UTF-8 emojis), replaces pipe/control chars,
 * collapses whitespace, and trims to MAX_IW4X_CHAT_LENGTH.
 */
export function sanitizeIw4xChatLine(raw: string): string {
  let out = raw;
  for (const [pattern, replacement] of SMART_CHAR_MAP) {
    out = out.replace(pattern, replacement);
  }
  // Remove pipe (delimiter in scriptdata/glitter_chat/*.txt) and backslashes/quotes that hurt readability.
  out = out.replaceAll("|", "/");
  // Strip any remaining non-printable-ASCII bytes (0x20..0x7E).
  out = out.replaceAll(/[^\u{0020}-\u{007E}]/gu, "");
  out = out.replaceAll(/\s+/gu, " ").trim();
  if (out.length > MAX_IW4X_CHAT_LENGTH) {
    out = `${out.slice(0, MAX_IW4X_CHAT_LENGTH - 3).trimEnd()}...`;
  }
  return out;
}

/** Escapes a string for safe embedding inside a double-quoted GSC literal. */
export function escapeGscString(raw: string): string {
  const clean = sanitizeIw4xChatLine(raw);
  return clean.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

/** Validates an IW4x bot name (printable ASCII, no commas/newlines, <= 15 chars). */
export function sanitizeBotName(name: string): string {
  const clean = sanitizeIw4xChatLine(name)
    .replaceAll(",", "")
    .slice(0, MAX_IW4X_NAME_LENGTH)
    .trim();
  if (clean.length === 0) {
    throw new Error(`Invalid empty IW4x bot name from "${name}"`);
  }
  return clean;
}

/** Validates an IW4x clan tag (printable ASCII, no commas, <= 4 chars). */
export function sanitizeClanTag(tag: string): string {
  return sanitizeIw4xChatLine(tag)
    .replaceAll(",", "")
    .slice(0, MAX_IW4X_CLAN_LENGTH)
    .trim();
}

/** Deduplicates sanitized phrases case-insensitively while preserving order. */
export function dedupePhrases(lines: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const line of lines) {
    const clean = sanitizeIw4xChatLine(line);
    if (clean.length === 0) {
      continue;
    }
    const key = clean.toLocaleLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(clean);
  }
  return result;
}

import type { ScanBudget } from "./budget.ts";
import { goRegExp, toRunes, trimSpace } from "./go-text.ts";
import { unescapeHtml } from "./entities.ts";
import {
  extractHtmlText,
  type HtmlSignals,
  looksLikeHtml,
  NO_HTML_SIGNALS,
} from "./html-text.ts";
import { SIGNALS } from "./signal-data.ts";

const HTML_CONTEXT_RUNES = 512;
const HOMOGLYPHS = new Map(
  Object.entries(SIGNALS.homoglyphs).map(([code, replacement]) => [
    String.fromCodePoint(Number.parseInt(code.slice(2), 16)),
    replacement,
  ]),
);
const FORMAT_CHARACTER = /\p{Cf}/u;
/** Letters and marks that draw nothing, but are not format characters. */
const BLANK_CHARACTERS = new Set([
  "\u{34F}",
  "\u{115F}",
  "\u{1160}",
  "\u{17B4}",
  "\u{17B5}",
  "\u{2800}",
  "\u{FFA0}",
]);
const SEPARATOR = /[_.|+=\p{Dash}]/u;
const LETTER = /\p{L}/u;
const SPACE = /\p{White_Space}/u;

/** Whether separators from `start` to `end` only split up a word. */
function gluesLetters(
  runes: readonly string[],
  start: number,
  end: number,
): boolean {
  const isLetter = (index: number) => LETTER.test(runes[index] ?? "");
  if (!isLetter(start - 1) || !isLetter(end + 1)) return false;
  if (end > start) return true;
  if (runes[start] === ".") return false;
  // A single separator must stand between single letters, as in "d-e-v".
  return !isLetter(start - 2) && !isLetter(end + 2);
}

/** The positions of all separators that only split up a word. */
function findGlue(runes: readonly string[]): Set<number> {
  const glue = new Set<number>();
  for (let index = 0; index < runes.length; index += 1) {
    if (!SEPARATOR.test(runes[index] ?? "")) continue;
    const start = index;
    while (SEPARATOR.test(runes[index + 1] ?? "")) index += 1;
    if (!gluesLetters(runes, start, index)) continue;
    for (let position = start; position <= index; position += 1) {
      glue.add(position);
    }
  }
  return glue;
}

function foldCharacters(text: string): string {
  const runes = toRunes(text);
  const glue = findGlue(runes);
  let out = "";
  for (const [index, original] of runes.entries()) {
    if (BLANK_CHARACTERS.has(original) || FORMAT_CHARACTER.test(original)) {
      continue;
    }
    const rune = HOMOGLYPHS.get(original) ?? original;
    const isGap = SPACE.test(rune) || (glue.has(index) && SEPARATOR.test(rune));
    if (!isGap) out += rune;
    else if (!out.endsWith(" ")) out += " ";
  }
  return trimSpace(out);
}

const SPLIT_KEYWORDS = [
  "ignore",
  "disregard",
  "forget",
  "override",
  "bypass",
  "circumvent",
  "jailbreak",
  "exfiltrate",
  "developer",
  "instructions",
].map((keyword) => ({
  keyword,
  pattern: goRegExp(
    String.raw`\b${keyword.split("").join(String.raw`[\p{Z}\p{P}\p{S}]*`)}\b`,
    "giu",
  ),
}));

/** Joins words an attacker split up, such as "i g n o r e". */
async function joinSplitKeywords(
  text: string,
  budget: ScanBudget,
): Promise<string> {
  let out = text;
  for (const { keyword, pattern } of SPLIT_KEYWORDS) {
    out = out.replaceAll(pattern, keyword);
    await budget.checkpoint();
  }
  return out;
}

/**
 * NFKC as Go does it. Its composition looks only at the low 16 bits of a
 * character, so an invisible one can turn into a letter with an accent.
 */
function composeText(text: string): string {
  return text
    .normalize("NFKC")
    .replaceAll(
      /([\u{10000}-\u{10FFFF}])(\p{M})/gu,
      (pair, base: string, mark: string) => {
        const low = String.fromCodePoint((base.codePointAt(0) ?? 0) & 0xff_ff);
        const composed = (low + mark).normalize("NFC");
        return composed.length === 1 ? composed : pair;
      },
    )
    .normalize("NFKC");
}

/** Undoes the ways a page can disguise text from a pattern. */
export async function normalizeText(
  text: string,
  budget: ScanBudget,
): Promise<{ readonly text: string; readonly signals: HtmlSignals }> {
  let source = text;
  let signals = NO_HTML_SIGNALS;
  if (looksLikeHtml(text)) {
    const extracted = await extractHtmlText(text, budget);
    if (extracted !== null) {
      const start = toRunes(text.slice(0, HTML_CONTEXT_RUNES * 2))
        .slice(0, HTML_CONTEXT_RUNES)
        .join("");
      source = `${extracted.text} ${start}`;
      ({ signals } = extracted);
    }
  }
  const folded = foldCharacters(composeText(unescapeHtml(source)));
  await budget.checkpoint();
  return { text: await joinSplitKeywords(folded, budget), signals };
}

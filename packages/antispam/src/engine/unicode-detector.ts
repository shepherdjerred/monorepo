import type {
  IncomingEmail,
  ObfuscationFlag,
  ObfuscationReport,
} from "./types.ts";

const LATIN_LETTER_RE = /\p{Script=Latin}/u;
const CONFUSABLE_NON_LATIN_RE =
  /[\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Greek}]/u;

const EXCESSIVE_JOINER_THRESHOLD = 3;

const RLO_CODEPOINT = 0x20_2e;
const RLI_CODEPOINT = 0x20_67;
const PDF_CODEPOINT = 0x20_2c;
const PDI_CODEPOINT = 0x20_69;

const HOMOGLYPH_TO_LATIN: Readonly<Record<string, string>> = {
  // Cyrillic -> Latin
  "\u{0410}": "A",
  "\u{0430}": "a",
  "\u{0412}": "B",
  "\u{0421}": "C",
  "\u{0441}": "c",
  "\u{0415}": "E",
  "\u{0435}": "e",
  "\u{041D}": "H",
  "\u{043D}": "h",
  "\u{0406}": "I",
  "\u{0456}": "i",
  "\u{0408}": "J",
  "\u{0458}": "j",
  "\u{041A}": "K",
  "\u{043A}": "k",
  "\u{041C}": "M",
  "\u{041E}": "O",
  "\u{043E}": "o",
  "\u{0420}": "P",
  "\u{0440}": "p",
  "\u{0405}": "S",
  "\u{0455}": "s",
  "\u{0422}": "T",
  "\u{0443}": "y",
  "\u{0425}": "X",
  "\u{0445}": "x",
  // Greek -> Latin
  "\u{0391}": "A",
  "\u{0392}": "B",
  "\u{0395}": "E",
  "\u{0396}": "Z",
  "\u{0397}": "H",
  "\u{0399}": "I",
  "\u{039A}": "K",
  "\u{039C}": "M",
  "\u{039D}": "N",
  "\u{039F}": "O",
  "\u{03BF}": "o",
  "\u{03A1}": "P",
  "\u{03A4}": "T",
  "\u{03A5}": "Y",
  "\u{03A7}": "X",
  // Armenian -> Latin
  "\u{0570}": "h",
  "\u{0578}": "n",
  "\u{0585}": "o",
  "\u{0555}": "O",
  "\u{054D}": "U",
};

function isVariationSelector(cp: number): boolean {
  return (
    (cp >= 0xfe_00 && cp <= 0xfe_0f) || (cp >= 0xe_01_00 && cp <= 0xe_01_ef)
  );
}

function isUnicodeTag(cp: number): boolean {
  return cp >= 0xe_00_00 && cp <= 0xe_00_7f;
}

function isBidiOverride(cp: number): boolean {
  return (cp >= 0x20_2a && cp <= 0x20_2e) || (cp >= 0x20_66 && cp <= 0x20_69);
}

function isInvisibleJoiner(cp: number): boolean {
  return cp === 0x20_60 || (cp >= 0x20_0b && cp <= 0x20_0d) || cp === 0xfe_ff;
}

function isBidiControlToStrip(cp: number): boolean {
  return isBidiOverride(cp) || cp === 0x20_0e || cp === 0x20_0f;
}

type FieldScanStats = {
  variationSelectors: number;
  unicodeTags: number;
  bidiOverrides: number;
  invisibleJoiners: number;
  mixedScriptTokens: string[];
};

function scanField(text: string): FieldScanStats {
  let variationSelectors = 0;
  let unicodeTags = 0;
  let bidiOverrides = 0;
  let invisibleJoiners = 0;

  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) {
      continue;
    }
    if (isVariationSelector(cp)) {
      variationSelectors += 1;
    } else if (isUnicodeTag(cp)) {
      unicodeTags += 1;
    } else if (isBidiOverride(cp)) {
      bidiOverrides += 1;
    } else if (isInvisibleJoiner(cp)) {
      invisibleJoiners += 1;
    }
  }

  const mixedScriptTokens: string[] = [];
  const tokens = text.split(/[\s<>(),;"'[\]/\\|]+/u);
  for (const token of tokens) {
    if (token.length < 2) {
      continue;
    }
    if (LATIN_LETTER_RE.test(token) && CONFUSABLE_NON_LATIN_RE.test(token)) {
      mixedScriptTokens.push(token);
    }
  }

  return {
    variationSelectors,
    unicodeTags,
    bidiOverrides,
    invisibleJoiners,
    mixedScriptTokens,
  };
}

function toCodePointStrings(text: string): string[] {
  const chars: string[] = [];
  for (const ch of text) {
    chars.push(ch);
  }
  return chars;
}

function readReversedSegment(
  chars: readonly string[],
  startIndex: number,
  endDelimiter: number,
): { readonly segment: string[]; readonly nextIndex: number } {
  const segment: string[] = [];
  let index = startIndex;
  while (index < chars.length) {
    const inner = chars[index];
    if (inner === undefined || inner === "\n" || inner === "\r") {
      break;
    }
    if (inner.codePointAt(0) === endDelimiter) {
      index += 1;
      break;
    }
    segment.push(inner);
    index += 1;
  }
  segment.reverse();
  return { segment, nextIndex: index };
}

function resolveBidiReversals(text: string): string {
  const chars = toCodePointStrings(text);
  const output: string[] = [];
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i];
    if (ch === undefined) {
      break;
    }
    const cp = ch.codePointAt(0);
    if (cp === RLO_CODEPOINT || cp === RLI_CODEPOINT) {
      const endDelimiter = cp === RLO_CODEPOINT ? PDF_CODEPOINT : PDI_CODEPOINT;
      const { segment, nextIndex } = readReversedSegment(
        chars,
        i + 1,
        endDelimiter,
      );
      output.push(...segment);
      i = nextIndex;
    } else {
      output.push(ch);
      i += 1;
    }
  }

  return output.join("");
}

function normalizeMixedScriptToken(token: string): string {
  if (!LATIN_LETTER_RE.test(token) || !CONFUSABLE_NON_LATIN_RE.test(token)) {
    return token;
  }
  let normalized = "";
  for (const ch of token) {
    normalized += HOMOGLYPH_TO_LATIN[ch] ?? ch;
  }
  return normalized;
}

/**
 * Strips invisible obfuscation characters, resolves RLO/RLI bidi reversals,
 * and folds mixed-script Latin/Cyrillic/Greek/Armenian homoglyphs so Stage 2
 * reads the underlying hidden text.
 */
export function normalizeObfuscatedText(text: string): string {
  const bidiResolved = resolveBidiReversals(text);

  let stripped = "";
  for (const ch of bidiResolved) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) {
      continue;
    }
    if (
      isVariationSelector(cp) ||
      isUnicodeTag(cp) ||
      isBidiControlToStrip(cp) ||
      isInvisibleJoiner(cp)
    ) {
      continue;
    }
    stripped += ch;
  }

  return stripped.replaceAll(/[^\s<>(),;"'[\]/\\|]+/gu, (token) =>
    normalizeMixedScriptToken(token),
  );
}

/**
 * Detects Unicode steganography, bidi spoofing, invisible joiner stuffing,
 * and mixed-script homoglyph obfuscation on RAW unstripped email fields.
 */
export function detectUnicodeObfuscation(
  email: Pick<IncomingEmail, "fromAddress" | "subject" | "excerptText">,
): ObfuscationReport {
  const fields: readonly { readonly name: string; readonly value: string }[] = [
    { name: "fromAddress", value: email.fromAddress },
    { name: "subject", value: email.subject },
    { name: "excerptText", value: email.excerptText ?? "" },
  ];

  const flagSet = new Set<ObfuscationFlag>();
  const details: string[] = [];
  let totalInvisibleJoiners = 0;

  for (const field of fields) {
    const stats = scanField(field.value);
    if (stats.variationSelectors > 0) {
      flagSet.add("variation_selectors");
      details.push(
        `${field.name}: ${String(stats.variationSelectors)} variation selector(s)`,
      );
    }
    if (stats.unicodeTags > 0) {
      flagSet.add("unicode_tags");
      details.push(
        `${field.name}: ${String(stats.unicodeTags)} Unicode tag char(s)`,
      );
    }
    if (stats.bidiOverrides > 0) {
      flagSet.add("bidi_overrides");
      details.push(
        `${field.name}: ${String(stats.bidiOverrides)} bidi override char(s)`,
      );
    }
    totalInvisibleJoiners += stats.invisibleJoiners;
    if (stats.mixedScriptTokens.length > 0) {
      flagSet.add("mixed_script_confusables");
      details.push(
        `${field.name}: ${String(stats.mixedScriptTokens.length)} mixed-script token(s)`,
      );
    }
  }

  if (totalInvisibleJoiners >= EXCESSIVE_JOINER_THRESHOLD) {
    flagSet.add("excessive_invisible_joiners");
    details.push(
      `total: ${String(totalInvisibleJoiners)} invisible joiner char(s)`,
    );
  }

  const flags = [...flagSet];
  return {
    hasObfuscation: flags.length > 0,
    flags,
    details,
    normalizedFromAddress: normalizeObfuscatedText(email.fromAddress),
    normalizedSubject: normalizeObfuscatedText(email.subject),
    normalizedExcerptText: normalizeObfuscatedText(email.excerptText ?? ""),
  };
}

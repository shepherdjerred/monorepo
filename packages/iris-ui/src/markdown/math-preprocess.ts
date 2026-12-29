import { isEscaped, skipInlineBackticks } from "#src/markdown/heal-tail.ts";

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\n]*)/u;
const CURRENCY_PROSE_RE =
  /^\d+(?:[,.]\d+)*[kKmMbB]?(?:[,;:]\s*|\s+)[a-zA-Z]{2,}/u;

type FenceInfo = {
  readonly char: string;
  readonly length: number;
};

type TokenStep = {
  readonly nextIndex: number;
  readonly output: string;
};

function isAsciiAlphaNum(code: number | undefined): boolean {
  if (code === undefined) return false;
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

function isHorizontalSpace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t";
}

function isWhitespace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

function wrapInlineMath(body: string): string {
  if (body.startsWith("$") || body.endsWith("$")) {
    return `$$ ${body} $$`;
  }
  return `$$${body}$$`;
}

function matchFenceOpen(text: string, lineStart: number): FenceInfo | null {
  const lineEnd = text.indexOf("\n", lineStart);
  const line =
    lineEnd === -1 ? text.slice(lineStart) : text.slice(lineStart, lineEnd);
  const match = FENCE_OPEN_RE.exec(line);
  const marker = match?.[1];
  const rest = match?.[2] ?? "";
  if (marker === undefined) return null;
  const char = marker[0];
  if (char === undefined) return null;
  if (char === "`" && rest.includes("`")) return null;
  return { char, length: marker.length };
}

function isFenceCloseLine(line: string, fence: FenceInfo): boolean {
  const trimmed = line.replace(/^ {0,3}/u, "").replace(/[ \t\r]+$/u, "");
  if (trimmed.length < fence.length) return false;
  for (const ch of trimmed) {
    if (ch !== fence.char) return false;
  }
  return true;
}

function consumeFencedCodeBlock(
  text: string,
  start: number,
  fence: FenceInfo,
): TokenStep {
  const firstNewline = text.indexOf("\n", start);
  if (firstNewline === -1) {
    return { nextIndex: text.length, output: text.slice(start) };
  }
  let pos = firstNewline + 1;
  while (pos < text.length) {
    const nl = text.indexOf("\n", pos);
    const lineEnd = nl === -1 ? text.length : nl;
    const line = text.slice(pos, lineEnd);
    const nextPos = nl === -1 ? text.length : nl + 1;
    if (isFenceCloseLine(line, fence)) {
      return { nextIndex: nextPos, output: text.slice(start, nextPos) };
    }
    pos = nextPos;
  }
  return { nextIndex: text.length, output: text.slice(start) };
}

function consumeInlineCodeSpan(text: string, start: number): TokenStep {
  const nextIndex = skipInlineBackticks(text, start);
  return { nextIndex, output: text.slice(start, nextIndex) };
}

function findDisplayBracketEnd(text: string, start: number): number {
  let pos = start + 2;
  while (pos < text.length - 1) {
    if (
      (pos === 0 || text[pos - 1] === "\n") &&
      matchFenceOpen(text, pos) !== null
    ) {
      return -1;
    }
    if (text[pos] === "\\" && text[pos + 1] === "]" && !isEscaped(text, pos)) {
      return pos;
    }
    pos += 1;
  }
  return -1;
}

function hasNonSpaceBeforeOnLine(text: string, index: number): boolean {
  let pos = index - 1;
  while (pos >= 0 && text[pos] !== "\n") {
    if (!isHorizontalSpace(text[pos])) return true;
    pos -= 1;
  }
  return false;
}

function hasNonSpaceAfterOnLine(text: string, index: number): boolean {
  let pos = index;
  while (pos < text.length && text[pos] !== "\n" && text[pos] !== "\r") {
    if (!isHorizontalSpace(text[pos])) return true;
    pos += 1;
  }
  return false;
}

function consumeDisplayBracket(text: string, start: number): TokenStep | null {
  if (isEscaped(text, start)) return null;
  const closeIdx = findDisplayBracketEnd(text, start);
  if (closeIdx === -1) return null;
  const body = text.slice(start + 2, closeIdx).trim();
  const nextIndex = closeIdx + 2;
  if (body === "") {
    return { nextIndex, output: text.slice(start, nextIndex) };
  }
  const lead = hasNonSpaceBeforeOnLine(text, start) ? "\n" : "";
  const trail = hasNonSpaceAfterOnLine(text, nextIndex) ? "\n" : "";
  return { nextIndex, output: `${lead}$$\n${body}\n$$${trail}` };
}

function isBlankLineAt(text: string, pos: number): boolean {
  if (text[pos] !== "\n") return false;
  if (text[pos + 1] === "\n") return true;
  return text[pos + 1] === "\r" && text[pos + 2] === "\n";
}

function findInlineParenEnd(text: string, start: number): number {
  let pos = start + 2;
  while (pos < text.length - 1) {
    if (isBlankLineAt(text, pos)) return -1;
    if (text[pos] === "\\" && text[pos + 1] === ")" && !isEscaped(text, pos)) {
      return pos;
    }
    pos += 1;
  }
  return -1;
}

function consumeInlineParen(text: string, start: number): TokenStep | null {
  if (isEscaped(text, start)) return null;
  const closeIdx = findInlineParenEnd(text, start);
  if (closeIdx === -1) return null;
  const nextIndex = closeIdx + 2;
  const body = text
    .slice(start + 2, closeIdx)
    .replaceAll(/\r?\n/gu, " ")
    .trim();
  if (body === "") {
    return { nextIndex, output: text.slice(start, nextIndex) };
  }
  return { nextIndex, output: wrapInlineMath(body) };
}

function skipDollarRun(text: string, start: number): number {
  let end = start;
  while (end < text.length && text[end] === "$") end += 1;
  return end;
}

function findDoubleDollarEnd(text: string, start: number): number {
  let pos = start + 2;
  while (pos < text.length - 1) {
    if (text[pos] !== "$" || text[pos + 1] !== "$" || isEscaped(text, pos)) {
      pos += 1;
      continue;
    }
    if (text[pos + 2] === "$") {
      pos = skipDollarRun(text, pos);
      continue;
    }
    return pos;
  }
  return -1;
}

function consumeDoubleDollar(text: string, start: number): TokenStep | null {
  if (isEscaped(text, start)) return null;
  if (text[start + 2] === "$") {
    let end = start + 3;
    while (end < text.length && text[end] === "$") {
      end += 1;
    }
    return { nextIndex: end, output: text.slice(start, end) };
  }
  const closeIdx = findDoubleDollarEnd(text, start);
  if (closeIdx === -1) {
    return { nextIndex: start + 2, output: "$$" };
  }
  const nextIndex = closeIdx + 2;
  const inner = text.slice(start + 2, closeIdx);
  const trimmed = inner.trim();
  if (trimmed === "") {
    return { nextIndex, output: text.slice(start, nextIndex) };
  }
  const standalone =
    !hasNonSpaceBeforeOnLine(text, start) &&
    !hasNonSpaceAfterOnLine(text, nextIndex);
  if (standalone) {
    return { nextIndex, output: `$$\n${trimmed}\n$$` };
  }
  return { nextIndex, output: text.slice(start, nextIndex) };
}

function canOpenSingleDollar(text: string, start: number): boolean {
  if (isEscaped(text, start)) return false;
  if (start + 1 >= text.length) return false;
  const nextChar = text[start + 1];
  if (nextChar === "$" || isWhitespace(nextChar)) return false;
  if (start > 0 && isAsciiAlphaNum(text.codePointAt(start - 1))) return false;
  return true;
}

function canCloseSingleDollar(text: string, pos: number): boolean {
  const prevChar = text[pos - 1];
  if (prevChar === "(" || isWhitespace(prevChar)) return false;
  const nextChar = text[pos + 1];
  if (nextChar === "$" || nextChar === "\\") return false;
  if (pos + 1 < text.length && isAsciiAlphaNum(text.codePointAt(pos + 1))) {
    return false;
  }
  return true;
}

function findSingleDollarEnd(text: string, start: number): number {
  let pos = start + 1;
  while (pos < text.length) {
    const ch = text[pos];
    if (ch === "\n" || ch === "\r" || ch === "`") return -1;
    if (ch === "$" && !isEscaped(text, pos)) {
      if (text[pos + 1] === "$") return -1;
      if (!canCloseSingleDollar(text, pos)) return -1;
      const inner = text.slice(start + 1, pos);
      if (inner === "" || CURRENCY_PROSE_RE.test(inner)) return -1;
      return pos;
    }
    pos += 1;
  }
  return -1;
}

function consumeSingleDollar(text: string, start: number): TokenStep | null {
  if (!canOpenSingleDollar(text, start)) return null;
  const closeIdx = findSingleDollarEnd(text, start);
  if (closeIdx === -1) return null;
  const inner = text.slice(start + 1, closeIdx);
  return { nextIndex: closeIdx + 1, output: wrapInlineMath(inner) };
}

function tryConsumeToken(text: string, index: number): TokenStep | null {
  const ch = text[index];
  if (ch === "`") return consumeInlineCodeSpan(text, index);
  if (ch === "\\") {
    const next = text[index + 1];
    if (next === "[") return consumeDisplayBracket(text, index);
    if (next === "(") return consumeInlineParen(text, index);
    return null;
  }
  if (ch === "$") {
    if (text[index + 1] === "$") return consumeDoubleDollar(text, index);
    return consumeSingleDollar(text, index);
  }
  return null;
}

function consumeAt(markdown: string, index: number): TokenStep | null {
  if (index === 0 || markdown[index - 1] === "\n") {
    const fence = matchFenceOpen(markdown, index);
    if (fence !== null) {
      return consumeFencedCodeBlock(markdown, index, fence);
    }
  }
  return tryConsumeToken(markdown, index);
}

/**
 * Normalizes LaTeX and currency-safe math delimiters before passing Markdown
 * to `remark-math` (configured with `singleDollarTextMath: false`):
 * - Preserves fenced code blocks and inline backtick code spans untouched.
 * - Converts `\[ ... \]` and standalone `$$ ... $$` to multiline display fences.
 * - Converts `\( ... \)` and verified inline `$ ... $` expressions to inline `$$ ... $$`.
 * - Leaves currency amounts (`~$68k`, `$700k`, `$12k`, `$0.0013`) and shell
 *   variables (`$PATH`, `$HOME`) completely untouched.
 */
export function preprocessMathDelimiters(markdown: string): string {
  if (
    !markdown.includes("$") &&
    !markdown.includes(String.raw`\[`) &&
    !markdown.includes(String.raw`\(`)
  ) {
    return markdown;
  }

  const parts: string[] = [];
  let chunkStart = 0;
  let index = 0;

  while (index < markdown.length) {
    const step = consumeAt(markdown, index);
    if (step !== null) {
      if (chunkStart < index) parts.push(markdown.slice(chunkStart, index));
      parts.push(step.output);
      index = step.nextIndex;
      chunkStart = index;
      continue;
    }
    index += 1;
  }

  if (chunkStart === 0) return markdown;
  if (chunkStart < markdown.length) parts.push(markdown.slice(chunkStart));
  return parts.join("");
}

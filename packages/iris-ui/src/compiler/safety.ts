import {
  ALLOWED_UI_COMPONENT_SET,
  LOWERCASE_SVG_TAG_MAP,
} from "@shepherdjerred/iris-protocol/ui-nodes";

const MAX_SOURCE_BYTES = 65_536;

const FORBIDDEN_IDENTIFIERS: readonly RegExp[] = [
  /\beval\b/u,
  /\bFunction\b/u,
  /\bglobalThis\b/u,
  /\bwindow\b/u,
  /\bdocument\b/u,
  /\bself\b/u,
  /\bfetch\b/u,
  /\bXMLHttpRequest\b/u,
  /\bWebSocket\b/u,
  /\bEventSource\b/u,
  /\bimportScripts\b/u,
  /\bindexedDB\b/u,
  /\bnavigator\b/u,
  /\blocalStorage\b/u,
  /\bsessionStorage\b/u,
  /\bconstructor\b/u,
  /\b__proto__\b/u,
  /\bprototype\b/u,
  /\bprocess\b/u,
  /\brequire\b/u,
  /\bimport\b/u,
  /\bBun\b/u,
];

export function skipQuotedLiteral(
  source: string,
  start: number,
  quote: string,
): number {
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return source.length;
}

function findInterpolationEnd(source: string, start: number): number {
  let depth = 1;
  let i = start;
  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (ch === '"' || ch === "'") {
      i = skipQuotedLiteral(source, i, ch);
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    i += 1;
  }
  return i;
}

function consumeTemplateLiteral(
  source: string,
  start: number,
  out: string[],
): number {
  out.push(" ");
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") return i + 1;
    if (ch === "$" && source[i + 1] === "{") {
      const exprStart = i + 2;
      const exprEnd = findInterpolationEnd(source, exprStart);
      out.push(
        " ",
        maskNonExecutableCode(source.slice(exprStart, exprEnd - 1)),
        " ",
      );
      i = exprEnd;
      continue;
    }
    i += 1;
  }
  return source.length;
}

function skipComment(code: string, start: number): number | null {
  const next = code[start + 1];
  if (next === "/") {
    const nl = code.indexOf("\n", start + 2);
    return nl === -1 ? code.length : nl + 1;
  }
  if (next === "*") {
    const end = code.indexOf("*/", start + 2);
    return end === -1 ? code.length : end + 2;
  }
  return null;
}

/**
 * Masks string literals, comments, and template literal text chunks while
 * preserving executable JS expressions (including `${...}` interpolations).
 */
export function maskNonExecutableCode(code: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < code.length) {
    const ch = code[i] ?? "";
    if (ch === "/") {
      const afterComment = skipComment(code, i);
      if (afterComment !== null) {
        out.push(" ");
        i = afterComment;
        continue;
      }
    }
    if (ch === '"' || ch === "'") {
      out.push(" ");
      i = skipQuotedLiteral(code, i, ch);
      continue;
    }
    if (ch === "`") {
      i = consumeTemplateLiteral(code, i, out);
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join("");
}

export function validateSourceSize(source: string): string | null {
  if (new TextEncoder().encode(source).byteLength > MAX_SOURCE_BYTES) {
    return "Widget source exceeds 64 KiB limit";
  }
  return null;
}

export function validateTranspiledSafety(transpiled: string): string | null {
  const executable = maskNonExecutableCode(transpiled);
  for (const pattern of FORBIDDEN_IDENTIFIERS) {
    if (pattern.test(executable)) {
      return `Disallowed identifier matched (${pattern.source})`;
    }
  }

  const intrinsicTagRe = /\bh\(\s*(?:"([^"]+)"|'([^']+)')/gu;
  for (const match of transpiled.matchAll(intrinsicTagRe)) {
    const tag = match[1] ?? match[2];
    if (
      tag !== undefined &&
      !ALLOWED_UI_COMPONENT_SET.has(tag) &&
      !Object.hasOwn(LOWERCASE_SVG_TAG_MAP, tag)
    ) {
      return `Component <${tag}> is not in the Iris UI catalog`;
    }
  }

  return null;
}

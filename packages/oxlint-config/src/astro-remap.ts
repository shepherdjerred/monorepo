import path from "node:path";
import {
  DiagnosticSeverity,
  type ConvertToTsxResult,
} from "@astrojs/astro2tsx";
import { normalizeRuleCode, type LintDiagnostic } from "./suppressions.js";

export type LineColumn = {
  line: number;
  column: number;
};

export type EmittedComponent = {
  kind: "component";
  absVirtualPath: string;
  origRelPath: string;
  origLines: string[];
  origLineStarts: number[];
  virtualText: string;
  virtualLineStarts: number[];
  converted: ConvertToTsxResult;
};

export type EmittedScript = {
  kind: "script";
  absVirtualPath: string;
  origRelPath: string;
  origLines: string[];
  origLineStarts: number[];
  scriptStartOffset: number;
  preambleLength: number;
  virtualText: string;
  virtualLineStarts: number[];
};

export type EmittedEntry = EmittedComponent | EmittedScript;

export type OxlintJsonDiagnostic = {
  message?: string;
  code?: string | null;
  severity?: string;
  filename?: string;
  help?: string;
  labels?: {
    span?: {
      offset?: number;
      length?: number;
    };
  }[];
};

function parseOxlintJsonDiagnostic(raw: unknown): OxlintJsonDiagnostic | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const map = new Map<string, unknown>(Object.entries(raw));
  const rawLabels = map.get("labels");
  const labels = Array.isArray(rawLabels)
    ? rawLabels.flatMap(
        (item: unknown): NonNullable<OxlintJsonDiagnostic["labels"]> => {
          if (
            typeof item !== "object" ||
            item === null ||
            Array.isArray(item)
          ) {
            return [];
          }
          const rawSpan = new Map<string, unknown>(Object.entries(item)).get(
            "span",
          );
          if (
            typeof rawSpan !== "object" ||
            rawSpan === null ||
            Array.isArray(rawSpan)
          ) {
            return [{}];
          }
          const spanMap = new Map<string, unknown>(Object.entries(rawSpan));
          const span: { offset?: number; length?: number } = {};
          const offset = spanMap.get("offset");
          if (typeof offset === "number") {
            span.offset = offset;
          }
          const length = spanMap.get("length");
          if (typeof length === "number") {
            span.length = length;
          }
          return [{ span }];
        },
      )
    : undefined;
  const diag: OxlintJsonDiagnostic = {};
  const message = map.get("message");
  if (typeof message === "string") {
    diag.message = message;
  }
  const code = map.get("code");
  if (typeof code === "string" || code === null) {
    diag.code = code;
  }
  const severity = map.get("severity");
  if (typeof severity === "string") {
    diag.severity = severity;
  }
  const filename = map.get("filename");
  if (typeof filename === "string") {
    diag.filename = filename;
  }
  const help = map.get("help");
  if (typeof help === "string") {
    diag.help = help;
  }
  if (labels !== undefined) {
    diag.labels = labels;
  }
  return diag;
}

export function parseOxlintJsonDiagnostics(
  raw: unknown,
): OxlintJsonDiagnostic[] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return [];
  }
  const rawDiagnostics = new Map<string, unknown>(Object.entries(raw)).get(
    "diagnostics",
  );
  if (!Array.isArray(rawDiagnostics)) {
    return [];
  }
  const diagnostics: OxlintJsonDiagnostic[] = [];
  for (const item of rawDiagnostics) {
    const parsed = parseOxlintJsonDiagnostic(item);
    if (parsed !== null) {
      diagnostics.push(parsed);
    }
  }
  return diagnostics;
}

/**
 * Compute 0-based UTF-16 start offset of each line in `text`.
 */
export function buildLineStarts(text: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text.codePointAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

/**
 * Convert a 0-based UTF-16 offset into 1-based `{ line, column }`.
 */
export function offsetToLineColumn(
  lineStarts: readonly number[],
  offset: number,
): LineColumn {
  const clamped = Math.max(0, offset);
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const midStart = lineStarts[mid];
    if (midStart !== undefined && midStart <= clamped) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  const lineStart = lineStarts[low] ?? 0;
  return {
    line: low + 1,
    column: clamped - lineStart + 1,
  };
}

/**
 * Convert 1-based `{ line, column }` to a 0-based UTF-16 offset.
 */
export function lineColumnToOffset(
  lineStarts: readonly number[],
  line: number,
  column: number,
): number {
  const lineIdx = Math.max(0, Math.min(line - 1, lineStarts.length - 1));
  const lineStart = lineStarts[lineIdx] ?? 0;
  return lineStart + Math.max(0, column - 1);
}

/**
 * Convert a UTF-8 byte offset (as emitted by Rust Oxlint JSON output) to a
 * UTF-16 code-unit offset (as used by JS strings and `@astrojs/astro2tsx`).
 */
export function utf8ByteOffsetToUtf16(
  text: string,
  byteOffset: number,
): number {
  if (byteOffset <= 0) {
    return 0;
  }
  const buf = Buffer.from(text, "utf8");
  if (buf.length === text.length) {
    return Math.min(byteOffset, text.length);
  }
  const clamped = Math.min(byteOffset, buf.length);
  return buf.subarray(0, clamped).toString("utf8").length;
}

/**
 * Map a 0-based UTF-16 offset in `convertToTsx().code` back to a 0-based UTF-16
 * offset in the original `.astro` file. Returns `null` if the offset lies in
 * compiler-synthesized wrapper code (such as `;{};<Fragment>`, the generated
 * `AstroComponent` function, or the synthetic `declare const Astro` tail).
 */
export function remapVirtualUtf16Offset(
  converted: ConvertToTsxResult,
  virtualUtf16Offset: number,
): number | null {
  if (
    virtualUtf16Offset >= converted.body.end ||
    (virtualUtf16Offset >= converted.frontmatter.end &&
      virtualUtf16Offset < converted.body.start)
  ) {
    return null;
  }

  for (const mapping of converted.mappings) {
    const [vStart, vLen, oStart, oLen] = mapping;
    if (
      vLen > 0 &&
      oLen > 0 &&
      virtualUtf16Offset >= vStart &&
      virtualUtf16Offset < vStart + vLen
    ) {
      const delta = virtualUtf16Offset - vStart;
      const clampedDelta = Math.min(delta, oLen - 1);
      return oStart + clampedDelta;
    }
  }

  return null;
}

const HTML_DISABLE_NEXT_LINE =
  /<!--\s*(?:oxlint|eslint)-disable-next-line[ \t]+([^\s>][^>]*?)-->/u;
const HTML_DISABLE_LINE =
  /<!--\s*(?:oxlint|eslint)-disable-line[ \t]+([^\s>][^>]*?)-->/u;

function directiveMatchesRule(
  directiveBody: string,
  ruleCode: string,
): boolean {
  const rulePart = directiveBody.split("--")[0]?.trim() ?? "";
  if (rulePart.length === 0) {
    return false;
  }
  const tokens = rulePart
    .split(/[,\s]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  const bareRule = ruleCode.includes("/")
    ? ruleCode.slice(ruleCode.indexOf("/") + 1)
    : ruleCode;
  return tokens.some((tok) => tok === ruleCode || tok === bareRule);
}

/**
 * Check whether an `.astro` template line is suppressed by an HTML comment
 * directive (`<!-- oxlint-disable-next-line rule -- reason -->` on the
 * preceding line, or `<!-- oxlint-disable-line rule -- reason -->` on the
 * same line).
 */
export function hasAstroHtmlDisableDirective(
  origLines: readonly string[],
  oneBasedLine: number,
  ruleCode: string | null,
): boolean {
  if (ruleCode === null || ruleCode.length === 0) {
    return false;
  }
  const zeroLine = oneBasedLine - 1;
  if (zeroLine > 0) {
    const prev = origLines[zeroLine - 1];
    if (prev !== undefined) {
      const nextMatch = HTML_DISABLE_NEXT_LINE.exec(prev);
      if (
        nextMatch?.[1] !== undefined &&
        directiveMatchesRule(nextMatch[1], ruleCode)
      ) {
        return true;
      }
    }
  }
  const curr = origLines[zeroLine];
  if (curr !== undefined) {
    const lineMatch = HTML_DISABLE_LINE.exec(curr);
    if (
      lineMatch?.[1] !== undefined &&
      directiveMatchesRule(lineMatch[1], ruleCode)
    ) {
      return true;
    }
  }
  return false;
}

export function collectCompileDiagnostics(
  origRelPath: string,
  origLineStarts: readonly number[],
  converted: ConvertToTsxResult,
): LintDiagnostic[] {
  const out: LintDiagnostic[] = [];
  for (const diag of converted.diagnostics) {
    if (diag.severity !== DiagnosticSeverity.Error) {
      continue;
    }
    const lc = offsetToLineColumn(origLineStarts, diag.position.start);
    out.push({
      filename: origRelPath,
      line: lc.line,
      column: lc.column,
      severity: "error",
      code: "astro/valid-compile",
      message: diag.message,
    });
  }
  return out;
}

/**
 * Astro's official `astro/astro-jsx.d.ts` defines `JSX.Element = HTMLElement | any`,
 * which simplifies to `any` and causes `typescript/no-unsafe-return` to fire on
 * every `{items.map((item) => <li>{item}</li>)}` callback in `.astro` templates.
 * Return `true` only when a `typescript/no-unsafe-return` diagnostic lies inside
 * the template body (`converted.body`) and its returned expression contains JSX.
 */
function isAstroJsxUnsafeReturn(
  entry: EmittedComponent,
  virtualUtf16Offset: number,
  byteLength: number | undefined,
): boolean {
  if (
    virtualUtf16Offset < entry.converted.body.start ||
    virtualUtf16Offset >= entry.converted.body.end
  ) {
    return false;
  }
  const endUtf16 =
    byteLength !== undefined && byteLength > 0
      ? Math.min(entry.virtualText.length, virtualUtf16Offset + byteLength + 16)
      : Math.min(entry.virtualText.length, virtualUtf16Offset + 200);
  const snippet = entry.virtualText.slice(virtualUtf16Offset, endUtf16);
  const trimmed = snippet.replace(/^return\b/u, "").trimStart();
  const withoutLeadingParens = trimmed.replace(/^(?:\(\s*)+/u, "");
  if (withoutLeadingParens.startsWith("<")) {
    return true;
  }
  return snippet.includes("/>") || snippet.includes("</");
}

export function remapOxlintDiagnostics(
  rawDiagnostics: readonly OxlintJsonDiagnostic[],
  cwd: string,
  entryMap: ReadonlyMap<string, EmittedEntry>,
): LintDiagnostic[] {
  const mapped: LintDiagnostic[] = [];

  for (const diag of rawDiagnostics) {
    const code = normalizeRuleCode(diag.code);
    const severity: "error" | "warning" =
      diag.severity === "warning" ? "warning" : "error";
    const message = diag.message ?? "Lint diagnostic";
    const help = diag.help;

    if (diag.filename === undefined) {
      mapped.push({
        filename: "tsconfig.json",
        line: 1,
        column: 1,
        severity,
        code,
        message,
        ...(help === undefined ? {} : { help }),
      });
      continue;
    }

    const absPath = path.resolve(cwd, diag.filename);
    const entry = entryMap.get(absPath);
    if (!entry) {
      if (code === "typescript/tsconfig-error") {
        mapped.push({
          filename: diag.filename,
          line: 1,
          column: 1,
          severity,
          code,
          message,
          ...(help === undefined ? {} : { help }),
        });
      }
      continue;
    }

    const span = diag.labels?.[0]?.span;
    const byteOffset = span?.offset;
    let origOffset: number | null;
    if (byteOffset === undefined) {
      origOffset = entry.kind === "script" ? entry.scriptStartOffset : 0;
    } else if (entry.kind === "component") {
      const virtualUtf16 = utf8ByteOffsetToUtf16(entry.virtualText, byteOffset);
      if (
        code === "typescript/no-unsafe-return" &&
        isAstroJsxUnsafeReturn(entry, virtualUtf16, span?.length)
      ) {
        continue;
      }
      if (
        code === "import/no-named-as-default" &&
        message.includes('.astro"')
      ) {
        continue;
      }
      origOffset = remapVirtualUtf16Offset(entry.converted, virtualUtf16);
    } else {
      const scriptUtf16 = utf8ByteOffsetToUtf16(entry.virtualText, byteOffset);
      if (scriptUtf16 < entry.preambleLength) {
        continue;
      }
      origOffset =
        entry.scriptStartOffset + (scriptUtf16 - entry.preambleLength);
    }

    if (origOffset === null) {
      continue;
    }

    const lc = offsetToLineColumn(entry.origLineStarts, origOffset);
    if (hasAstroHtmlDisableDirective(entry.origLines, lc.line, code)) {
      continue;
    }

    mapped.push({
      filename: entry.origRelPath,
      line: lc.line,
      column: lc.column,
      severity,
      code,
      message,
      ...(help === undefined ? {} : { help }),
    });
  }

  return mapped;
}

export function remapZodDiagnostics(
  zodDiagnostics: readonly LintDiagnostic[],
  cwd: string,
  entryMap: ReadonlyMap<string, EmittedEntry>,
): LintDiagnostic[] {
  const mapped: LintDiagnostic[] = [];
  for (const diag of zodDiagnostics) {
    const absPath = path.resolve(cwd, diag.filename);
    const entry = entryMap.get(absPath);
    if (!entry) {
      continue;
    }
    const virtualOffset = lineColumnToOffset(
      entry.virtualLineStarts,
      diag.line,
      diag.column,
    );
    let origOffset: number | null;
    if (entry.kind === "component") {
      origOffset = remapVirtualUtf16Offset(entry.converted, virtualOffset);
    } else if (virtualOffset < entry.preambleLength) {
      origOffset = null;
    } else {
      origOffset =
        entry.scriptStartOffset + (virtualOffset - entry.preambleLength);
    }
    if (origOffset === null) {
      continue;
    }
    const lc = offsetToLineColumn(entry.origLineStarts, origOffset);
    if (hasAstroHtmlDisableDirective(entry.origLines, lc.line, diag.code)) {
      continue;
    }
    mapped.push({
      ...diag,
      filename: entry.origRelPath,
      line: lc.line,
      column: lc.column,
    });
  }
  return mapped;
}

import { ALLOWED_UI_COMPONENT_SET } from "@shepherdjerred/iris-protocol/ui-nodes";
import { autoCloseStreamingJsx } from "#src/compiler/auto-close.ts";
import {
  skipQuotedLiteral,
  validateSourceSize,
  validateTranspiledSafety,
} from "#src/compiler/safety.ts";

export type CompileIrisUiResult =
  | {
      readonly ok: true;
      readonly compiledCode: string;
      readonly normalizedSource: string;
      readonly fallbackMarkdown: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly fallbackMarkdown: string;
    };

function normalizeExportDefault(source: string): string {
  const namedFn = /^\s*export\s+default\s+function\s+([A-Za-z_]\w*)/mu;
  const namedMatch = namedFn.exec(source);
  if (namedMatch !== null) {
    const fnName = namedMatch[1] ?? "App";
    return `${source.replace(namedFn, `function ${fnName}`)}\nreturn ${fnName}();`;
  }
  const anonFn = /^\s*export\s+default\s+function\s*\(/mu;
  if (anonFn.test(source)) {
    return `${source.replace(anonFn, "const __IrisDefault = function(")}\nreturn __IrisDefault();`;
  }
  const defaultExpr = /^\s*export\s+default\s+/mu;
  if (defaultExpr.test(source)) {
    return `${source.replace(defaultExpr, "const __IrisDefault = ")}\nreturn typeof __IrisDefault === "function" ? __IrisDefault() : __IrisDefault;`;
  }
  return source;
}

function isReturnKeywordAt(source: string, index: number): boolean {
  if (!source.startsWith("return", index)) return false;
  const before = index === 0 ? "" : (source[index - 1] ?? "");
  const after = source[index + 6] ?? "";
  return (before === "" || !/[\w$]/u.test(before)) && /[\s(<]/u.test(after);
}

function hasTopLevelReturn(source: string): boolean {
  let braceDepth = 0;
  let parenDepth = 0;
  let i = 0;
  while (i < source.length) {
    const ch = source[i] ?? "";
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipQuotedLiteral(source, i, ch);
      continue;
    }
    if (ch === "{") braceDepth += 1;
    else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
    else if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    else if (
      braceDepth === 0 &&
      parenDepth === 0 &&
      isReturnKeywordAt(source, i)
    ) {
      return true;
    }
    i += 1;
  }
  return false;
}

const JS_GLOBAL_COMPONENT_NAMES = new Set(["Math", "Map"]);

function wrapSourceBody(source: string): string {
  const normalized = normalizeExportDefault(source.trim());
  const body = hasTopLevelReturn(normalized)
    ? normalized
    : `return (\n${normalized}\n);`;
  const componentBindings = [...ALLOWED_UI_COMPONENT_SET]
    .filter((name) => !JS_GLOBAL_COMPONENT_NAMES.has(name))
    .map((name) => `const ${name} = "${name}";`)
    .join("\n");

  return [
    "function __irisRender(h, hooks, iris) {",
    "const { useState, useMemo, useCallback, usePlayback } = hooks;",
    componentBindings,
    body,
    "}",
  ].join("\n");
}

function extractFallbackMarkdown(source: string): string {
  const texts: string[] = [];
  const titleMatches = source.matchAll(
    /(?:title|label|heading)=["']([^"']{1,140})["']/gu,
  );
  for (const match of titleMatches) {
    const value = match[1]?.trim();
    if (value !== undefined && value !== "") texts.push(`**${value}**`);
  }
  const innerMatches = source.matchAll(/>([^<>{}\n]{2,200})</gu);
  for (const match of innerMatches) {
    const value = match[1]?.trim();
    if (value !== undefined && value !== "") texts.push(value);
  }
  if (texts.length === 0) {
    return "_Interactive Iris widget_";
  }
  return texts.slice(0, 12).join(" — ");
}

function transpileJsxToIrisCode(wrappedTsx: string): string {
  const transpiler = new Bun.Transpiler({
    loader: "tsx",
    jsxOptimizationInline: false,
    tsconfig: {
      compilerOptions: {
        jsx: "react",
        jsxFactory: "h",
        jsxFragmentFactory: "Fragment",
      },
    },
  });
  const transformed = transpiler.transformSync(wrappedTsx);
  return `${transformed}\nreturn __irisRender(h, hooks, iris);`;
}

export function compileIrisUi(
  rawSource: string,
  options: { readonly streaming?: boolean } = {},
): CompileIrisUiResult {
  const candidate =
    options.streaming === true
      ? autoCloseStreamingJsx(rawSource)
      : rawSource.trim();
  const fallbackMarkdown = extractFallbackMarkdown(candidate || rawSource);

  if (candidate === "") {
    return { ok: false, error: "Empty Iris UI block", fallbackMarkdown };
  }

  const sizeError = validateSourceSize(candidate);
  if (sizeError !== null) {
    return { ok: false, error: sizeError, fallbackMarkdown };
  }

  try {
    const wrapped = wrapSourceBody(candidate);
    const compiledCode = transpileJsxToIrisCode(wrapped);
    const safetyError = validateTranspiledSafety(compiledCode);
    if (safetyError !== null) {
      return { ok: false, error: safetyError, fallbackMarkdown };
    }
    return {
      ok: true,
      compiledCode,
      normalizedSource: candidate,
      fallbackMarkdown,
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to compile Iris UI";
    return { ok: false, error: message, fallbackMarkdown };
  }
}

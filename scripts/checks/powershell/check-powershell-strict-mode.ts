#!/usr/bin/env bun
/**
 * Fails when a tracked `*.ps1` or `*.psm1` script does not open with
 * `Set-StrictMode -Version Latest`.
 *
 * PSScriptAnalyzer has no built-in rule for `Set-StrictMode`, so this inspects
 * the script header: the first executable statement after leading comments,
 * `#Requires`, `[CmdletBinding()]` / `[OutputType()]` attributes, and any
 * leading `param(...)` block must be `Set-StrictMode -Version Latest`.
 *
 * `strict-mode-exemptions.json` records scripts that cannot run under strict
 * mode (e.g. an interactive shell profile), with the reason. It only shrinks:
 * an entry for a script that now passes or no longer exists fails the check.
 *
 *   bun run check-powershell-strict-mode
 */

import { trackedPowerShellFiles } from "../../tools/psscriptanalyzer.ts";
import {
  evaluate,
  runStrictModeGate,
} from "../shell/check-shell-strict-mode.ts";

function skipString(text: string, start: number, quote: "'" | '"'): number {
  let index = start + 1;
  while (index < text.length) {
    const ch = text[index];
    if (quote === '"' && ch === "`") {
      index += 2;
      continue;
    }
    if (ch === quote) {
      if (quote === "'" && text[index + 1] === "'") {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  return text.length;
}

function skipComment(text: string, start: number): number | undefined {
  if (text.startsWith("<#", start)) {
    const end = text.indexOf("#>", start + 2);
    return end === -1 ? text.length : end + 2;
  }
  if (text[start] === "#") {
    const newline = text.indexOf("\n", start + 1);
    return newline === -1 ? text.length : newline + 1;
  }
  return undefined;
}

function skipBalanced(
  text: string,
  startIndex: number,
  open: string,
  close: string,
): string {
  let depth = 1;
  let index = startIndex;
  while (index < text.length && depth > 0) {
    const ch = text[index];
    if (ch === "'" || ch === '"') {
      index = skipString(text, index, ch);
      continue;
    }
    const afterComment = skipComment(text, index);
    if (afterComment !== undefined) {
      index = afterComment;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) depth -= 1;
    index += 1;
  }
  return text.slice(index);
}

function stripOnePreambleItem(text: string): string | undefined {
  const trimmed = text.trimStart();
  if (trimmed !== text) return trimmed;
  const afterComment = skipComment(text, 0);
  if (afterComment !== undefined) return text.slice(afterComment);
  if (/^using\s+(?:namespace|module|assembly)\b/iu.test(text)) {
    const newline = text.indexOf("\n");
    return newline === -1 ? "" : text.slice(newline + 1);
  }
  if (/^\[(?:CmdletBinding|OutputType)\b/iu.test(text)) {
    return skipBalanced(text, 1, "[", "]");
  }
  const param = /^param\s*\(/iu.exec(text);
  if (param !== null) return skipBalanced(text, param[0].length, "(", ")");
  return undefined;
}

function stripLeadingPreamble(source: string): string {
  let text = source.replace(/^\u{FEFF}/u, "");
  for (
    let next = stripOnePreambleItem(text);
    next !== undefined;
    next = stripOnePreambleItem(text)
  ) {
    text = next;
  }
  return text;
}

/** Why a PowerShell script does not open with strict mode, or undefined when it does. */
export function strictModeProblem(source: string): string | undefined {
  const rest = stripLeadingPreamble(source);
  const firstLine = rest.split(/\r?\n/u, 1)[0]?.trim() ?? "";
  if (/^Set-StrictMode\s+-Version\s+Latest\b/iu.test(firstLine)) {
    return undefined;
  }
  return `first executable statement is not \`Set-StrictMode -Version Latest\` (found: ${firstLine || "nothing"})`;
}

export function evaluatePowerShellStrictMode(
  sources: ReadonlyMap<string, string>,
  exemptions: Readonly<Record<string, string>>,
): { readonly failures: readonly string[]; readonly checked: number } {
  return evaluate(sources, exemptions, strictModeProblem, "PowerShell");
}

if (import.meta.main) {
  const tracked = await trackedPowerShellFiles();
  const files = tracked.filter(
    (file) => file.endsWith(".ps1") || file.endsWith(".psm1"),
  );
  await runStrictModeGate({
    name: "check-powershell-strict-mode",
    scriptKind: "PowerShell",
    files,
    exemptionsFile: `${import.meta.dir}/strict-mode-exemptions.json`,
    problemOf: strictModeProblem,
    hint: "Open the script with `Set-StrictMode -Version Latest`.",
  });
}

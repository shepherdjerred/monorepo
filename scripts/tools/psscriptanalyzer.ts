#!/usr/bin/env bun
/**
 * Lints and format-checks tracked PowerShell files (`*.ps1`, `*.psm1`, `*.psd1`
 * outside `sandbox/`) with PSScriptAnalyzer 1.25.0:
 *   1. `Invoke-ScriptAnalyzer -Settings PSScriptAnalyzerSettings.psd1` — fails on
 *      any Error, Warning, or Information diagnostic.
 *   2. `Invoke-ScriptAnalyzer -SuppressedOnly` — fails if any diagnostic is
 *      suppressed via `SuppressMessageAttribute`.
 *   3. `Invoke-Formatter -Settings CodeFormattingOTBS` — fails if a file differs
 *      from the canonical OTBS formatting (line-ending normalized).
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { runAllowExit } from "../lib/run.ts";
import { trackedExistingFiles } from "../lib/tracked-files.ts";

const ROOT = path.resolve(import.meta.dir, "..", "..");
const SETTINGS_PATH = path.join(ROOT, "PSScriptAnalyzerSettings.psd1");
const REQUIRED_VERSION = "1.25.0";

const AnalyzerOutputSchema = z.object({
  diagnostics: z.array(
    z.object({
      file: z.string(),
      line: z.number(),
      severity: z.string(),
      rule: z.string(),
      message: z.string(),
    }),
  ),
  suppressed: z.array(
    z.object({
      file: z.string(),
      line: z.number(),
      rule: z.string(),
      message: z.string(),
    }),
  ),
  unformatted: z.array(z.string()),
});

/** True for tracked first-party PowerShell files outside `sandbox/`. */
export function isPowerShellFile(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/");
  if (normalized.startsWith("sandbox/")) return false;
  return /\.(?:ps1|psm1|psd1)$/u.test(normalized);
}

/** Every tracked PowerShell file outside `sandbox/`, sorted. */
export async function trackedPowerShellFiles(
  tracked?: readonly string[],
): Promise<string[]> {
  const files = tracked ?? (await trackedExistingFiles());
  return files.filter((file) => isPowerShellFile(file)).toSorted();
}

const ANALYZER_SCRIPT = String.raw`
param([Parameter(Mandatory)][string]$ConfigPath)
$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
Import-Module PSScriptAnalyzer -RequiredVersion $config.requiredVersion -ErrorAction Stop

$diagnostics = [System.Collections.Generic.List[object]]::new()
$suppressed = [System.Collections.Generic.List[object]]::new()
$unformatted = [System.Collections.Generic.List[string]]::new()
$crlf = [string][char]13 + [string][char]10
$lf = [string][char]10

foreach ($file in @($config.targetFiles)) {
    foreach ($record in @(Invoke-ScriptAnalyzer -Path $file -Settings $config.settingsPath)) {
        $diagnostics.Add([PSCustomObject]@{
            file     = $file
            line     = [int]$record.Line
            severity = [string]$record.Severity
            rule     = [string]$record.RuleName
            message  = [string]$record.Message
        })
    }
    foreach ($record in @(Invoke-ScriptAnalyzer -Path $file -Settings $config.settingsPath -SuppressedOnly)) {
        $suppressed.Add([PSCustomObject]@{
            file    = $file
            line    = [int]$record.Line
            rule    = [string]$record.RuleName
            message = [string]$record.Message
        })
    }
    if ($config.checkFormat) {
        $raw = [System.IO.File]::ReadAllText($file)
        $formatted = Invoke-Formatter -ScriptDefinition $raw -Settings CodeFormattingOTBS
        if ($raw.Replace($crlf, $lf) -cne $formatted.Replace($crlf, $lf)) {
            $unformatted.Add($file)
        }
    }
}

[PSCustomObject]@{
    diagnostics = @($diagnostics)
    suppressed  = @($suppressed)
    unformatted = @($unformatted)
} | ConvertTo-Json -Depth 5 -Compress
`;

/** Run PSScriptAnalyzer (and optionally Invoke-Formatter) over `files` via `pwsh`. */
export async function runPowerShellAnalyzer(
  files: readonly string[],
  options: {
    readonly checkFormat?: boolean;
    readonly settingsPath?: string;
    readonly cwd?: string;
    readonly pwshBin?: string;
    readonly displayPath?: (file: string) => string;
  } = {},
): Promise<string[]> {
  if (files.length === 0) return [];
  const cwd = options.cwd ?? ROOT;
  const settingsPath = options.settingsPath ?? SETTINGS_PATH;
  const checkFormat = options.checkFormat ?? true;
  const pwshBin = options.pwshBin ?? "pwsh";
  const display =
    options.displayPath ?? ((file: string) => path.relative(cwd, file));

  const absFiles = files.map((file) =>
    path.isAbsolute(file) ? file : path.resolve(cwd, file),
  );
  const workDir = await mkdtemp(path.join(tmpdir(), "psscriptanalyzer-"));
  const scriptPath = path.join(workDir, "analyze.ps1");
  const configPath = path.join(workDir, "config.json");
  try {
    await Promise.all([
      writeFile(scriptPath, ANALYZER_SCRIPT),
      writeFile(
        configPath,
        JSON.stringify({
          settingsPath,
          requiredVersion: REQUIRED_VERSION,
          checkFormat,
          targetFiles: absFiles,
        }),
      ),
    ]);
    const res = await runAllowExit(
      [
        pwshBin,
        "-NoProfile",
        "-NonInteractive",
        "-File",
        scriptPath,
        configPath,
      ],
      { cwd, capture: true, echoCapturedStdout: false },
    );
    if (res.exitCode !== 0) {
      throw new Error(
        `psscriptanalyzer: pwsh exited ${res.exitCode.toString()}\n${res.stderr.trim() || res.stdout.trim()}`,
      );
    }
    const parsed = AnalyzerOutputSchema.parse(JSON.parse(res.stdout.trim()));
    const failures: string[] = [];
    for (const item of parsed.diagnostics) {
      failures.push(
        `${display(item.file)}:${item.line.toString()}: [${item.severity}] ${item.rule}: ${item.message}`,
      );
    }
    for (const item of parsed.suppressed) {
      failures.push(
        `${display(item.file)}:${item.line.toString()}: suppressed finding ${item.rule}: ${item.message}`,
      );
    }
    for (const file of parsed.unformatted) {
      failures.push(
        `${display(file)}: not formatted with Invoke-Formatter -Settings CodeFormattingOTBS`,
      );
    }
    return failures;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const files = await trackedPowerShellFiles();
  if (files.length === 0) {
    throw new Error(
      "psscriptanalyzer: no PowerShell files found; the discovery rules are broken",
    );
  }
  const failures = await runPowerShellAnalyzer(files);
  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`);
    console.error(
      `\npsscriptanalyzer: FAIL (${failures.length.toString()} issue(s) across ${files.length.toString()} PowerShell files).`,
    );
    process.exit(1);
  }
  console.log(
    `psscriptanalyzer: OK (${files.length.toString()} PowerShell files linted and formatted)`,
  );
}

import { describe, expect, test } from "vitest";
import {
  evaluatePowerShellStrictMode,
  strictModeProblem,
} from "./check-powershell-strict-mode.ts";

describe("strictModeProblem", () => {
  test("accepts Set-StrictMode -Version Latest after comments, #Requires, using, nested OutputType, and comments in param block", () => {
    const script = [
      "<#",
      ".SYNOPSIS",
      "Fixture script",
      "#>",
      "using namespace System.Collections.Generic",
      "using module Pester",
      "#Requires -Version 7.4",
      "[CmdletBinding()]",
      "[OutputType([string])]",
      "param(",
      "    # don't close early on ) in a comment",
      "    <# block comment with ) and ' #>",
      "    [string]$Name = 'demo (1) ''quoted'''",
      ")",
      "",
      "Set-StrictMode -Version Latest",
      "$ErrorActionPreference = 'Stop'",
    ].join("\r\n");
    expect(strictModeProblem(script)).toBeUndefined();
  });

  test("rejects a script missing Set-StrictMode -Version Latest", () => {
    const script = [
      "# Missing strict mode",
      "$ErrorActionPreference = 'Stop'",
      "Write-Output 'hello'",
    ].join("\n");
    expect(strictModeProblem(script)).toContain(
      "first executable statement is not `Set-StrictMode -Version Latest`",
    );
  });

  test("rejects Set-StrictMode placed after another executable statement", () => {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "Set-StrictMode -Version Latest",
    ].join("\n");
    expect(strictModeProblem(script)).toContain("$ErrorActionPreference");
  });
});

describe("evaluatePowerShellStrictMode", () => {
  test("fails unexempted scripts and stale exemptions", () => {
    const sources = new Map([
      ["ok.ps1", "Set-StrictMode -Version Latest\nWrite-Output 'ok'\n"],
      ["bad.ps1", "Write-Output 'missing'\n"],
      ["exempt.ps1", "Write-Output 'profile'\n"],
    ]);
    const result = evaluatePowerShellStrictMode(sources, {
      "exempt.ps1": "interactive profile",
      "ok.ps1": "stale passing exemption",
      "deleted.ps1": "stale missing exemption",
    });
    expect(result.checked).toBe(3);
    expect(result.failures).toEqual([
      "ok.ps1: now passes; remove it from strict-mode-exemptions.json",
      "bad.ps1: first executable statement is not `Set-StrictMode -Version Latest` (found: Write-Output 'missing')",
      "deleted.ps1: exempted but not a tracked PowerShell script; remove the entry",
    ]);
  });
});

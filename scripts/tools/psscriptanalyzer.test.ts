import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  isPowerShellFile,
  runPowerShellAnalyzer,
  trackedPowerShellFiles,
} from "./psscriptanalyzer.ts";

describe("isPowerShellFile", () => {
  test("selects .ps1, .psm1, and .psd1 outside sandbox/", () => {
    expect(isPowerShellFile("PSScriptAnalyzerSettings.psd1")).toBe(true);
    expect(
      isPowerShellFile("packages/dotfiles-windows/dot_local/bin/hdr.ps1"),
    ).toBe(true);
    expect(
      isPowerShellFile(
        "packages/dotfiles-windows/homelab-recovery/RecoverySet.psm1",
      ),
    ).toBe(true);
    expect(
      isPowerShellFile("sandbox/archive/castle-casters/tools/zip.ps1"),
    ).toBe(false);
    expect(
      isPowerShellFile(
        "packages/dotfiles-windows/run_onchange_install-packages.ps1.tmpl",
      ),
    ).toBe(false);
  });

  test("trackedPowerShellFiles filters and sorts", async () => {
    const files = await trackedPowerShellFiles([
      "scripts/b.ps1",
      "sandbox/x.ps1",
      "PSScriptAnalyzerSettings.psd1",
      "packages/a.psm1",
    ]);
    expect(files).toEqual([
      "PSScriptAnalyzerSettings.psd1",
      "packages/a.psm1",
      "scripts/b.ps1",
    ]);
  });
});

describe("runPowerShellAnalyzer", () => {
  test("reports diagnostics, suppressions, and formatting diffs from pwsh JSON", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "psa-test-"));
    try {
      const fakePwsh = path.join(dir, "fake-pwsh");
      const target = path.join(dir, "bad.ps1");
      await writeFile(target, "Write-Host 'hi'\n");
      const payload = JSON.stringify({
        diagnostics: [
          {
            file: target,
            line: 1,
            severity: "Warning",
            rule: "PSAvoidUsingWriteHost",
            message: "File 'bad.ps1' uses Write-Host.",
          },
        ],
        suppressed: [
          {
            file: target,
            line: 1,
            rule: "PSAvoidUsingWriteHost",
            message: "Suppressed finding",
          },
        ],
        unformatted: [target],
      });
      await writeFile(fakePwsh, `#!/bin/sh\ncat <<'EOF'\n${payload}\nEOF\n`);
      await chmod(fakePwsh, 0o755);

      const failures = await runPowerShellAnalyzer([target], {
        cwd: dir,
        pwshBin: fakePwsh,
      });
      expect(failures).toEqual([
        "bad.ps1:1: [Warning] PSAvoidUsingWriteHost: File 'bad.ps1' uses Write-Host.",
        "bad.ps1:1: suppressed finding PSAvoidUsingWriteHost: Suppressed finding",
        "bad.ps1: not formatted with Invoke-Formatter -Settings CodeFormattingOTBS",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

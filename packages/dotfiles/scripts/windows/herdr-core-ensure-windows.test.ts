import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";

if (process.platform === "win32") {
  vi.setConfig({ testTimeout: 30_000 });
}

const ToastSchema = z.object({
  title: z.string(),
  body: z.string(),
});

async function readLines(filePath: string): Promise<string[]> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) return [];
  const raw = await file.text();
  const text = raw.trim();
  return text ? text.split(/\r?\n/) : [];
}

const temporaryDirectories: string[] = [];
const windowsRoot = path.resolve(
  import.meta.dirname,
  "../../../dotfiles-windows",
);
const scriptPath = path.join(
  windowsRoot,
  "dot_local/bin/herdr-core-ensure.ps1",
);
const taskTemplatePath = path.join(
  windowsRoot,
  "run_onchange_after_herdr-core-ensure-task.ps1.tmpl",
);
const windowsReadmePath = path.join(windowsRoot, "README.md");
const herdrSkillPath = path.resolve(
  import.meta.dirname,
  "../../dot_agents/skills/herdr-helper/SKILL.md",
);

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

type EnsureRunResult = {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly log: string;
  readonly calls: string[];
  readonly toasts: { title: string; body: string }[];
  readonly stoppedPids: number[];
};

async function runEnsureScenario(
  stateDir: string,
  driverBody: string,
): Promise<EnsureRunResult> {
  const callsFile = path.join(stateDir, "hc-calls.jsonl");
  const toastsFile = path.join(stateDir, "toasts.jsonl");
  const stoppedFile = path.join(stateDir, "stopped.jsonl");
  const driverPath = path.join(stateDir, "driver.ps1");

  const psScript = `
$ErrorActionPreference = 'Stop'
$scriptPath = '${scriptPath.replaceAll("'", "''")}'
$stateDir = '${stateDir.replaceAll("'", "''")}'
$callsFile = '${callsFile.replaceAll("'", "''")}'
$toastsFile = '${toastsFile.replaceAll("'", "''")}'
$stoppedFile = '${stoppedFile.replaceAll("'", "''")}'

$sendToast = {
    param([string]$Title, [string]$Body)
    @{ title = $Title; body = $Body } | ConvertTo-Json -Compress | Add-Content -Path $toastsFile -Encoding UTF8
}
$stopProcess = {
    param([int]$TargetPid)
    "$TargetPid" | Add-Content -Path $stoppedFile -Encoding UTF8
}
${driverBody}
`;
  await Bun.write(driverPath, psScript);

  const result = Bun.spawnSync(
    ["pwsh", "-NoProfile", "-NonInteractive", "-File", driverPath],
    {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );

  const logFile = Bun.file(path.join(stateDir, "ensure.log"));
  const log = (await logFile.exists()) ? await logFile.text() : "";
  const calls = await readLines(callsFile);
  const toastLines = await readLines(toastsFile);
  const toasts = toastLines.map((line) => ToastSchema.parse(JSON.parse(line)));
  const stoppedLines = await readLines(stoppedFile);
  const stoppedPids = stoppedLines.map(Number);

  return {
    exitCode: result.exitCode,
    stdout: new TextDecoder().decode(result.stdout),
    stderr: new TextDecoder().decode(result.stderr),
    log,
    calls,
    toasts,
    stoppedPids,
  };
}

test("HerdrCoreEnsure task template enforces Limited Interactive logon + 1m repetition", async () => {
  const template = await Bun.file(taskTemplatePath).text();
  expect(template).toContain(
    '{{ include "dot_local/bin/herdr-core-ensure.ps1" | sha256sum }}',
  );
  expect(template).toContain(
    '{{ include "dot_local/bin/run-hidden-powershell.wsf" | sha256sum }}',
  );
  expect(template).toContain("$name = 'HerdrCoreEnsure'");
  expect(template).toContain("-LogonType Interactive -RunLevel Limited");
  expect(template).toContain("New-ScheduledTaskTrigger -AtLogOn");
  expect(template).toContain("New-TimeSpan -Minutes 1");
  expect(template).toContain("-MultipleInstances IgnoreNew");
  expect(template).toContain("run-hidden-powershell.wsf");
});

test("Windows README and herdr-helper skill document HerdrCoreEnsure", async () => {
  const [readme, skill] = await Promise.all([
    Bun.file(windowsReadmePath).text(),
    Bun.file(herdrSkillPath).text(),
  ]);
  expect(readme).toContain("## Herdr core daemon");
  expect(readme).toContain("HerdrCoreEnsure");
  expect(readme).toContain("herdr-core-ensure.ps1");
  expect(readme).toContain("Start-ScheduledTask HerdrCoreEnsure");
  expect(skill).toContain("HerdrCoreEnsure");
  expect(skill).toContain("herdr-core-ensure.ps1");
});

describe.skipIf(process.platform !== "win32")(
  "herdr-core-ensure.ps1 Windows behavior",
  () => {
    test("starts an unelevated desktop core when stopped", async () => {
      const stateDir = await mkdtemp(path.join(tmpdir(), "hc-ensure-"));
      temporaryDirectories.push(stateDir);

      const res = await runEnsureScenario(
        stateDir,
        `
$invokeHc = {
    param([string[]]$HcArgs)
    ($HcArgs -join ' ') | Add-Content -Path $callsFile -Encoding UTF8
    if ($HcArgs[1] -eq 'status') {
        return [PSCustomObject]@{ ExitCode = 5; Stdout = ''; Stderr = '{"error":{"kind":"unavailable","message":"the Windows core is not reachable: The system cannot find the file specified. (os error 2)"}}' }
    }
    if ($HcArgs[1] -eq 'start') {
        return [PSCustomObject]@{ ExitCode = 0; Stdout = '{"pid":1001,"holders":[{"pid":1002,"terminals":0,"instance":"inst-fresh"}]}'; Stderr = '' }
    }
    throw "unexpected hc args: $($HcArgs -join ' ')"
}
$procInfo = {
    param([int]$TargetPid)
    [PSCustomObject]@{ Pid = $TargetPid; SessionId = 1; Elevated = $false; AccessDenied = $false }
}
& $scriptPath -StateDir $stateDir -SessionName 'test-start' -CurrentSessionId 1 -CurrentProcessElevated $false \`
    -InvokeHc $invokeHc -GetProcessInfo $procInfo -TestPipeExists { $false } -SendToast $sendToast -StopProcessById $stopProcess
`,
      );

      expect(res.exitCode).toBe(0);
      expect(res.calls).toEqual([
        "server status --json",
        "server start --json",
      ]);
      expect(res.log).toContain(
        "started unelevated herdr-core (pid 1001, session 1)",
      );
      expect(res.toasts).toEqual([]);
    });

    test("is a silent no-op when core and holders are unelevated in the desktop session", async () => {
      const stateDir = await mkdtemp(path.join(tmpdir(), "hc-ensure-"));
      temporaryDirectories.push(stateDir);

      const res = await runEnsureScenario(
        stateDir,
        `
$invokeHc = {
    param([string[]]$HcArgs)
    ($HcArgs -join ' ') | Add-Content -Path $callsFile -Encoding UTF8
    return [PSCustomObject]@{ ExitCode = 0; Stdout = '{"pid":2001,"holders":[{"pid":2002,"terminals":3,"instance":"inst-ok"}]}'; Stderr = '' }
}
$procInfo = {
    param([int]$TargetPid)
    [PSCustomObject]@{ Pid = $TargetPid; SessionId = 1; Elevated = $false; AccessDenied = $false }
}
& $scriptPath -StateDir $stateDir -SessionName 'test-ok' -CurrentSessionId 1 -CurrentProcessElevated $false \`
    -InvokeHc $invokeHc -GetProcessInfo $procInfo -TestPipeExists { $true } -SendToast $sendToast -StopProcessById $stopProcess
`,
      );

      expect(res.exitCode).toBe(0);
      expect(res.calls).toEqual(["server status --json"]);
      expect(res.log).toBe("");
      expect(res.toasts).toEqual([]);
      expect(res.stoppedPids).toEqual([]);
    });

    test("reports an elevated core once via log and toast without calling start or stop", async () => {
      const stateDir = await mkdtemp(path.join(tmpdir(), "hc-ensure-"));
      temporaryDirectories.push(stateDir);

      // Run both invocations in a single pwsh process to avoid paying two
      // PowerShell cold startups while still proving marker deduplication.
      const driver = `
$invokeHc = {
    param([string[]]$HcArgs)
    ($HcArgs -join ' ') | Add-Content -Path $callsFile -Encoding UTF8
    return [PSCustomObject]@{ ExitCode = 5; Stdout = ''; Stderr = '{"error":{"kind":"unavailable","message":"Access is denied. (os error 5)"}}' }
}
& $scriptPath -StateDir $stateDir -SessionName 'test-elev' -CurrentSessionId 1 -CurrentProcessElevated $false \`
    -InvokeHc $invokeHc -TestPipeExists { $true } -GetElevatedCoreMarker { 'holders-abc123' } -SendToast $sendToast -StopProcessById $stopProcess
& $scriptPath -StateDir $stateDir -SessionName 'test-elev' -CurrentSessionId 1 -CurrentProcessElevated $false \`
    -InvokeHc $invokeHc -TestPipeExists { $true } -GetElevatedCoreMarker { 'holders-abc123' } -SendToast $sendToast -StopProcessById $stopProcess
`;
      const result = await runEnsureScenario(stateDir, driver);
      expect(result.exitCode).toBe(0);
      expect(result.calls).toEqual([
        "server status --json",
        "server status --json",
      ]);
      expect(result.log).toContain("OSC 7577 auto-resume is disabled");
      expect(result.toasts).toHaveLength(1);
      expect(result.toasts[0]?.title).toBe("Herdr core is elevated");
      expect(result.stoppedPids).toEqual([]);
      expect(result.log.trim().split(/\r?\n/)).toHaveLength(1);
    });

    test("restarts an unelevated wrong-session core and stops idle wrong-session holder only when childless", async () => {
      const stateDir = await mkdtemp(path.join(tmpdir(), "hc-ensure-"));
      temporaryDirectories.push(stateDir);

      const res = await runEnsureScenario(
        stateDir,
        `
$script:restarted = $false
$invokeHc = {
    param([string[]]$HcArgs)
    ($HcArgs -join ' ') | Add-Content -Path $callsFile -Encoding UTF8
    if ($HcArgs[1] -eq 'restart') {
        $script:restarted = $true
        return [PSCustomObject]@{ ExitCode = 0; Stdout = '{"pid":3101}'; Stderr = '' }
    }
    if (-not $script:restarted) {
        return [PSCustomObject]@{ ExitCode = 0; Stdout = '{"pid":3001,"holders":[{"pid":3002,"terminals":0,"instance":"inst-idle"},{"pid":3003,"terminals":0,"instance":"inst-raced"},{"pid":3004,"terminals":2,"instance":"inst-live"}]}'; Stderr = '' }
    }
    return [PSCustomObject]@{ ExitCode = 0; Stdout = '{"pid":3101,"holders":[{"pid":3002,"terminals":0,"instance":"inst-idle"},{"pid":3003,"terminals":0,"instance":"inst-raced"},{"pid":3004,"terminals":2,"instance":"inst-live"}]}'; Stderr = '' }
}
$procInfo = {
    param([int]$TargetPid)
    if ($TargetPid -eq 3101) {
        return [PSCustomObject]@{ Pid = $TargetPid; SessionId = 1; Elevated = $false; AccessDenied = $false }
    }
    return [PSCustomObject]@{ Pid = $TargetPid; SessionId = 0; Elevated = $false; AccessDenied = $false }
}
$childPids = {
    param([int]$ParentPid)
    if ($ParentPid -eq 3003) { return @(9999) } # race: gained a child
    return @()
}
& $scriptPath -StateDir $stateDir -SessionName 'test-restart' -CurrentSessionId 1 -CurrentProcessElevated $false \`
    -InvokeHc $invokeHc -GetProcessInfo $procInfo -GetChildPids $childPids -TestPipeExists { $true } -SendToast $sendToast -StopProcessById $stopProcess
`,
      );

      expect(res.exitCode).toBe(0);
      expect(res.calls).toEqual([
        "server status --json",
        "server restart --fresh --json",
        "server status --json",
      ]);
      expect(res.stoppedPids).toEqual([3002]);
      expect(res.toasts).toHaveLength(1);
      expect(res.toasts[0]?.title).toBe("Herdr holder needs replacing");
      expect(res.toasts[0]?.body).toContain("3004");
    });

    test("refuses to spawn a core if invoked elevated or in Session 0", async () => {
      const stateDir = await mkdtemp(path.join(tmpdir(), "hc-ensure-"));
      temporaryDirectories.push(stateDir);

      const res = await runEnsureScenario(
        stateDir,
        `
$invokeHc = {
    param([string[]]$HcArgs)
    ($HcArgs -join ' ') | Add-Content -Path $callsFile -Encoding UTF8
    throw "should never invoke hc"
}
& $scriptPath -StateDir $stateDir -SessionName 'test-guard' -CurrentSessionId 1 -CurrentProcessElevated $true \`
    -InvokeHc $invokeHc -SendToast $sendToast
`,
      );

      expect(res.exitCode).toBe(0);
      expect(res.calls).toEqual([]);
      expect(res.log).toContain("refused to manage herdr-core");
      expect(res.toasts).toEqual([]);
    });
  },
);

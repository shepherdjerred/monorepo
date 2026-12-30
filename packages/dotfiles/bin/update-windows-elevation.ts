import { isLikelyWingetId } from "./update_windows_packages.ts";

type ElevatedWingetRequest = {
  readonly packageIds: readonly string[];
  readonly homeDir: string;
  readonly log: (message: string) => void;
};

type ElevatedWingetResult = {
  readonly transcriptPath: string;
} & (
  | { readonly kind: "completed"; readonly failures: readonly string[] }
  | {
      readonly kind: "pending";
      readonly reason: "cancelled" | "no-interactive-session";
    }
);

export type RunElevatedWinget = (
  request: ElevatedWingetRequest,
) => Promise<ElevatedWingetResult>;

const POWERSHELL = String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`;

const LAUNCH = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$sessionId = (Get-Process -Id $PID).SessionId
$desktop = Get-Process -Name explorer -ErrorAction SilentlyContinue |
    Where-Object { $_.SessionId -eq $sessionId } | Select-Object -First 1
if ($sessionId -eq 0 -or $null -eq $desktop) {
    Add-Content -LiteralPath $TranscriptPath -Value 'Interactive desktop session unavailable.'
    exit 2
}

# RunAs uses ShellExecute, which cannot redirect the child's streams.
# The child writes the transcript itself, with no visible console to pause.
$arguments = '-NoProfile -NonInteractive -EncodedCommand ' + $WorkerCommand
$start = [System.Diagnostics.ProcessStartInfo]::new()
$start.FileName = Join-Path $PSHOME 'powershell.exe'
$start.Arguments = $arguments
$start.UseShellExecute = $true
$start.Verb = 'runas'
$start.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
$process = $null
try {
    # Use Process.Start directly. Start-Process converts the Win32 error
    # into a message and discards NativeErrorCode, including UAC cancellation.
    $process = [System.Diagnostics.Process]::Start($start)
    $process.WaitForExit()
    if ($process.ExitCode -eq 0) { exit 0 }
    exit 1
} catch {
    $exception = $_.Exception
    while ($null -ne $exception) {
        if ($exception -is [System.ComponentModel.Win32Exception] -and $exception.NativeErrorCode -eq 1223) {
            Add-Content -LiteralPath $TranscriptPath -Value 'Administrator approval cancelled.'
            exit 3
        }
        $exception = $exception.InnerException
    }
    throw
} finally {
    if ($null -ne $process) { $process.Dispose() }
}
`;

const WORKER = String.raw`
$ErrorActionPreference = 'Stop'
try {
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'The machine-wide WinGet pass requires an Administrator token.'
    }
    $appInstaller = Get-AppxPackage -Name 'Microsoft.DesktopAppInstaller'
    if ($null -eq $appInstaller) {
        throw 'The registered Microsoft Desktop App Installer package could not be found.'
    }
    $winget = Join-Path $appInstaller.InstallLocation 'winget.exe'
    $failures = 0
    foreach ($id in ($PackageIds -split ',')) {
        Add-Content -LiteralPath $TranscriptPath -Value "Upgrading $id (machine scope)"
        # Windows PowerShell surfaces native stderr as error records in a pipe.
        # Preserve those lines and use the native exit code to judge the result.
        $ErrorActionPreference = 'Continue'
        & $winget upgrade --id $id --exact --source winget --scope machine --silent --disable-interactivity --accept-package-agreements --accept-source-agreements 2>&1 |
            ForEach-Object { Add-Content -LiteralPath $TranscriptPath -Value "    $_" -ErrorAction Stop }
        $code = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
        Add-Content -LiteralPath $TranscriptPath -Value "Exit $code for $id"
        if ($code -notin @(0, -1978335189)) { $failures++ }
    }
    if ($failures -gt 0) { exit 1 }
    exit 0
} catch {
    Add-Content -LiteralPath $TranscriptPath -Value "Machine-wide WinGet pass failed: $_"
    exit 1
}
`;

function encodePowerShell(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

function powerShellLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export async function runElevatedWinget(
  request: ElevatedWingetRequest,
  transcriptPath: string,
): Promise<ElevatedWingetResult> {
  if (
    request.packageIds.length === 0 ||
    !request.packageIds.every(isLikelyWingetId)
  ) {
    throw new Error(
      "Expected exact WinGet package IDs for elevated maintenance",
    );
  }
  request.log(`[winget] Administrator pass transcript: ${transcriptPath}`);
  const transcript = `$TranscriptPath = ${powerShellLiteral(transcriptPath)}`;
  const packages = `$PackageIds = ${powerShellLiteral(request.packageIds.join(","))}`;
  const worker = encodePowerShell([transcript, packages, WORKER].join("\n"));
  const launcher = encodePowerShell(
    [transcript, `$WorkerCommand = '${worker}'`, LAUNCH].join("\n"),
  );
  const subprocess = Bun.spawn(
    [
      POWERSHELL,
      "-NoProfile",
      "-NonInteractive",
      "-OutputFormat",
      "Text",
      "-EncodedCommand",
      launcher,
    ],
    {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const [exitCode, stderr] = await Promise.all([
    subprocess.exited,
    new Response(subprocess.stderr).text(),
  ]);
  if (exitCode === 2) {
    return {
      kind: "pending",
      reason: "no-interactive-session",
      transcriptPath,
    };
  }
  if (exitCode === 3) {
    return { kind: "pending", reason: "cancelled", transcriptPath };
  }
  const detail = stderr.trim();
  return {
    kind: "completed",
    failures:
      exitCode === 0
        ? []
        : [
            `Machine-wide WinGet upgrades failed (exit ${String(exitCode)}). See ${transcriptPath}${detail ? `. ${detail}` : ""}`,
          ],
    transcriptPath,
  };
}

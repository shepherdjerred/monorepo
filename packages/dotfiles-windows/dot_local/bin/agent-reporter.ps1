# Runs `toolkit agent daemon run` unelevated in the interactive desktop session
# as the Windows counterpart of macOS's com.jerred.agent-reporter LaunchAgent.
#
# Registered as the ToolkitAgentReporter logon + 1-minute watchdog task
# (RunLevel: Limited, LogonType: Interactive) by
# run_onchange_after_agent-reporter-task.ps1.tmpl.
param(
    [switch]$Scheduled,
    [string]$ToolkitPath = '',
    [int]$IntervalSec = 20,
    [string]$StateDir = (Join-Path $HOME '.local/state/agent-reporter'),
    [string]$MutexName = 'Local\ToolkitAgentReporter',
    [switch]$Once
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$taskHostProcess = $null
if ($Scheduled) {
    # Task Scheduler can stop wscript without stopping its PowerShell child.
    $taskHostProcess = (Get-Process -Id $PID).Parent
    if (-not $taskHostProcess -or $taskHostProcess.ProcessName -ne 'wscript') {
        throw 'The agent reporter launcher is no longer running.'
    }
}

# Resolve toolkit.exe (skip silently if toolkit is not installed yet).
if (-not $ToolkitPath) {
    $candidate = Join-Path $HOME '.local\bin\toolkit.exe'
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        $ToolkitPath = $candidate
    } else {
        $cmd = Get-Command toolkit.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($cmd) { $ToolkitPath = $cmd.Source }
    }
}
if (-not $ToolkitPath -or -not (Test-Path -LiteralPath $ToolkitPath -PathType Leaf)) {
    return
}

$logsDir = Join-Path $StateDir 'logs'
$logPath = Join-Path $logsDir 'daemon.log'

function Write-DaemonLog([string]$Message) {
    New-Item -ItemType Directory -Force -Path $logsDir | Out-Null
    $line = '{0:yyyy-MM-ddTHH:mm:ssK} {1}' -f (Get-Date), $Message
    Add-Content -Path $logPath -Value $line -Encoding UTF8
    if ((Get-Item -LiteralPath $logPath).Length -gt 1MB) {
        Move-Item -Force -LiteralPath $logPath -Destination "$logPath.previous"
    }
}

$created = $false
$mutex = [System.Threading.Mutex]::new($false, $MutexName, [ref]$created)
$locked = $false
$proc = $null
$exitCode = 0

try {
    try {
        $locked = $mutex.WaitOne(0)
    } catch [System.Threading.AbandonedMutexException] {
        $locked = $true
    }
    if (-not $locked) { return }

    $psi = [System.Diagnostics.ProcessStartInfo]::new($ToolkitPath)
    $psi.ArgumentList.Add('agent')
    $psi.ArgumentList.Add('daemon')
    $psi.ArgumentList.Add('run')
    if ($Once) {
        $psi.ArgumentList.Add('--once')
    } else {
        $psi.ArgumentList.Add('--interval-sec')
        $psi.ArgumentList.Add([string]$IntervalSec)
    }
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true

    $proc = [System.Diagnostics.Process]::Start($psi)
    if (-not $proc) {
        Write-DaemonLog "ERROR: failed to start $ToolkitPath"
        exit 1
    }

    $outTask = $proc.StandardOutput.ReadLineAsync()
    $errTask = $proc.StandardError.ReadLineAsync()

    while ($true) {
        while ($outTask -and $outTask.IsCompleted) {
            $line = $outTask.GetAwaiter().GetResult()
            if ($null -eq $line) {
                $outTask = $null
            } else {
                Write-DaemonLog "[stdout] $line"
                $outTask = $proc.StandardOutput.ReadLineAsync()
            }
        }
        while ($errTask -and $errTask.IsCompleted) {
            $line = $errTask.GetAwaiter().GetResult()
            if ($null -eq $line) {
                $errTask = $null
            } else {
                Write-DaemonLog "[stderr] $line"
                $errTask = $proc.StandardError.ReadLineAsync()
            }
        }
        if ($taskHostProcess -and $taskHostProcess.HasExited) {
            if (-not $proc.HasExited) {
                try { $proc.Kill($true) } catch { Write-Verbose $_.Exception.Message }
            }
            break
        }
        if ($proc.HasExited -and $null -eq $outTask -and $null -eq $errTask) {
            $exitCode = $proc.ExitCode
            break
        }
        Start-Sleep -Milliseconds 250
    }
} finally {
    if ($proc) {
        if (-not $proc.HasExited) {
            try { $proc.Kill($true) } catch { Write-Verbose $_.Exception.Message }
        }
        $proc.Dispose()
    }
    if ($locked) {
        try { $mutex.ReleaseMutex() } catch { Write-Verbose $_.Exception.Message }
    }
    $mutex.Dispose()
}

if ($exitCode -ne 0) {
    Write-DaemonLog "agent-reporter exited with code $exitCode"
    exit $exitCode
}

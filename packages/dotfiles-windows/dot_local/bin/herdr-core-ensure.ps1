# Keeps this Windows PC's herdr-core (hc) daemon and its terminal holders
# running unelevated in the interactive desktop session (Session >= 1).
#
# herdr-core disables OSC 7577 program auto-resume whenever it runs elevated,
# and an elevated SSH-started core secures its named pipe with High Integrity
# (NO_READ_UP | NO_WRITE_UP), blocking unelevated desktop clients.
#
# Registered as the HerdrCoreEnsure logon + 1-minute task (RunLevel: Limited,
# LogonType: Interactive) by run_onchange_after_herdr-core-ensure-task.ps1.tmpl:
#
# - no core running (`hc server status` reports os error 2 / no pipe):
#   starts one unelevated in the interactive session via `hc server start`.
# - core running elevated (`Access is denied` / os error 5 or pipe unreachable):
#   cannot RPC-restart or stop an elevated core from a Limited task; logs and
#   posts a Windows toast once per core/holder instance with recovery steps.
# - core running unelevated in the wrong session (e.g., Session 0):
#   runs `hc server restart --fresh` to move the core into the desktop session
#   without ending running terminals.
# - bad holder (wrong session or elevated):
#   an unelevated holder with 0 terminals and 0 child processes is stopped so
#   the clean core creates a fresh desktop holder; a holder with live terminals
#   (or an elevated holder) is reported once by instance id and never ended.
#
# Prints/logs nothing when the core and all holders are already healthy.
param(
    [switch]$Scheduled,
    [string]$HcPath = '',
    [string]$StateDir = (Join-Path $HOME '.local/state/herdr-core-ensure'),
    [string]$CoreStateDir = '',
    [string]$SessionName = '',
    [int]$CurrentSessionId = -1,
    [switch]$NoToast,
    [nullable[bool]]$CurrentProcessElevated,
    [scriptblock]$GetProcessInfo,
    [scriptblock]$GetChildPids,
    [scriptblock]$StopProcessById,
    [scriptblock]$TestPipeExists,
    [scriptblock]$GetElevatedCoreMarker,
    [scriptblock]$SendToast,
    [scriptblock]$InvokeHc
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# Bind script-level parameters referenced inside nested helper functions or kept for launcher compatibility.
$null = $Scheduled
$script:CurrentSessionId = $CurrentSessionId
$script:NoToast = $NoToast
$script:CurrentProcessElevated = $CurrentProcessElevated
$script:GetProcessInfo = $GetProcessInfo
$script:GetChildPids = $GetChildPids
$script:StopProcessById = $StopProcessById
$script:TestPipeExists = $TestPipeExists
$script:GetElevatedCoreMarker = $GetElevatedCoreMarker
$script:SendToast = $SendToast

# Resolve hc.exe (skip silently if herdr-core is not installed).
if (-not $InvokeHc) {
    if (-not $HcPath) {
        $candidate = if ($env:LOCALAPPDATA) {
            Join-Path $env:LOCALAPPDATA 'Programs\herdr-core\hc.exe'
        } else {
            ''
        }
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            $HcPath = $candidate
        } else {
            $cmd = Get-Command hc -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($cmd) { $HcPath = $cmd.Source }
        }
    }
    if (-not $HcPath -or -not (Test-Path -LiteralPath $HcPath -PathType Leaf)) {
        return
    }
}

if (-not $SessionName) {
    $SessionName = if ($env:HC_SESSION) { $env:HC_SESSION } else { 'default' }
}
if (-not $CoreStateDir) {
    $base = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME 'AppData\Local' }
    $CoreStateDir = Join-Path (Join-Path $base 'herdr-core') $SessionName
}

$logPath = Join-Path $StateDir 'ensure.log'

function Write-EnsureLog([string]$Message) {
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    $line = '{0:yyyy-MM-ddTHH:mm:ssK} {1}' -f (Get-Date), $Message
    Add-Content -Path $logPath -Value $line -Encoding UTF8
    if ((Get-Item -LiteralPath $logPath).Length -gt 1MB) {
        Move-Item -Force -LiteralPath $logPath -Destination "$logPath.previous"
    }
}

function Send-EnsureToast([string]$Title, [string]$Body) {
    if ($NoToast) { return }
    if ($SendToast) {
        & $SendToast $Title $Body
        return
    }
    # Windows PowerShell 5.1 hosts the WinRT ToastNotificationManager projection
    # (pwsh 7+ does not). Pass title and body via environment variables so no
    # text is ever parsed as script.
    $toastScript = @(
        '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null'
        '$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)'
        '$text = $xml.GetElementsByTagName("text")'
        '$text.Item(0).AppendChild($xml.CreateTextNode($env:TOAST_TITLE)) > $null'
        '$text.Item(1).AppendChild($xml.CreateTextNode($env:TOAST_BODY)) > $null'
        '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe").Show([Windows.UI.Notifications.ToastNotification]::new($xml))'
    ) -join '; '
    try {
        $psi = [System.Diagnostics.ProcessStartInfo]::new('powershell.exe')
        $psi.ArgumentList.Add('-NoProfile')
        $psi.ArgumentList.Add('-NonInteractive')
        $psi.ArgumentList.Add('-WindowStyle')
        $psi.ArgumentList.Add('Hidden')
        $psi.ArgumentList.Add('-Command')
        $psi.ArgumentList.Add($toastScript)
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.Environment['TOAST_TITLE'] = $Title
        $psi.Environment['TOAST_BODY'] = $Body
        $proc = [System.Diagnostics.Process]::Start($psi)
        if ($proc) {
            if (-not $proc.WaitForExit(10000)) {
                try { $proc.Kill() } catch { Write-Verbose $_.Exception.Message }
                Write-EnsureLog "could not post Windows toast ($Title): timed out"
            } elseif ($proc.ExitCode -ne 0) {
                $err = $proc.StandardError.ReadToEnd().Trim()
                Write-EnsureLog "could not post Windows toast ($Title): exit $($proc.ExitCode) $err"
            }
        }
    } catch {
        Write-EnsureLog "could not post Windows toast ($Title): $($_.Exception.Message)"
    }
}

function Initialize-NativeElevationHelper {
    if (-not ('HerdrCoreEnsureNative' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class HerdrCoreEnsureNative {
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int pid);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr proc, uint access, out IntPtr token);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool GetTokenInformation(IntPtr token, int infoClass, out int info, int len, out int retLen);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr h);

    // Returns: 0 = unelevated, 1 = elevated, 2 = access denied (higher integrity), -1 = not found/error
    public static int TestElevated(int pid) {
        IntPtr p = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (p == IntPtr.Zero) {
            int err = Marshal.GetLastWin32Error();
            return err == 5 ? 2 : -1;
        }
        try {
            IntPtr t;
            if (!OpenProcessToken(p, 0x0008, out t)) { // TOKEN_QUERY
                int err = Marshal.GetLastWin32Error();
                return err == 5 ? 2 : -1;
            }
            try {
                int elev, ret;
                if (!GetTokenInformation(t, 20, out elev, 4, out ret)) { // TokenElevation
                    int err = Marshal.GetLastWin32Error();
                    return err == 5 ? 2 : -1;
                }
                return elev != 0 ? 1 : 0;
            } finally {
                CloseHandle(t);
            }
        } finally {
            CloseHandle(p);
        }
    }
}
'@
    }
}

function Test-SelfElevated {
    if ($null -ne $CurrentProcessElevated) {
        return [bool]$CurrentProcessElevated
    }
    $principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-EffectiveSessionId {
    if ($CurrentSessionId -ge 0) { return $CurrentSessionId }
    return (Get-Process -Id $PID).SessionId
}

function Get-TargetProcessInfo([int]$TargetPid) {
    if ($GetProcessInfo) {
        return & $GetProcessInfo $TargetPid
    }
    $proc = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
    if (-not $proc) { return $null }
    Initialize-NativeElevationHelper
    $elevCode = [HerdrCoreEnsureNative]::TestElevated($TargetPid)
    return [PSCustomObject]@{
        Pid          = $TargetPid
        SessionId    = [int]$proc.SessionId
        Elevated     = ($elevCode -eq 1 -or $elevCode -eq 2)
        AccessDenied = ($elevCode -eq 2)
    }
}

function Get-DirectChildPid([int]$ParentPid) {
    if ($GetChildPids) {
        return @(& $GetChildPids $ParentPid)
    }
    return @(
        Get-CimInstance Win32_Process -Filter "ParentProcessId = $ParentPid" -ErrorAction SilentlyContinue |
            ForEach-Object { [int]$_.ProcessId }
    )
}

function Stop-TargetProcess {
    [CmdletBinding(SupportsShouldProcess)]
    param([int]$TargetPid)
    if (-not $PSCmdlet.ShouldProcess("PID $TargetPid", 'Stop process')) { return }
    if ($StopProcessById) {
        & $StopProcessById $TargetPid
        return
    }
    Stop-Process -Id $TargetPid -Force -ErrorAction Stop
}

function Test-CorePipe {
    if ($TestPipeExists) {
        return [bool](& $TestPipeExists)
    }
    $escaped = [regex]::Escape($SessionName)
    $pattern = "^herdr-core-.+-$escaped\.sock$"
    $match = Get-ChildItem '\\.\pipe\' -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match $pattern } |
        Select-Object -First 1
    return ($null -ne $match)
}

function Get-ElevatedCoreReportKey {
    if ($GetElevatedCoreMarker) {
        return [string](& $GetElevatedCoreMarker)
    }
    $terminalsFile = Join-Path $CoreStateDir 'terminals.json'
    if (Test-Path -LiteralPath $terminalsFile -PathType Leaf) {
        try {
            $tj = Get-Content -LiteralPath $terminalsFile -Raw | ConvertFrom-Json
            if ($tj -and $tj.holder_pids) {
                $instances = @($tj.holder_pids.PSObject.Properties.Name | Sort-Object)
                if ($instances.Count -gt 0) {
                    return 'holders-' + ($instances -join '_')
                }
            }
        } catch { Write-Verbose $_.Exception.Message }
    }
    $procs = @(
        Get-CimInstance Win32_Process -Filter "Name = 'herdr-core.exe' OR Name = 'hc.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.SessionId -eq 0 -or [string]::IsNullOrEmpty($_.CommandLine) } |
            Sort-Object ProcessId |
            ForEach-Object {
                $ticks = if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }
                "$($_.ProcessId)-$ticks"
            }
    )
    if ($procs.Count -gt 0) {
        return 'pids-' + ($procs -join '_')
    }
    return 'elevated-unknown'
}

function Invoke-Hc([string[]]$HcArgs) {
    if ($InvokeHc) {
        return & $InvokeHc $HcArgs
    }
    $psi = [System.Diagnostics.ProcessStartInfo]::new($HcPath)
    foreach ($a in $HcArgs) { $psi.ArgumentList.Add($a) }
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $proc = [System.Diagnostics.Process]::Start($psi)
    $stdout = $proc.StandardOutput.ReadToEnd()
    $stderr = $proc.StandardError.ReadToEnd()
    $proc.WaitForExit()
    return [PSCustomObject]@{
        ExitCode = $proc.ExitCode
        Stdout   = $stdout.Trim()
        Stderr   = $stderr.Trim()
    }
}

function Get-SafeMarkerName([string]$Prefix, [string]$Key) {
    $sanitized = $Key -replace '[^A-Za-z0-9._-]', '_'
    if ($sanitized.Length -gt 120) {
        $bytes = [Text.Encoding]::UTF8.GetBytes($Key)
        $hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::HashData($bytes)).Replace('-', '').ToLowerInvariant().Substring(0, 16)
        $sanitized = $sanitized.Substring(0, 100) + '-' + $hash
    }
    return "$Prefix-$sanitized"
}

function Write-OnceReport([string]$Prefix, [string]$Key, [string]$LogMessage, [string]$ToastTitle, [string]$ToastBody) {
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    $markerName = Get-SafeMarkerName $Prefix $Key
    $markerPath = Join-Path $StateDir $markerName
    if (Test-Path -LiteralPath $markerPath -PathType Leaf) {
        return
    }
    # Prune superseded markers with the same prefix (only for elevated-core markers).
    if ($Prefix -eq 'reported-core') {
        Get-ChildItem -LiteralPath $StateDir -Filter "$Prefix-*" -File -ErrorAction SilentlyContinue |
            Remove-Item -Force -ErrorAction SilentlyContinue
    }
    Write-EnsureLog $LogMessage
    Set-Content -LiteralPath $markerPath -Value ((Get-Date).ToString('o')) -Encoding UTF8
    Send-EnsureToast -Title $ToastTitle -Body $ToastBody
}

# Serialize concurrent runs within this user session.
$created = $false
$mutex = [System.Threading.Mutex]::new($false, "Local\HerdrCoreEnsure-$SessionName", [ref]$created)
$locked = $false
try {
    try {
        $locked = $mutex.WaitOne(0)
    } catch [System.Threading.AbandonedMutexException] {
        $locked = $true
    }
    if (-not $locked) { return }

    $mySessionId = Get-EffectiveSessionId
    $selfElevated = Test-SelfElevated
    if ($selfElevated -or $mySessionId -eq 0) {
        Write-EnsureLog "WARNING: herdr-core-ensure refused to manage herdr-core because it was invoked in an unsafe context (elevated=$selfElevated, session=$mySessionId). Run via the HerdrCoreEnsure task (RunLevel: Limited, Interactive)."
        return
    }

    $statusRes = Invoke-Hc @('server', 'status', '--json')
    $status = $null

    if ($statusRes.ExitCode -ne 0) {
        $combined = ($statusRes.Stderr + ' ' + $statusRes.Stdout).Trim()
        $pipeExists = Test-CorePipe
        $isAccessDenied = ($combined -match 'Access is denied|os error 5|access_denied|elevated')

        if ($isAccessDenied -or $pipeExists) {
            $key = Get-ElevatedCoreReportKey
            $msg = "WARNING: herdr-core ($SessionName) is running elevated or inaccessible from unelevated desktop session $mySessionId ($combined). OSC 7577 auto-resume is disabled. When safe, run 'hc server stop; Start-ScheduledTask HerdrCoreEnsure' from an Admin terminal."
            $body = "Core is running elevated (OSC 7577 resume disabled). From an Admin shell when safe: hc server stop; Start-ScheduledTask HerdrCoreEnsure"
            Write-OnceReport -Prefix 'reported-core' -Key $key -LogMessage $msg -ToastTitle 'Herdr core is elevated' -ToastBody $body
            return
        }

        # Core is stopped: start it unelevated in the interactive desktop session.
        $startRes = Invoke-Hc @('server', 'start', '--json')
        if ($startRes.ExitCode -ne 0) {
            $startErr = ($startRes.Stderr + ' ' + $startRes.Stdout).Trim()
            Write-EnsureLog "ERROR: failed to start unelevated herdr-core ($SessionName) in session $($mySessionId): exit $($startRes.ExitCode) $startErr"
            exit 1
        }
        try {
            $status = $startRes.Stdout | ConvertFrom-Json
        } catch {
            Write-EnsureLog "started unelevated herdr-core ($SessionName) in session $mySessionId (unparseable JSON response)"
            return
        }
        Write-EnsureLog "started unelevated herdr-core (pid $($status.pid), session $mySessionId)"
    } else {
        $status = $statusRes.Stdout | ConvertFrom-Json
        # Core is reachable and unelevated; clear any stale elevated-core alert markers.
        if (Test-Path -LiteralPath $StateDir -PathType Container) {
            Get-ChildItem -LiteralPath $StateDir -Filter 'reported-core-*' -File -ErrorAction SilentlyContinue |
                Remove-Item -Force -ErrorAction SilentlyContinue
        }
    }

    if (-not $status -or -not $status.pid) { return }

    # Check the core process itself (e.g., unelevated core somehow started in Session 0).
    $corePid = [int]$status.pid
    $coreInfo = Get-TargetProcessInfo $corePid
    if ($coreInfo -and ($coreInfo.Elevated -or $coreInfo.SessionId -ne $mySessionId)) {
        if ($coreInfo.Elevated) {
            $key = "pid-$corePid-sess-$($coreInfo.SessionId)"
            $msg = "WARNING: herdr-core pid $corePid is elevated (session $($coreInfo.SessionId)); OSC 7577 auto-resume is disabled. When safe, run 'hc server stop; Start-ScheduledTask HerdrCoreEnsure' from an Admin terminal."
            $body = "Core pid $corePid is elevated (OSC 7577 disabled). From an Admin shell: hc server stop; Start-ScheduledTask HerdrCoreEnsure"
            Write-OnceReport -Prefix 'reported-core' -Key $key -LogMessage $msg -ToastTitle 'Herdr core is elevated' -ToastBody $body
            return
        }
        Write-EnsureLog "core $corePid is in session $($coreInfo.SessionId) (expected $mySessionId); restarting it into the desktop session"
        $restartRes = Invoke-Hc @('server', 'restart', '--fresh', '--json')
        if ($restartRes.ExitCode -ne 0) {
            $restartErr = ($restartRes.Stderr + ' ' + $restartRes.Stdout).Trim()
            Write-EnsureLog "ERROR: failed to restart core $($corePid): exit $($restartRes.ExitCode) $restartErr"
            exit 1
        }
        $afterRes = Invoke-Hc @('server', 'status', '--json')
        if ($afterRes.ExitCode -eq 0) {
            $status = $afterRes.Stdout | ConvertFrom-Json
        }
    }

    # Check every terminal holder reported by the core.
    $holders = @($status.holders)
    foreach ($holder in $holders) {
        if (-not $holder -or -not $holder.pid) { continue }
        $holderPid = [int]$holder.pid
        $holderInfo = Get-TargetProcessInfo $holderPid
        if (-not $holderInfo) { continue }
        if (-not $holderInfo.Elevated -and $holderInfo.SessionId -eq $mySessionId) {
            continue
        }

        $terminals = if ($null -ne $holder.terminals) { [int]$holder.terminals } else { 0 }
        $instance = if ($holder.instance) { [string]$holder.instance } else { "pid-$holderPid" }

        if ($terminals -eq 0 -and -not $holderInfo.Elevated) {
            # Re-verify zero child processes right before stopping to avoid a stale-count race.
            $children = @(Get-DirectChildPid $holderPid)
            if ($children.Count -gt 0) {
                continue
            }
            Write-EnsureLog "holder $holderPid (session $($holderInfo.SessionId)) holds no terminals; ending it so the desktop core creates a fresh holder"
            try {
                Stop-TargetProcess $holderPid
            } catch {
                Write-EnsureLog "could not stop idle holder $($holderPid): $($_.Exception.Message)"
            }
            continue
        }

        $reason = if ($holderInfo.Elevated) { "elevated, session $($holderInfo.SessionId)" } else { "session $($holderInfo.SessionId) != $mySessionId" }
        $msg = "WARNING: holder $holderPid ($reason) still runs $terminals terminal(s). Replacing it ends those terminals; when safe, run 'hc server stop; Start-ScheduledTask HerdrCoreEnsure' from an Admin terminal (or close those terminals)."
        $body = "Holder $holderPid runs $terminals terminal(s) ($reason). See ~/.local/state/herdr-core-ensure/ensure.log."
        Write-OnceReport -Prefix 'reported-holder' -Key $instance -LogMessage $msg -ToastTitle 'Herdr holder needs replacing' -ToastBody $body
    }
} finally {
    if ($locked) {
        try { $mutex.ReleaseMutex() } catch { Write-Verbose $_.Exception.Message }
    }
    $mutex.Dispose()
}

# Turns Windows HDR off while Steam Remote Play streams from this PC and turns
# it back on afterwards. An HDR desktop captured for Remote Play looks washed
# out on the Steam Deck, and games cannot output HDR while Windows HDR is off,
# so the whole session streams in SDR.
#
# Steam writes "Streaming started to <client>" when a session begins and
# "Encoding complete" when it ends; "Client version:" marks a Steam restart,
# which also ends any session. The watcher follows streaming_log.txt for those
# markers. Displays it turned off are recorded in the state file before they
# change, so a crash, logoff, or reboot mid-session still restores them.
#
# Registered as a logon task by run_onchange_steam-stream-hdr-task.ps1.tmpl.
# -LogPath and -StateDir exist to test against a synthetic log.
param(
    [string]$LogPath = (Join-Path (Get-ItemProperty 'HKCU:\Software\Valve\Steam').SteamPath 'logs/streaming_log.txt'),
    [string]$StateDir = (Join-Path $env:LOCALAPPDATA 'steam-stream-hdr'),
    [switch]$Scheduled
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$taskHostProcess = $null
$watcherLock = $null
if ($Scheduled) {
    # Task Scheduler can stop wscript without stopping its PowerShell child.
    $taskHostProcess = (Get-Process -Id $PID).Parent
    if ($taskHostProcess.ProcessName -ne 'wscript') { throw 'The watcher launcher is no longer running.' }

    # A replacement task may start before the old watcher sees its launcher exit.
    $firstWatcher = $false
    $watcherLock = [Threading.Mutex]::new($false, 'Local\SteamStreamHdr', [ref]$firstWatcher)
    if (-not $firstWatcher) {
        $watcherLock.Dispose()
        return
    }
}

. (Join-Path $PSScriptRoot 'hdr.ps1')

$logPath = $LogPath
$stateDir = $StateDir
$statePath = Join-Path $stateDir 'hdr-off-displays.json'
$tracePath = Join-Path $stateDir 'watcher.log'
New-Item -ItemType Directory -Force $stateDir | Out-Null

$startMarker = 'Streaming started to '
$endMarkers = @('] Encoding complete', '] Client version:')

function Write-Trace([string]$message) {
    $line = '{0:yyyy-MM-dd HH:mm:ss} {1}' -f (Get-Date), $message
    Add-Content -Path $tracePath -Value $line
    if ((Get-Item $tracePath).Length -gt 1MB) {
        Move-Item -Force $tracePath "$tracePath.previous"
    }
}

# Returns $true for a session start, $false for a session end, $null otherwise.
function Get-MarkerState([string]$line) {
    if ($line.Contains($startMarker)) { return $true }
    foreach ($marker in $endMarkers) { if ($line.Contains($marker)) { return $false } }
    return $null
}

function Read-NewLine {
    if (-not (Test-Path $logPath)) { $script:position = 0; return @() }
    $stream = [IO.File]::Open($logPath, 'Open', 'Read', 'ReadWrite, Delete')
    try {
        # Steam rotates the log to streaming_log.previous.txt; a shorter file is a new one.
        if ($stream.Length -lt $script:position) { $script:position = 0 }
        $null = $stream.Seek($script:position, 'Begin')
        $reader = [IO.StreamReader]::new($stream, [Text.UTF8Encoding]::new($false), $false)
        $text = $reader.ReadToEnd()
        # Leave a trailing partial line for the next read.
        $complete = $text.LastIndexOf("`n") + 1
        $script:position += [Text.Encoding]::UTF8.GetByteCount($text.Substring(0, $complete))
        return $text.Substring(0, $complete) -split "`r?`n" | Where-Object { $_ }
    } finally {
        $stream.Dispose()
    }
}

function Sync-Hdr([bool]$streaming) {
    if ($streaming) {
        if (-not (Test-Path $statePath)) {
            $paths = @(Get-HdrDisplay | Where-Object HdrEnabled | ForEach-Object DevicePath)
            ConvertTo-Json -InputObject $paths | Set-Content $statePath
            Write-Trace "stream started; HDR on for $($paths.Count) display(s)"
        }
        $paths = @(Get-Content $statePath -Raw | ConvertFrom-Json)
        $displays = @(Get-HdrDisplay)
        foreach ($path in $paths) {
            $display = $displays | Where-Object DevicePath -EQ $path
            if ($display -and $display.HdrEnabled) {
                Set-HdrDisplay $path $false
                Write-Trace "HDR off: $($display.Name)"
            }
        }
    } elseif (Test-Path $statePath) {
        $paths = @(Get-Content $statePath -Raw | ConvertFrom-Json)
        $displays = @(Get-HdrDisplay)
        foreach ($path in $paths) {
            $display = $displays | Where-Object DevicePath -EQ $path
            if (-not $display) {
                Write-Trace "not restoring HDR on disconnected display $path"
            } elseif (-not $display.HdrEnabled) {
                Set-HdrDisplay $path $true
                Write-Trace "HDR on: $($display.Name)"
            }
        }
        Remove-Item $statePath
        Write-Trace 'stream ended; HDR restored'
    }
}

# Catch up on the current log so a watcher started mid-session keeps HDR off,
# and one started after a session ended restores HDR.
$position = 0
$streaming = $false
foreach ($line in Read-NewLine) {
    $state = Get-MarkerState $line
    if ($null -ne $state) { $streaming = $state }
}
Write-Trace "watcher started; streaming=$streaming"

$lastError = $null
try {
    while (-not $taskHostProcess -or -not $taskHostProcess.HasExited) {
        foreach ($line in Read-NewLine) {
            $state = Get-MarkerState $line
            if ($null -ne $state) { $streaming = $state }
        }
        # A session cannot outlive Steam; a reboot mid-session leaves no end marker.
        $active = $streaming -and [bool](Get-Process steam -ErrorAction SilentlyContinue)
        try {
            Sync-Hdr $active
            $lastError = $null
        } catch {
            # Display changes fail while the session is locked or the display is
            # switching modes; the next pass retries.
            if ($_.Exception.Message -ne $lastError) {
                $lastError = $_.Exception.Message
                Write-Trace "retrying: $lastError"
            }
        }
        Start-Sleep -Seconds 1
    }
} finally {
    if ($watcherLock) { $watcherLock.Dispose() }
}

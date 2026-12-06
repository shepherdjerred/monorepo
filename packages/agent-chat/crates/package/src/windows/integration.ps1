$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$p = ConvertFrom-Json $env:AGENT_CHAT_SETUP_INPUT
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value

function Open-Task {
    try { $folder.GetTask($p.task) }
    catch {
        if ($_.Exception.GetBaseException().HResult -ne -2147024894) { throw }
        return $null
    }
}
function Assert-Ownership($task) {
    if ($null -eq $task) { return }
    $def = $task.Definition
    $principal = [string]$def.Principal.UserId
    if ($principal -notmatch '^S-\d-') {
        $principal = [Security.Principal.NTAccount]::new($principal).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    if ($def.RegistrationInfo.Source -cne $p.owner -or
        $principal -ne $sid -or
        $def.Actions.Count -ne 1 -or
        $def.Actions.Item(1).Path -notin @($p.hostExe, $p.oldExe)) {
        throw "A different scheduled task already owns $($p.task)"
    }
}
function Close-Gui {
    $open = $false
    foreach ($process in @(Get-Process -Name AgentChat -ErrorAction SilentlyContinue)) {
        if (!$process.Path -or $process.Path -ne $p.gui) { continue }
        $open = $true
        if (!$process.CloseMainWindow() -or !$process.WaitForExit(15000)) {
            throw 'Agent Chat could not finish saving its window. Close that window and retry.'
        }
    }
    return $open
}
if ($p.action -in @('start','stop','register','unregister')) {
    $service = New-Object -ComObject Schedule.Service
    $service.Connect()
    $folder = $service.GetFolder('\')
    $task = Open-Task
    Assert-Ownership $task
    switch ($p.action) {
        'register' {
            $d = $service.NewTask(0)
            $d.RegistrationInfo.Source = $p.owner
            $d.RegistrationInfo.Description = 'Agent Chat per-user conversation coordinator'
            $d.Principal.UserId = $sid
            $d.Principal.LogonType = 3 # TASK_LOGON_INTERACTIVE_TOKEN
            $d.Principal.RunLevel = 0
            $d.Settings.Enabled = $true
            $d.Settings.DisallowStartIfOnBatteries = $false
            $d.Settings.StopIfGoingOnBatteries = $false
            $d.Settings.ExecutionTimeLimit = 'PT0S'
            $d.Settings.MultipleInstances = 2 # TASK_INSTANCES_IGNORE_NEW
            $d.Settings.StartWhenAvailable = $true
            $d.Settings.RestartCount = 3
            $d.Settings.RestartInterval = 'PT1M'
            $trigger = $d.Triggers.Create(9) # TASK_TRIGGER_LOGON
            $trigger.UserId = $sid
            $exec = $d.Actions.Create(0)
            $exec.Path = $p.hostExe
            $exec.Arguments = $p.arguments
            $exec.WorkingDirectory = $p.release
            $null = $folder.RegisterTaskDefinition($p.task, $d, 6, $sid, $null, 3, $null)
        }
        'start' {
            if ($null -eq $task) { throw 'The managed coordinator task is missing' }
            if ($task.State -ne 4) { $null = $task.Run($null) }
        }
        'stop' {
            if ($null -ne $task -and $task.State -in @(2,4)) { $task.Stop(0) }
        }
        'unregister' {
            if ($null -ne $task) { $folder.DeleteTask($p.task, 0) }
        }
    }
} elseif ($p.action -eq 'close') {
    ConvertTo-Json -Compress (Close-Gui)
} elseif ($p.action -eq 'open') {
    foreach ($existing in @(Get-Process -Name AgentChat -ErrorAction SilentlyContinue)) {
        if ($existing.Path -eq $p.gui -and $existing.MainWindowHandle -ne [IntPtr]::Zero) { return }
    }
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $p.gui
    $start.Arguments = $p.guiArgs
    $start.WorkingDirectory = $p.release
    $start.UseShellExecute = $true
    $process = [Diagnostics.Process]::Start($start)
    if (!$process.WaitForInputIdle(15000)) { throw 'Agent Chat did not finish starting its window' }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        $process.Refresh()
        if ($process.HasExited) { throw "Agent Chat exited with code $($process.ExitCode) before opening its window" }
        if ($process.MainWindowHandle -ne [IntPtr]::Zero) { return }
        Start-Sleep -Milliseconds 50
    } while ($timer.Elapsed.TotalSeconds -lt 15)
    throw 'Agent Chat did not open its window'
} elseif ($p.action -in @('remove-shortcut','discard-shortcut')) {
    $link = Join-Path ([Environment]::GetFolderPath('Programs')) "$($p.link).lnk"
    if ([IO.File]::Exists($link)) {
        $shell = New-Object -ComObject WScript.Shell
        if ($shell.CreateShortcut($link).TargetPath -ne $p.gui) {
            if ($p.action -eq 'discard-shortcut') { return }
            throw "A different shortcut owns $link"
        }
        [IO.File]::Delete($link)
    }
} elseif ($p.action -eq 'integration') {
    $programs = [Environment]::GetFolderPath('Programs')
    $link = Join-Path $programs "$($p.link).lnk"
    $shell = New-Object -ComObject WScript.Shell
    if (Test-Path -LiteralPath $link) {
        $existing = $shell.CreateShortcut($link)
        if ($existing.TargetPath -notin @($p.gui, $p.oldGui)) {
            throw "Another application already owns $link"
        }
    }
    $pending = Join-Path $programs ("Agent Chat " + [guid]::NewGuid() + ".lnk")
    $backup = "$pending.backup"
    try {
        $shortcut = $shell.CreateShortcut($pending)
        $shortcut.TargetPath = $p.gui
        $shortcut.WorkingDirectory = $p.release
        $shortcut.Arguments = $p.guiArgs
        $shortcut.Description = 'Agent Chat'
        $shortcut.Save()
        if ([IO.File]::Exists($link)) { [IO.File]::Replace($pending, $link, $backup) }
        else { [IO.File]::Move($pending, $link) }
    } finally {
        if ([IO.File]::Exists($pending)) { [IO.File]::Delete($pending) }
        if ([IO.File]::Exists($backup)) { [IO.File]::Delete($backup) }
    }
    if ($p.production) {
        $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
        try {
            $raw = [string]$key.GetValue('Path','',[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            if ($p.bin -notin @($raw.Split(';'))) {
                $kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { 'ExpandString' }
                $key.SetValue('Path', ($raw.TrimEnd(';') + ';' + $p.bin).TrimStart(';'), $kind)
                Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class AgentChatEnvironment { [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, string l, uint flags, uint ms, out IntPtr result); }'
                $result = [IntPtr]::Zero
                $null = [AgentChatEnvironment]::SendMessageTimeout([IntPtr]65535,26,[IntPtr]::Zero,'Environment',2,1000,[ref]$result)
            }
        } finally { $key.Close() }
    }
} else {
    throw 'Unknown integration action'
}

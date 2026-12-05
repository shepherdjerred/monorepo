# Run in the interactive Windows session against a disposable installed profile
# containing a project and the scripted ACP provider from the host tests.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][string]$ProfileRoot,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [string]$FixtureName = 'Scripted ACP',
    [switch]$DpiUnawareCompatibility
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, UIAutomationClientsideProviders, System.Drawing, System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FixtureWindow {
    [DllImport("user32")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    [DllImport("user32")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32")] public static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32")] public static extern IntPtr GetWindowDpiAwarenessContext(IntPtr hwnd);
    [DllImport("user32")] public static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int w,int h,uint flags);
    [DllImport("user32")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32", CharSet=CharSet.Unicode, EntryPoint="SendMessageW")] public static extern IntPtr Replace(IntPtr hwnd,uint message,IntPtr w,string text);
    [DllImport("user32",EntryPoint="SendMessageW")] public static extern IntPtr Message(IntPtr hwnd,uint message,IntPtr w,IntPtr l);
    [DllImport("user32",CharSet=CharSet.Unicode,EntryPoint="SendMessageW")] public static extern IntPtr Read(IntPtr hwnd,uint message,IntPtr w,System.Text.StringBuilder text);
    [DllImport("user32",EntryPoint="PostMessageW")] public static extern bool Post(IntPtr hwnd,uint message,IntPtr w,IntPtr l);
    [DllImport("user32")] public static extern IntPtr GetParent(IntPtr hwnd);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
}
'@
function Wait-Until([scriptblock]$Predicate, [string]$Description) {
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        $result = & $Predicate
        if ($result) { return $result }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Timed out waiting for $Description"
}
function By-Property($Element, $Property, $Value) {
    $condition = [Windows.Automation.PropertyCondition]::new($Property, $Value)
    $Element.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
}
function Control($Element, [int]$Id) {
    By-Property $Element ([Windows.Automation.AutomationElement]::AutomationIdProperty) ([string]$Id)
}
function Start-FixtureApp($exe,$profile) {
    $previous=$env:__COMPAT_LAYER
    try {
        if ($DpiUnawareCompatibility) {$env:__COMPAT_LAYER='DPIUNAWARE'}
        Start-Process -FilePath $exe -ArgumentList ('--profile-root "'+$profile+'"') -PassThru
    } finally {
        $env:__COMPAT_LAYER=$previous
    }
}
function App-Dialog($app,[string]$Title) {
    $criteria = [Windows.Automation.AndCondition]::new(
        [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty,$app.Id),
        [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Window),
        [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$Title))
    [Windows.Automation.AutomationElement]::RootElement.FindFirst([Windows.Automation.TreeScope]::Descendants,$criteria)
}
function Invoke-Control($Element) {
    $pattern = $null
    if (!$Element.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) {
        if ($Element.Current.ClassName -ne 'Button' -or !$Element.Current.IsEnabled) { throw "Cannot invoke '$($Element.Current.Name)' ($($Element.Current.ClassName))" }
        [void][FixtureWindow]::Post([IntPtr]$Element.Current.NativeWindowHandle,0xF5,[IntPtr]::Zero,[IntPtr]::Zero)
        return
    }
    $pattern.Invoke()
}
function Set-Text($Element, [string]$Value) {
    $pattern = $null
    if ($Element.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
        $pattern.SetValue($Value)
    } else {
        # Multiline RichEdit exposes TextPattern and native edit messages.
        $handle = [IntPtr]$Element.Current.NativeWindowHandle
        if ($handle -eq [IntPtr]::Zero -or $Element.Current.ClassName -notmatch '^(RichEdit|Edit)') { throw "Cannot enter text in $($Element.Current.ClassName)" }
        [void][FixtureWindow]::Message($handle,0xB1,[IntPtr]::Zero,[IntPtr](-1))
        [void][FixtureWindow]::Replace($handle, 0xC2, [IntPtr]1, $Value)
    }
}
function Select-Item($Combo, [string]$Text) {
    $expand = $null
    if (!$Combo.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$expand)) {
        if ($Combo.Current.ClassName -ne 'ComboBox') { throw "Unknown choice control $($Combo.Current.ClassName)" }
        $h = [IntPtr]$Combo.Current.NativeWindowHandle
        $index = [FixtureWindow]::Replace($h,0x158,[IntPtr](-1),$Text)
        if ($index.ToInt64() -lt 0) { throw "Choice '$Text' was not offered" }
        [void][FixtureWindow]::Message($h,0x14E,$index,[IntPtr]::Zero)
        $param = [IntPtr](65536+[int]$Combo.Current.AutomationId)
        [void][FixtureWindow]::Message([FixtureWindow]::GetParent($h),0x111,$param,$h)
        return
    }
    $expand.Expand()
    $entry = Wait-Until { By-Property $Combo ([Windows.Automation.AutomationElement]::NameProperty) $Text } $Text
    $entry.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
    if ($expand.Current.ExpandCollapseState -eq 'Expanded') { $expand.Collapse() }
}
function Read-Text($Element) {
    if (!$Element) { return '' }
    $pattern=$null
    if ($Element.TryGetCurrentPattern([Windows.Automation.TextPattern]::Pattern,[ref]$pattern)) { return $pattern.DocumentRange.GetText(-1) }
    $h=[IntPtr]$Element.Current.NativeWindowHandle
    $len=[FixtureWindow]::Message($h,14,[IntPtr]::Zero,[IntPtr]::Zero).ToInt32()+1
    $buffer=[Text.StringBuilder]::new($len)
    [void][FixtureWindow]::Read($h,13,[IntPtr]$len,$buffer)
    return $buffer.ToString()
}
function First-Character($Element) {
    $h=[IntPtr]$Element.Current.NativeWindowHandle
    $line=[FixtureWindow]::Message($h,0xCE,[IntPtr]::Zero,[IntPtr]::Zero)
    [FixtureWindow]::Message($h,0xBB,$line,[IntPtr]::Zero).ToInt32()
}
function Capture($Window, [string]$Name) {
    $handle = [IntPtr]$Window.Current.NativeWindowHandle
    # PrintWindow paints the target's logical pixels. Query the rectangle in
    # that same DPI context, including when running the 96-DPI compatibility test.
    $previous=[FixtureWindow]::SetThreadDpiAwarenessContext([FixtureWindow]::GetWindowDpiAwarenessContext($handle))
    try {
        $rect = [FixtureWindow+RECT]::new()
        if (![FixtureWindow]::GetWindowRect($handle, [ref]$rect)) { throw 'Window capture failed' }
        $bitmap = [Drawing.Bitmap]::new(($rect.right-$rect.left), ($rect.bottom-$rect.top))
        try {
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            try {
                $dc = $graphics.GetHdc()
                try {
                    if (![FixtureWindow]::PrintWindow($handle, $dc, 2)) { throw 'PrintWindow failed' }
                } finally { $graphics.ReleaseHdc($dc) }
            } finally { $graphics.Dispose() }
            $bitmap.Save((Join-Path $EvidenceDirectory $Name), [Drawing.Imaging.ImageFormat]::Png)
        } finally { $bitmap.Dispose() }
    } finally { [void][FixtureWindow]::SetThreadDpiAwarenessContext($previous) }
}
[void][FixtureWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
$profile = (Resolve-Path $ProfileRoot).Path
if ($profile -eq (Join-Path $env:LOCALAPPDATA 'agent-chat')) { throw 'Select an isolated profile' }
[void][IO.Directory]::CreateDirectory($EvidenceDirectory)
$app = Start-FixtureApp $Executable $profile
try {
    $window = Wait-Until {
        $app.Refresh()
        if ($app.HasExited) { throw "GUI exited with $($app.ExitCode)" }
        if ($app.MainWindowHandle -ne 0) {
            [Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
        }
    } 'the native chat window'
    if ($DpiUnawareCompatibility -and [FixtureWindow]::GetDpiForWindow($app.MainWindowHandle) -ne 96) { throw 'Windows did not apply the requested process-scoped 96-DPI mode' }
    $new = Wait-Until { $button = Control $window 101; if ($button -and $button.Current.IsEnabled) { $button } } 'New Chat'
    Invoke-Control $new
    $dialogCondition = [Windows.Automation.AndCondition]::new(
        [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, $app.Id),
        [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'New Chat'),
        [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Window))
    $dialog = Wait-Until {
        [Windows.Automation.AutomationElement]::RootElement.FindFirst([Windows.Automation.TreeScope]::Descendants, $dialogCondition)
    } 'new conversation dialog'
    Select-Item (Control $dialog 301) $FixtureName
    Select-Item (Control $dialog 303) 'Existing project directory'
    Set-Text (Control $dialog 302) 'Windows acceptance'
    $idOk = Control $dialog 1
    Invoke-Control $idOk
    $editor = Wait-Until { $field = Control $window 111; if ($field -and $field.Current.IsEnabled -and !$field.Current.IsOffscreen -and $window.Current.Name -like 'Windows acceptance*') { $field } } 'composer'
    Set-Text $editor 'Windows UI acceptance'
    Invoke-Control (Wait-Until { $button=Control $window 112; if ($button.Current.IsEnabled) { $button } } 'send')
    [void](Wait-Until { $choices=Control $window 116; if ($choices -and !$choices.Current.IsOffscreen) { $choices } } 'approval')
    Capture $window 'windows-approval.png'
    Invoke-Control (Control $window 102)
    $list = Control $window 146
    [void](Wait-Until { [FixtureWindow]::Message([IntPtr]$list.Current.NativeWindowHandle,0x18B,[IntPtr]::Zero,[IntPtr]::Zero).ToInt32() -gt 0 -and (Control $window 147).Current.IsEnabled } 'inbox row')
    Capture $window 'windows-needs-you.png'
    Invoke-Control (Control $window 147)
    Select-Item (Wait-Until { $choices=Control $window 116; if ($choices -and !$choices.Current.IsOffscreen) { $choices } } 'reopened decision') 'Deny'
    $button=Wait-Until { $b=Control $window 117; if ($b.Current.IsEnabled -and !$b.Current.IsOffscreen) { $b } } 'reopened approval'
    # Space is the native keyboard activation for a button. Post only to the
    # fixture's HWND; never send keystrokes to another foreground application.
    [void][FixtureWindow]::Post([IntPtr]$button.Current.NativeWindowHandle,0x100,[IntPtr]32,[IntPtr]1)
    [void][FixtureWindow]::Post([IntPtr]$button.Current.NativeWindowHandle,0x101,[IntPtr]32,[IntPtr]1)
    [void](Wait-Until {
        $transcript = Control $window 110
        if ($transcript) {
            (Read-Text $transcript).Contains('Edit declined.')
        }
    } 'provider confirmation')
    if ((Read-Text (Control $window 111)) -ne '') { throw 'A submitted prompt was restored into the composer' }
    Capture $window 'windows-conversation.png'
    Invoke-Control (Control $window 114)
    $section = Wait-Until { $s=Control $window 135; if ($s -and !$s.Current.IsOffscreen) {$s} } 'activity inspector'
    Select-Item $section 'Changes'
    $files=Wait-Until { $f=Control $window 139; if ($f -and !$f.Current.IsOffscreen) {$f} } 'file picker'
    Select-Item $files 'src/help.rs'
    [void](Wait-Until { (Read-Text (Control $window 137)).Contains('Enter your new code') } 'selected file patch')
    $history=Control $window 105
    $rowCount=[FixtureWindow]::Message([IntPtr]$history.Current.NativeWindowHandle,0x18B,[IntPtr]::Zero,[IntPtr]::Zero).ToInt32()
    if ($rowCount -lt 1) { throw 'The open conversation disappeared from history' }
    "History during inspector capture: $rowCount conversation(s)"
    Capture $window 'windows-selected-diff.png'
    Invoke-Control (Control $window 114)
    $attachment=Join-Path $profile 'fixture-note.txt'
    [IO.File]::WriteAllText($attachment,'Native attachment preview verification.')
    [void][FixtureWindow]::Post($app.MainWindowHandle,0x111,[IntPtr]157,[IntPtr]::Zero)
    $picker=Wait-Until { App-Dialog $app 'Open' } 'stock file picker'
    $fileName=Wait-Until {
        $e=Control $picker 1148
        if ($e -and $e.Current.ClassName -ne 'Edit') {
            $e=By-Property $e ([Windows.Automation.AutomationElement]::ClassNameProperty) 'Edit'
        }
        if (!$e) {$e=Control $picker 1152}
        $e
    } 'file name editor'
    Set-Text $fileName $attachment
    if ((Read-Text $fileName) -ne $attachment) { throw 'The Open dialog did not receive the fixture path' }
    # The common item dialog uses a split button and the shell's default IDOK
    # command. Deliver that command to the picker, including its actual button.
    $ok=Control $picker 1
    [void][FixtureWindow]::Post([IntPtr]$picker.Current.NativeWindowHandle,0x111,[IntPtr]1,[IntPtr]$ok.Current.NativeWindowHandle)
    [void](Wait-Until { !(App-Dialog $app 'Open') } 'file picker dismissal')
    [void](Wait-Until { (Read-Text (Control $window 123)).Contains('fixture-note.txt') } 'attachment in draft')
    [void][FixtureWindow]::Post($app.MainWindowHandle,0x111,[IntPtr]158,[IntPtr]::Zero)
    $preview=Wait-Until { App-Dialog $app 'fixture-note.txt' } 'attachment preview'
    [void](Wait-Until { (Read-Text (Control $preview 300)).Contains('Native attachment preview verification.') } 'authenticated attachment bytes')
    Capture $preview 'windows-attachment-preview.png'
    Invoke-Control (Control $preview 1)
    # Move only the disposable app. On mixed-DPI desktops this exercises real
    # per-monitor changes without changing display settings for the user.
    $dpis = [Collections.Generic.HashSet[uint32]]::new()
    foreach ($screen in [Windows.Forms.Screen]::AllScreens) {
        $area = $screen.WorkingArea
        if (![FixtureWindow]::SetWindowPos($app.MainWindowHandle,[IntPtr]::Zero,$area.X+16,$area.Y+16,0,0,0x15)) { throw 'Cannot position fixture window' }
        $dpi = [FixtureWindow]::GetDpiForWindow($app.MainWindowHandle)
        if (!$dpis.Add($dpi)) { continue }
        $width = [Math]::Min($area.Width-32, [int](1020*$dpi/96))
        $height = [Math]::Min($area.Height-32, [int](660*$dpi/96))
        if (![FixtureWindow]::SetWindowPos($app.MainWindowHandle,[IntPtr]::Zero,$area.X+16,$area.Y+16,$width,$height,0x14)) { throw 'Cannot size fixture window' }
        [void](Wait-Until { $bounds=(Control $window 111).Current.BoundingRectangle; $bounds.Width -gt 100 -and $bounds.Height -gt 20 } 'resized composer')
        Capture $window ("windows-conversation-"+$dpi+"dpi.png")
    }
    "Observed monitor DPIs: "+(($dpis | Sort-Object) -join ', ')
    Set-Text (Control $window 111) 'Keep this draft for the next session'
    $transcript=Control $window 110
    $handle=[IntPtr]$transcript.Current.NativeWindowHandle
    [void][FixtureWindow]::Message($handle,0x115,[IntPtr]6,[IntPtr]::Zero)
    [void][FixtureWindow]::Message($handle,0xB6,[IntPtr]::Zero,[IntPtr]12)
    $before=First-Character $transcript
    if ($before -le 10) { throw 'Fixture did not scroll into the conversation' }
    $bounds=[FixtureWindow+RECT]::new()
    [void][FixtureWindow]::GetWindowRect($app.MainWindowHandle,[ref]$bounds)
    if (!$app.CloseMainWindow() -or !$app.WaitForExit(8000) -or $app.ExitCode) { throw 'Fixture could not checkpoint its native window' }
    $app=Start-FixtureApp $Executable $profile
    $window=Wait-Until {
        $app.Refresh()
        if ($app.HasExited) { throw 'Restored GUI exited' }
        if ($app.MainWindowHandle -ne 0) {
            $e=[Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
            if ($e.Current.Name -like 'Windows acceptance*') { $e }
        }
    } 'previous host and chat after relaunch'
    [void][FixtureWindow]::SetWindowPos($app.MainWindowHandle,[IntPtr]::Zero,$bounds.left,$bounds.top,$bounds.right-$bounds.left,$bounds.bottom-$bounds.top,0x14)
    [void](Wait-Until { (Read-Text (Control $window 111)) -eq 'Keep this draft for the next session' } 'restored unsent draft')
    [void](Wait-Until { (Read-Text (Control $window 123)).Contains('fixture-note.txt') } 'restored attachment')
    [void](Wait-Until {
        $t=Control $window 110
        (Read-Text $t).Contains('Edit declined.') -and [Math]::Abs((First-Character $t)-$before) -lt 85
    } 'restored reading position')
    Capture $window 'windows-restored.png'
    "Verified HWND=$($window.Current.NativeWindowHandle) DPI=$([FixtureWindow]::GetDpiForWindow($app.MainWindowHandle))"
} catch {
    if ($window -and !$app.HasExited) {
        Capture $window 'windows-fixture-failure.png'
        "Fixture window: "+$window.Current.Name
        foreach ($id in @(120,121,131,115)) {
            $control=Control $window $id
            if ($control -and !$control.Current.IsOffscreen) { "  "+$control.Current.Name }
        }
        "File picker remains open: "+[bool](App-Dialog $app 'Open')
    }
    Write-Output $_.ScriptStackTrace
    throw
} finally {
    if (!$app.HasExited) { [void]$app.CloseMainWindow(); if (!$app.WaitForExit(5000)) { $app.Kill() } }
}

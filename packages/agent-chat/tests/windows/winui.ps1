<#
.SYNOPSIS
Exercises the installed WinUI client against the repository's scripted ACP peer.
.DESCRIPTION
Run in an unlocked, dedicated Windows x64 test session with Scripted ACP as
the only available agent. The script uses public UI Automation patterns and
starts only the named fixture installation. Manual checks exercise keyboard
input, system accessibility settings, and the clipboard.

Prepare from packages/agent-chat with a signed windows --winui setup. On a
clean image, copy a Windows x64 fixture executable built using the rustc
command below. Record the initial Windows App Runtime inventory before setup.

    $qa = Join-Path $env:TEMP ('agent-chat-winui-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $qa | Out-Null
    $fixture = Join-Path $qa 'acp-fixture.exe'
    rustc --edition=2024 .\crates\host\tests\fixtures\acp.rs -o $fixture
    $providers = Join-Path $qa 'providers.json'
    $json = ConvertTo-Json -InputObject @(@{ id='fixture'; name='Scripted ACP'; command=$fixture; args=@() })
    [IO.File]::WriteAllText($providers, $json)
    $profile = Join-Path $qa 'profile'
    & $setup --profile-root $profile --providers $providers
    powershell.exe -NoProfile -File .\tests\windows\winui.ps1 -ProfileRoot $profile -EvidenceDirectory (Join-Path $qa 'evidence')

Use -RequireNoRegisteredRuntime on a prepared clean image. It asserts that no
Windows App Runtime package is registered to the test user. Record the image
and, from an elevated shell, the all-users inventory for clean-machine proof.
After reviewing the evidence, stop the isolated install with its bundled
agent-chat-package.exe stop --profile-root followed by the same profile path.

Manual desktop qualification, with screenshots or a short recording:

- Use keyboard only. Check initial composer focus, F6 pane focus, and return
  to the draft after answering a fixture request. Listen to the request and
  completion with Narrator. Note duplicate announcements or focus loss.
- In a real live stream, select across earlier and incoming text, copy, and
  paste into a test editor. Compare the text, including code and line breaks.
  Use a paced provider response for this case. The scripted peer sends its
  chunks in a burst. UI Automation selection below covers completed text.
- Paste a generated image, confirm the attachment preview, and remove it.
  Use an installed IME to confirm a candidate with Enter and verify that
  confirmation doesn't send the message. Then explicitly send.
- Check narrow window layout with Windows text size at 225% and a contrast
  theme. Move the same window between monitors with different DPI. Confirm
  that the message, send, and approval controls stay readable and reachable.
  Record the actual theme, text size, and both monitor scales.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ProfileRoot,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [switch]$RequireNoRegisteredRuntime
)
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop' -or ![Environment]::Is64BitProcess) {
    throw 'Run this harness in 64-bit Windows PowerShell 5.1 (powershell.exe).'
}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

function Wait-For([scriptblock]$Probe, [string]$Description) {
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        try {
            $result = & $Probe
            if ($result) { return $result }
        } catch [Windows.Automation.ElementNotAvailableException] {
            # WinUI can replace an element between querying and reading it.
        }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Timed out waiting for $Description. Check that the fixture window is visible and any OS dialogs have been handled by the operator."
}

function Find-Control($Window, $Property, [string]$Value, $Role) {
    $byValue = [Windows.Automation.PropertyCondition]::new($Property, $Value)
    $byRole = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ControlTypeProperty, $Role)
    $condition = [Windows.Automation.AndCondition]::new($byValue, $byRole)
    $Window.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
}

function Find-Id($Window, [string]$Id) {
    $condition = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::AutomationIdProperty, $Id)
    $Window.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
}

function Find-Name($Window, [string]$Name, $Role) {
    Find-Control $Window ([Windows.Automation.AutomationElement]::NameProperty) $Name $Role
}

function Control-Pattern($Element, $Pattern, [string]$Label) {
    $result = $null
    if (!$Element -or !$Element.TryGetCurrentPattern($Pattern, [ref]$result)) {
        throw "$Label does not expose the expected UI Automation pattern."
    }
    $result
}

function Read-Transcript($Window) {
    $element = Find-Id $Window 'transcript'
    if (!$element) { return '' }
    $pattern = Control-Pattern $element ([Windows.Automation.TextPattern]::Pattern) 'Conversation transcript'
    $pattern.DocumentRange.GetText(-1)
}

function Visible-FixtureLines($Window) {
    $element = Find-Id $Window 'transcript'
    if (!$element) { return }
    $pattern = Control-Pattern $element ([Windows.Automation.TextPattern]::Pattern) 'Conversation transcript'
    $visible = ($pattern.GetVisibleRanges() | ForEach-Object { $_.GetText(-1) }) -join "`n"
    [regex]::Matches($visible, 'Review line (\d+):') | ForEach-Object { [int]$_.Groups[1].Value }
}

function Test-RecordedDecision($Window) {
    $text = Read-Transcript $Window
    $text.Contains('Edit the project?') -and $text.Contains('Deny') -and $text.Contains('Edit declined.')
}

function Wait-Window($App) {
    Wait-For {
        $App.Refresh()
        if ($App.HasExited) { throw "Fixture GUI exited with code $($App.ExitCode)." }
        if ($App.MainWindowHandle -ne 0) {
            $element = [Windows.Automation.AutomationElement]::FromHandle($App.MainWindowHandle)
            if ($element.Current.Name -eq 'Agent Chat') { $element }
        }
    } 'the WinUI Agent Chat window'
}

function Close-Fixture($App) {
    if (!$App.CloseMainWindow() -or !$App.WaitForExit(8000) -or $App.ExitCode -ne 0) {
        throw 'The fixture GUI did not close and checkpoint successfully.'
    }
}

$profile = (Resolve-Path -LiteralPath $ProfileRoot).ProviderPath
if ($profile -eq (Join-Path $env:LOCALAPPDATA 'agent-chat')) { throw 'Use an isolated fixture profile.' }
if (Test-Path -LiteralPath (Join-Path $profile 'client/window.json')) {
    throw 'The fixture profile must be fresh. Use a new --profile-root on each run.'
}
$installation = Get-Content -Raw -LiteralPath (Join-Path $profile 'runtime/install.json') | ConvertFrom-Json
if ($installation.current -notmatch '^[0-9a-f]{64}$' -or $installation.config.projects.Count -ne 0 -or !$installation.config.providers) {
    throw 'Install the packaged fixture with --profile-root and --providers, without --project.'
}
$providers = @(Get-Content -Raw -LiteralPath $installation.config.providers | ConvertFrom-Json)
if ($providers.Count -ne 1 -or $providers[0].id -ne 'fixture' -or
    $providers[0].name -ne 'Scripted ACP' -or $providers[0].args.Count -ne 0 -or
    [IO.Path]::GetFileName($providers[0].command) -ne 'acp-fixture.exe') {
    throw 'Use the scripted ACP provider from the preparation example.'
}
$release = Join-Path $profile ('runtime/releases/' + $installation.current)
$manifest = Get-Content -Raw -LiteralPath (Join-Path $release 'manifest.json') | ConvertFrom-Json
if ($manifest.version -ne 2 -or !$manifest.signed) { throw 'Use the signed WinUI package.' }
$exe = Join-Path $release 'AgentChat.exe'
if (Get-Process -Name AgentChat -ErrorAction SilentlyContinue | Where-Object Path -EQ $exe) {
    throw 'Close other windows of this fixture installation before running.'
}

$runtimes = @(Get-AppxPackage -Name 'Microsoft.WindowsAppRuntime*' |
    Select-Object Name, Version, Architecture)
if ($RequireNoRegisteredRuntime -and $runtimes.Count -ne 0) {
    throw 'A Windows App Runtime is registered for the test account.'
}
[void][IO.Directory]::CreateDirectory($EvidenceDirectory)
$app = $null
$prompt = 'Windows UI acceptance'
$draft = 'Keep this draft for the next session'
try {
    $app = Start-Process -FilePath $exe -ArgumentList ('--profile-root "' + $profile + '"') -PassThru
    $window = Wait-Window $app
    $module = Get-Process -Id $app.Id -Module | Where-Object ModuleName -EQ 'Microsoft.UI.Xaml.dll'
    if (@($module).Count -ne 1 -or $module.FileName -ne (Join-Path $release 'Microsoft.UI.Xaml.dll')) {
        throw 'The fixture GUI did not load WinUI from its packaged release directory.'
    }
    $composer = Wait-For {
        $field = Find-Id $window 'message'
        if ($field -and $field.Current.IsEnabled -and $field.Current.HasKeyboardFocus) { $field }
    } 'initial focus in the message composer'
    $value = Control-Pattern $composer ([Windows.Automation.ValuePattern]::Pattern) 'Message'
    $value.SetValue($prompt)
    $agent = Wait-For {
        Find-Name $window 'Agent' ([Windows.Automation.ControlType]::ComboBox)
    } 'the fixture agent picker'
    $expand = Control-Pattern $agent ([Windows.Automation.ExpandCollapsePattern]::Pattern) 'Agent'
    $expand.Expand()
    $itemRole = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::ListItem)
    $choices = Wait-For {
        $items = $agent.FindAll([Windows.Automation.TreeScope]::Descendants, $itemRole)
        if ($items.Count -gt 0) { [pscustomobject]@{ Items = $items } }
    } 'the available agent choices'
    if ($choices.Items.Count -ne 1 -or $choices.Items[0].Current.Name -ne 'Scripted ACP') {
        throw 'Scripted ACP must be the only available agent. Use a clean test account.'
    }
    $expand.Collapse()
    $selection = Control-Pattern $agent ([Windows.Automation.SelectionPattern]::Pattern) 'Agent'
    $selectedAgents = $selection.GetSelection()
    if ($selectedAgents.Count -ne 1 -or $selectedAgents[0].Current.Name -ne 'Scripted ACP') {
        throw 'The composer is not configured to send only to the fixture.'
    }
    $send = Wait-For {
        $button = Find-Id $window 'send'
        if ($button -and $button.Current.IsEnabled -and $button.Current.Name -eq 'Send') { $button }
    } 'the enabled Send button'
    (Control-Pattern $send ([Windows.Automation.InvokePattern]::Pattern) 'Send').Invoke()
    [void](Wait-For { (Read-Transcript $window).Contains('Review line 75:') } 'the streamed response')
    [void](Wait-For {
        Find-Name $window 'Edit the project?' ([Windows.Automation.ControlType]::Text)
    } 'the scripted approval prompt')
    $deny = Wait-For {
        $button = Find-Name $window 'Deny' ([Windows.Automation.ControlType]::Button)
        if ($button -and $button.Current.IsEnabled) { $button }
    } 'the fixture Deny choice'
    (Control-Pattern $deny ([Windows.Automation.InvokePattern]::Pattern) 'Deny').Invoke()
    [void](Wait-For {
        (Test-RecordedDecision $window) -and !(Find-Name $window 'Deny' ([Windows.Automation.ControlType]::Button))
    } 'provider confirmation and prompt dismissal')

    $transcript = Find-Id $window 'transcript'
    $text = Control-Pattern $transcript ([Windows.Automation.TextPattern]::Pattern) 'Conversation transcript'
    $begin = $text.DocumentRange.FindText($prompt, $false, $false)
    $end = $text.DocumentRange.FindText('Review line 1:', $false, $false)
    if (!$begin -or !$end) { throw 'Could not find the prompt and reply in the same selectable document.' }
    $span = $begin.Clone()
    $span.MoveEndpointByRange(
        [Windows.Automation.Text.TextPatternRangeEndpoint]::End,
        $end,
        [Windows.Automation.Text.TextPatternRangeEndpoint]::End)
    $span.Select()
    $selected = ($text.GetSelection() | ForEach-Object { $_.GetText(-1) }) -join ''
    if (!$selected.Contains($prompt) -or !$selected.Contains('Review line 1:')) { throw 'Selection did not span both completed messages.' }

    $composer = Find-Id $window 'message'
    $value = Control-Pattern $composer ([Windows.Automation.ValuePattern]::Pattern) 'Message'
    if ($value.Current.Value -ne '') { throw 'The sent prompt remained in the composer.' }
    $composer.SetFocus()
    $value.SetValue($draft)
    $scroll = Control-Pattern (Find-Id $window 'conversation-scroll') ([Windows.Automation.ScrollPattern]::Pattern) 'Conversation'
    $scroll.SetScrollPercent([Windows.Automation.ScrollPattern]::NoScroll, 35)
    $before = Wait-For {
        $position = $scroll.Current.VerticalScrollPercent
        if ($position -gt 20 -and $position -lt 50 -and
            (Find-Name $window 'Jump to latest' ([Windows.Automation.ControlType]::Button))) {
            $lines = @(Visible-FixtureLines $window)
            if ($lines.Count -gt 1 -and $lines[0] -gt 1) {
                [pscustomobject]@{
                    Percent = $position
                    FirstLine = $lines[0]
                    MiddleLine = $lines[[Math]::Floor($lines.Count / 2)]
                }
            }
        }
    } 'a checkpoint away from the end of the transcript'
    Close-Fixture $app
    $app = Start-Process -FilePath $exe -ArgumentList ('--profile-root "' + $profile + '"') -PassThru
    $window = Wait-Window $app
    [void](Wait-For { Test-RecordedDecision $window } 'the restored conversation and recorded decision')
    [void](Wait-For {
        $field = Find-Id $window 'message'
        $restored = Control-Pattern $field ([Windows.Automation.ValuePattern]::Pattern) 'Message'
        $restored.Current.Value -eq $draft
    } 'the restored unsent draft')
    $after = Wait-For {
        $restored = Control-Pattern (Find-Id $window 'conversation-scroll') ([Windows.Automation.ScrollPattern]::Pattern) 'Conversation'
        $position = $restored.Current.VerticalScrollPercent
        $lines = @(Visible-FixtureLines $window)
        if ($lines.Count -gt 1 -and $lines -contains $before.MiddleLine -and
            [Math]::Abs($lines[0] - $before.FirstLine) -le 1 -and
            [Math]::Abs($position - $before.Percent) -lt 5) {
            [pscustomobject]@{ Percent = $position; FirstLine = $lines[0] }
        }
    } 'the restored reading position'

    [ordered]@{
        Release = $installation.current
        Windows = [Environment]::OSVersion.Version.ToString()
        PrivateWinUI = $module.FileName
        CurrentUserRuntimePackages = $runtimes
        ComposerFocused = $true
        ScratchSendAndDecision = $true
        CompletedMessageSelection = $true
        RestoredChatAndDraft = $true
        VisibleFirstLineBefore = $before.FirstLine
        VisibleFirstLineAfter = $after.FirstLine
        ScrollPercentBefore = $before.Percent
        ScrollPercentAfter = $after.Percent
        ManualChecks = @('Live cross-message copy', 'Narrator', 'IME and paste', 'Large text and contrast', 'Mixed DPI')
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $EvidenceDirectory 'winui-uia.json') -Encoding UTF8
    Write-Output 'WinUI packaged UI Automation qualification passed.'
} finally {
    if ($app -and !$app.HasExited) {
        [void]$app.CloseMainWindow()
        if (!$app.WaitForExit(5000)) { $app.Kill() }
    }
}

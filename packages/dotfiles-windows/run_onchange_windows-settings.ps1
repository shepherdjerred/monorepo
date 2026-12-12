$ErrorActionPreference = 'Stop'

$explorer = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced'
Set-ItemProperty $explorer -Name HideFileExt -Value 0 -Type DWord
Set-ItemProperty $explorer -Name Hidden -Value 1 -Type DWord
Set-ItemProperty $explorer -Name ShowTaskViewButton -Value 0 -Type DWord
Set-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Search' -Name SearchboxTaskbarMode -Value 0 -Type DWord

Set-ItemProperty 'HKCU:\Control Panel\Keyboard' -Name KeyboardDelay -Value '1'
Set-ItemProperty 'HKCU:\Control Panel\Keyboard' -Name KeyboardSpeed -Value '31'
# Disable the Shift x5 StickyKeys shortcut.
Set-ItemProperty 'HKCU:\Control Panel\Accessibility\StickyKeys' -Name Flags -Value '498'

# Disable cross-session memory for GUI/direct launches of coding agents outside shell wrappers.
[Environment]::SetEnvironmentVariable('CLAUDE_CODE_DISABLE_AUTO_MEMORY', '1', 'User')
[Environment]::SetEnvironmentVariable('GROK_MEMORY', '0', 'User')
[Environment]::SetEnvironmentVariable('DO_NOT_TRACK', '1', 'User')
[Environment]::SetEnvironmentVariable('DISABLE_TELEMETRY', '1', 'User')
[Environment]::SetEnvironmentVariable('DISABLE_ERROR_REPORTING', '1', 'User')
[Environment]::SetEnvironmentVariable('CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY', '1', 'User')
[Environment]::SetEnvironmentVariable('GROK_TELEMETRY_ENABLED', '0', 'User')
[Environment]::SetEnvironmentVariable('GROK_FEEDBACK_ENABLED', '0', 'User')
[Environment]::SetEnvironmentVariable('GROK_TELEMETRY_MIXPANEL_ENABLED', '0', 'User')
[Environment]::SetEnvironmentVariable('GROK_TELEMETRY_TRACE_UPLOAD', '0', 'User')
[Environment]::SetEnvironmentVariable('KIMI_DISABLE_TELEMETRY', '1', 'User')

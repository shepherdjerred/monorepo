# Coding-agent wrappers, the Windows counterpart of agent-exec in
# packages/dotfiles/dot_local/share/agent-bin. Herdr starts new terminals in
# this shell so typed and menu launches get the same behavior and can recover.
# Mirrored by the fish functions in config.fish.tmpl.
#
# - Agents use their subscription login: direct provider API keys and the
#   homelab service tokens are removed for the duration of the call.
# - Wrappers normally pass bypass flags. AGENT_SAFE=1 replaces persistent
#   bypass defaults with per-session overrides where the CLI supports them.
# - Agents keep Astro 7 dev/preview servers in the foreground and never wait on
#   an editor or pager.
$env:ASTRO_DEV_BACKGROUND = "0"
$env:ASTRO_PREVIEW_BACKGROUND = "0"

$script:AgentScrubbed = @(
    @('ANTHROPIC', 'OPENAI', 'CODEX', 'GEMINI', 'GOOGLE', 'XAI', 'GROK', 'MOONSHOT', 'KIMI', 'CURSOR') |
        ForEach-Object { $_, '_API_KEY' -join '' }
) + @(
    'OP_SERVICE_ACCOUNT_TOKEN', 'BUGSINK_TOKEN', ('GRAFANA', '_API_KEY' -join ''), 'DISCORD_USER_TOKEN',
    'DISCORD_BOT_TOKEN', 'ARGOCD_AUTH_TOKEN', 'WOODPECKER_TOKEN',
    'CF_API_TOKEN', 'CLOUDFLARE_API_TOKEN'
)

function Get-AgentSafeFlag {
    param([string]$Name, [object[]]$Arguments)
    $expectMode = $false
    $hasMode = $false
    $expectConfig = $false
    foreach ($item in $Arguments) {
        $arg = [string]$item
        if ($expectConfig) {
            if ($arg -cmatch 'approval_policy|sandbox_mode') { throw "$arg conflicts with AGENT_SAFE Codex settings" }
            $expectConfig = $false
            continue
        }
        if ($expectMode) {
            if ($arg -cnotin @('default', 'manual', 'plan', 'auto', 'dontAsk', 'acceptEdits')) { throw "Unsafe permission mode for AGENT_SAFE: $arg" }
            $expectMode = $false
            continue
        }
        if ($arg -ceq '--') { break }
        if ($arg -clike '--dangerously-*' -or $arg -cin @('--always-approve', '--yolo', '--force', '--disable-sandbox') -or $arg -cmatch '^--(always-approve|yolo|force|disable-sandbox)=') { throw "$arg conflicts with AGENT_SAFE" }
        if ($arg -ceq '--permission-mode') { $hasMode = $true; $expectMode = $true; continue }
        if ($arg -clike '--permission-mode=*') {
            $hasMode = $true
            if ($arg.Substring('--permission-mode='.Length) -cnotin @('default', 'manual', 'plan', 'auto', 'dontAsk', 'acceptEdits')) { throw 'Unsafe permission mode for AGENT_SAFE' }
        }
        if ($Name -ceq 'agy' -and ($arg -ceq '--settings' -or $arg -clike '--settings=*' -or $arg -clike '--sandbox=*')) { throw "$arg conflicts with AGENT_SAFE session settings" }
        if ($Name -ceq 'codex') {
            if ($arg -cin @('-c', '--config')) { $expectConfig = $true; continue }
            if ($arg -cin @('-a', '--ask-for-approval', '-s', '--sandbox') -or $arg -clike '--ask-for-approval=*' -or $arg -clike '--sandbox=*' -or ($arg -cmatch '^(-c|--config=).*(approval_policy|sandbox_mode)')) { throw "$arg conflicts with AGENT_SAFE Codex settings" }
        }
    }
    if ($expectMode) { throw 'Missing permission mode' }
    if ($expectConfig) { throw 'Missing Codex config value' }
    switch ($Name) {
        'agy' { return @('--settings', '{"toolPermission":"request-review","enableTerminalSandbox":true,"allowNonWorkspaceAccess":false}') }
        { $_ -in @('claude', 'grok') } { if (-not $hasMode) { return @('--permission-mode', 'default') } }
        'codex' { return @('--ask-for-approval', 'on-request', '--sandbox', 'read-only') }
    }
}

function Stop-AgentResumeReporter {
    [CmdletBinding(SupportsShouldProcess)]
    param([Diagnostics.Process]$Reporter)
    if (-not $Reporter) { return }
    try {
        if (-not $Reporter.HasExited -and $PSCmdlet.ShouldProcess("PID $($Reporter.Id)", 'Stop resume reporter')) { $Reporter.Kill() }
    } catch [InvalidOperationException] {
        # The reporter can exit between the liveness check and Kill().
        Write-Verbose $_.Exception.Message
    } finally {
        $Reporter.Dispose()
    }
}

function Start-AgentResumeReporter {
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([Diagnostics.Process])]
    param([string]$Name, [object[]]$Arguments)
    $toolkit = Get-Command toolkit.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $toolkit) { return }
    if (-not $PSCmdlet.ShouldProcess($Name, 'Start resume reporter')) { return }
    $start = [Diagnostics.ProcessStartInfo]::new($toolkit.Source)
    $start.WorkingDirectory = $PWD.ProviderPath
    $start.UseShellExecute = $false
    # Keep stdout attached to this ConPTY so the OSC frame reaches Herdr.
    $start.RedirectStandardInput = $true
    $start.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
    foreach ($argument in @('agent', 'resume-report', '--pid', [string]$PID, '--name', $Name, '--windows-wrapper')) {
        $start.ArgumentList.Add($argument)
    }
    $reporter = $null
    try {
        $reporter = [Diagnostics.Process]::Start($start)
        # Agent arguments may include the opening prompt. Do not repeat them in the reporter's argv.
        $reporter.StandardInput.Write((ConvertTo-Json -Compress -InputObject @($Arguments | ForEach-Object { [string]$_ })))
        $reporter.StandardInput.Close()
        return $reporter
    } catch {
        Stop-AgentResumeReporter $reporter
        Write-Verbose 'Herdr resume reporter failed to start.'
    }
}

function Resolve-RealAgentCommand {
    param([Parameter(Mandatory)][string]$Name)
    $shimDir = if ($env:USERPROFILE) {
        [IO.Path]::GetFullPath("$env:USERPROFILE\.local\share\agent-bin")
    } else {
        $null
    }
    # PowerShell's lazy enumerator stops at the first non-shim application.
    # Get-Command -All scans every PATH entry for every menu item.
    foreach ($candidate in $ExecutionContext.InvokeCommand.GetCommands($Name, 'Application', $false)) {
        if ($shimDir -and [IO.Path]::GetDirectoryName($candidate.Source) -eq $shimDir) { continue }
        return $candidate.Source
    }
    return $null
}

function Invoke-AgentCli {
    param(
        [Parameter(Mandatory)][string]$Name,
        [string[]]$Bypass = @(),
        [string[]]$Extra = @(),
        [object[]]$Arguments = @()
    )
    $safeFlags = @(if ($env:AGENT_SAFE -eq '1') { Get-AgentSafeFlag -Name $Name -Arguments (@($Extra) + @($Arguments)) })
    $exe = Resolve-RealAgentCommand -Name $Name
    if (-not $exe) { throw "$Name is not installed or not on PATH (outside ~/.local/share/agent-bin)" }
    if ($Name -eq 'muse' -and (Split-Path -Leaf $exe) -eq 'muse.cmd') {
        # The batch shim starts Windows PowerShell, which strips quotes from JSON overrides.
        $launcher = Join-Path (Split-Path -Parent $exe) '.muse-launcher.ps1'
        if (Test-Path -LiteralPath $launcher -PathType Leaf) { $exe = $launcher }
    }
    # Git for Windows ships the no-op and cat; neither `true` nor `cat` is a
    # real executable on the default Windows PATH (`cat` is only a PowerShell
    # alias, which breaks native tools like `chezmoi diff`).
    $gitRoot = Split-Path (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    while ($gitRoot -and -not ((Test-Path (Join-Path $gitRoot 'usr\bin\true.exe')) -and (Test-Path (Join-Path $gitRoot 'usr\bin\cat.exe')))) { $gitRoot = Split-Path $gitRoot }
    if (-not $gitRoot) { throw 'usr\bin\true.exe and usr\bin\cat.exe from Git for Windows were not found above git.exe' }
    $noEditor = '"{0}"' -f (Join-Path $gitRoot 'usr\bin\true.exe')
    $catExe = Join-Path $gitRoot 'usr\bin\cat.exe'
    $gitPager = '"{0}"' -f $catExe
    $set = @{
        EDITOR = $noEditor; VISUAL = $noEditor; GIT_EDITOR = $noEditor
        PAGER = $catExe; GIT_PAGER = $gitPager
        ASTRO_DEV_BACKGROUND = '0'; ASTRO_PREVIEW_BACKGROUND = '0'
        CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1'; GROK_MEMORY = '0'
        DO_NOT_TRACK = '1'; DISABLE_TELEMETRY = '1'; DISABLE_ERROR_REPORTING = '1'
        CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY = '1'; GROK_TELEMETRY_ENABLED = '0'
        GROK_FEEDBACK_ENABLED = '0'; GROK_TELEMETRY_MIXPANEL_ENABLED = '0'
        GROK_TELEMETRY_TRACE_UPLOAD = '0'
    }
    $flags = @(if ($env:AGENT_SAFE -ne '1') { $Bypass })
    $terminal = $env:HC_TERMINAL_ID
    $launchId = [guid]::NewGuid().ToString().ToLowerInvariant()
    $set['AGENT_LAUNCH_ID'] = $launchId
    $hc = if ($terminal -and -not $env:HERDR_AGENT_USAGE_PROVIDER -and -not [Console]::IsInputRedirected -and -not [Console]::IsOutputRedirected) {
        Get-Command hc -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    }
    if ($env:HERDR_AGENT_USAGE_PROVIDER) {
        $set['HERDR_AGENT_USAGE_PROVIDER'] = $null
    }
    if ($hc) {
        $set['HERDR_AGENT_USAGE_PROVIDER'] = switch ($Name) {
            'claude' { 'claude-code' }
            'agy' { 'antigravity' }
            default { $Name }
        }
    }
    $gatewayConfig = if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.toolkit\llm-gateway\config.json' }
    if ($env:NO_GATEWAY -eq '1') {
        foreach ($key in @('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY')) {
            $set[$key] = $null
        }
        if ($Name -eq 'grok') {
            $flags = @('--leader-socket', (Join-Path $env:USERPROFILE '.grok\leader-no-gateway.sock')) + $flags
        }
    } elseif ($env:LLM_GATEWAY_PROXY_URL -or ($gatewayConfig -and (Test-Path -LiteralPath $gatewayConfig -PathType Leaf))) {
        $launcher = "$env:USERPROFILE\.local\bin\agent-launch.exe"
        # Dotfiles may update before the Toolkit installer adds the fast helper.
        if (-not [IO.File]::Exists($launcher)) { $launcher = 'toolkit.exe' }
        $proxyExtraArgs = @('--launch-id', $launchId)
        if ($terminal) { $proxyExtraArgs += @('--terminal-id', $terminal) }
        $proxyLines = & $launcher llm proxy env $Name --format json @proxyExtraArgs
        if ($LASTEXITCODE -ne 0) {
            throw "llm proxy env failed for $Name (exit $LASTEXITCODE)"
        }
        $proxyJson = ($proxyLines -join "`n").Trim()
        if (-not $proxyJson) { throw 'llm proxy env returned an empty response' }
        if ($proxyJson -ne '{}') {
            # ConvertFrom-Json's default object is case-insensitive and throws
            # when the gateway map contains both HTTPS_PROXY and https_proxy.
            $proxyVars = $proxyJson | ConvertFrom-Json -AsHashtable
            foreach ($key in @($proxyVars.Keys)) {
                $set[$key] = [string]$proxyVars[$key]
            }
        }
    }
    $saved = @{}
    # The .NET binder converts PowerShell $null to an empty string. Use a
    # typed null to actually remove credentials and restore absent variables.
    $absent = [System.Management.Automation.Language.NullString]::Value
    foreach ($key in @($script:AgentScrubbed) + @($set.Keys)) {
        $saved[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, ($set[$key] ?? $absent), 'Process')
    }
    $reporter = $null
    try {
        if ($hc) {
            try { & $hc.Source label $terminal "sj.usage.launch=$env:AGENT_LAUNCH_ID" 'sj.usage.pid=' "sj.usage.provider=$env:HERDR_AGENT_USAGE_PROVIDER" *> $null } catch { Write-Verbose $_.Exception.Message }
            if ($env:OSC7577_TOKEN) { $reporter = Start-AgentResumeReporter -Name $Name -Arguments $Arguments }
        }
        & $exe @flags @safeFlags @Extra @Arguments
    } finally {
        $agentExitCode = $LASTEXITCODE
        Stop-AgentResumeReporter $reporter
        if ($hc) {
            try { & $hc.Source label $terminal 'sj.usage.launch=' 'sj.usage.pid=' 'sj.usage.provider=' *> $null } catch { Write-Verbose $_.Exception.Message }
            $global:LASTEXITCODE = $agentExitCode
        }
        foreach ($key in $saved.Keys) {
            [Environment]::SetEnvironmentVariable($key, ($saved[$key] ?? $absent), 'Process')
        }
    }
}

# A wrapper exists only where its agent is installed, so Herdr's agent menu
# lists what can actually start. `agent` stays unwrapped: here it is Grok's.
$agentBypass = [ordered]@{
    claude = @('--dangerously-skip-permissions')
    codex  = @('--dangerously-bypass-approvals-and-sandbox')
    agy    = @('--dangerously-skip-permissions')
    grok   = @('--permission-mode', 'auto', '--no-memory')
    muse   = @('--yolo', '--disable-sandbox')
}
foreach ($agent in $agentBypass.Keys) {
    if (-not (Resolve-RealAgentCommand -Name $agent)) { continue }
    $bypass = $agentBypass[$agent]
    if ($agent -eq 'codex') {
        # Keep Codex commands inside hc even under AGENT_SAFE=1.
        $body = {
            $extra = @(if ($args -notcontains '--no-daemon') { '--no-daemon' }) + @(
                '-c', 'features.memories=false',
                '-c', 'memories.generate_memories=false',
                '-c', 'memories.use_memories=false',
                '-c', 'analytics.enabled=false',
                '-c', 'feedback.enabled=false'
            )
            Invoke-AgentCli -Name codex -Bypass $bypass -Extra $extra -Arguments $args
        }.GetNewClosure()
    } elseif ($agent -eq 'muse') {
        $body = {
            $subcommands = @('config', 'export', 'trace', 'model-profile', 'skills', 'voice', 'plugins', 'sandbox', 'schema', 'serve', 'mxp', 'attach', 'acp', 'session-message', 'sessions', 'mcp', 'auth', 'login', 'logout', 'usage', 'init', '-h', '--help', '-V', '--version')
            if ($args.Count -gt 0 -and $args[0] -cin $subcommands) {
                Invoke-AgentCli -Name muse -Arguments $args
            } else {
                $light = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -ErrorAction Stop).AppsUseLightTheme
                $theme = if ($light -eq 0) { 'catppuccin-mocha' } else { 'catppuccin-latte' }
                if ($args.Count -gt 0 -and $args[0] -cin @('resume', 'exec')) {
                    $sessionFlags = @(if ($env:AGENT_SAFE -ne '1') { $bypass })
                    $sessionArgs = @($args[0]) + $sessionFlags + @('-c', "tui.theme=`"$theme`"") + @($args | Select-Object -Skip 1)
                    Invoke-AgentCli -Name muse -Arguments $sessionArgs
                } else {
                    Invoke-AgentCli -Name muse -Bypass $bypass -Extra @('-c', "tui.theme=`"$theme`"") -Arguments $args
                }
            }
        }.GetNewClosure()
    } elseif ($agent -eq 'agy') {
        $body = {
            $cwd = (Get-Location).Path
            $monorepoRoot = Join-Path $HOME 'git\monorepo'
            $worktreesRoot = Join-Path $HOME '.herdr\worktrees\monorepo'
            if ($cwd -eq $monorepoRoot -or $cwd.StartsWith("$monorepoRoot\", [System.StringComparison]::OrdinalIgnoreCase) -or $cwd.StartsWith("$worktreesRoot\", [System.StringComparison]::OrdinalIgnoreCase)) {
                $settings = Join-Path $HOME '.gemini\antigravity-cli\settings.json'
                if (-not (Test-Path -LiteralPath $settings) -or -not (Select-String -LiteralPath $settings -SimpleMatch $cwd -Quiet)) {
                    $trustScript = Join-Path $HOME '.local\share\agy-trust-workspace.ts'
                    if (Test-Path -LiteralPath $trustScript) { & bun $trustScript $cwd 2>$null | Out-Null }
                }
            }
            Invoke-AgentCli -Name agy -Bypass $bypass -Arguments $args
        }.GetNewClosure()
    } else {
        $body = { Invoke-AgentCli -Name $agent -Bypass $bypass -Arguments $args }.GetNewClosure()
    }
    Set-Item -Path "function:global:$agent" -Value $body
}
Remove-Variable agentBypass, agent, bypass, body -ErrorAction SilentlyContinue

# `agent-safe <agent> [args...]`: the counterpart of `env AGENT_SAFE=1 <agent>`,
# which Herdr's argv cannot express here. The new-worktree dialog starts
# plan-style modes this way.
function Invoke-AgentSafe {
    $command = $args[0]
    $rest = @($args | Select-Object -Skip 1)
    $saved = $env:AGENT_SAFE
    $env:AGENT_SAFE = '1'
    try {
        & $command @rest
    } finally {
        $env:AGENT_SAFE = $saved
    }
}
Set-Alias -Name agent-safe -Value Invoke-AgentSafe

# Scope the outage override to the launch made by this command.
function Invoke-AgentDirect {
    $command = $args[0]
    $rest = @($args | Select-Object -Skip 1)
    $saved = $env:NO_GATEWAY
    $env:NO_GATEWAY = '1'
    try {
        & $command @rest
    } finally {
        $env:NO_GATEWAY = $saved
    }
}
Set-Alias -Name agent-direct -Value Invoke-AgentDirect

# `cd` changes $PWD but not the Windows process folder, which is the only one
# Herdr can see. Without this, a space whose terminal left its starting folder
# keeps showing the old checkout.
$ExecutionContext.SessionState.InvokeCommand.LocationChangedAction = {
    param($Source, $Change)
    $null = $Source
    if ($Change.NewPath.Provider.Name -ne 'FileSystem') { return }
    try {
        [Environment]::CurrentDirectory = $Change.NewPath.ProviderPath
    } catch {
        # Windows rejects some folders PowerShell accepts, such as very long
        # paths. The `cd` itself worked, so do not report it as failed.
        Write-Verbose "Process folder not updated: $_"
    }
}

function turbo_cache_local {
    $env:TURBO_CACHE = 'local:rw'
}

function turbo_cache_remote {
    $env:TURBO_CACHE = 'local:rw,remote:r'
}

function turbo_cache_remote_only {
    $env:TURBO_CACHE = 'remote:r'
}

if (Get-Command git-spice -CommandType Application -ErrorAction SilentlyContinue) {
    Set-Alias -Name gs -Value git-spice
}

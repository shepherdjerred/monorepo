# Bootstrap a Windows PC from packages/dotfiles-windows. Safe to re-run.
# Run from PowerShell after cloning the monorepo to ~/Git/monorepo, or set
# DOTFILES_LOCAL_PATH to another checkout of this directory.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Invoke-Native([scriptblock]$Command) {
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "Command failed with exit code ${LASTEXITCODE}: $Command" }
}

# Keep this script Windows PowerShell 5.1 compatible: a fresh install has no pwsh yet.
$source = if ($env:DOTFILES_LOCAL_PATH) { $env:DOTFILES_LOCAL_PATH } else { Join-Path $HOME 'Git\monorepo\packages\dotfiles-windows' }
$msys = 'C:\msys64'

# pwsh runs this source's .ps1 scripts (see .chezmoi.toml.tmpl), so it must exist before the apply.
foreach ($id in 'Git.Git', 'Microsoft.PowerShell', 'twpayne.chezmoi', 'MSYS2.MSYS2', 'AmanThanvi.noctty') {
    winget install --id $id --exact --no-upgrade --accept-package-agreements --accept-source-agreements
    # 0x8A150061: already installed.
    if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne -1978335135) { throw "winget install $id failed with exit code $LASTEXITCODE" }
}
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')

# MSYS2 fish shares the Windows home and PATH, so it reads the chezmoi-managed
# ~/.config/fish and finds native tools.
Invoke-Native { & "$msys\usr\bin\bash.exe" -lc 'pacman -S --needed --noconfirm fish diffutils' }
$nsswitch = "$msys\etc\nsswitch.conf"
(Get-Content $nsswitch) -replace '^db_home:.*$', 'db_home: windows' | Set-Content $nsswitch
[Environment]::SetEnvironmentVariable('MSYS2_PATH_TYPE', 'inherit', 'User')
$env:MSYS2_PATH_TYPE = 'inherit'
[Environment]::SetEnvironmentVariable('SHELL', "$msys\usr\bin\fish.exe", 'User')
$env:SHELL = "$msys\usr\bin\fish.exe"

# chezmoi creates symlinks (~/.claude/CLAUDE.md, ~/.codex/AGENTS.md), which
# non-elevated processes may only do with Developer Mode on.
$devMode = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock'
if ((Get-ItemPropertyValue -Path $devMode -Name 'AllowDevelopmentWithoutDevLicense' -ErrorAction SilentlyContinue) -ne 1) {
    $p = Start-Process reg.exe -Verb RunAs -Wait -PassThru -ArgumentList 'add', 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock', '/v', 'AllowDevelopmentWithoutDevLicense', '/t', 'REG_DWORD', '/d', '1', '/f'
    if ($p.ExitCode -ne 0) { throw "Enabling Developer Mode failed with exit code $($p.ExitCode)" }
}

# Remove the legacy 260-character MAX_PATH cap for Bun, Git, and Node tooling on Windows.
$fileSystemKey = 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem'
if ((Get-ItemPropertyValue -Path $fileSystemKey -Name 'LongPathsEnabled' -ErrorAction SilentlyContinue) -ne 1) {
    $p = Start-Process reg.exe -Verb RunAs -Wait -PassThru -ArgumentList 'add', 'HKLM\SYSTEM\CurrentControlSet\Control\FileSystem', '/v', 'LongPathsEnabled', '/t', 'REG_DWORD', '/d', '1', '/f'
    if ($p.ExitCode -ne 0) { throw "Enabling Windows long paths failed with exit code $($p.ExitCode)" }
}

# Windows 11 / 24H2 OpenSSH sets IFEO Redirection Guard (MitigationOptions byte 18,
# bit 0x10 = EnforceRedirectionTrust) on sshd.exe. Child processes in SSH sessions
# inherit that policy and fail with Win32 Error 448 (ERROR_UNTRUSTED_MOUNT_POINT)
# when traversing user-owned NTFS symlinks such as Bun's isolated node_modules.
$sshdIfeo = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\sshd.exe'
$sshdMitigation = Get-ItemPropertyValue -Path $sshdIfeo -Name 'MitigationOptions' -ErrorAction SilentlyContinue
if ($null -ne $sshdMitigation -and $sshdMitigation.Length -gt 18 -and (($sshdMitigation[18] -band 0x10) -ne 0)) {
    $updatedMitigation = [byte[]]$sshdMitigation.Clone()
    $updatedMitigation[18] = [byte]($updatedMitigation[18] -band (-bnot 0x10))
    $hexValue = ([System.BitConverter]::ToString($updatedMitigation)).Replace('-', '')
    $p = Start-Process reg.exe -Verb RunAs -Wait -PassThru -ArgumentList 'add', 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\sshd.exe', '/v', 'MitigationOptions', '/t', 'REG_BINARY', '/d', $hexValue, '/f'
    if ($p.ExitCode -ne 0) { throw "Clearing sshd.exe Redirection Guard failed with exit code $($p.ExitCode)" }
    $sshdService = Get-Service -Name 'sshd' -ErrorAction SilentlyContinue
    if ($null -ne $sshdService -and $sshdService.Status -eq 'Running') {
        $r = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList '-NoProfile', '-Command', 'Restart-Service sshd'
        if ($r.ExitCode -ne 0) { throw "Restarting sshd failed with exit code $($r.ExitCode)" }
    }
}

Invoke-Native { chezmoi init --apply --source $source }

# The apply installs mise (and other portable packages) after the earlier PATH refresh.
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
Invoke-Native { mise install }

# Route coding agents through llm-proxy. chezmoi's llm-proxy-setup hook does this
# once toolkit is built; repeat it here in case the CA was unreachable then.
$toolkitCmd = Get-Command toolkit -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($toolkitCmd) {
    & $toolkitCmd.Source llm proxy sync-ca
    if ($LASTEXITCODE -ne 0) {
        Write-Warning 'LLM gateway CA sync failed; run `toolkit llm proxy sync-ca` and `toolkit llm proxy enable` once Tailscale is up'
    } elseif (-not (Test-Path -LiteralPath (Join-Path $HOME '.toolkit\llm-gateway\config.json') -PathType Leaf)) {
        & $toolkitCmd.Source llm proxy enable
        if ($LASTEXITCODE -ne 0) { Write-Warning "toolkit llm proxy enable failed with exit code $LASTEXITCODE" }
    }
} else {
    Write-Warning 'toolkit is not installed; run `bun run install:local` in packages/toolkit, then `chezmoi apply` to route agents through llm-proxy'
}

# fish_plugins pins the same commit, so `fisher update` keeps what this installs.
$FISHER_COMMIT = "8531fd88e71c97d1019307d2cfe808f6410ca179"
$FISHER_SHA256 = "3400180d25fe069ccb792efff76f7560a1e2faac5fcae943ce54a0d62ce33c36"
& "$msys\usr\bin\fish.exe" -lc 'type -q fisher'
if ($LASTEXITCODE -ne 0) {
    $fisherTemp = Join-Path ([System.IO.Path]::GetTempPath()) ("fisher-" + [System.Guid]::NewGuid().ToString('N') + ".fish")
    try {
        Invoke-WebRequest -UseBasicParsing -Uri "https://raw.githubusercontent.com/jorgebucaran/fisher/$FISHER_COMMIT/functions/fisher.fish" -OutFile $fisherTemp
        $actualHash = (Get-FileHash -LiteralPath $fisherTemp -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualHash -ne $FISHER_SHA256) {
            throw "Fisher bootstrap checksum mismatch: expected $FISHER_SHA256, got $actualHash"
        }
        $fisherPosix = (& "$msys\usr\bin\cygpath.exe" -u $fisherTemp).Trim()
        Invoke-Native { & "$msys\usr\bin\fish.exe" -lc "source '$fisherPosix' && fisher install jorgebucaran/fisher@$FISHER_COMMIT" }
    } finally {
        Remove-Item -LiteralPath $fisherTemp -Force -ErrorAction SilentlyContinue
    }
}
Invoke-Native { & "$msys\usr\bin\fish.exe" -lc 'fisher update' }

# Inside WSL, packages/dotfiles/install.sh sets up the Linux side.
$env:WSL_UTF8 = '1'
if ((wsl --list --quiet) -notcontains 'Ubuntu-24.04') {
    Invoke-Native { wsl --install --no-launch -d Ubuntu-24.04 }
}

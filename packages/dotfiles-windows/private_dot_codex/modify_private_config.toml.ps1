$ErrorActionPreference = 'Stop'

# Chezmoi modify_ script for ~/.codex/config.toml on Windows.
# Enforces durable memory-off settings without clobbering Codex Desktop's
# MSIX versioned paths, pipe UUIDs, trusted projects, or transient model picks.
$inputText = [Console]::In.ReadToEnd()

function Set-TomlSectionKey {
    param(
        [Parameter(Mandatory)][AllowEmptyString()][string]$Text,
        [Parameter(Mandatory)][string]$Section,
        [Parameter(Mandatory)][string]$Key,
        [Parameter(Mandatory)][string]$Value
    )
    $newline = if ($Text.Contains("`r`n")) { "`r`n" } else { "`n" }
    $lines = [System.Collections.Generic.List[string]]::new()
    if ($Text.Length -gt 0) {
        $split = $Text -split "\r?\n"
        # Preserve whether input ended with a trailing newline by dropping the final empty split element.
        $count = if ($Text -match "\r?\n$") { $split.Length - 1 } else { $split.Length }
        for ($i = 0; $i -lt $count; $i++) { $lines.Add($split[$i]) }
    }

    $sectionHeader = "[$Section]"
    $sectionPattern = '^' + [regex]::Escape($sectionHeader) + '(\s*(#.*)?)?$'
    $anyHeaderPattern = '^\[.+\](\s*(#.*)?)?$'
    $sectionStart = -1
    $sectionEnd = $lines.Count
    for ($i = 0; $i -lt $lines.Count; $i++) {
        $trimmed = $lines[$i].Trim()
        if ($sectionStart -eq -1) {
            if ($trimmed -match $sectionPattern) {
                $sectionStart = $i
            }
        } elseif ($trimmed -match $anyHeaderPattern) {
            $sectionEnd = $i
            break
        }
    }

    $assignment = "$Key = $Value"
    if ($sectionStart -eq -1) {
        if ($lines.Count -gt 0 -and $lines[$lines.Count - 1].Trim() -ne '') {
            $lines.Add('')
        }
        $lines.Add($sectionHeader)
        $lines.Add($assignment)
    } else {
        $keyPattern = "^\s*" + [regex]::Escape($Key) + "\s*="
        $found = $false
        for ($i = $sectionStart + 1; $i -lt $sectionEnd; $i++) {
            if ($lines[$i] -match $keyPattern) {
                $lines[$i] = $assignment
                $found = $true
                break
            }
        }
        if (-not $found) {
            # Insert before trailing blank lines of the section.
            $insertAt = $sectionEnd
            while ($insertAt -gt ($sectionStart + 1) -and $lines[$insertAt - 1].Trim() -eq '') {
                $insertAt--
            }
            $lines.Insert($insertAt, $assignment)
        }
    }

    return ($lines -join $newline) + $newline
}

$outputText = $inputText
$outputText = Set-TomlSectionKey -Text $outputText -Section 'features' -Key 'memories' -Value 'false'
$outputText = Set-TomlSectionKey -Text $outputText -Section 'memories' -Key 'generate_memories' -Value 'false'
$outputText = Set-TomlSectionKey -Text $outputText -Section 'memories' -Key 'use_memories' -Value 'false'

[Console]::Out.Write($outputText)

Set-StrictMode -Version Latest

function Get-RecoveryFileSha256 {
    param([string] $LiteralPath)

    $stream = [IO.File]::OpenRead($LiteralPath)
    try {
        return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)).ToLowerInvariant()
    } finally {
        $stream.Dispose()
    }
}

function Assert-RecoveryDirectory {
    param([string] $LiteralPath)

    $attributes = [IO.File]::GetAttributes($LiteralPath)
    if (-not ($attributes -band [IO.FileAttributes]::Directory) -or
        ($attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Recovery directory must be a regular local directory.'
    }
}

function Read-RecoveryManifest {
    param([string] $LiteralPath, [string] $Sha256, [string] $Prefix)

    $file = [IO.FileInfo]::new($LiteralPath)
    if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $file.Length -gt 1MB -or (Get-RecoveryFileSha256 $LiteralPath) -cne $Sha256) {
        throw 'Recovery manifest failed path, size or trusted SHA-256 verification.'
    }
    try {
        $manifest = [IO.File]::ReadAllText($LiteralPath) | ConvertFrom-Json -AsHashtable -ErrorAction Stop
    } catch {
        throw 'Recovery manifest is not readable JSON.'
    }
    if ($manifest -isnot [System.Collections.IDictionary] -or
        $manifest['schemaVersion'] -isnot [long] -or
        $manifest.schemaVersion -ne 1 -or
        $manifest['objects'] -isnot [array] -or
        $manifest['objects'].Count -eq 0) {
        throw 'Invalid recovery set manifest.'
    }
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($entry in $manifest.objects) {
        if ($entry -isnot [System.Collections.IDictionary] -or
            $entry['key'] -isnot [string] -or
            -not $entry.key.StartsWith($Prefix, [StringComparison]::Ordinal) -or
            $entry.key.Substring($Prefix.Length) -cnotmatch '\A[0-9a-f]{32}\.age\z' -or
            -not $seen.Add($entry.key) -or
            $entry['versionId'] -isnot [string] -or
            $entry.versionId -eq 'null' -or
            $entry.versionId -cnotmatch '\A[a-zA-Z0-9][a-zA-Z0-9_+=./:-]{0,511}\z' -or
            $entry['bytes'] -isnot [long] -or
            $entry.bytes -le 0 -or
            $entry['sha256'] -isnot [string] -or
            $entry.sha256 -cnotmatch '\A[0-9a-f]{64}\z') {
            throw 'Invalid or duplicate object in recovery manifest.'
        }
    }
    return $manifest
}

function Assert-EncryptedRecoveryFile {
    param([string] $LiteralPath, [long] $Bytes, [string] $Sha256)

    $file = [IO.FileInfo]::new($LiteralPath)
    if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $file.Length -ne $Bytes -or (Get-RecoveryFileSha256 $LiteralPath) -cne $Sha256) {
        throw 'Recovery object failed size or SHA-256 verification.'
    }
    $stream = [IO.File]::OpenRead($LiteralPath)
    try {
        $magic = "age-encryption.org/v1`n"
        $header = [byte[]]::new($magic.Length)
        $stream.ReadExactly($header, 0, $header.Length)
        if ([Text.Encoding]::ASCII.GetString($header) -cne $magic) {
            throw 'Recovery object lacks the binary age header.'
        }
    } finally {
        $stream.Dispose()
    }
}

<#
.SYNOPSIS
Downloads, verifies, and atomically publishes a pinned encrypted homelab recovery set.
#>
function Receive-HomelabRecoverySet {
    [CmdletBinding()]
    param(
        [string] $Destination,
        [string] $ManifestKey,
        [string] $ManifestVersion,
        [string] $ManifestSha256,
        [scriptblock] $Download,
        [scriptblock] $FreeBytes
    )

    if ($ManifestKey -cnotmatch '\Arecovery-sets/[0-9a-f]{32}/manifest\.json\z' -or
        $ManifestVersion -eq 'null' -or
        $ManifestVersion -cnotmatch '\A[a-zA-Z0-9][a-zA-Z0-9_+=./:-]{0,511}\z' -or
        $ManifestSha256 -cnotmatch '\A[0-9a-f]{64}\z') {
        throw 'A pinned manifest path, version and trusted SHA-256 are required.'
    }
    $prefix = $ManifestKey.Substring(0, $ManifestKey.LastIndexOf('/') + 1)
    Assert-RecoveryDirectory ([IO.Path]::GetDirectoryName($Destination))
    [IO.Directory]::CreateDirectory($Destination) | Out-Null
    Assert-RecoveryDirectory $Destination

    $final = [IO.Path]::Combine($Destination, $ManifestSha256)
    if ([IO.Directory]::Exists($final)) {
        Assert-RecoveryDirectory $final
        $manifest = Read-RecoveryManifest -LiteralPath ([IO.Path]::Combine($final, 'manifest.json')) -Sha256 $ManifestSha256 -Prefix $prefix
        foreach ($entry in $manifest.objects) {
            $itemPath = [IO.Path]::Combine($final, $entry.key.Substring($prefix.Length))
            Assert-EncryptedRecoveryFile -LiteralPath $itemPath -Bytes $entry.bytes -Sha256 $entry.sha256
        }
        return [pscustomobject]@{ State = 'AlreadyVerified'; Path = $final; Count = $manifest.objects.Count }
    }

    # Failed stages remain outside the published namespace. Another invocation
    # uses a fresh stage and an atomic move can never replace an existing set.
    $stage = [IO.Path]::Combine($Destination, '.partial-' + [Guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($stage) | Out-Null
    Assert-RecoveryDirectory $stage
    $manifestPath = [IO.Path]::Combine($stage, 'manifest.json')
    $manifestLimit = 1MB
    if ((& $FreeBytes) -lt $manifestLimit) { throw 'Insufficient space for the recovery manifest.' }
    & $Download $ManifestKey $ManifestVersion $manifestPath $manifestLimit
    $manifest = Read-RecoveryManifest -LiteralPath $manifestPath -Sha256 $ManifestSha256 -Prefix $prefix
    $required = [decimal] 0
    foreach ($entry in $manifest.objects) { $required += $entry.bytes }
    if ($required -gt (& $FreeBytes)) { throw 'Insufficient space for the recovery set.' }

    foreach ($entry in $manifest.objects) {
        $itemPath = [IO.Path]::Combine($stage, $entry.key.Substring($prefix.Length))
        & $Download $entry.key $entry.versionId $itemPath $entry.bytes
        Assert-EncryptedRecoveryFile -LiteralPath $itemPath -Bytes $entry.bytes -Sha256 $entry.sha256
    }

    [IO.Directory]::Move($stage, $final)
    return [pscustomobject]@{ State = 'Published'; Path = $final; Count = $manifest.objects.Count }
}

Export-ModuleMember -Function Receive-HomelabRecoverySet

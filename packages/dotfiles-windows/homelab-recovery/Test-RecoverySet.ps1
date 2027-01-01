#Requires -Version 7.4
[CmdletBinding()]
param([Parameter(Mandatory)] [string] $ScratchDirectory)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'RecoverySet.psm1')
$scratch = [IO.Path]::Combine([IO.Path]::GetFullPath($ScratchDirectory), [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($scratch) | Out-Null

function Get-FixtureSha256([byte[]] $Bytes) {
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes)).ToLowerInvariant()
}

function Assert-ThrowsRecoveryError([scriptblock] $Action, [string] $Text) {
    try { $null = & $Action } catch {
        if ($_.Exception.Message -like "*$Text*") { return }
        throw
    }
    throw "Expected recovery to fail with '$Text'."
}

$prefix = 'recovery-sets/11111111111111111111111111111111/'
$manifestKey = $prefix + 'manifest.json'
$objectKey = $prefix + '22222222222222222222222222222222.age'
$objectBytes = [Text.Encoding]::UTF8.GetBytes("age-encryption.org/v1`nsynthetic test payload")
$entry = @{
    key       = $objectKey
    versionId = '4_ztest-object'
    bytes     = $objectBytes.Length
    sha256    = Get-FixtureSha256 $objectBytes
}
$manifest = @{ schemaVersion = 1; objects = @($entry) }
$manifestBytes = [Text.Encoding]::UTF8.GetBytes(($manifest | ConvertTo-Json -Depth 5))
$manifestHash = Get-FixtureSha256 $manifestBytes
$download = {
    param($Key, $Version, $Path, $Limit)

    if ($Key -ceq $manifestKey -and $Version -ceq '4_ztest-manifest' -and $Limit -eq 1MB) {
        [IO.File]::WriteAllBytes($Path, $manifestBytes)
    } elseif ($Key -ceq $objectKey -and $Version -ceq $entry.versionId -and $Limit -eq $objectBytes.Length) {
        [IO.File]::WriteAllBytes($Path, $objectBytes)
    } else {
        throw 'Download did not pin the expected key, version and size.'
    }
}.GetNewClosure()
$parameters = @{
    Destination     = [IO.Path]::Combine($scratch, 'valid')
    ManifestKey     = $manifestKey
    ManifestVersion = '4_ztest-manifest'
    ManifestSha256  = $manifestHash
    Download        = $download
    FreeBytes       = { 10GB }
}
$published = Receive-HomelabRecoverySet @parameters
if ($published.State -ne 'Published' -or -not [IO.Directory]::Exists($published.Path)) {
    throw 'The verified recovery set was not published.'
}
$offline = $parameters.Clone()
$offline.Download = { throw 'An already published set should verify offline.' }
if ((Receive-HomelabRecoverySet @offline).State -ne 'AlreadyVerified') {
    throw 'The published recovery set did not verify idempotently.'
}

$badManifest = $parameters.Clone()
$badManifest.Destination = [IO.Path]::Combine($scratch, 'bad-manifest')
$badManifest.ManifestSha256 = 'f' * 64
Assert-ThrowsRecoveryError { Receive-HomelabRecoverySet @badManifest } 'trusted SHA-256'

$badObject = $parameters.Clone()
$badObject.Destination = [IO.Path]::Combine($scratch, 'bad-object')
$badObject.Download = {
    param($Key, $Version, $Path, $Limit)
    & $download $Key $Version $Path $Limit
    if ($Key -ceq $objectKey) {
        [IO.File]::WriteAllBytes($Path, [byte[]]::new($objectBytes.Length))
    }
}.GetNewClosure()
Assert-ThrowsRecoveryError { Receive-HomelabRecoverySet @badObject } 'failed size or SHA-256'
if ([IO.Directory]::Exists([IO.Path]::Combine($badObject.Destination, $manifestHash))) {
    throw 'A corrupt shard was published.'
}

$missingVersion = $parameters.Clone()
$missingVersion.ManifestVersion = 'null'
Assert-ThrowsRecoveryError { Receive-HomelabRecoverySet @missingVersion } 'pinned manifest'

$lowSpace = $parameters.Clone()
$lowSpace.Destination = [IO.Path]::Combine($scratch, 'low-space')
$lowSpace.FreeBytes = { 0 }
Assert-ThrowsRecoveryError { Receive-HomelabRecoverySet @lowSpace } 'Insufficient space'

Write-Output 'Recovery set fixture passed. Version pins, offline verification, bad manifests, corrupt shards and disk space were checked.'

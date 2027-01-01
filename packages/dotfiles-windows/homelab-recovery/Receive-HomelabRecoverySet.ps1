#Requires -Version 7.4
[CmdletBinding(DefaultParameterSetName = 'Pull')]
param(
    [Parameter(Mandatory)] [string] $VolumeUniqueId,
    [Parameter(Mandatory, ParameterSetName = 'Preflight')] [switch] $Preflight,
    [Parameter(Mandatory, ParameterSetName = 'Pull')] [string] $AwsProfile,
    [Parameter(Mandatory, ParameterSetName = 'Pull')]
    [ValidatePattern('\A[a-zA-Z0-9][a-zA-Z0-9-]{4,61}[a-zA-Z0-9]\z')] [string] $Bucket,
    [Parameter(Mandatory, ParameterSetName = 'Pull')] [string] $ManifestKey,
    [Parameter(Mandatory, ParameterSetName = 'Pull')] [string] $ManifestVersion,
    [Parameter(Mandatory, ParameterSetName = 'Pull')] [string] $ManifestSha256
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This entry point requires a Windows NTFS volume.' }

$volumes = @(Get-Volume -UniqueId $VolumeUniqueId |
        Where-Object { $_.UniqueId -eq $VolumeUniqueId })
if ($volumes.Count -ne 1) { throw 'The configured recovery volume is absent or ambiguous.' }
$volume = $volumes[0]
$volumeRoot = $volume.Path
if ($volume.FileSystem -ne 'NTFS' -or $volume.HealthStatus -ne 'Healthy' -or
    $volume.DriveLetter -eq $env:SystemDrive[0] -or
    $volumeRoot -notmatch '\A\\\\\?\\Volume\{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\}\\\z') {
    throw 'Recovery needs a healthy, separate NTFS volume with a Windows volume GUID path.'
}
if ($Preflight) {
    $volume | Select-Object UniqueId, Path, FileSystem, HealthStatus, Size, SizeRemaining
    return
}

if ($env:AWS_ACCESS_KEY_ID -or $env:AWS_SECRET_ACCESS_KEY -or $env:AWS_SESSION_TOKEN) {
    throw 'Clear ambient AWS credentials before using the dedicated read-only profile.'
}
$awsBinary = (Get-Command aws.exe -CommandType Application -ErrorAction Stop).Source
$s3Options = @(
    '--profile', $AwsProfile, '--region', 'us-west-004',
    '--endpoint-url', 'https://s3.us-west-004.backblazeb2.com',
    '--output', 'json', '--no-cli-pager', '--no-cli-auto-prompt'
)
$bucketName = $Bucket
$download = {
    param([string] $Key, [string] $Version, [string] $Path, [long] $MaxBytes)

    $PSNativeCommandUseErrorActionPreference = $false
    $objectOptions = @('--bucket', $bucketName, '--key', $Key, '--version-id', $Version)
    $headJson = & $awsBinary s3api head-object @s3Options @objectOptions 2>$null
    if ($LASTEXITCODE -ne 0) { throw "Backblaze version lookup failed with exit code $LASTEXITCODE." }
    $head = ($headJson -join "`n") | ConvertFrom-Json
    if ($head.VersionId -cne $Version -or $head.ContentLength -lt 1 -or $head.ContentLength -gt $MaxBytes) {
        throw 'Backblaze returned an unexpected object version or size.'
    }
    $getJson = & $awsBinary s3api get-object @s3Options @objectOptions $Path 2>$null
    if ($LASTEXITCODE -ne 0) { throw "Backblaze download failed with exit code $LASTEXITCODE." }
    $downloaded = ($getJson -join "`n") | ConvertFrom-Json
    if ($downloaded.VersionId -cne $Version) { throw 'Backblaze returned an unrequested version.' }
}.GetNewClosure()

$freeBytes = {
    $sameVolume = @(Get-Volume -UniqueId $VolumeUniqueId |
            Where-Object { $_.UniqueId -eq $VolumeUniqueId -and $_.Path -eq $volumeRoot })
    if ($sameVolume.Count -ne 1 -or $sameVolume[0].HealthStatus -ne 'Healthy') {
        throw 'The configured recovery volume is unavailable.'
    }
    return $sameVolume[0].SizeRemaining
}.GetNewClosure()

Import-Module (Join-Path $PSScriptRoot 'RecoverySet.psm1')
Receive-HomelabRecoverySet -Destination ([IO.Path]::Combine($volumeRoot, 'HomelabBackups')) `
    -ManifestKey $ManifestKey -ManifestVersion $ManifestVersion -ManifestSha256 $ManifestSha256 `
    -Download $download -FreeBytes $freeBytes

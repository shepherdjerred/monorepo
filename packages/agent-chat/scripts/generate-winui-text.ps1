# Developer-only regeneration. Production builds use the checked-in Rust projection.
param([string]$MetadataRoot = (Join-Path ([IO.Path]::GetTempPath()) 'agent-chat-winmd-2.6.4'))
$ErrorActionPreference = 'Stop'
$packages = @{
    'microsoft.windowsappsdk.winui' = '7A5E7F87BEDAF8E3E418159FC53E01208755E0AC0B06063B24F52799B7FB3ADC'
    'microsoft.windowsappsdk.interactiveexperiences' = '9435FF933E11F0F899E9AF288E46BC3248C034A7E9A5D2D8E0013EB3AAD27933'
}
[void][IO.Directory]::CreateDirectory($MetadataRoot)
foreach ($package in $packages.Keys) {
    $archive = Join-Path $MetadataRoot "$package.zip"
    if (-not (Test-Path -LiteralPath $archive)) {
        Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/$package/2.6.4/$package.2.6.4.nupkg" -OutFile $archive
    }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $packages[$package]) {
        throw "Unexpected SHA-256 for $package 2.6.4"
    }
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, (Join-Path $MetadataRoot $package), $true)
}
cargo run --manifest-path (Join-Path $PSScriptRoot '../Cargo.toml') --locked --features winui --example generate-winui-text -- $MetadataRoot
exit $LASTEXITCODE

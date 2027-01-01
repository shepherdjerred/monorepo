param([Parameter(Mandatory)][string]$Theme)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$path = Join-Path $HOME '.config/muse/settings.json'
if (-not (Test-Path -LiteralPath $path)) { return }
$data = [System.Text.Json.Nodes.JsonNode]::Parse([IO.File]::ReadAllText($path))
if ($data -isnot [System.Text.Json.Nodes.JsonObject]) { throw 'Muse settings must be a JSON object' }
if ($null -eq $data['tui']) { $data.set_Item('tui', [System.Text.Json.Nodes.JsonObject]::new()) }
if ($data['tui'] -isnot [System.Text.Json.Nodes.JsonObject]) { throw 'Muse tui settings must be a JSON object' }
if ($null -ne $data['tui']['theme'] -and $data['tui']['theme'].GetValue[string]() -eq $Theme) { return }
$data['tui'].set_Item('theme', [System.Text.Json.Nodes.JsonValue]::Create($Theme))
$options = [System.Text.Json.JsonSerializerOptions]::new()
$options.WriteIndented = $true
$options.Encoder = [System.Text.Encodings.Web.JavaScriptEncoder]::UnsafeRelaxedJsonEscaping
$temp = Join-Path (Split-Path -Parent $path) ('.muse-settings-' + [Guid]::NewGuid().ToString('N') + '.tmp')
try {
    [IO.File]::WriteAllText($temp, $data.ToJsonString($options) + "`n", [Text.UTF8Encoding]::new($false))
    $acl = Get-Acl -LiteralPath $path
    Set-Acl -LiteralPath $temp -AclObject $acl
    [IO.File]::Replace($temp, $path, [System.Management.Automation.Language.NullString]::Value)
} finally {
    if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
}

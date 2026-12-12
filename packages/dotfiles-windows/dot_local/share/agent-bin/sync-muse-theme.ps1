param([Parameter(Mandatory)][string]$Theme)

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
[IO.File]::WriteAllText($path, $data.ToJsonString($options) + "`n", [Text.UTF8Encoding]::new($false))

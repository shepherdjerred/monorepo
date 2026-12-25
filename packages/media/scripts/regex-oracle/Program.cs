using System.Globalization;
using System.Reflection;
using System.Text.Json;
using System.Text.RegularExpressions;

CultureInfo.CurrentCulture = CultureInfo.GetCultureInfo("en-US");
CultureInfo.CurrentUICulture = CultureInfo.GetCultureInfo("en-US");

// The packaging self-check proves semantics, not speed: it gets a generous match
// deadline and reports a timeout as a failure instead of an "unknown" result.
var selfCheck = args is ["--self-check"];
if (args.Length > 0 && !selfCheck) throw new ArgumentException("Unsupported RegexOracle argument");

using var protocolStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("protocol.json")
    ?? throw new InvalidOperationException("Missing canonical protocol");
using var protocol = JsonDocument.Parse(protocolStream);
var execution = protocol.RootElement.GetProperty("x-execution");
var limit = execution.GetProperty("maxInputCharacters").GetInt32();
var input = new char[limit + 1];
var length = Console.In.ReadBlock(input, 0, input.Length);
if (length > limit) throw new InvalidOperationException("Oracle input exceeds limit");
// Validated in both modes: a non-positive deadline would turn every production match into "unknown".
var configuredTimeout = execution.GetProperty("matchTimeoutMilliseconds").GetInt32();
if (configuredTimeout <= 0) throw new InvalidOperationException("Match timeout must be positive");
var matchTimeout = selfCheck ? TimeSpan.FromSeconds(30) : TimeSpan.FromMilliseconds(configuredTimeout);
var matchAttempts = execution.GetProperty("matchAttempts").GetInt32();
if (matchAttempts <= 0) throw new InvalidOperationException("Match attempts must be positive");
using var document = JsonDocument.Parse(new string(input, 0, length));
ProtocolValidator.Validate(document.RootElement, protocol.RootElement.GetProperty("$defs").GetProperty("request"));
var results = new List<object>();
foreach (var request in document.RootElement.GetProperty("requests").EnumerateArray())
{
    var pattern = request.GetProperty("pattern").GetString()!;
    var value = request.GetProperty("value").GetString()!;
    var result = Evaluate(pattern, value);
    results.Add(new { pattern, value, result });
}
var output = JsonSerializer.SerializeToElement(new {
    protocolVersion = document.RootElement.GetProperty("protocolVersion").GetInt32(),
    engine = "dotnet-ignorecase", runtimeVersion = Environment.Version.ToString(),
    culture = CultureInfo.CurrentCulture.Name, observations = results
});
ProtocolValidator.Validate(output, protocol.RootElement.GetProperty("$defs").GetProperty("response"));
Console.Write(output.GetRawText());

// The match deadline is wall-clock time, so a paused process (CPU quota, busy host) can expire
// on a cheap pattern. Production retries it; only a pattern that expires every time is unknown.
string Evaluate(string pattern, string value)
{
    for (var attempt = 0; attempt < matchAttempts; attempt++)
    {
        try
        {
            return Regex.IsMatch(value, pattern, RegexOptions.IgnoreCase, matchTimeout) ? "match" : "no_match";
        }
        catch (ArgumentException) { return "unknown"; }
        catch (RegexMatchTimeoutException) when (!selfCheck) { }
    }
    return "unknown";
}

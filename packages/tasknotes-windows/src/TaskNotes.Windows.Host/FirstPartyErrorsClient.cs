using System.Globalization;
using System.Text;
using System.Text.Json;

namespace TaskNotes.Windows.Host;

/// <summary>
/// Validated components of a Sentry-compatible first-party Errors DSN.
/// </summary>
/// <param name="Scheme">URI scheme (<c>http</c> or <c>https</c>).</param>
/// <param name="PublicKey">DSN public key.</param>
/// <param name="Host">Ingest hostname.</param>
/// <param name="Port">Optional explicit port number.</param>
/// <param name="ProjectId">Numeric Errors project identifier.</param>
public sealed record ParsedErrorsDsn(
    string Scheme,
    string PublicKey,
    string Host,
    int? Port,
    string ProjectId
)
{
    /// <summary>Public first-party Errors ingest hostname.</summary>
    public const string PublicIngestHost = "logging.sjer.red";

    /// <summary>Canonical DSN for the native TaskNotes desktop applications.</summary>
    public const string CanonicalTaskNotesAppDsn =
        "https://af299d1967744476b01584b14d811556@logging.sjer.red/10";

    /// <summary>Sentry envelope endpoint URI derived from this DSN.</summary>
    public Uri EnvelopeUri
    {
        get
        {
            var builder = new UriBuilder(Scheme, Host)
            {
                Path = $"/api/{ProjectId}/envelope/",
            };
            if (Port is int port)
            {
                builder.Port = port;
            }
            return builder.Uri;
        }
    }

    /// <summary>Builds the <c>X-Sentry-Auth</c> header for this DSN.</summary>
    public string SentryAuthHeader(string clientName) =>
        $"Sentry sentry_version=7, sentry_key={PublicKey}, sentry_client={clientName}";

    /// <summary>Parses and validates a Sentry-compatible DSN string.</summary>
    public static bool TryParse(string? raw, out ParsedErrorsDsn? parsed)
    {
        parsed = null;
        if (string.IsNullOrWhiteSpace(raw))
        {
            return false;
        }
        if (!Uri.TryCreate(raw.Trim(), UriKind.Absolute, out var uri))
        {
            return false;
        }
        if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps)
        {
            return false;
        }
        if (!string.IsNullOrEmpty(uri.Query) || !string.IsNullOrEmpty(uri.Fragment))
        {
            return false;
        }
        if (string.IsNullOrEmpty(uri.UserInfo) || uri.UserInfo.Contains(':', StringComparison.Ordinal))
        {
            return false;
        }
        if (string.IsNullOrEmpty(uri.Host))
        {
            return false;
        }
        var projectId = uri.AbsolutePath.Trim('/');
        if (string.IsNullOrEmpty(projectId) || !projectId.All(char.IsAsciiDigit))
        {
            return false;
        }
        int? explicitPort = uri.IsDefaultPort ? null : uri.Port;
        parsed = new ParsedErrorsDsn(uri.Scheme, uri.UserInfo, uri.Host, explicitPort, projectId);
        return true;
    }
}

/// <summary>
/// Lightweight, privacy-safe Sentry-envelope error reporter targeting
/// <c>https://logging.sjer.red</c> for TaskNotes Windows.
/// </summary>
public sealed class FirstPartyErrorsClient
{
    private readonly ParsedErrorsDsn _dsn;
    private readonly string _service;
    private readonly string _environment;
    private readonly string? _release;
    private readonly HttpClient _httpClient;

    /// <summary>Creates a new first-party Errors client bound to a parsed DSN.</summary>
    public FirstPartyErrorsClient(
        ParsedErrorsDsn dsn,
        string service = "tasknotes-windows",
        string environment = "production",
        string? release = null,
        HttpClient? httpClient = null
    )
    {
        _dsn = dsn;
        _service = service;
        _environment = environment;
        _release = release;
        _httpClient = httpClient ?? new HttpClient { Timeout = TimeSpan.FromSeconds(5) };
    }

    /// <summary>Resolves <c>ERRORS_DSN</c>, falling back to legacy <c>BUGSINK_DSN</c>.</summary>
    public static string? ResolveDsn(Func<string, string?>? lookup = null)
    {
        var getter = lookup ?? Environment.GetEnvironmentVariable;
        foreach (var key in new[] { "ERRORS_DSN", "BUGSINK_DSN" })
        {
            var value = getter(key);
            if (!string.IsNullOrWhiteSpace(value))
            {
                return value.Trim();
            }
        }
        return null;
    }

    /// <summary>Constructs a payload-free Sentry envelope for an operational failure.</summary>
    public string BuildEnvelope(string operation, string errorType, string level = "error")
    {
        var payload = new Dictionary<string, object?>
        {
            ["event_id"] = Guid.NewGuid().ToString("N", CultureInfo.InvariantCulture),
            ["level"] = level,
            ["platform"] = "csharp",
            ["environment"] = _environment,
            ["logger"] = _service,
            ["message"] = $"{_service} failure in {operation}: {errorType}",
            ["tags"] = new Dictionary<string, string>
            {
                ["service"] = _service,
                ["operation"] = operation,
                ["error_type"] = errorType,
            },
        };
        if (!string.IsNullOrWhiteSpace(_release))
        {
            payload["release"] = _release;
        }
        var eventJson = JsonSerializer.Serialize(payload);
        var dsnHeader =
            $"{{\"dsn\":\"{_dsn.Scheme}://{_dsn.PublicKey}@{_dsn.Host}/{_dsn.ProjectId}\"}}";
        return $"{dsnHeader}\n{{\"type\":\"event\"}}\n{eventJson}";
    }

    /// <summary>Builds an HTTP POST request targeting the Sentry envelope endpoint.</summary>
    public HttpRequestMessage CreateRequest(
        string operation,
        string errorType,
        string level = "error"
    )
    {
        var request = new HttpRequestMessage(HttpMethod.Post, _dsn.EnvelopeUri)
        {
            Content = new StringContent(
                BuildEnvelope(operation, errorType, level),
                Encoding.UTF8,
                "application/x-sentry-envelope"
            ),
        };
        request.Headers.TryAddWithoutValidation(
            "X-Sentry-Auth",
            _dsn.SentryAuthHeader($"{_service}/{_release ?? "dev"}")
        );
        return request;
    }

    /// <summary>Sends a sanitized error envelope, returning whether ingest acknowledged it.</summary>
    public async Task<bool> ReportAsync(
        string operation,
        string errorType,
        string level = "error",
        CancellationToken cancellationToken = default
    )
    {
        try
        {
            using var request = CreateRequest(operation, errorType, level);
            using var response = await _httpClient
                .SendAsync(request, cancellationToken)
                .ConfigureAwait(false);
            return response.IsSuccessStatusCode;
        }
        catch (HttpRequestException)
        {
            return false;
        }
        catch (TaskCanceledException)
        {
            return false;
        }
    }
}

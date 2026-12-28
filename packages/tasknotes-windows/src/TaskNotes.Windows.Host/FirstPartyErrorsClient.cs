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
            var builder = new UriBuilder(Scheme, Host) { Path = $"/api/{ProjectId}/envelope/" };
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
        if (
            string.IsNullOrEmpty(uri.UserInfo)
            || uri.UserInfo.Contains(':', StringComparison.Ordinal)
        )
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
/// Bounded disk-backed queue for Sentry envelopes captured while offline or
/// during unhandled crashes, flushed on next launch.
/// </summary>
public sealed class OfflineErrorsSpool
{
    /// <summary>Default maximum number of envelopes kept on disk.</summary>
    public const int DefaultMaxQueuedEvents = 50;

    private readonly string _directory;
    private readonly int _maxQueuedEvents;

    /// <summary>Creates a disk-backed queue rooted at <paramref name="directory"/>.</summary>
    public OfflineErrorsSpool(string directory, int maxQueuedEvents = DefaultMaxQueuedEvents)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(directory);
        _directory = directory;
        _maxQueuedEvents = Math.Max(1, maxQueuedEvents);
    }

    /// <summary>Number of pending envelope files currently queued on disk.</summary>
    public int PendingCount => GetSortedEnvelopePaths().Length;

    /// <summary>Synchronously persists an envelope to disk for later flush.</summary>
    public void Enqueue(string envelopePayload)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(envelopePayload);
        try
        {
            Directory.CreateDirectory(_directory);
            var stamp = DateTimeOffset
                .UtcNow.ToUnixTimeMilliseconds()
                .ToString("D16", CultureInfo.InvariantCulture);
            var fileName =
                $"{stamp}-{Guid.NewGuid().ToString("N", CultureInfo.InvariantCulture)}.envelope";
            var path = Path.Combine(_directory, fileName);
            File.WriteAllText(path, envelopePayload, Encoding.UTF8);
            TrimOverflow();
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Never disrupt the host app if disk is unavailable or unwritable.
        }
    }

    internal string[] GetSortedEnvelopePaths()
    {
        if (!Directory.Exists(_directory))
        {
            return [];
        }
        var files = Directory.GetFiles(_directory, "*.envelope");
        Array.Sort(files, StringComparer.Ordinal);
        return files;
    }

    internal static void TryDelete(string path)
    {
        try
        {
            File.Delete(path);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Best-effort cleanup.
        }
    }

    private void TrimOverflow()
    {
        var files = GetSortedEnvelopePaths();
        var overflow = files.Length - _maxQueuedEvents;
        for (var i = 0; i < overflow; i++)
        {
            TryDelete(files[i]);
        }
    }
}

/// <summary>
/// Lightweight Sentry-envelope error reporter targeting
/// <c>https://logging.sjer.red</c> for TaskNotes Windows. Events keep the whole
/// message, cause chain and stack; <see cref="ErrorScrubber"/> removes credentials.
/// Never pass request bodies, headers or user details other than an ID as tags.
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

    /// <summary>Creates a client from <c>ERRORS_DSN</c>/<c>BUGSINK_DSN</c>, falling back to the canonical TaskNotes DSN.</summary>
    public static FirstPartyErrorsClient CreateDefault(
        string? release = null,
        string environment = "production",
        HttpClient? httpClient = null
    )
    {
        var raw = ResolveDsn() ?? ParsedErrorsDsn.CanonicalTaskNotesAppDsn;
        if (!ParsedErrorsDsn.TryParse(raw, out var dsn) || dsn is null)
        {
            _ = ParsedErrorsDsn.TryParse(ParsedErrorsDsn.CanonicalTaskNotesAppDsn, out dsn);
        }
        return new FirstPartyErrorsClient(
            dsn!,
            "tasknotes-windows",
            environment,
            release,
            httpClient
        );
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

    /// <summary>Constructs a Sentry envelope for an exception and everything under it.</summary>
    public string BuildEnvelope(
        string operation,
        Exception exception,
        IReadOnlyDictionary<string, string>? tags = null,
        string level = "error"
    )
    {
        ArgumentNullException.ThrowIfNull(exception);
        var payload = BasePayload(operation, TypeName(exception), tags, level);
        payload["message"] = $"{_service} failure in {operation}";
        payload["exception"] = new Dictionary<string, object?>
        {
            ["values"] = ReportedException.Describe(exception),
        };
        return Envelope(payload);
    }

    /// <summary>Constructs a Sentry envelope for a failure without an exception.</summary>
    public string BuildEnvelope(
        string operation,
        string errorType,
        string level = "error",
        string? message = null,
        IReadOnlyDictionary<string, string>? tags = null
    )
    {
        var payload = BasePayload(operation, errorType, tags, level);
        var detail = message is null ? "" : $": {message}";
        payload["message"] = ErrorScrubber.ScrubText(
            $"{_service} failure in {operation}: {errorType}{detail}"
        );
        return Envelope(payload);
    }

    private static string TypeName(Exception exception) =>
        exception.GetType().FullName ?? exception.GetType().Name;

    private Dictionary<string, object?> BasePayload(
        string operation,
        string errorType,
        IReadOnlyDictionary<string, string>? tags,
        string level
    )
    {
        var allTags = new Dictionary<string, string>(tags ?? new Dictionary<string, string>())
        {
            ["service"] = _service,
            ["operation"] = operation,
            ["error_type"] = errorType,
        };
        var payload = new Dictionary<string, object?>
        {
            ["event_id"] = Guid.NewGuid().ToString("N", CultureInfo.InvariantCulture),
            ["level"] = level,
            ["platform"] = "csharp",
            ["environment"] = _environment,
            ["logger"] = _service,
            ["tags"] = ErrorScrubber.ScrubTags(allTags),
        };
        if (!string.IsNullOrWhiteSpace(_release))
        {
            payload["release"] = _release;
        }
        return payload;
    }

    private string Envelope(Dictionary<string, object?> payload)
    {
        var eventJson = JsonSerializer.Serialize(payload);
        var dsnHeader =
            $"{{\"dsn\":\"{_dsn.Scheme}://{_dsn.PublicKey}@{_dsn.Host}/{_dsn.ProjectId}\"}}";
        return $"{dsnHeader}\n{{\"type\":\"event\"}}\n{eventJson}";
    }

    /// <summary>Builds an HTTP POST request that reports an exception.</summary>
    public HttpRequestMessage CreateRequest(
        string operation,
        Exception exception,
        IReadOnlyDictionary<string, string>? tags = null,
        string level = "error"
    ) => CreateRequestFromEnvelope(BuildEnvelope(operation, exception, tags, level));

    /// <summary>Builds an HTTP POST request that reports a failure without an exception.</summary>
    public HttpRequestMessage CreateRequest(
        string operation,
        string errorType,
        string level = "error",
        string? message = null,
        IReadOnlyDictionary<string, string>? tags = null
    ) => CreateRequestFromEnvelope(BuildEnvelope(operation, errorType, level, message, tags));

    /// <summary>Builds an HTTP POST request from a serialized Sentry envelope.</summary>
    public HttpRequestMessage CreateRequestFromEnvelope(string envelopePayload)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, _dsn.EnvelopeUri)
        {
            Content = new StringContent(
                envelopePayload,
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

    /// <summary>Reports an exception, returning whether ingest acknowledged it.</summary>
    public async Task<bool> ReportAsync(
        string operation,
        Exception exception,
        IReadOnlyDictionary<string, string>? tags = null,
        CancellationToken cancellationToken = default
    )
    {
        var status = await SendEnvelopeAsync(
                BuildEnvelope(operation, exception, tags),
                cancellationToken
            )
            .ConfigureAwait(false);
        return status is >= 200 and < 300;
    }

    /// <summary>Reports a failure without an exception, returning whether ingest acknowledged it.</summary>
    public async Task<bool> ReportAsync(
        string operation,
        string errorType,
        string level = "error",
        CancellationToken cancellationToken = default
    )
    {
        var status = await SendEnvelopeAsync(
                BuildEnvelope(operation, errorType, level),
                cancellationToken
            )
            .ConfigureAwait(false);
        return status is >= 200 and < 300;
    }

    /// <summary>Attempts immediate delivery and queues on disk if offline or ingest returns 5xx.</summary>
    public async Task<bool> ReportOrQueueAsync(
        string operation,
        string errorType,
        OfflineErrorsSpool queue,
        string level = "error",
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(queue);
        var envelope = BuildEnvelope(operation, errorType, level);
        var status = await SendEnvelopeAsync(envelope, cancellationToken).ConfigureAwait(false);
        if (status is >= 200 and < 300)
        {
            return true;
        }
        if (status == 0 || status == 429 || status >= 500)
        {
            queue.Enqueue(envelope);
        }
        return false;
    }

    /// <summary>Synchronously persists an unhandled exception envelope so it flushes on next launch.</summary>
    public void EnqueueCrash(string operation, Exception? exception, OfflineErrorsSpool queue)
    {
        ArgumentNullException.ThrowIfNull(queue);
        var envelope = exception is null
            ? BuildEnvelope(operation, "UnhandledException", "fatal")
            : BuildEnvelope(operation, exception, level: "fatal");
        queue.Enqueue(envelope);
    }

    /// <summary>Flushes queued offline/crash envelopes in FIFO order, returning delivered count.</summary>
    public async Task<int> FlushQueueAsync(
        OfflineErrorsSpool queue,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(queue);
        var delivered = 0;
        foreach (var path in queue.GetSortedEnvelopePaths())
        {
            string payload;
            try
            {
                payload = await File.ReadAllTextAsync(path, Encoding.UTF8, cancellationToken)
                    .ConfigureAwait(false);
            }
            catch (IOException)
            {
                OfflineErrorsSpool.TryDelete(path);
                continue;
            }
            var status = await SendEnvelopeAsync(payload, cancellationToken).ConfigureAwait(false);
            if (status is >= 200 and < 300)
            {
                delivered++;
                OfflineErrorsSpool.TryDelete(path);
            }
            else if (status is >= 400 and < 500 and not 429)
            {
                OfflineErrorsSpool.TryDelete(path);
            }
            else
            {
                break;
            }
        }
        return delivered;
    }

    private async Task<int> SendEnvelopeAsync(
        string envelopePayload,
        CancellationToken cancellationToken
    )
    {
        try
        {
            using var request = CreateRequestFromEnvelope(envelopePayload);
            using var response = await _httpClient
                .SendAsync(request, cancellationToken)
                .ConfigureAwait(false);
            return (int)response.StatusCode;
        }
        catch (HttpRequestException)
        {
            return 0;
        }
        catch (TaskCanceledException)
        {
            return 0;
        }
    }
}

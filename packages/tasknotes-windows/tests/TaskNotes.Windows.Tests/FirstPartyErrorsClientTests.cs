using System.Net;
using System.Text.Json;
using TaskNotes.Windows.Host;

namespace TaskNotes.Windows.Tests;

/// <summary>
/// Unit tests for the first-party Errors Sentry-envelope client.
/// </summary>
[TestClass]
public sealed class FirstPartyErrorsClientTests
{
    private sealed class StubHandler(Func<HttpRequestMessage, HttpResponseMessage> handler)
        : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken
        ) => Task.FromResult(handler(request));
    }

    private sealed class AsyncStubHandler(
        Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> handler
    ) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken
        ) => handler(request, cancellationToken);
    }

    /// <summary>Verifies DSN parsing and Sentry envelope HTTP request construction.</summary>
    [TestMethod]
    public async Task ParsesCanonicalTaskNotesDsnAndBuildsEnvelopeRequest()
    {
        Assert.IsTrue(
            ParsedErrorsDsn.TryParse(ParsedErrorsDsn.CanonicalTaskNotesAppDsn, out var dsn)
        );
        Assert.IsNotNull(dsn);
        Assert.AreEqual(ParsedErrorsDsn.PublicIngestHost, dsn.Host);
        Assert.AreEqual("https://logging.sjer.red/api/10/envelope/", dsn.EnvelopeUri.ToString());

        var client = new FirstPartyErrorsClient(dsn, "tasknotes-windows", "production", "1.2.3");
        using var request = client.CreateRequest("sync.pull", "HttpRequestException");
        Assert.AreEqual(HttpMethod.Post, request.Method);
        Assert.AreEqual(
            "https://logging.sjer.red/api/10/envelope/",
            request.RequestUri?.ToString()
        );
        Assert.AreEqual(
            "application/x-sentry-envelope",
            request.Content?.Headers.ContentType?.MediaType
        );
        Assert.IsTrue(
            request
                .Headers.GetValues("X-Sentry-Auth")
                .Single()
                .Contains("sentry_key=af299d1967744476b01584b14d811556", StringComparison.Ordinal)
        );
        var body = await request.Content!.ReadAsStringAsync().ConfigureAwait(false);
        Assert.IsTrue(body.Contains("{\"type\":\"event\"}\n", StringComparison.Ordinal));
        Assert.IsTrue(
            body.Contains(
                "tasknotes-windows failure in sync.pull: HttpRequestException",
                StringComparison.Ordinal
            )
        );
    }

    /// <summary>Verifies an event keeps the cause chain and stack without credentials.</summary>
    [TestMethod]
    public void ExceptionEventsKeepDetailsAndRemoveCredentials()
    {
        Assert.IsTrue(
            ParsedErrorsDsn.TryParse(ParsedErrorsDsn.CanonicalTaskNotesAppDsn, out var dsn)
        );
        var client = new FirstPartyErrorsClient(dsn!, release: "1.2.3");
        // Hexadecimal fixture values can occur by chance in the random event ID.
        const string tagValue = "synthetic-tag";
        const string messageValue = "synthetic-message";
        var envelope = client.BuildEnvelope(
            "sync.pull",
            ThrownSyncFailure(messageValue),
            new Dictionary<string, string> { ["requestId"] = "r-1", ["api_key"] = tagValue }
        );

        using var document = JsonDocument.Parse(envelope.Split('\n')[2]);
        var root = document.RootElement;
        Assert.AreEqual(
            "tasknotes-windows failure in sync.pull",
            root.GetProperty("message").GetString()
        );
        Assert.AreEqual("production", root.GetProperty("environment").GetString());
        Assert.AreEqual("1.2.3", root.GetProperty("release").GetString());
        var tags = root.GetProperty("tags");
        Assert.AreEqual("r-1", tags.GetProperty("requestId").GetString());
        Assert.AreEqual("[REDACTED]", tags.GetProperty("api_key").GetString());
        var values = root.GetProperty("exception").GetProperty("values");
        Assert.AreEqual(3, values.GetArrayLength());
        Assert.AreEqual("page 7: token=[REDACTED]", values[0].GetProperty("value").GetString());
        Assert.AreEqual(
            "System.InvalidOperationException",
            values[2].GetProperty("type").GetString()
        );
        var frame = values[2].GetProperty("stacktrace").GetProperty("frames")[0];
        Assert.AreEqual(nameof(ThrownSyncFailure), frame.GetProperty("function").GetString());
        Assert.IsTrue(frame.GetProperty("in_app").GetBoolean());
        Assert.IsFalse(envelope.Contains(tagValue, StringComparison.Ordinal));
        Assert.IsFalse(envelope.Contains(messageValue, StringComparison.Ordinal));
    }

    private static InvalidOperationException ThrownSyncFailure(string messageValue)
    {
        try
        {
            throw new InvalidOperationException(
                "Could not sync notes",
                new AggregateException(new HttpRequestException($"page 7: token={messageValue}"))
            );
        }
        catch (InvalidOperationException failure)
        {
            return failure;
        }
    }

    /// <summary>Verifies a failure without an exception carries its scrubbed message.</summary>
    [TestMethod]
    public void MessageEventsKeepTheMessage()
    {
        Assert.IsTrue(
            ParsedErrorsDsn.TryParse(ParsedErrorsDsn.CanonicalTaskNotesAppDsn, out var dsn)
        );
        var envelope = new FirstPartyErrorsClient(dsn!).BuildEnvelope(
            "sync.push",
            "Rejected",
            message: "page 7: password=hunter2"
        );
        Assert.IsTrue(
            envelope.Contains(
                "failure in sync.push: Rejected: page 7: password=[REDACTED]",
                StringComparison.Ordinal
            )
        );
    }

    /// <summary>Verifies malformed or unsafe DSN strings are rejected.</summary>
    [TestMethod]
    public void RejectsMalformedDsns()
    {
        foreach (
            var invalid in new[]
            {
                "",
                "not-a-dsn",
                "ftp://key@logging.sjer.red/10",
                "https://key:secret@logging.sjer.red/10",
                "https://key@logging.sjer.red/non-numeric",
                "https://key@logging.sjer.red/10?foo=bar",
            }
        )
        {
            Assert.IsFalse(
                ParsedErrorsDsn.TryParse(invalid, out _),
                $"Expected invalid: {invalid}"
            );
        }
    }

    /// <summary>Verifies canonical ERRORS_DSN takes precedence over legacy BUGSINK_DSN.</summary>
    [TestMethod]
    public void ResolvesErrorsDsnBeforeLegacyBugsinkDsn()
    {
        var preferred = FirstPartyErrorsClient.ResolveDsn(key =>
            key switch
            {
                "ERRORS_DSN" => "https://new@logging.sjer.red/10",
                "BUGSINK_DSN" => "https://old@logging.sjer.red/10",
                _ => null,
            }
        );
        Assert.AreEqual("https://new@logging.sjer.red/10", preferred);

        var fallback = FirstPartyErrorsClient.ResolveDsn(key =>
            key == "BUGSINK_DSN" ? "https://old@logging.sjer.red/10" : null
        );
        Assert.AreEqual("https://old@logging.sjer.red/10", fallback);
    }

    /// <summary>Verifies ReportAsync posts envelopes and swallows network failures safely.</summary>
    [TestMethod]
    public async Task ReportAsyncPostsEnvelopeAndSwallowsNetworkFailures()
    {
        Assert.IsTrue(
            ParsedErrorsDsn.TryParse(ParsedErrorsDsn.CanonicalTaskNotesAppDsn, out var dsn)
        );
        var sentCount = 0;
        using var httpClient = new HttpClient(
            new StubHandler(_ =>
            {
                sentCount++;
                return new HttpResponseMessage(HttpStatusCode.OK);
            })
        );
        var client = new FirstPartyErrorsClient(dsn!, httpClient: httpClient);
        Assert.IsTrue(await client.ReportAsync("sync.push", "TimeoutException"));
        Assert.IsTrue(await client.ReportAsync("sync.push", new TimeoutException("slow")));
        Assert.AreEqual(2, sentCount);

        using var failingHttpClient = new HttpClient(
            new StubHandler(_ => throw new HttpRequestException("offline"))
        );
        var failingClient = new FirstPartyErrorsClient(dsn!, httpClient: failingHttpClient);
        Assert.IsFalse(await failingClient.ReportAsync("sync.push", "TimeoutException"));
    }

    /// <summary>Verifies offline queueing on failure, synchronous crash enqueue, and FIFO flush on next launch.</summary>
    [TestMethod]
    public async Task QueuesOfflineAndCrashEventsAndFlushesOnNextLaunch()
    {
        Assert.IsTrue(
            ParsedErrorsDsn.TryParse(ParsedErrorsDsn.CanonicalTaskNotesAppDsn, out var dsn)
        );
        var tempDir = Path.Combine(
            Path.GetTempPath(),
            $"tasknotes-errors-queue-{Guid.NewGuid():N}"
        );
        try
        {
            var queue = new OfflineErrorsSpool(tempDir);
            using var offlineHttp = new HttpClient(
                new StubHandler(_ => throw new HttpRequestException("offline"))
            );
            var offlineClient = new FirstPartyErrorsClient(dsn!, httpClient: offlineHttp);

            Assert.IsFalse(
                await offlineClient.ReportOrQueueAsync("sync.push", "HttpRequestException", queue)
            );
            offlineClient.EnqueueCrash(
                "process.unhandled_exception",
                new InvalidOperationException("boom"),
                queue
            );
            Assert.AreEqual(2, queue.PendingCount);

            var deliveredBodies = new List<string>();
            using var onlineHttp = new HttpClient(
                new AsyncStubHandler(
                    async (request, ct) =>
                    {
                        var body = await request
                            .Content!.ReadAsStringAsync(ct)
                            .ConfigureAwait(false);
                        deliveredBodies.Add(body);
                        return new HttpResponseMessage(HttpStatusCode.OK);
                    }
                )
            );
            var onlineClient = new FirstPartyErrorsClient(dsn!, httpClient: onlineHttp);
            var flushed = await onlineClient.FlushQueueAsync(queue);
            Assert.AreEqual(2, flushed);
            Assert.AreEqual(0, queue.PendingCount);
            Assert.IsTrue(
                deliveredBodies.Any(body =>
                    body.Contains("HttpRequestException", StringComparison.Ordinal)
                )
            );
            Assert.IsTrue(
                deliveredBodies.Any(body =>
                    body.Contains("InvalidOperationException", StringComparison.Ordinal)
                )
            );
        }
        finally
        {
            if (Directory.Exists(tempDir))
            {
                Directory.Delete(tempDir, recursive: true);
            }
        }
    }

    /// <summary>Verifies spool overflow trimming, HTTP 2xx/4xx/5xx/cancellation handling, and null crash fallback.</summary>
    [TestMethod]
    public async Task HandlesSpoolOverflowAndHttpStatusBranches()
    {
        Assert.IsTrue(
            ParsedErrorsDsn.TryParse(ParsedErrorsDsn.CanonicalTaskNotesAppDsn, out var dsn)
        );
        var tempDir = Path.Combine(
            Path.GetTempPath(),
            $"tasknotes-errors-branches-{Guid.NewGuid():N}"
        );
        try
        {
            var queue = new OfflineErrorsSpool(tempDir, maxQueuedEvents: 2);
            Assert.AreEqual(0, queue.PendingCount);

            using var okHttp = new HttpClient(
                new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.OK))
            );
            var okClient = new FirstPartyErrorsClient(dsn!, httpClient: okHttp);
            Assert.IsTrue(await okClient.ReportOrQueueAsync("sync.ok", "None", queue));
            Assert.AreEqual(0, queue.PendingCount);

            using var badRequestHttp = new HttpClient(
                new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.BadRequest))
            );
            var badRequestClient = new FirstPartyErrorsClient(dsn!, httpClient: badRequestHttp);
            Assert.IsFalse(
                await badRequestClient.ReportOrQueueAsync("sync.bad", "BadPayload", queue)
            );
            Assert.AreEqual(0, queue.PendingCount);

            using var serverErrorHttp = new HttpClient(
                new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.InternalServerError))
            );
            var serverErrorClient = new FirstPartyErrorsClient(dsn!, httpClient: serverErrorHttp);
            Assert.IsFalse(
                await serverErrorClient.ReportOrQueueAsync("sync.err", "ServerErr", queue)
            );
            serverErrorClient.EnqueueCrash("process.null", null, queue);
            serverErrorClient.EnqueueCrash(
                "process.overflow",
                new InvalidOperationException("third"),
                queue
            );
            Assert.AreEqual(2, queue.PendingCount);

            using var canceledHttp = new HttpClient(
                new StubHandler(_ => throw new TaskCanceledException("timeout"))
            );
            var canceledClient = new FirstPartyErrorsClient(dsn!, httpClient: canceledHttp);
            Assert.AreEqual(0, await canceledClient.FlushQueueAsync(queue));
            Assert.AreEqual(2, queue.PendingCount);

            Assert.AreEqual(0, await badRequestClient.FlushQueueAsync(queue));
            Assert.AreEqual(0, queue.PendingCount);

            var defaultClient = FirstPartyErrorsClient.CreateDefault(
                release: "1.2.3",
                environment: "production",
                httpClient: okHttp
            );
            Assert.IsTrue(await defaultClient.ReportAsync("app.startup", "SmokeCheck"));

            var blockingFile = Path.Combine(tempDir, "not-a-directory");
            await File.WriteAllTextAsync(blockingFile, "lock").ConfigureAwait(false);
            var unwritableSpool = new OfflineErrorsSpool(blockingFile);
            unwritableSpool.Enqueue(
                "{\"dsn\":\"https://k@logging.sjer.red/10\"}\n{\"type\":\"event\"}\n{}"
            );
            Assert.AreEqual(0, unwritableSpool.PendingCount);
        }
        finally
        {
            if (Directory.Exists(tempDir))
            {
                Directory.Delete(tempDir, recursive: true);
            }
        }
    }
}

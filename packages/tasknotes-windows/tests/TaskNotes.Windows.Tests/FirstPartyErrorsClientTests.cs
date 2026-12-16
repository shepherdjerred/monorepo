using System.Net;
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
        Assert.AreEqual(1, sentCount);

        using var failingHttpClient = new HttpClient(
            new StubHandler(_ => throw new HttpRequestException("offline"))
        );
        var failingClient = new FirstPartyErrorsClient(dsn!, httpClient: failingHttpClient);
        Assert.IsFalse(await failingClient.ReportAsync("sync.push", "TimeoutException"));
    }
}

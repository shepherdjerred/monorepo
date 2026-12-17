using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;

namespace TaskNotes.Windows.E2E;

/// <summary>Drives a live <c>tasknotes-server</c> instance for Windows UI Automation E2E verification.</summary>
internal sealed class LiveServerFixture : IAsyncDisposable
{
    private static readonly string[] SeededLabelIds = ["tmp-lbl-e2e"];
    private readonly string _serverPackageDirectory;
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(10) };
    private Process? _process;

    private LiveServerFixture(string serverPackageDirectory, Uri baseUrl, string authToken)
    {
        _serverPackageDirectory = serverPackageDirectory;
        BaseUrl = baseUrl;
        AuthToken = authToken;
    }

    internal Uri BaseUrl { get; }

    internal string AuthToken { get; }

    internal static async Task<LiveServerFixture> StartAsync(CancellationToken cancellationToken)
    {
        string? externalUrl = Environment.GetEnvironmentVariable("FACET_E2E_SERVER_URL");
        string authToken = Environment.GetEnvironmentVariable("FACET_E2E_AUTH_TOKEN")
            ?? $"facet-e2e-{Guid.NewGuid():N}";
        if (!string.IsNullOrWhiteSpace(externalUrl))
        {
            LiveServerFixture attached = new(
                string.Empty,
                new Uri(externalUrl.Trim(), UriKind.Absolute),
                authToken
            );
            await attached.WaitUntilHealthyAsync(cancellationToken);
            return attached;
        }

        string serverDir = ResolveServerPackageDirectory();
        int port = ReserveEphemeralPort();
        LiveServerFixture owned = new(
            serverDir,
            new Uri($"http://127.0.0.1:{port}", UriKind.Absolute),
            authToken
        );
        await owned.StartProcessAsync(port, cancellationToken);
        return owned;
    }

    internal async Task StopServerAsync()
    {
        if (_process is { HasExited: false } running)
        {
            running.Kill(true);
            _ = running.WaitForExit(10_000);
        }
        _process?.Dispose();
        _process = null;
        await Task.CompletedTask;
    }

    internal async Task RestartServerAsync(CancellationToken cancellationToken)
    {
        if (string.IsNullOrEmpty(_serverPackageDirectory))
            return;
        await StopServerAsync();
        await StartProcessAsync(BaseUrl.Port, cancellationToken);
    }

    internal async Task<JsonDocument> SyncSnapshotAsync(CancellationToken cancellationToken)
    {
        using HttpRequestMessage request = new(HttpMethod.Post, new Uri(BaseUrl, "/api/v1/sync"))
        {
            Content = new StringContent(
                """{"sync_token":null,"commands":[]}""",
                Encoding.UTF8,
                "application/json"
            ),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", AuthToken);
        using HttpResponseMessage response = await _http.SendAsync(request, cancellationToken);
        _ = response.EnsureSuccessStatusCode();
        string body = await response.Content.ReadAsStringAsync(cancellationToken);
        return JsonDocument.Parse(body);
    }

    internal async Task SeedWorkspaceAsync(CancellationToken cancellationToken)
    {
        string payload = JsonSerializer.Serialize(
            new
            {
                sync_token = (string?)null,
                commands = new object[]
                {
                    new
                    {
                        uuid = Guid.NewGuid().ToString("D"),
                        temp_id = "tmp-proj-e2e",
                        type = "project_add",
                        args = new
                        {
                            name = "Work",
                            color = "moss",
                            is_favorite = true,
                        },
                    },
                    new
                    {
                        uuid = Guid.NewGuid().ToString("D"),
                        temp_id = "tmp-sec-e2e",
                        type = "section_add",
                        args = new { project_id = "tmp-proj-e2e", name = "In Progress" },
                    },
                    new
                    {
                        uuid = Guid.NewGuid().ToString("D"),
                        temp_id = "tmp-lbl-e2e",
                        type = "label_add",
                        args = new
                        {
                            name = "acceptance",
                            color = "blue",
                            is_favorite = true,
                        },
                    },
                    new
                    {
                        uuid = Guid.NewGuid().ToString("D"),
                        temp_id = "tmp-task-e2e",
                        type = "task_add",
                        args = new
                        {
                            title = "E2E existing task",
                            project_id = "tmp-proj-e2e",
                            section_id = "tmp-sec-e2e",
                            priority = 2,
                            label_ids = SeededLabelIds,
                        },
                    },
                },
            }
        );
        using HttpRequestMessage request = new(HttpMethod.Post, new Uri(BaseUrl, "/api/v1/sync"))
        {
            Content = new StringContent(payload, Encoding.UTF8, "application/json"),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", AuthToken);
        using HttpResponseMessage response = await _http.SendAsync(request, cancellationToken);
        _ = response.EnsureSuccessStatusCode();
    }

    internal async Task<JsonElement> WaitForTaskAsync(
        Func<JsonElement, bool> predicate,
        CancellationToken cancellationToken
    )
    {
        using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(
            cancellationToken
        );
        timeout.CancelAfter(TimeSpan.FromSeconds(30));
        while (true)
        {
            using JsonDocument snapshot = await SyncSnapshotAsync(timeout.Token);
            if (snapshot.RootElement.TryGetProperty("tasks", out JsonElement tasks))
            {
                foreach (JsonElement task in tasks.EnumerateArray())
                {
                    bool deleted =
                        task.TryGetProperty("is_deleted", out JsonElement del) && del.GetBoolean();
                    if (!deleted && predicate(task))
                        return task.Clone();
                }
            }
            await Task.Delay(150, timeout.Token);
        }
    }

    internal async Task WaitForTaskAbsentAsync(string title, CancellationToken cancellationToken)
    {
        using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(
            cancellationToken
        );
        timeout.CancelAfter(TimeSpan.FromSeconds(30));
        while (true)
        {
            using JsonDocument snapshot = await SyncSnapshotAsync(timeout.Token);
            bool found = false;
            if (snapshot.RootElement.TryGetProperty("tasks", out JsonElement tasks))
            {
                foreach (JsonElement task in tasks.EnumerateArray())
                {
                    bool deleted =
                        task.TryGetProperty("is_deleted", out JsonElement del) && del.GetBoolean();
                    if (
                        !deleted
                        && task.TryGetProperty("title", out JsonElement t)
                        && string.Equals(t.GetString(), title, StringComparison.Ordinal)
                    )
                    {
                        found = true;
                        break;
                    }
                }
            }
            if (!found)
                return;
            await Task.Delay(150, timeout.Token);
        }
    }

    internal async Task WaitForFilterAsync(
        string name,
        bool shouldExist,
        CancellationToken cancellationToken
    )
    {
        using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(
            cancellationToken
        );
        timeout.CancelAfter(TimeSpan.FromSeconds(30));
        while (true)
        {
            using JsonDocument snapshot = await SyncSnapshotAsync(timeout.Token);
            bool found = false;
            if (snapshot.RootElement.TryGetProperty("filters", out JsonElement filters))
            {
                foreach (JsonElement filter in filters.EnumerateArray())
                {
                    bool deleted =
                        filter.TryGetProperty("is_deleted", out JsonElement del)
                        && del.GetBoolean();
                    if (
                        !deleted
                        && filter.TryGetProperty("name", out JsonElement n)
                        && string.Equals(n.GetString(), name, StringComparison.Ordinal)
                    )
                    {
                        found = true;
                        break;
                    }
                }
            }
            if (found == shouldExist)
                return;
            await Task.Delay(150, timeout.Token);
        }
    }

    public async ValueTask DisposeAsync()
    {
        await StopServerAsync();
        _http.Dispose();
    }

    private async Task StartProcessAsync(int port, CancellationToken cancellationToken)
    {
        ProcessStartInfo startInfo = new("bun", "run src/index.ts --fixture")
        {
            WorkingDirectory = _serverPackageDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        startInfo.Environment["DATABASE_URL"] = string.Empty;
        startInfo.Environment["PORT"] = port.ToString(CultureInfo.InvariantCulture);
        startInfo.Environment["AUTH_TOKEN"] = AuthToken;
        startInfo.Environment["BUGSINK_DSN"] = string.Empty;

        _process = Process.Start(startInfo)
            ?? throw new InvalidOperationException("Could not start tasknotes-server via Bun.");
        _process.OutputDataReceived += (_, _) => { };
        _process.ErrorDataReceived += (_, _) => { };
        _process.BeginOutputReadLine();
        _process.BeginErrorReadLine();
        await WaitUntilHealthyAsync(cancellationToken);
    }

    private async Task WaitUntilHealthyAsync(CancellationToken cancellationToken)
    {
        using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(
            cancellationToken
        );
        timeout.CancelAfter(TimeSpan.FromSeconds(45));
        while (!timeout.IsCancellationRequested)
        {
            try
            {
                using HttpResponseMessage response = await _http.GetAsync(
                    new Uri(BaseUrl, "/api/health"),
                    timeout.Token
                );
                if (response.StatusCode == HttpStatusCode.OK)
                    return;
            }
            catch (HttpRequestException)
            {
                // Server socket is still binding.
            }
            await Task.Delay(150, timeout.Token);
        }
        throw new TimeoutException(
            $"Live tasknotes-server at {BaseUrl} did not answer /api/health."
        );
    }

    private static int ReserveEphemeralPort()
    {
        TcpListener listener = new(IPAddress.Loopback, 0);
        listener.Start();
        try
        {
            return ((IPEndPoint)listener.LocalEndpoint).Port;
        }
        finally
        {
            listener.Stop();
        }
    }

    private static string ResolveServerPackageDirectory()
    {
        DirectoryInfo? cursor = new(AppContext.BaseDirectory);
        while (cursor is not null)
        {
            string candidate = Path.Combine(cursor.FullName, "packages", "tasknotes-server");
            if (Directory.Exists(candidate))
                return candidate;
            cursor = cursor.Parent;
        }
        throw new DirectoryNotFoundException(
            "Could not locate packages/tasknotes-server from the E2E output directory."
        );
    }
}

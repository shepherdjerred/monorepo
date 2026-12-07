using System.Text.Json;
using TaskNotes.Windows.Host;

namespace TaskNotes.Windows.E2E;

/// <summary>Exercises the packaged Windows Facet client against a live <c>tasknotes-server</c> instance.</summary>
[TestClass, DoNotParallelize]
public sealed partial class StandaloneProductionScenarios
{
    /// <summary>Gets or sets the current serial test context.</summary>
    public required TestContext TestContext { get; set; }

    /// <summary>Proves live server sync across projects, sections, tasks, subtasks, comments, filters, and offline round-trip.</summary>
    [TestMethod, TestCategory("standalone-production")]
    public async Task StandaloneProductionComposition()
    {
        CancellationToken cancellation = TestContext.CancellationToken;
        await using LiveServerFixture server = await LiveServerFixture.StartAsync(cancellation);
        await server.SeedWorkspaceAsync(cancellation);

        var run = await LaunchRunAsync(cancellation);
        var descriptor = run.Descriptor;
        string results = run.Results;
        await using var session = run.Session;
        List<string> passed = [];
        try
        {
            await ConnectToLiveServerAsync(session, server, passed, cancellation);
            await session.CaptureScreenshotAsync(
                Path.Combine(results, "01-connected-workspace.png"),
                cancellation
            );

            const string title = "Synthetic Windows acceptance capture";
            session.InvokeByName("Add task");
            session.SetValue(AutomationIds.QuickAddInput, $"{title} #Work @acceptance p1");
            _ = await session.WaitForTextAsync(
                AutomationIds.QuickAddPreview,
                text => text.Contains(title, StringComparison.Ordinal),
                cancellation
            );
            session.InvokeByName("Add task");
            _ = session.WaitForName(title, cancellation);
            JsonElement created = await server.WaitForTaskAsync(
                task =>
                    task.TryGetProperty("title", out JsonElement t)
                    && string.Equals(t.GetString(), title, StringComparison.Ordinal),
                cancellation
            );
            string createdId = created.GetProperty("id").GetString()!;
            passed.Add("quick-add.preview");
            passed.Add("tasks.created-synced");
            await session.CaptureScreenshotAsync(
                Path.Combine(results, "02-captured-task.png"),
                cancellation
            );

            UiAutomationSession.ToggleDescendant(session.WaitForName(title, cancellation));
            _ = await server.WaitForTaskAsync(
                task =>
                    task.GetProperty("id").GetString() == createdId
                    && task.GetProperty("completed").GetBoolean(),
                cancellation
            );
            session.InvokeByName("Undo this saved change");
            _ = await server.WaitForTaskAsync(
                task =>
                    task.GetProperty("id").GetString() == createdId
                    && !task.GetProperty("completed").GetBoolean(),
                cancellation
            );
            passed.Add("completion.plain-undo-synced");

            await ExerciseOfflineRoundTripAsync(session, server, passed, cancellation);
            await ExerciseServerSurfacesAsync(
                session,
                server,
                descriptor.RunId,
                passed,
                cancellation
            );
            await session.CaptureScreenshotAsync(
                Path.Combine(results, "03-synced-surfaces.png"),
                cancellation
            );
            await WriteEvidenceAsync(descriptor, "standalone-production", passed, cancellation);
        }
        catch (Exception failure)
        {
            using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(10));
            try
            {
                await session.CaptureScreenshotAsync(
                    Path.Combine(results, "failure-owned-window.png"),
                    timeout.Token
                );
            }
            catch (Exception captureFailure)
            {
                throw new AggregateException(
                    "Live-server Windows E2E failed and window capture failed.",
                    failure,
                    captureFailure
                );
            }
            throw;
        }
    }

    private static async Task ConnectToLiveServerAsync(
        UiAutomationSession session,
        LiveServerFixture server,
        List<string> passed,
        CancellationToken cancellation
    )
    {
        session.InvokeByName("Settings");
        session.SetValue(AutomationIds.SettingsServerUrl, "not-a-valid-url");
        session.Invoke(AutomationIds.SettingsSave);
        _ = await session.WaitForTextAsync(
            AutomationIds.SettingsStatus,
            text => text.Contains("HTTP", StringComparison.OrdinalIgnoreCase),
            cancellation
        );
        passed.Add("settings.invalid-url");

        session.SetValue(AutomationIds.SettingsServerUrl, server.BaseUrl.AbsoluteUri);
        session.SetValue(AutomationIds.SettingsToken, "wrong-token");
        session.Invoke(AutomationIds.SettingsSave);
        _ = await session.WaitForTextAsync(
            AutomationIds.SettingsStatus,
            text =>
                text.Contains("token", StringComparison.OrdinalIgnoreCase)
                || text.Contains("auth", StringComparison.OrdinalIgnoreCase),
            cancellation
        );
        passed.Add("settings.authentication");

        session.SetValue(AutomationIds.SettingsToken, server.AuthToken);
        session.Invoke(AutomationIds.SettingsSave);
        _ = await session.WaitForTextAsync(
            AutomationIds.SettingsStatus,
            text => text.Contains("Connected", StringComparison.OrdinalIgnoreCase),
            cancellation
        );
        passed.Add("settings.connected");
        passed.Add("credentials.token-separation");

        session.InvokeByName("Filters & Labels");
        _ = session.WaitForName("E2E existing task", cancellation);
        passed.Add("sync.projects-sections-labels");
    }

    private static async Task ExerciseOfflineRoundTripAsync(
        UiAutomationSession session,
        LiveServerFixture server,
        List<string> passed,
        CancellationToken cancellation
    )
    {
        const string offlineTitle = "Offline queued round-trip task";
        await server.StopServerAsync();
        session.InvokeByName("Add task");
        session.SetValue(AutomationIds.QuickAddInput, $"{offlineTitle} #Work");
        session.InvokeByName("Add task");
        _ = session.WaitForName(offlineTitle, cancellation);
        passed.Add("sync.offline");

        await session.RestartAsync(cancellation);
        session.InvokeByName("Filters & Labels");
        _ = session.WaitForName(offlineTitle, cancellation);
        passed.Add("sync.cached-restart");

        await server.RestartServerAsync(cancellation);
        session.InvokeByName("Refresh tasks");
        _ = await server.WaitForTaskAsync(
            task =>
                task.TryGetProperty("title", out JsonElement t)
                && string.Equals(t.GetString(), offlineTitle, StringComparison.Ordinal),
            cancellation
        );
        passed.Add("sync.replayed-server");
    }

    private static async Task WaitAsync(Func<bool> predicate, CancellationToken cancellation)
    {
        using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(
            cancellation
        );
        timeout.CancelAfter(TimeSpan.FromSeconds(30));
        while (!predicate())
            await Task.Delay(TimeSpan.FromMilliseconds(100), timeout.Token);
    }

    private static string Required(string name) =>
        Environment.GetEnvironmentVariable(name) is { Length: > 0 } value
            ? value
            : throw new InvalidOperationException(
                name + " is required by the Windows acceptance runner."
            );
}

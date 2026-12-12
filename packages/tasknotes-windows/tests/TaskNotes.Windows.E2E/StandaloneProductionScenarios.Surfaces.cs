using System.Globalization;
using System.Text.Json;
using TaskNotes.Windows.Host;

namespace TaskNotes.Windows.E2E;

public sealed partial class StandaloneProductionScenarios
{
    private static async Task ExerciseServerSurfacesAsync(
        UiAutomationSession session,
        LiveServerFixture server,
        string runId,
        List<string> passed,
        CancellationToken cancellation
    )
    {
        await NavigationAsync(session, server, passed, cancellation);
        await DetailSubtasksAndCommentsAsync(session, server, passed, cancellation);
        await RecurringAndBulkAsync(session, server, passed, cancellation);
        await SavedFiltersAsync(session, server, passed, cancellation);
        await ProtocolAsync(session, server, passed, cancellation);
        await BoardAsync(session, server, passed, cancellation);
        await AccessibilityAsync(session, passed, cancellation);
        await ShellPersistenceAsync(session, passed, cancellation);
        await HotkeyAsync(session, runId, passed, cancellation);
    }

    private static async Task<string> CaptureSyncedTaskAsync(
        UiAutomationSession session,
        LiveServerFixture server,
        string input,
        string expectedTitle,
        CancellationToken cancellation
    )
    {
        session.InvokeByName("Filters & Labels");
        session.SetValue(AutomationIds.Search, string.Empty);
        session.InvokeByName("Add task");
        session.SetValue(AutomationIds.QuickAddInput, input);
        _ = await session.WaitForTextAsync(
            AutomationIds.QuickAddPreview,
            text => text.Contains(expectedTitle, StringComparison.Ordinal),
            cancellation
        );
        session.InvokeByName("Add task");
        _ = session.WaitForName(expectedTitle, cancellation);
        JsonElement synced = await server.WaitForTaskAsync(
            task =>
                task.TryGetProperty("title", out JsonElement t)
                && string.Equals(t.GetString(), expectedTitle, StringComparison.Ordinal),
            cancellation
        );
        return synced.GetProperty("id").GetString()!;
    }

    private static async Task NavigationAsync(
        UiAutomationSession session,
        LiveServerFixture server,
        List<string> passed,
        CancellationToken cancellation
    )
    {
        foreach (
            string destination in new[]
            {
                "Inbox",
                "Today",
                "Upcoming",
                "Filters & Labels",
                "Completed",
            }
        )
        {
            session.InvokeByName(destination);
            _ = await session.WaitForTextAsync(
                AutomationIds.DestinationTitle,
                text => text == destination,
                cancellation
            );
        }

        const string title = "Synthetic query target";
        string id = await CaptureSyncedTaskAsync(session, server, title, title, cancellation);
        session.SetValue(AutomationIds.Search, title);
        _ = session.WaitForName(title, cancellation);
        passed.Add("query.search");

        session.ChooseMenuItem("Display options", "Sorting");
        session.InvokeByName("Name");
        passed.Add("query.sort-group");

        session.SetValue(AutomationIds.Search, string.Empty);
        UiAutomationSession.ToggleDescendant(session.WaitForName(title, cancellation));
        _ = await server.WaitForTaskAsync(
            task =>
                task.GetProperty("id").GetString() == id
                && task.GetProperty("completed").GetBoolean(),
            cancellation
        );
        session.InvokeByName("Completed");
        _ = session.WaitForName(title, cancellation);
        passed.Add("navigation.fixed");
        session.InvokeByName("Filters & Labels");
    }

    private static async Task DetailSubtasksAndCommentsAsync(
        UiAutomationSession session,
        LiveServerFixture server,
        List<string> passed,
        CancellationToken cancellation
    )
    {
        string id = await CaptureSyncedTaskAsync(
            session,
            server,
            "Synthetic detail edit #Work",
            "Synthetic detail edit",
            cancellation
        );
        session.OpenTask("Synthetic detail edit");

        session.SetValue(AutomationIds.EditorTitle, string.Empty);
        session.Invoke(AutomationIds.EditorSave);
        _ = await session.WaitForTextAsync(
            AutomationIds.SyncStatus,
            text => text.Contains("title", StringComparison.OrdinalIgnoreCase),
            cancellation
        );
        passed.Add("editor.validation-unsaved");

        session.SetValue(AutomationIds.EditorTitle, "Synthetic validated edit");
        session.SetValue(AutomationIds.EditorDetails, "Verified against live tasknotes-server");
        session.Invoke(AutomationIds.EditorSave);
        _ = await server.WaitForTaskAsync(
            task =>
                task.GetProperty("id").GetString() == id
                && task.GetProperty("title").GetString() == "Synthetic validated edit"
                && task.GetProperty("description").GetString()
                    == "Verified against live tasknotes-server",
            cancellation
        );

        session.SetNamedValue("Add subtask", "Child checklist step");
        session.InvokeByName("Submit subtask");
        _ = await server.WaitForTaskAsync(
            task =>
                task.TryGetProperty("parent_id", out JsonElement p)
                && p.GetString() == id
                && task.GetProperty("title").GetString() == "Child checklist step",
            cancellation
        );

        session.SetNamedValue("Add comment", "Live E2E comment check");
        session.InvokeByName("Post comment");
        _ = await server.WaitForTaskAsync(
            task =>
                task.GetProperty("id").GetString() == id
                && task.TryGetProperty("comments", out JsonElement comments)
                && comments
                    .EnumerateArray()
                    .Any(c => c.GetProperty("body").GetString() == "Live E2E comment check"),
            cancellation
        );
        passed.Add("editor.all-fields-synced");

        session.Invoke(AutomationIds.EditorDelete);
        session.InvokeByName("Continue");
        await server.WaitForTaskAbsentAsync("Synthetic validated edit", cancellation);
        passed.Add("tasks.deleted-synced");
    }

    private static async Task RecurringAndBulkAsync(
        UiAutomationSession session,
        LiveServerFixture server,
        List<string> passed,
        CancellationToken cancellation
    )
    {
        string today = DateOnly
            .FromDateTime(DateTime.Now)
            .ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        string recurringId = await CaptureSyncedTaskAsync(
            session,
            server,
            $"Recurring standup {today} every day",
            "Recurring standup",
            cancellation
        );
        UiAutomationSession.ToggleDescendant(
            session.WaitForName("Recurring standup", cancellation)
        );
        _ = await server.WaitForTaskAsync(
            task =>
                task.GetProperty("id").GetString() == recurringId
                && task.TryGetProperty("due_date", out JsonElement d)
                && d.GetString() != today,
            cancellation
        );
        session.InvokeByName("Undo this saved change");
        _ = await server.WaitForTaskAsync(
            task =>
                task.GetProperty("id").GetString() == recurringId
                && task.TryGetProperty("due_date", out JsonElement d)
                && d.GetString() == today,
            cancellation
        );
        passed.Add("completion.recurring-undo-synced");

        string firstId = await CaptureSyncedTaskAsync(
            session,
            server,
            "Synthetic bulk one",
            "Synthetic bulk one",
            cancellation
        );
        string secondId = await CaptureSyncedTaskAsync(
            session,
            server,
            "Synthetic bulk two",
            "Synthetic bulk two",
            cancellation
        );
        session.SelectTaskRows("Synthetic bulk one", "Synthetic bulk two");
        session.InvokeByName("Complete selected tasks");
        foreach (string id in new[] { firstId, secondId })
        {
            _ = await server.WaitForTaskAsync(
                task =>
                    task.GetProperty("id").GetString() == id
                    && task.GetProperty("completed").GetBoolean(),
                cancellation
            );
        }
        session.InvokeByName("Undo this saved change");
        foreach (string id in new[] { firstId, secondId })
        {
            _ = await server.WaitForTaskAsync(
                task =>
                    task.GetProperty("id").GetString() == id
                    && !task.GetProperty("completed").GetBoolean(),
                cancellation
            );
        }
        passed.Add("bulk.complete-undo-synced");

        session.SelectTaskRows("Synthetic bulk one", "Synthetic bulk two");
        session.InvokeByName("Delete selected tasks");
        session.InvokeByName("Continue");
        await server.WaitForTaskAbsentAsync("Synthetic bulk one", cancellation);
        await server.WaitForTaskAbsentAsync("Synthetic bulk two", cancellation);
        passed.Add("bulk.schedule-priority-delete");
    }

    private static async Task SavedFiltersAsync(
        UiAutomationSession session,
        LiveServerFixture server,
        List<string> passed,
        CancellationToken cancellation
    )
    {
        session.InvokeByName("Filters & Labels");
        session.SetValue(AutomationIds.Search, "E2E");
        session.ChooseMenuItem("Display options", "Save current view as filter…");
        var dialog = session.WaitForName("Save current query", cancellation);
        UiAutomationSession.SetElementValue(
            UiAutomationSession.WaitForNameWithin(dialog, "Name", cancellation),
            "Synthetic DSL filter"
        );
        session.InvokeByName("Save");
        await server.WaitForFilterAsync("Synthetic DSL filter", shouldExist: true, cancellation);
        passed.Add("saved-view.query");

        await session.RestartAsync(cancellation);
        session.InvokeByName("Settings");
        _ = session.WaitForName("Synthetic DSL filter", cancellation);
        passed.Add("saved-view.lifecycle-persistence");
    }
}

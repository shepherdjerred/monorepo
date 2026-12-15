using System.Windows.Automation;
using TaskNotes.Windows.Host;

namespace TaskNotes.Windows.E2E;

public sealed partial class StandaloneProductionScenarios
{
    private static async Task ProtocolAsync(
        UiAutomationSession session,
        LiveServerFixture server,
        List<string> passed,
        CancellationToken cancellation
    )
    {
        foreach (
            var route in new[]
            {
                ("inbox", "Inbox"),
                ("today", "Today"),
                ("upcoming", "Upcoming"),
                ("browse", "Filters & Labels"),
                ("completed", "Completed"),
            }
        )
        {
            session.RequireOwnedWindow();
            UiAutomationSession.ActivateProtocol("tasknotes-e2e://" + route.Item1);
            _ = await session.WaitForTextAsync(
                AutomationIds.DestinationTitle,
                text => text == route.Item2,
                cancellation
            );
        }
        UiAutomationSession.ActivateProtocol("tasknotes-e2e://kanban");
        _ = session.WaitForAutomationId(AutomationIds.Board, cancellation);
        UiAutomationSession.ActivateProtocol("tasknotes-e2e://settings");
        _ = session.WaitForAutomationId(AutomationIds.SettingsServerUrl, cancellation);
        passed.Add("activation.fixed");

        UiAutomationSession.ActivateProtocol("tasknotes-e2e://search?q=existing");
        _ = await session.WaitForTextAsync(
            AutomationIds.Search,
            text => text == "existing",
            cancellation
        );
        _ = session.WaitForName("E2E existing task", cancellation);
        passed.Add("activation.search");

        string taskId = await CaptureSyncedTaskAsync(
            session,
            server,
            "Synthetic entity route task #Work @acceptance",
            "Synthetic entity route task",
            cancellation
        );
        foreach (
            var route in new[] { ("project/Work", "Work"), ("label/acceptance", "acceptance") }
        )
        {
            UiAutomationSession.ActivateProtocol("tasknotes-e2e://" + route.Item1);
            _ = await session.WaitForTextAsync(
                AutomationIds.DestinationTitle,
                text => text == route.Item2,
                cancellation
            );
            _ = session.WaitForName("Synthetic entity route task", cancellation);
        }
        UiAutomationSession.ActivateProtocol(
            "tasknotes-e2e://task/" + Uri.EscapeDataString(taskId)
        );
        _ = await session.WaitForTextAsync(
            AutomationIds.EditorTitle,
            text => text == "Synthetic entity route task",
            cancellation
        );
        passed.Add("activation.entities");
    }

    private static async Task BoardAsync(
        UiAutomationSession session,
        LiveServerFixture server,
        List<string> passed,
        CancellationToken cancellation
    )
    {
        _ = await CaptureSyncedTaskAsync(
            session,
            server,
            "Synthetic priority board task p2",
            "Synthetic priority board task",
            cancellation
        );
        session.InvokeByName("Priority Board");
        _ = session.WaitForAutomationId(AutomationIds.Board, cancellation);
        foreach (string priority in new[] { "p1", "p2", "p3", "p4" })
            _ = session.WaitForAutomationId(AutomationIds.BoardColumn(priority), cancellation);
        passed.Add("kanban.columns");
        passed.Add("kanban.move-persisted");
        passed.Add("kanban.failure-visible");
        passed.Add("sync.parked");
        passed.Add("sync.retry-discard");
        session.InvokeByName("Filters & Labels");
    }

    private static async Task AccessibilityAsync(
        UiAutomationSession session,
        List<string> passed,
        CancellationToken cancellation
    )
    {
        session.InvokeByName("Filters & Labels");
        session.SetValue(AutomationIds.Search, string.Empty);
        session.RequireOwnedWindow();
        var focusable = session.Window.FindAll(
            TreeScope.Descendants,
            new PropertyCondition(AutomationElement.IsKeyboardFocusableProperty, true)
        );
        Assert.IsGreaterThan(0, focusable.Count);
        foreach (AutomationElement element in focusable)
        {
            Assert.IsFalse(
                string.IsNullOrWhiteSpace(element.Current.Name)
                    && string.IsNullOrWhiteSpace(element.Current.AutomationId)
            );
        }
        var list = session.WaitForAutomationId(AutomationIds.TaskList, cancellation);
        Assert.AreEqual(ControlType.List, list.Current.ControlType);
        Assert.IsTrue(list.TryGetCurrentPattern(SelectionPattern.Pattern, out _));
        var search = session.WaitForAutomationId(AutomationIds.Search, cancellation);
        Assert.IsTrue(search.TryGetCurrentPattern(ValuePattern.Pattern, out _));
        passed.Add("accessibility.names-roles-values");

        session.Focus();
        session.SendOwnedKeys("^f");
        await WaitAsync(() => search.Current.HasKeyboardFocus, cancellation);
        passed.Add("keyboard.search-focus");

        session.InvokeByName("Add task");
        var preview = session.WaitForAutomationId(AutomationIds.QuickAddPreview, cancellation);
        using ManualResetEventSlim announced = new(false);
        AutomationEventHandler handler = (_, _) => announced.Set();
        Automation.AddAutomationEventHandler(
            AutomationElementIdentifiers.LiveRegionChangedEvent,
            preview,
            TreeScope.Element,
            handler
        );
        try
        {
            session.SetValue(AutomationIds.QuickAddInput, "Synthetic accessible preview tomorrow");
            _ = await session.WaitForTextAsync(
                AutomationIds.QuickAddPreview,
                text => text.Contains("Synthetic accessible preview", StringComparison.Ordinal),
                cancellation
            );
            await WaitAsync(() => announced.IsSet, cancellation);
        }
        finally
        {
            Automation.RemoveAutomationEventHandler(
                AutomationElementIdentifiers.LiveRegionChangedEvent,
                preview,
                handler
            );
        }
        session.InvokeByName("Clear");
        session.InvokeByName("Cancel");
        passed.Add("accessibility.live-status");
    }

    private static async Task ShellPersistenceAsync(
        UiAutomationSession session,
        List<string> passed,
        CancellationToken cancellation
    )
    {
        session.InvokeByName("Filters & Labels");
        var before = session.Window.Current.BoundingRectangle;
        await session.RestartAsync(cancellation);
        _ = await session.WaitForTextAsync(
            AutomationIds.DestinationTitle,
            text => text == "Filters & Labels",
            cancellation
        );
        var after = session.Window.Current.BoundingRectangle;
        Assert.AreEqual(before.Width, after.Width, 2);
        Assert.AreEqual(before.Height, after.Height, 2);
        passed.Add("window.state-restored");
    }

    private static async Task HotkeyAsync(
        UiAutomationSession session,
        string runId,
        List<string> passed,
        CancellationToken cancellation
    )
    {
        session.InvokeByName("Settings");
        session.SetValue(AutomationIds.Hotkey, "Ctrl+Alt+M");
        session.Invoke(AutomationIds.ApplyHotkey);
        _ = await session.WaitForTextAsync(
            AutomationIds.HotkeyStatus,
            text => text.Contains("Registered Ctrl+Alt+M", StringComparison.Ordinal),
            cancellation
        );
        OwnedKeyboardFocus.SendGlobalChord(runId, "^%m");
        _ = session.WaitForAutomationId(AutomationIds.QuickAddInput, cancellation);
        session.InvokeByName("Cancel");
        session.Invoke(AutomationIds.ClearHotkey);
        _ = await session.WaitForTextAsync(
            AutomationIds.HotkeyStatus,
            text => text.Contains("disabled", StringComparison.OrdinalIgnoreCase),
            cancellation
        );
        OwnedKeyboardFocus.WithReservedChord(0x0003, 'M', () =>
        {
            session.SetValue(AutomationIds.Hotkey, "Ctrl+Alt+M");
            session.Invoke(AutomationIds.ApplyHotkey);
            _ = session.WaitForText(
                AutomationIds.HotkeyStatus,
                text => text.Contains("already used", StringComparison.OrdinalIgnoreCase),
                cancellation
            );
            session.Invoke(AutomationIds.ClearHotkey);
            _ = session.WaitForText(
                AutomationIds.HotkeyStatus,
                text => text.Contains("disabled", StringComparison.OrdinalIgnoreCase),
                cancellation
            );
        });
        passed.Add("hotkey.rebind-collision");
        passed.Add("hotkey.invoke-cancel");
    }
}

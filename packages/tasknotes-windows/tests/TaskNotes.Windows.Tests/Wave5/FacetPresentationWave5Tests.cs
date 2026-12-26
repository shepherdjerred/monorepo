using Microsoft.Extensions.Logging.Abstractions;
using TaskNotes.Windows.Host;
using TaskNotes.Windows.Presentation;
using Task = System.Threading.Tasks.Task;

namespace TaskNotes.Windows.Tests.Wave5;

/// <summary>Covers Wave 5 Presentation models: shortcuts, sync copy, Markdown preview, shell workspace, editorial rows, settings disconnect, detail drawer, and Quick Add.</summary>
[TestClass]
public sealed class FacetPresentationWave5Tests
{
    private static readonly DateTimeOffset FixedUtc = new(2026, 12, 7, 15, 0, 0, TimeSpan.Zero);
    private static readonly string[] ExpectedOverdueIds = ["t1"];

    /// <summary>Gets or sets the MSTest execution context.</summary>
    public required TestContext TestContext { get; set; }

    /// <summary>Covers WorkspaceShortcutRouter across chords, single keys, and text-input suppression.</summary>
    [TestMethod]
    public void ShortcutRouterResolvesChordsSingleKeysAndTextInputSuppression()
    {
        Assert.AreEqual(
            WorkspaceShortcutAction.None,
            WorkspaceShortcutRouter.Resolve("", false, false, false, false)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.None,
            WorkspaceShortcutRouter.Resolve("Q", false, true, false, false)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.CommandPalette,
            WorkspaceShortcutRouter.Resolve("k", true, false, false, true)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.QuickAdd,
            WorkspaceShortcutRouter.Resolve("n", true, false, false, true)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.Search,
            WorkspaceShortcutRouter.Resolve("f", true, false, false, true)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.Undo,
            WorkspaceShortcutRouter.Resolve("z", true, false, false, false)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.None,
            WorkspaceShortcutRouter.Resolve("z", true, false, false, true)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.None,
            WorkspaceShortcutRouter.Resolve("x", true, false, false, false)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.None,
            WorkspaceShortcutRouter.Resolve("Q", false, false, true, false)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.None,
            WorkspaceShortcutRouter.Resolve("Q", false, false, false, true)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.QuickAdd,
            WorkspaceShortcutRouter.Resolve("q", false, false, false, false)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.Search,
            WorkspaceShortcutRouter.Resolve("/", false, false, false, false)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.Search,
            WorkspaceShortcutRouter.Resolve("Oem2", false, false, false, false)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.SetPriority1,
            WorkspaceShortcutRouter.Resolve("1", false, false, false, false)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.SetPriority2,
            WorkspaceShortcutRouter.Resolve("Number2", false, false, false, false)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.SetPriority3,
            WorkspaceShortcutRouter.Resolve("3", false, false, false, false)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.SetPriority4,
            WorkspaceShortcutRouter.Resolve("Number4", false, false, false, false)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.ToggleSidebar,
            WorkspaceShortcutRouter.Resolve("m", false, false, false, false)
        );
        Assert.AreEqual(
            WorkspaceShortcutAction.None,
            WorkspaceShortcutRouter.Resolve("w", false, false, false, false)
        );
    }

    /// <summary>Covers SyncStatusDisplay labels and MarkdownPreviewFormatter stripping/truncation.</summary>
    [TestMethod]
    public void SyncStatusDisplayAndMarkdownPreviewFormatCleanCopy()
    {
        Assert.AreEqual("Not connected", SyncStatusDisplay.Label(TaskNotesSyncState.Unconfigured));
        Assert.AreEqual("Loading…", SyncStatusDisplay.Label(TaskNotesSyncState.Loading));
        Assert.AreEqual("Syncing…", SyncStatusDisplay.Label(TaskNotesSyncState.Synchronizing));
        Assert.AreEqual("Synced", SyncStatusDisplay.Label(TaskNotesSyncState.Connected));
        Assert.AreEqual(
            "Offline · saved locally",
            SyncStatusDisplay.Label(TaskNotesSyncState.CachedOffline)
        );
        Assert.AreEqual(
            "Authentication required",
            SyncStatusDisplay.Label(TaskNotesSyncState.AuthenticationFailure)
        );
        Assert.AreEqual(
            "Sync error",
            SyncStatusDisplay.Label(TaskNotesSyncState.SynchronizationError)
        );
        Assert.AreEqual("Unknown status", SyncStatusDisplay.Label((TaskNotesSyncState)999));

        Assert.AreEqual(string.Empty, MarkdownPreviewFormatter.ToSingleLinePreview("   "));
        Assert.AreEqual(
            "Check docs and run checks",
            MarkdownPreviewFormatter.ToSingleLinePreview(
                "## **Check** [docs](https://facet.test)\nand `run` checks"
            )
        );
        string clipped = MarkdownPreviewFormatter.ToSingleLinePreview(new string('a', 40), 10);
        Assert.AreEqual(10, clipped.Length);
        Assert.IsTrue(clipped.EndsWith('…', StringComparison.Ordinal));
    }

    /// <summary>Covers ShellViewModel Wave 5 workspace properties, week strip, overdue reschedule, and entity CRUD delegations.</summary>
    [TestMethod]
    public async Task ShellWorkspaceCoversWeekStripOverdueRescheduleHeadersAndEntityCrud()
    {
        TestTaskNotesStore store = new();
        FacetProjectSummary proj = new(
            "p-work",
            "Work",
            "#5c7c5a",
            null,
            1,
            false,
            true,
            false,
            0,
            2
        );
        FacetSectionSummary sec = new("s-1", "p-work", "Doing", 1, false);
        FacetLabelSummary lbl = new("l-1", "focus", "#c28b42", 1, true, 1);
        SavedViewDefinition filter = new()
        {
            Id = "f-1",
            Name = "P1 Only",
            IsFavorite = true,
            FilterJson = "p1",
        };
        TaskItem overdue = MakeTask(
            "t1",
            "Overdue task",
            null,
            "2026-12-05",
            "p-work",
            "Work",
            "s-1",
            "Doing"
        );
        TaskItem today = MakeTask(
            "t2",
            "Today task",
            null,
            "2026-12-07",
            "p-work",
            "Work",
            "s-1",
            "Doing"
        );
        TaskItem sub = MakeTask(
            "t3",
            "Subtask",
            null,
            "2026-12-07",
            "p-work",
            "Work",
            "s-1",
            "Doing"
        ) with
        {
            ParentId = "t2",
        };
        store.Publish(
            store.State with
            {
                SyncState = TaskNotesSyncState.Connected,
                AllTasks = [overdue, today, sub],
                VisibleTasks = [overdue, today],
                ProjectEntities = [proj],
                SectionEntities = [sec],
                LabelEntities = [lbl],
                SavedViews = [filter],
                InboxCount = 3,
                TodayCount = 2,
                UpcomingCount = 5,
            }
        );

        using ShellViewModel shell = new(
            store,
            new DirectDispatcher(),
            NullLogger<ShellViewModel>.Instance,
            new StaticTimeProvider(FixedUtc)
        );
        Assert.AreEqual(3, shell.InboxCount);
        Assert.AreEqual(2, shell.TodayCount);
        Assert.AreEqual(5, shell.UpcomingCount);
        Assert.HasCount(1, shell.ProjectEntities);
        Assert.HasCount(1, shell.FavoriteProjects);
        Assert.HasCount(1, shell.SectionEntities);
        Assert.HasCount(1, shell.LabelEntities);
        Assert.HasCount(1, shell.FavoriteLabels);
        Assert.HasCount(1, shell.FavoriteSavedViews);
        Assert.HasCount(7, shell.UpcomingWeekDays);
        Assert.IsTrue(shell.UpcomingWeekDays[0].IsToday);
        Assert.AreEqual(1, shell.UpcomingWeekDays[0].TaskCount);

        shell.IsBoardLayout = true;
        Assert.IsTrue(shell.IsBoardLayout);

        await shell.NavigateAsync("today", TestContext.CancellationToken);
        Assert.IsTrue(shell.IsTodayView);
        Assert.IsFalse(shell.IsUpcomingView);
        Assert.IsFalse(shell.IsProjectView);
        Assert.Contains(shell.TodayDateSubtitle, shell.HeaderSubtitle);
        Assert.IsTrue(shell.HasOverdueTasks);
        CollectionAssert.AreEqual(ExpectedOverdueIds, shell.OverdueTaskIds.ToArray());
        await shell.RescheduleOverdueAsync("2026-12-07", TestContext.CancellationToken);
        Assert.AreEqual(1, store.ScheduleCount);

        await shell.NavigateAsync("project:p-work", TestContext.CancellationToken);
        Assert.IsTrue(shell.IsProjectView);
        Assert.AreEqual("Work", shell.HeaderTitle);

        await shell.NavigateAsync("tag:l-1", TestContext.CancellationToken);
        Assert.AreEqual("focus", shell.HeaderTitle);

        await shell.NavigateAsync("saved:f-1", TestContext.CancellationToken);
        Assert.AreEqual("P1 Only", shell.HeaderTitle);

        await shell.NavigateAsync("upcoming", TestContext.CancellationToken);
        Assert.IsTrue(shell.IsUpcomingView);
        Assert.AreEqual("Upcoming", shell.HeaderTitle);
        Assert.AreEqual(shell.TaskCountLabel, shell.HeaderSubtitle);

        string createdProject = await shell.CreateProjectAsync(
            "New",
            "#5c7c5a",
            true,
            null,
            TestContext.CancellationToken
        );
        await shell.UpdateProjectAsync(
            createdProject,
            "Renamed",
            "#c28b42",
            false,
            null,
            false,
            TestContext.CancellationToken
        );
        string createdSection = await shell.CreateSectionAsync(
            createdProject,
            "Sec",
            1,
            TestContext.CancellationToken
        );
        await shell.UpdateSectionAsync(
            createdSection,
            "Sec 2",
            2,
            false,
            TestContext.CancellationToken
        );
        await shell.DeleteSectionAsync(createdSection, TestContext.CancellationToken);
        await shell.DeleteProjectAsync(createdProject, TestContext.CancellationToken);

        string createdLabel = await shell.CreateLabelAsync(
            "lbl",
            "#5c7c5a",
            true,
            TestContext.CancellationToken
        );
        await shell.UpdateLabelAsync(
            createdLabel,
            "lbl2",
            "#c28b42",
            false,
            TestContext.CancellationToken
        );
        await shell.DeleteLabelAsync(createdLabel, TestContext.CancellationToken);

        await shell.MoveTasksAsync(["t1"], "p-work", "s-1", TestContext.CancellationToken);
        store.Publish(store.State with { VisibleTasks = [] });
        await shell.RescheduleOverdueAsync("2026-12-08", TestContext.CancellationToken);
        Assert.AreEqual(1, store.ScheduleCount);
    }

    /// <summary>Covers TaskRowPresentation editorial metadata, project badge suppression, and in-place reconciliation via ShellViewModel.</summary>
    [TestMethod]
    public async Task TaskRowPresentationProjectsEditorialFieldsAndUpdatesInPlace()
    {
        TestTaskNotesStore store = new();
        TaskItem item = MakeTask(
            "t1",
            "Review PR",
            "**Check** [spec](https://facet.test) carefully",
            "2026-12-07",
            "p-work",
            "Work",
            "s-1",
            "Doing"
        ) with
        {
            Deadline = "2026-12-10",
            SubtaskCount = 3,
            CompletedSubtaskCount = 1,
            Comments = [new FacetCommentItem("c1", "hi", "2026-12-07T15:00:00Z", null)],
            ProjectColor = "#5c7c5a",
            LabelChips = [new FacetLabelSummary("l1", "focus", "#c28b42", 0, false, 1)],
        };
        store.Publish(
            store.State with
            {
                SyncState = TaskNotesSyncState.Connected,
                AllTasks = [item],
                VisibleTasks = [item],
            }
        );

        using ShellViewModel shell = new(
            store,
            new DirectDispatcher(),
            NullLogger<ShellViewModel>.Instance,
            new StaticTimeProvider(FixedUtc)
        );
        TaskRowPresentation row = shell.TaskGroups.Single().Single();
        Assert.IsTrue(row.HasDescriptionPreview);
        Assert.AreEqual("Check spec carefully", row.DescriptionPreview);
        Assert.IsTrue(row.HasProjectBadge);
        Assert.AreEqual("Work #", row.ProjectBadge);
        Assert.AreEqual("#5c7c5a", row.ProjectColor);
        Assert.IsTrue(row.HasDeadline);
        Assert.AreEqual("Dec 10", row.DeadlineLabel);
        Assert.IsTrue(row.HasSubtasks);
        Assert.AreEqual("1/3", row.SubtaskProgressLabel);
        Assert.IsTrue(row.HasComments);
        Assert.AreEqual("1", row.CommentCountLabel);
        Assert.IsTrue(row.HasLabels);
        Assert.IsTrue(row.HasDate);

        TaskItem updated = MakeTask(
            "t1",
            "Review PR",
            null,
            "2026-12-07",
            "p-work",
            "Work",
            "s-1",
            "Doing"
        ) with
        {
            Deadline = "raw-deadline",
            SubtaskCount = 0,
            Comments = [],
            LabelChips = [],
        };
        await shell.NavigateAsync("project:p-work", TestContext.CancellationToken);
        store.Publish(
            store.State with
            {
                Query = new TaskListQuery(TaskListKind.Project, "p-work"),
                AllTasks = [updated],
                VisibleTasks = [updated],
            }
        );
        TaskRowPresentation updatedRow = shell.TaskGroups.Single().Single();
        Assert.IsFalse(updatedRow.HasProjectBadge);
        Assert.AreEqual("raw-deadline", updatedRow.DeadlineLabel);
        Assert.IsFalse(updatedRow.HasDescriptionPreview);
        Assert.IsFalse(updatedRow.HasSubtasks);
        Assert.IsFalse(updatedRow.HasComments);
        Assert.IsFalse(updatedRow.HasLabels);
    }

    /// <summary>Covers SettingsViewModel Appearance preference and DisconnectAsync outbox guard + clean disconnect.</summary>
    [TestMethod]
    public async Task SettingsViewModelHandlesAppearanceAndDisconnectOutboxGuard()
    {
        TestTaskNotesStore store = new();
        MemoryConfigStore config = new("https://facet.example.test", "secret");
        store.Publish(
            store.State with
            {
                SyncState = TaskNotesSyncState.Connected,
                PendingCount = 2,
            }
        );

        using SettingsViewModel vm = new(store, config, new DirectDispatcher());
        vm.Load();
        Assert.IsTrue(vm.IsConnected);
        Assert.AreEqual(FacetAppearancePreference.System, vm.Appearance);
        vm.Appearance = FacetAppearancePreference.Light;
        Assert.AreEqual(FacetAppearancePreference.Light, vm.Appearance);

        bool blocked = await vm.DisconnectAsync(
            allowDiscardPendingOutbox: false,
            TestContext.CancellationToken
        );
        Assert.IsFalse(blocked);
        Assert.IsTrue(vm.RequiresDisconnectConfirmation);
        Assert.IsNotNull(vm.ValidationError);

        bool confirmed = await vm.DisconnectAsync(
            allowDiscardPendingOutbox: true,
            TestContext.CancellationToken
        );
        Assert.IsTrue(confirmed);
        Assert.IsFalse(vm.RequiresDisconnectConfirmation);
        Assert.IsNull(config.Current.ServerUrl);
        Assert.AreEqual(SettingsViewModel.DefaultServerUrl, vm.ServerUrl);
        Assert.IsNull(vm.ValidationError);

        store.DisconnectHandler = (_, _) =>
            Task.FromException(new FacetValidationException("Cannot disconnect now."));
        bool failed = await vm.DisconnectAsync(true, TestContext.CancellationToken);
        Assert.IsFalse(failed);
        Assert.AreEqual("Cannot disconnect now.", vm.ValidationError);
    }

    /// <summary>Covers TaskEditorViewModel Wave 5 fields, breadcrumb, prev/next navigation, subtasks, comments, attachments, and QuickAddViewModel highlights.</summary>
    [TestMethod]
    public async Task TaskEditorFacetDrawerAndQuickAddHighlightsWorkEndToEnd()
    {
        TestTaskNotesStore store = new();
        FacetProjectSummary proj = new(
            "p-work",
            "Work",
            "#5c7c5a",
            null,
            1,
            false,
            false,
            false,
            0,
            2
        );
        FacetSectionSummary sec = new("s-1", "p-work", "Doing", 1, false);
        FacetLabelSummary lbl = new("l-1", "focus", "#c28b42", 1, false, 1);
        TaskItem t1 = MakeTask("t1", "First", null, "2026-12-07", "p-work", "Work", "s-1", "Doing");
        TaskItem t2 = MakeTask(
            "t2",
            "Second",
            null,
            "2026-12-08",
            "p-work",
            "Work",
            "s-1",
            "Doing"
        ) with
        {
            Deadline = "2026-12-12",
            RecurrenceBasis = "Completion",
            Comments = [new FacetCommentItem("c0", "Existing", "2026-12-07T15:00:00Z", null)],
        };
        TaskItem sub = MakeTask(
            "t2-sub",
            "Sub item",
            null,
            null,
            "p-work",
            "Work",
            "s-1",
            "Doing"
        ) with
        {
            ParentId = "t2",
        };
        store.Publish(
            store.State with
            {
                AllTasks = [t1, t2, sub],
                VisibleTasks = [t1, t2],
                ProjectEntities = [proj],
                SectionEntities = [sec],
                LabelEntities = [lbl],
            }
        );

        TaskEditorViewModel editor = new(store, new DirectDispatcher());
        Assert.AreEqual(string.Empty, editor.ProjectBreadcrumb);
        Assert.IsEmpty(editor.SectionChoices);
        Assert.IsFalse(editor.CanNavigatePrevious);
        Assert.IsFalse(editor.CanNavigateNext);
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            editor.AddSubtaskAsync("Sub", TestContext.CancellationToken)
        );
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            editor.AddCommentAsync("Hi", null, null, TestContext.CancellationToken)
        );
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            editor.DeleteCommentAsync("c0", TestContext.CancellationToken)
        );
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            editor.DownloadAttachmentAsync("c0", TestContext.CancellationToken)
        );

        editor.Load(t2);
        Assert.AreEqual("Work › Doing", editor.ProjectBreadcrumb);
        Assert.HasCount(1, editor.ProjectChoices);
        Assert.HasCount(1, editor.SectionChoices);
        Assert.HasCount(1, editor.LabelChoices);
        Assert.AreEqual("2026-12-12", editor.Deadline);
        Assert.AreEqual("Completion", editor.RecurrenceBasis);
        Assert.AreEqual("s-1", editor.SectionId);
        Assert.IsTrue(editor.CanNavigatePrevious);
        Assert.IsFalse(editor.CanNavigateNext);
        Assert.AreEqual("t1", editor.AdjacentVisibleTask(-1)?.Id);
        Assert.HasCount(1, editor.Subtasks);
        Assert.HasCount(1, editor.Comments);

        editor.Deadline = "2026-12-14";
        editor.RecurrenceBasis = "Scheduled";
        editor.SectionId = "s-1";
        await editor.AddSubtaskAsync("Another sub", TestContext.CancellationToken);
        await editor.ToggleSubtaskAsync(sub, TestContext.CancellationToken);
        FacetCommentItem comment = await editor.AddCommentAsync(
            "Added comment",
            "a.txt",
            [1, 2, 3],
            TestContext.CancellationToken
        );
        byte[] bytes = await editor.DownloadAttachmentAsync(
            comment.Id,
            TestContext.CancellationToken
        );
        Assert.IsNotEmpty(bytes);
        await editor.DeleteCommentAsync(comment.Id, TestContext.CancellationToken);

        editor.Clear();
        Assert.IsNull(editor.Deadline);
        Assert.IsEmpty(editor.Subtasks);
        Assert.IsEmpty(editor.Comments);

        store.Preview = new QuickAddPreview(
            "Ship demo",
            "2026-12-10",
            "p1",
            ["Work"],
            [],
            ["focus"],
            null
        )
        {
            Deadline = "2026-12-18",
        };
        QuickAddViewModel quickAdd = new(store);
        quickAdd.Input = "Ship demo #Work @focus p1 {2026-12-18}";
        await quickAdd.PreviewAsync(TestContext.CancellationToken);
        Assert.IsNotEmpty(quickAdd.HighlightTokens);
        Assert.AreEqual("Inbox", quickAdd.SelectedProjectName);
        quickAdd.SelectedProjectName = "Work";
        Assert.AreEqual("Work", quickAdd.SelectedProjectName);
        quickAdd.SelectedProjectName = "Inbox";
        Assert.AreEqual("Inbox", quickAdd.SelectedProjectName);
        quickAdd.Deadline = new DateTimeOffset(2026, 12, 20, 0, 0, 0, TimeSpan.Zero);
        Assert.IsTrue(
            quickAdd.CaptureChips.Any(c => c.Label.StartsWith("Deadline", StringComparison.Ordinal))
        );
        Assert.IsTrue(
            quickAdd.CaptureChips.Any(c => c.Label.StartsWith("#Work", StringComparison.Ordinal))
        );
        Assert.IsTrue(
            quickAdd.CaptureChips.Any(c => c.Label.StartsWith("@focus", StringComparison.Ordinal))
        );
        quickAdd.DiscardDraft();
        Assert.IsNull(quickAdd.Deadline);
        Assert.AreEqual("Inbox", quickAdd.SelectedProjectName);
    }

    private static TaskItem MakeTask(
        string id,
        string title,
        string? details,
        string? due,
        string projectId,
        string projectName,
        string? sectionId,
        string? sectionName
    ) =>
        new(
            id: id,
            title: title,
            details: details,
            status: "open",
            statusLabel: "Open",
            priority: "p4",
            priorityLabel: "P4",
            due: due,
            scheduled: null,
            recurrence: null,
            recurrenceAnchor: null,
            projects: [projectName],
            contexts: [],
            tags: [],
            isBlocked: false,
            isBlocking: false,
            isCompleted: false,
            isRecurring: false,
            isPending: false,
            occurrenceDate: null,
            groupLabel: string.Empty
        )
        {
            ProjectId = projectId,
            SectionId = sectionId,
            SectionName = sectionName,
        };

    private sealed class DirectDispatcher : IUiDispatcher
    {
        public bool HasThreadAccess => true;

        public void Enqueue(Action action) => action();
    }

    private sealed class MemoryConfigStore(string? url, string? token) : IServerConfigurationStore
    {
        internal ServerConfiguration Current { get; private set; } = new(url, token);

        public ServerConfiguration Load() => Current;

        public void Save(string serverUrl, string? tokenValue) =>
            Current = new ServerConfiguration(serverUrl, tokenValue);

        public void Clear() => Current = new ServerConfiguration(null, null);
    }

    private sealed class StaticTimeProvider(DateTimeOffset utcNow) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => utcNow;

        public override TimeZoneInfo LocalTimeZone => TimeZoneInfo.Utc;
    }
}

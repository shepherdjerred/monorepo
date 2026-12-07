using System.Collections.Specialized;
using Microsoft.Extensions.Logging.Abstractions;
using TaskNotes.Windows.Host;
using TaskNotes.Windows.Presentation;

namespace TaskNotes.Windows.Tests;

/// <summary>Verifies Studio Moss tokens, 5-tier due dates, diffed group updates, and row-removal focus preservation.</summary>
[TestClass]
public sealed class StudioMossPresentationTests
{
    /// <summary>Compiled Studio Moss tokens and canonical swatches resolve cleanly across Light and Dark themes.</summary>
    [TestMethod]
    public void StudioMossTokensAndSwatchesResolveWithoutHandCodedFallbacks()
    {
        Assert.AreEqual("#4A6B2A", FacetDesignTokens.Light.Brand.Hex);
        Assert.AreEqual("#4F722D", FacetDesignTokens.Light.BrandAction.Hex);
        Assert.AreEqual("#EFF5E8", FacetDesignTokens.Light.BrandPill.Hex);
        Assert.AreEqual("#9ED666", FacetDesignTokens.Dark.Brand.Hex);
        Assert.AreEqual("#4F722D", FacetDesignTokens.Dark.BrandAction.Hex);
        Assert.AreEqual("#2A3520", FacetDesignTokens.Dark.BrandPill.Hex);
        Assert.AreEqual("#7DB844", FacetDesignTokens.Gem.Main.Hex);

        FacetColorSwatch? moss = FacetDesignTokens.FindSwatch("  moss  ");
        Assert.IsNotNull(moss);
        Assert.AreEqual("#4a6b2a", moss.Color.Hex);
        Assert.AreEqual(new ConfiguredColor(74, 107, 42, 255), ConfiguredColor.Parse("moss"));
        Assert.AreEqual(new ConfiguredColor(128, 128, 133, 255), ConfiguredColor.Parse("charcoal"));
        Assert.AreEqual(
            new ConfiguredColor(209, 69, 59, 26),
            ConfiguredColor.FromRgb(
                FacetDesignTokens.Light.Priority.P1,
                FacetDesignTokens.PriorityTintOpacity
            )
        );
        Assert.IsNull(FacetDesignTokens.FindSwatch("unknown-swatch"));
    }

    /// <summary>Due dates classify into all five semantic tiers plus undated using CivilDay.</summary>
    [TestMethod]
    public void FiveTierDueDateClassificationAndPaletteColorsMatchContract()
    {
        DateOnly today = new(2026, 10, 8);

        Assert.AreEqual(
            TaskDueTone.Overdue,
            TaskRowPresentation.ClassifyDueTone("2026-10-07", today)
        );
        Assert.AreEqual(
            TaskDueTone.Today,
            TaskRowPresentation.ClassifyDueTone("2026-10-08", today)
        );
        Assert.AreEqual(
            TaskDueTone.Tomorrow,
            TaskRowPresentation.ClassifyDueTone("2026-10-09", today)
        );
        Assert.AreEqual(
            TaskDueTone.ThisWeek,
            TaskRowPresentation.ClassifyDueTone("2026-10-10", today)
        );
        Assert.AreEqual(
            TaskDueTone.ThisWeek,
            TaskRowPresentation.ClassifyDueTone("2026-10-15", today)
        );
        Assert.AreEqual(
            TaskDueTone.Later,
            TaskRowPresentation.ClassifyDueTone("2026-10-16", today)
        );
        Assert.AreEqual(TaskDueTone.None, TaskRowPresentation.ClassifyDueTone(null, today));
        Assert.AreEqual(TaskDueTone.None, TaskRowPresentation.ClassifyDueTone("   ", today));
        Assert.AreEqual(TaskDueTone.None, TaskRowPresentation.ClassifyDueTone("not-a-date", today));
        Assert.AreEqual(
            TaskDueTone.Today,
            TaskRowPresentation.ClassifyDueTone("2026-10-08T15:30:00Z", today, TimeZoneInfo.Utc)
        );

        Assert.AreEqual(
            FacetDesignTokens.Light.DueDate.Overdue.Hex,
            TaskRowPresentation.DueColorHexFor(TaskDueTone.Overdue)
        );
        Assert.AreEqual(
            FacetDesignTokens.Light.DueDate.Today.Hex,
            TaskRowPresentation.DueColorHexFor(TaskDueTone.Today)
        );
        Assert.AreEqual(
            FacetDesignTokens.Light.DueDate.Tomorrow.Hex,
            TaskRowPresentation.DueColorHexFor(TaskDueTone.Tomorrow)
        );
        Assert.AreEqual(
            FacetDesignTokens.Light.DueDate.ThisWeek.Hex,
            TaskRowPresentation.DueColorHexFor(TaskDueTone.ThisWeek)
        );
        Assert.AreEqual(
            FacetDesignTokens.Light.DueDate.Later.Hex,
            TaskRowPresentation.DueColorHexFor(TaskDueTone.Later)
        );
        Assert.IsNull(TaskRowPresentation.DueColorHexFor(TaskDueTone.None));
        Assert.AreEqual(
            FacetDesignTokens.Dark.DueDate.ThisWeek.Hex,
            TaskRowPresentation.DueColorHexFor(TaskDueTone.ThisWeek, darkTheme: true)
        );

        var row = new TaskRowPresentation(
            MakeTask("due-week", "Plan sprint", due: "2026-10-12", priority: "p1"),
            TaskListQuery.Today,
            today
        );
        Assert.AreEqual(TaskDueTone.ThisWeek, row.DueTone);
        Assert.AreEqual(FacetDesignTokens.Light.DueDate.ThisWeek.Hex, row.DueColorHex);
        Assert.AreEqual(FacetDesignTokens.Dark.DueDate.ThisWeek.Hex, row.DueColorDarkHex);
        Assert.AreEqual(FacetDesignTokens.Light.Priority.P1.Hex, row.PriorityRingColorHex);
        Assert.AreEqual($"{FacetDesignTokens.Light.Priority.P1.Hex}1A", row.PriorityTintColorHex);
        Assert.IsFalse(row.IsCompleted);
    }

    /// <summary>Priority ring and 10% tint helpers resolve p1-p4 across Light/Dark themes and custom configured colors.</summary>
    [TestMethod]
    public void PriorityRingAndTintHelpersResolveProtocolAndCustomPriorities()
    {
        Assert.AreEqual(
            FacetDesignTokens.Light.Priority.P1.Hex,
            TaskRowPresentation.PriorityColorHexFor("p1", null)
        );
        Assert.AreEqual(
            FacetDesignTokens.Light.Priority.P2.Hex,
            TaskRowPresentation.PriorityColorHexFor("p2", null)
        );
        Assert.AreEqual(
            FacetDesignTokens.Light.Priority.P3.Hex,
            TaskRowPresentation.PriorityColorHexFor("p3", null)
        );
        Assert.AreEqual(
            FacetDesignTokens.Light.Priority.P4.Hex,
            TaskRowPresentation.PriorityColorHexFor("p4", null)
        );
        Assert.AreEqual(
            FacetDesignTokens.Dark.Priority.P2.Hex,
            TaskRowPresentation.PriorityColorHexFor("p2", null, darkTheme: true)
        );
        Assert.AreEqual("#4A6B2A", TaskRowPresentation.PriorityColorHexFor("custom", "moss"));
        Assert.AreEqual(
            FacetDesignTokens.Light.Priority.P4.Hex,
            TaskRowPresentation.PriorityColorHexFor("custom", "unsupported")
        );
        Assert.AreEqual(
            $"{FacetDesignTokens.Dark.Priority.P3.Hex}1A",
            TaskRowPresentation.PriorityTintHexFor("p3", null, darkTheme: true)
        );
    }

    /// <summary>Incremental store publications diff TaskGroups and TaskRowPresentation instances in place.</summary>
    [TestMethod]
    public void DiffedObservableTaskGroupsPreserveInstancesAcrossIncrementalUpdates()
    {
        var store = new TestTaskNotesStore();
        var clock = new FixedClock(new DateTimeOffset(2026, 10, 8, 9, 0, 0, TimeSpan.Zero));
        using var shell = new ShellViewModel(
            store,
            new InlineDispatcher(),
            NullLogger<ShellViewModel>.Instance,
            clock
        );

        TaskItem first = MakeTask("t1", "Alpha", due: "2026-10-08", groupLabel: "work");
        TaskItem second = MakeTask("t2", "Beta", due: "2026-10-09", groupLabel: "work");
        store.Publish(
            store.State with
            {
                VisibleTasks = [first, second],
                Query = TaskListQuery.Today with { Group = TaskGroupChoice.Project },
            }
        );

        Assert.HasCount(1, shell.TaskGroups);
        TaskRowGroup workGroup = shell.TaskGroups[0];
        TaskRowPresentation firstRow = workGroup[0];
        TaskRowPresentation secondRow = workGroup[1];
        Assert.AreEqual("work · 2", workGroup.Header);

        List<NotifyCollectionChangedAction> rowActions = [];
        workGroup.CollectionChanged += (_, args) => rowActions.Add(args.Action);
        List<string> firstRowChanges = [];
        firstRow.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName is string propertyName)
                firstRowChanges.Add(propertyName);
        };

        // No-op re-publication preserves instances and emits zero notifications.
        store.Publish(store.State with { VisibleTasks = [first, second] });
        Assert.AreSame(workGroup, shell.TaskGroups[0]);
        Assert.AreSame(firstRow, workGroup[0]);
        Assert.IsEmpty(rowActions);
        Assert.IsEmpty(firstRowChanges);

        // Adding a task into the same group preserves existing group and row instances.
        TaskItem third = MakeTask("t3", "Gamma", due: "2026-10-12", groupLabel: "work");
        store.Publish(store.State with { VisibleTasks = [first, second, third] });
        Assert.AreSame(workGroup, shell.TaskGroups[0]);
        Assert.AreSame(firstRow, workGroup[0]);
        Assert.AreSame(secondRow, workGroup[1]);
        Assert.AreEqual("work · 3", workGroup.Header);
        Assert.Contains(NotifyCollectionChangedAction.Add, rowActions);

        // Editing a task in-place mutates the existing TaskRowPresentation without add/remove.
        rowActions.Clear();
        TaskItem editedFirst = MakeTask(
            "t1",
            "Alpha renamed",
            due: "2026-10-07",
            priority: "p1",
            groupLabel: "work"
        );
        store.Publish(store.State with { VisibleTasks = [editedFirst, second, third] });
        Assert.AreSame(firstRow, workGroup[0]);
        Assert.AreEqual("Alpha renamed", firstRow.Task.Title);
        Assert.AreEqual(TaskDueTone.Overdue, firstRow.DueTone);
        Assert.IsEmpty(rowActions);
        Assert.Contains(nameof(TaskRowPresentation.Task), firstRowChanges);
        Assert.Contains(nameof(TaskRowPresentation.DueTone), firstRowChanges);

        // Reordering moves the existing row instance cleanly.
        store.Publish(store.State with { VisibleTasks = [second, editedFirst, third] });
        Assert.AreSame(secondRow, workGroup[0]);
        Assert.AreSame(firstRow, workGroup[1]);
        Assert.Contains(NotifyCollectionChangedAction.Move, rowActions);

        // Completing/removing a row removes only that row and keeps surviving instances.
        rowActions.Clear();
        store.Publish(store.State with { VisibleTasks = [second, third] });
        Assert.AreSame(workGroup, shell.TaskGroups[0]);
        Assert.AreSame(secondRow, workGroup[0]);
        Assert.AreEqual("work · 2", workGroup.Header);
        Assert.Contains(NotifyCollectionChangedAction.Remove, rowActions);

        // Group reorder + in-place label update preserves group instance identity.
        TaskItem homeTask = MakeTask("h1", "Home errand", groupLabel: "home");
        store.Publish(
            store.State with
            {
                VisibleTasks = [homeTask, second],
                Query = TaskListQuery.Today with { Group = TaskGroupChoice.Status },
                StatusChoices = [new("home", "Home queue"), new("work", "Work queue")],
            }
        );
        Assert.HasCount(2, shell.TaskGroups);
        Assert.AreSame(workGroup, shell.TaskGroups[1]);
        Assert.AreEqual("Work queue", workGroup.Label);
        Assert.AreEqual("Work queue · 1", workGroup.Header);

        // Removing the last task of a group removes that group cleanly.
        store.Publish(store.State with { VisibleTasks = [second] });
        Assert.HasCount(1, shell.TaskGroups);
        Assert.AreSame(workGroup, shell.TaskGroups[0]);
    }

    /// <summary>Focus preservation prefers next surviving sibling, then preceding sibling, then first remaining, or null.</summary>
    [TestMethod]
    public void RowRemovalFocusPreservationFollowsNextPrevNullOrder()
    {
        string[] three = ["a", "b", "c"];
        Assert.AreEqual("c", ShellViewModel.SelectFocusTargetAfterRemoval(three, ["a", "c"], "b"));
        Assert.AreEqual("b", ShellViewModel.SelectFocusTargetAfterRemoval(three, ["a", "b"], "c"));
        Assert.AreEqual("b", ShellViewModel.SelectFocusTargetAfterRemoval(three, ["b", "c"], "a"));
        Assert.AreEqual(
            "d",
            ShellViewModel.SelectFocusTargetAfterRemoval(["a", "b", "c", "d"], ["a", "d"], "b")
        );
        Assert.AreEqual("a", ShellViewModel.SelectFocusTargetAfterRemoval(three, ["a"], "b"));
        Assert.IsNull(ShellViewModel.SelectFocusTargetAfterRemoval(["a"], [], "a"));
        Assert.AreEqual("b", ShellViewModel.SelectFocusTargetAfterRemoval(three, three, "b"));
        Assert.IsNull(ShellViewModel.SelectFocusTargetAfterRemoval(three, ["a", "c"], null));
        Assert.IsNull(ShellViewModel.SelectFocusTargetAfterRemoval(three, ["a", "c"], ""));
        Assert.AreEqual("x", ShellViewModel.SelectFocusTargetAfterRemoval(three, ["x", "y"], "z"));
        Assert.AreEqual("x", ShellViewModel.SelectFocusTargetAfterRemoval(three, ["x", "y"], "b"));
    }

    private static TaskItem MakeTask(
        string id,
        string title,
        string? due = null,
        string priority = "p4",
        string groupLabel = ""
    ) =>
        new(
            id,
            title,
            null,
            "open",
            "Open",
            priority,
            priority,
            due,
            null,
            null,
            null,
            [],
            [],
            [],
            false,
            false,
            false,
            false,
            false,
            null,
            groupLabel
        )
        {
            ProfileId = "default",
            VaultPath = id,
            EffectiveDate = due,
            HasCoreEffectiveDate = true,
        };

    private sealed class InlineDispatcher : IUiDispatcher
    {
        public bool HasThreadAccess => true;

        public void Enqueue(Action action) => action();
    }

    private sealed class FixedClock(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;

        public override TimeZoneInfo LocalTimeZone => TimeZoneInfo.Utc;
    }
}

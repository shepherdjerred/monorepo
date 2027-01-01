using System.Globalization;
using TaskNotes.Protocol;
using ProtocolTask = TaskNotes.Protocol.Task;

namespace TaskNotes.Windows.Host;

/// <summary>Canonical grouped task projection matching the Facet cross-platform view contract.</summary>
public sealed record FacetViewGroup(
    string Id,
    string Title,
    bool Overdue,
    string? CivilDate,
    string? SectionId,
    IReadOnlyList<ProtocolTask> Tasks
);

/// <summary>Pure C# workspace view projection implementing canonical membership, grouping, and tie-break sorting.</summary>
public static class FacetWorkspaceViews
{
    /// <summary>Canonical sort comparator: <c>ChildOrder</c> ascending, then <c>Priority</c> (P1..P4), then <c>CreatedAt</c> ascending.</summary>
    public static int CompareTasks(ProtocolTask left, ProtocolTask right)
    {
        ArgumentNullException.ThrowIfNull(left);
        ArgumentNullException.ThrowIfNull(right);
        int order = left.ChildOrder.CompareTo(right.ChildOrder);
        if (order != 0)
            return order;
        int priority = PriorityRank(left.Priority).CompareTo(PriorityRank(right.Priority));
        if (priority != 0)
            return priority;
        return string.CompareOrdinal(left.CreatedAt, right.CreatedAt);
    }

    /// <summary>Maps protocol <see cref="Priority"/> to canonical numeric rank (<c>1..4</c>).</summary>
    public static int PriorityRank(Priority priority) =>
        priority switch
        {
            Priority.P1 => 1,
            Priority.P2 => 2,
            Priority.P3 => 3,
            _ => 4,
        };

    /// <summary>Collects archived or deleted projects and every descendant project nested under them.</summary>
    public static HashSet<string> InactiveProjectIds(IReadOnlyList<Project> projects)
    {
        ArgumentNullException.ThrowIfNull(projects);
        HashSet<string> inactive = new(StringComparer.Ordinal);
        Dictionary<string, List<Project>> children = new(StringComparer.Ordinal);
        foreach (Project project in projects)
        {
            if (project.IsArchived || project.IsDeleted)
                inactive.Add(project.Id);
            if (!string.IsNullOrEmpty(project.ParentId))
            {
                if (!children.TryGetValue(project.ParentId, out List<Project>? list))
                {
                    list = [];
                    children[project.ParentId] = list;
                }
                list.Add(project);
            }
        }

        Stack<string> pending = new(inactive);
        while (pending.Count > 0)
        {
            string id = pending.Pop();
            if (!children.TryGetValue(id, out List<Project>? nested))
                continue;
            foreach (Project child in nested)
            {
                if (inactive.Add(child.Id))
                    pending.Push(child.Id);
            }
        }
        return inactive;
    }

    /// <summary>Returns all active (non-archived, non-deleted, active-ancestor) top-level open tasks.</summary>
    public static IReadOnlyList<ProtocolTask> TopLevelOpenTasks(
        IReadOnlyList<ProtocolTask> tasks,
        IReadOnlyList<Project> projects
    )
    {
        ArgumentNullException.ThrowIfNull(tasks);
        ArgumentNullException.ThrowIfNull(projects);
        HashSet<string> inactive = InactiveProjectIds(projects);
        List<ProtocolTask> open = [];
        foreach (ProtocolTask task in tasks)
        {
            if (
                !task.IsDeleted
                && !task.Completed
                && string.IsNullOrEmpty(task.ParentId)
                && !inactive.Contains(task.ProjectId)
            )
            {
                open.Add(task);
            }
        }
        return open;
    }

    /// <summary>Projects the Today view: optional Overdue group followed by Due today.</summary>
    public static IReadOnlyList<FacetViewGroup> ProjectToday(
        IReadOnlyList<ProtocolTask> tasks,
        IReadOnlyList<Project> projects,
        DateOnly today,
        TimeZoneInfo timeZone
    )
    {
        string todayText = CivilDay.Format(today);
        List<ProtocolTask> overdue = [];
        List<ProtocolTask> dueToday = [];
        foreach (ProtocolTask task in TopLevelOpenTasks(tasks, projects))
        {
            string? due = CivilDay.EffectiveCivilDay(task, timeZone);
            if (due is null)
                continue;
            int cmp = string.CompareOrdinal(due, todayText);
            if (cmp < 0)
                overdue.Add(task);
            else if (cmp == 0)
                dueToday.Add(task);
        }

        List<FacetViewGroup> groups = [];
        if (overdue.Count > 0)
        {
            overdue.Sort((left, right) => CompareByDue(left, right, timeZone));
            groups.Add(new FacetViewGroup("overdue", "Overdue", true, null, null, overdue));
        }
        dueToday.Sort(CompareTasks);
        groups.Add(new FacetViewGroup("today", "Due today", false, todayText, null, dueToday));
        return groups;
    }

    /// <summary>Projects the Inbox view: active Inbox top-level open tasks ordered canonically.</summary>
    public static IReadOnlyList<FacetViewGroup> ProjectInbox(
        IReadOnlyList<ProtocolTask> tasks,
        IReadOnlyList<Project> projects
    )
    {
        HashSet<string> inactive = InactiveProjectIds(projects);
        HashSet<string> inboxIds = projects
            .Where(p => !inactive.Contains(p.Id) && p.IsInbox)
            .Select(p => p.Id)
            .ToHashSet(StringComparer.Ordinal);
        List<ProtocolTask> inboxTasks = TopLevelOpenTasks(tasks, projects)
            .Where(t =>
                inboxIds.Count == 0
                    ? string.IsNullOrEmpty(t.ProjectId)
                    : inboxIds.Contains(t.ProjectId) || string.IsNullOrEmpty(t.ProjectId)
            )
            .ToList();
        inboxTasks.Sort(CompareTasks);
        return [new FacetViewGroup("inbox", "Inbox", false, null, null, inboxTasks)];
    }

    /// <summary>Projects the Upcoming view: optional Overdue (when <paramref name="offset"/> is 0) plus 28 daily buckets and any later due dates.</summary>
    public static IReadOnlyList<FacetViewGroup> ProjectUpcoming(
        IReadOnlyList<ProtocolTask> tasks,
        IReadOnlyList<Project> projects,
        DateOnly today,
        TimeZoneInfo timeZone,
        int offset = 0
    )
    {
        string todayText = CivilDay.Format(today);
        string startText = CivilDay.Format(today.AddDays(offset));
        string endText = CivilDay.Format(today.AddDays(offset + 28));
        List<ProtocolTask> overdue = [];
        Dictionary<string, List<ProtocolTask>> byDate = new(StringComparer.Ordinal);

        foreach (ProtocolTask task in TopLevelOpenTasks(tasks, projects))
        {
            string? due = CivilDay.EffectiveCivilDay(task, timeZone);
            if (due is null)
                continue;
            if (offset == 0 && string.CompareOrdinal(due, todayText) < 0)
            {
                overdue.Add(task);
                continue;
            }
            if (string.CompareOrdinal(due, startText) >= 0)
            {
                if (!byDate.TryGetValue(due, out List<ProtocolTask>? list))
                {
                    list = [];
                    byDate[due] = list;
                }
                list.Add(task);
            }
        }

        List<FacetViewGroup> groups = [];
        if (overdue.Count > 0)
        {
            overdue.Sort((left, right) => CompareByDue(left, right, timeZone));
            groups.Add(new FacetViewGroup("overdue", "Overdue", true, null, null, overdue));
        }

        SortedSet<string> dates = new(StringComparer.Ordinal);
        for (int i = 0; i < 28; i++)
            dates.Add(CivilDay.Format(today.AddDays(offset + i)));
        foreach (string date in byDate.Keys)
        {
            if (string.CompareOrdinal(date, endText) >= 0)
                dates.Add(date);
        }

        foreach (string date in dates)
        {
            List<ProtocolTask> dayTasks = byDate.TryGetValue(date, out List<ProtocolTask>? list)
                ? list
                : [];
            dayTasks.Sort(CompareTasks);
            groups.Add(
                new FacetViewGroup(
                    $"upcoming.{date}",
                    DayHeading(date, today),
                    false,
                    date,
                    null,
                    dayTasks
                )
            );
        }
        return groups;
    }

    /// <summary>Projects a Project view (or Project Section board) grouped by <c>section</c> or <c>priority</c>.</summary>
    public static IReadOnlyList<FacetViewGroup> ProjectProject(
        IReadOnlyList<ProtocolTask> tasks,
        IReadOnlyList<Project> projects,
        IReadOnlyList<Section> sections,
        string projectId,
        string grouping = "section",
        string sort = "manual"
    )
    {
        List<ProtocolTask> projectTasks = TopLevelOpenTasks(tasks, projects)
            .Where(t => t.ProjectId == projectId)
            .ToList();
        SortProjectTasks(projectTasks, sort);

        if (string.Equals(grouping, "priority", StringComparison.OrdinalIgnoreCase))
        {
            List<FacetViewGroup> priorityGroups = [];
            foreach (
                Priority priority in new[] { Priority.P1, Priority.P2, Priority.P3, Priority.P4 }
            )
            {
                List<ProtocolTask> bucket = projectTasks
                    .Where(t => t.Priority == priority)
                    .ToList();
                if (bucket.Count == 0)
                    continue;
                priorityGroups.Add(
                    new FacetViewGroup(
                        $"project.{projectId}.{priority}",
                        PriorityGroupTitle(priority),
                        false,
                        null,
                        null,
                        bucket
                    )
                );
            }
            return priorityGroups;
        }

        Section[] activeSections = sections
            .Where(s => s.ProjectId == projectId && !s.IsDeleted && !s.IsArchived)
            .OrderBy(s => s.SectionOrder)
            .ToArray();
        HashSet<string> activeSectionIds = activeSections
            .Select(s => s.Id)
            .ToHashSet(StringComparer.Ordinal);

        List<ProtocolTask> unsectioned = projectTasks
            .Where(t =>
                string.IsNullOrEmpty(t.SectionId) || !activeSectionIds.Contains(t.SectionId)
            )
            .ToList();

        List<FacetViewGroup> groups = [];
        if (unsectioned.Count > 0 || activeSections.Length == 0)
        {
            groups.Add(
                new FacetViewGroup(
                    $"project.{projectId}.none",
                    "No section",
                    false,
                    null,
                    null,
                    unsectioned
                )
            );
        }
        foreach (Section section in activeSections)
        {
            groups.Add(
                new FacetViewGroup(
                    $"project.{projectId}.section.{section.Id}",
                    section.Name,
                    false,
                    null,
                    section.Id,
                    projectTasks.Where(t => t.SectionId == section.Id).ToList()
                )
            );
        }
        return groups;
    }

    /// <summary>Projects a Label view: active top-level open tasks carrying <paramref name="labelId"/>.</summary>
    public static IReadOnlyList<FacetViewGroup> ProjectLabel(
        IReadOnlyList<ProtocolTask> tasks,
        IReadOnlyList<Project> projects,
        IReadOnlyList<Label> labels,
        string labelId
    )
    {
        Label? label = labels.FirstOrDefault(l => l.Id == labelId && !l.IsDeleted);
        List<ProtocolTask> matching = TopLevelOpenTasks(tasks, projects)
            .Where(t => t.LabelIds.Contains(labelId, StringComparer.Ordinal))
            .ToList();
        matching.Sort(CompareTasks);
        return
        [
            new FacetViewGroup(
                $"label.{labelId}",
                label?.Name ?? "Label",
                false,
                null,
                null,
                matching
            ),
        ];
    }

    /// <summary>Projects a Saved Filter view using <see cref="FacetFilterEvaluator"/>.</summary>
    public static IReadOnlyList<FacetViewGroup> ProjectFilter(
        FacetFilterContext context,
        IReadOnlyList<Filter> filters,
        string filterId
    )
    {
        Filter? filter = filters.FirstOrDefault(f => f.Id == filterId && !f.IsDeleted);
        if (filter is null)
            return [];
        ParsedFacetFilter parsed = FacetFilterEvaluator.Parse(filter.Query);
        IReadOnlyList<ProtocolTask> matching = parsed.Evaluate(context);
        return
        [
            new FacetViewGroup($"filter.{filter.Id}", filter.Name, false, null, null, matching),
        ];
    }

    /// <summary>Projects Completed history: top-level completed tasks including archived projects, sorted by <c>completed_at DESC</c>.</summary>
    public static IReadOnlyList<FacetViewGroup> ProjectCompleted(IReadOnlyList<ProtocolTask> tasks)
    {
        List<ProtocolTask> completed = tasks
            .Where(t => !t.IsDeleted && t.Completed && string.IsNullOrEmpty(t.ParentId))
            .ToList();
        completed.Sort(CompareCompletedDescending);
        return [new FacetViewGroup("completed", "Completed", false, null, null, completed)];
    }

    /// <summary>Projects the global priority Kanban board across all active top-level open tasks.</summary>
    public static IReadOnlyList<FacetViewGroup> ProjectGlobalPriorityBoard(
        IReadOnlyList<ProtocolTask> tasks,
        IReadOnlyList<Project> projects,
        string sort = "manual"
    )
    {
        List<ProtocolTask> open = [.. TopLevelOpenTasks(tasks, projects)];
        SortProjectTasks(open, sort);
        List<FacetViewGroup> groups = [];
        foreach (Priority priority in new[] { Priority.P1, Priority.P2, Priority.P3, Priority.P4 })
        {
            groups.Add(
                new FacetViewGroup(
                    $"board.priority.{priority}",
                    PriorityGroupTitle(priority),
                    false,
                    null,
                    null,
                    open.Where(t => t.Priority == priority).ToList()
                )
            );
        }
        return groups;
    }

    /// <summary>Compares completed tasks by <c>completed_at</c> (fallback <c>updated_at</c>) descending.</summary>
    public static int CompareCompletedDescending(ProtocolTask left, ProtocolTask right)
    {
        ArgumentNullException.ThrowIfNull(left);
        ArgumentNullException.ThrowIfNull(right);
        string leftKey = left.CompletedAt ?? left.UpdatedAt;
        string rightKey = right.CompletedAt ?? right.UpdatedAt;
        return string.CompareOrdinal(rightKey, leftKey);
    }

    private static int CompareByDue(ProtocolTask left, ProtocolTask right, TimeZoneInfo timeZone)
    {
        string leftDue = CivilDay.EffectiveCivilDay(left, timeZone) ?? string.Empty;
        string rightDue = CivilDay.EffectiveCivilDay(right, timeZone) ?? string.Empty;
        int cmp = string.CompareOrdinal(leftDue, rightDue);
        return cmp != 0 ? cmp : CompareTasks(left, right);
    }

    private static void SortProjectTasks(List<ProtocolTask> tasks, string sort)
    {
        if (string.Equals(sort, "title", StringComparison.OrdinalIgnoreCase))
        {
            tasks.Sort(
                (left, right) =>
                {
                    int cmp = string.Compare(
                        left.Title,
                        right.Title,
                        StringComparison.OrdinalIgnoreCase
                    );
                    return cmp != 0 ? cmp : CompareTasks(left, right);
                }
            );
        }
        else if (string.Equals(sort, "priority", StringComparison.OrdinalIgnoreCase))
        {
            tasks.Sort(
                (left, right) =>
                {
                    int cmp = PriorityRank(left.Priority).CompareTo(PriorityRank(right.Priority));
                    return cmp != 0 ? cmp : CompareTasks(left, right);
                }
            );
        }
        else
        {
            tasks.Sort(CompareTasks);
        }
    }

    private static string PriorityGroupTitle(Priority priority) =>
        priority switch
        {
            Priority.P1 => "Priority 1",
            Priority.P2 => "Priority 2",
            Priority.P3 => "Priority 3",
            _ => "No priority",
        };

    private static string DayHeading(string civilDate, DateOnly today)
    {
        if (!CivilDay.TryParse(civilDate, out DateOnly parsed))
            return civilDate;
        string monthDay = parsed.ToString("MMM d", CultureInfo.InvariantCulture);
        if (parsed == today)
            return $"Today · {monthDay}";
        if (parsed == today.AddDays(1))
            return $"Tomorrow · {monthDay}";
        return $"{parsed.ToString("dddd", CultureInfo.InvariantCulture)} · {monthDay}";
    }
}

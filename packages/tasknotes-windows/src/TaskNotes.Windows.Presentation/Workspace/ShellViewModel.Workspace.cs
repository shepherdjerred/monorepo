using System.Collections.ObjectModel;
using System.Globalization;
using TaskNotes.Windows.Host;

namespace TaskNotes.Windows.Presentation;

public sealed partial class ShellViewModel
{
    private bool _isBoardLayout;

    /// <summary>Seven-day week strip chips for the Upcoming view.</summary>
    public ObservableCollection<UpcomingDayChip> UpcomingWeekDays { get; } = [];

    /// <summary>Gets or sets whether a project/list view is rendered in Board layout.</summary>
    public bool IsBoardLayout
    {
        get => _isBoardLayout;
        set => SetProperty(ref _isBoardLayout, value);
    }

    /// <summary>Gets active projects ordered in DFS parent-child hierarchy.</summary>
    public IReadOnlyList<FacetProjectSummary> ProjectEntities => State.ProjectEntities;

    /// <summary>Gets favorited active projects.</summary>
    public IReadOnlyList<FacetProjectSummary> FavoriteProjects =>
        State.ProjectEntities.Where(p => p.IsFavorite).ToArray();

    /// <summary>Gets active sections.</summary>
    public IReadOnlyList<FacetSectionSummary> SectionEntities => State.SectionEntities;

    /// <summary>Gets active labels.</summary>
    public IReadOnlyList<FacetLabelSummary> LabelEntities => State.LabelEntities;

    /// <summary>Gets favorited active labels.</summary>
    public IReadOnlyList<FacetLabelSummary> FavoriteLabels =>
        State.LabelEntities.Where(l => l.IsFavorite).ToArray();

    /// <summary>Gets favorited saved views.</summary>
    public IReadOnlyList<SavedViewDefinition> FavoriteSavedViews =>
        State.SavedViews.Where(v => v.IsFavorite).ToArray();

    /// <summary>Gets live Inbox badge count.</summary>
    public int InboxCount => State.InboxCount;

    /// <summary>Gets live Today badge count.</summary>
    public int TodayCount => State.TodayCount;

    /// <summary>Gets live Upcoming badge count.</summary>
    public int UpcomingCount => State.UpcomingCount;

    /// <summary>Gets whether the active destination is Today.</summary>
    public bool IsTodayView => CurrentQuery.Kind == TaskListKind.Today;

    /// <summary>Gets whether the active destination is Upcoming.</summary>
    public bool IsUpcomingView => CurrentQuery.Kind == TaskListKind.Upcoming;

    /// <summary>Gets whether the active destination is a Project view.</summary>
    public bool IsProjectView => CurrentQuery.Kind == TaskListKind.Project;

    /// <summary>Gets the resolved destination title (resolving project/label/filter IDs to display names).</summary>
    public string HeaderTitle
    {
        get
        {
            if (CurrentQuery.Kind == TaskListKind.Project && CurrentQuery.Scope is string pScope)
            {
                return State
                    .ProjectEntities.FirstOrDefault(p =>
                        string.Equals(p.Id, pScope, StringComparison.Ordinal)
                        || string.Equals(p.Name, pScope, StringComparison.OrdinalIgnoreCase)
                    )
                    ?.Name
                    ?? pScope;
            }
            if (CurrentQuery.Kind == TaskListKind.Tag && CurrentQuery.Scope is string lScope)
            {
                return State
                    .LabelEntities.FirstOrDefault(l =>
                        string.Equals(l.Id, lScope, StringComparison.Ordinal)
                        || string.Equals(l.Name, lScope, StringComparison.OrdinalIgnoreCase)
                    )
                    ?.Name
                    ?? lScope;
            }
            if (CurrentQuery.Kind == TaskListKind.SavedView && CurrentQuery.Scope is string fScope)
            {
                return State
                    .SavedViews.FirstOrDefault(v =>
                        string.Equals(v.Id, fScope, StringComparison.Ordinal)
                    )
                    ?.Name
                    ?? fScope;
            }
            return Route.Title;
        }
    }

    /// <summary>Gets the Today date subtitle (e.g. <c>Monday, Dec 7</c>).</summary>
    public string TodayDateSubtitle =>
        DateOnly
            .FromDateTime(_time.GetLocalNow().DateTime)
            .ToString("dddd, MMM d", CultureInfo.CurrentCulture);

    /// <summary>Gets the clean header subtitle (Today date for Today, task count elsewhere).</summary>
    public string HeaderSubtitle =>
        IsTodayView ? $"{TodayDateSubtitle} · {TaskCountLabel}" : TaskCountLabel;

    /// <summary>Gets overdue task IDs currently visible in Today or Upcoming.</summary>
    public IReadOnlyList<string> OverdueTaskIds
    {
        get
        {
            DateOnly today = DateOnly.FromDateTime(_time.GetLocalNow().DateTime);
            return VisibleTasks
                .Where(t =>
                    !t.IsCompleted
                    && TaskRowPresentation.ClassifyDueTone(t.DateLabel, today)
                        == TaskDueTone.Overdue
                )
                .Select(t => t.Id)
                .ToArray();
        }
    }

    /// <summary>Gets whether overdue tasks are present so the Reschedule action can be shown.</summary>
    public bool HasOverdueTasks => OverdueTaskIds.Count > 0;

    /// <summary>Reschedules all currently visible overdue tasks to the specified <c>YYYY-MM-DD</c> civil date.</summary>
    public Task RescheduleOverdueAsync(
        string targetCivilDate,
        CancellationToken cancellationToken = default
    )
    {
        IReadOnlyList<string> overdue = OverdueTaskIds;
        if (overdue.Count == 0)
            return Task.CompletedTask;
        return _store.ScheduleTasksAsync(overdue, targetCivilDate, cancellationToken);
    }

    /// <summary>Creates a project via the backing store.</summary>
    public Task<string> CreateProjectAsync(
        string name,
        string? color = null,
        bool isFavorite = false,
        string? parentId = null,
        CancellationToken cancellationToken = default
    ) => _store.CreateProjectAsync(name, color, isFavorite, parentId, cancellationToken);

    /// <summary>Updates project metadata via the backing store.</summary>
    public Task UpdateProjectAsync(
        string projectId,
        string? name = null,
        string? color = null,
        bool? isFavorite = null,
        string? parentId = null,
        bool? isArchived = null,
        CancellationToken cancellationToken = default
    ) =>
        _store.UpdateProjectAsync(
            projectId,
            name,
            color,
            isFavorite,
            parentId,
            isArchived,
            cancellationToken
        );

    /// <summary>Deletes a project via the backing store.</summary>
    public Task DeleteProjectAsync(
        string projectId,
        CancellationToken cancellationToken = default
    ) => _store.DeleteProjectAsync(projectId, cancellationToken);

    /// <summary>Creates a section inside a project via the backing store.</summary>
    public Task<string> CreateSectionAsync(
        string projectId,
        string name,
        double? sectionOrder = null,
        CancellationToken cancellationToken = default
    ) => _store.CreateSectionAsync(projectId, name, sectionOrder, cancellationToken);

    /// <summary>Updates a section via the backing store.</summary>
    public Task UpdateSectionAsync(
        string sectionId,
        string? name = null,
        double? sectionOrder = null,
        bool? isArchived = null,
        CancellationToken cancellationToken = default
    ) => _store.UpdateSectionAsync(sectionId, name, sectionOrder, isArchived, cancellationToken);

    /// <summary>Deletes a section via the backing store.</summary>
    public Task DeleteSectionAsync(
        string sectionId,
        CancellationToken cancellationToken = default
    ) => _store.DeleteSectionAsync(sectionId, cancellationToken);

    /// <summary>Creates a label via the backing store.</summary>
    public Task<string> CreateLabelAsync(
        string name,
        string? color = null,
        bool isFavorite = false,
        CancellationToken cancellationToken = default
    ) => _store.CreateLabelAsync(name, color, isFavorite, cancellationToken);

    /// <summary>Updates a label via the backing store.</summary>
    public Task UpdateLabelAsync(
        string labelId,
        string? name = null,
        string? color = null,
        bool? isFavorite = null,
        CancellationToken cancellationToken = default
    ) => _store.UpdateLabelAsync(labelId, name, color, isFavorite, cancellationToken);

    /// <summary>Deletes a label via the backing store.</summary>
    public Task DeleteLabelAsync(string labelId, CancellationToken cancellationToken = default) =>
        _store.DeleteLabelAsync(labelId, cancellationToken);

    /// <summary>Moves selected tasks to a target project and optional section.</summary>
    public Task MoveTasksAsync(
        IReadOnlyList<string> taskIds,
        string targetProjectId,
        string? targetSectionId = null,
        CancellationToken cancellationToken = default
    ) =>
        _store.MoveTasksAsync(
            taskIds,
            targetProjectId,
            targetSectionId,
            null,
            null,
            cancellationToken
        );

    private void RebuildUpcomingWeekStrip()
    {
        DateOnly today = DateOnly.FromDateTime(_time.GetLocalNow().DateTime);
        Dictionary<string, int> countsByDate = new(StringComparer.Ordinal);
        foreach (TaskItem task in State.AllTasks)
        {
            if (
                task.IsCompleted
                || !string.IsNullOrEmpty(task.ParentId)
                || string.IsNullOrEmpty(task.Due)
            )
                continue;
            countsByDate[task.Due] = countsByDate.GetValueOrDefault(task.Due) + 1;
        }

        UpcomingDayChip[] chips = new UpcomingDayChip[7];
        for (int i = 0; i < 7; i++)
        {
            DateOnly day = today.AddDays(i);
            string iso = CivilDay.Format(day);
            chips[i] = new UpcomingDayChip(
                CivilDate: iso,
                DayShort: day.ToString("ddd", CultureInfo.CurrentCulture),
                DayNumber: day.Day.ToString(CultureInfo.InvariantCulture),
                TaskCount: countsByDate.GetValueOrDefault(iso),
                IsToday: i == 0
            );
        }
        Replace(UpcomingWeekDays, chips);
    }

    private void NotifyWorkspacePropertiesChanged()
    {
        OnPropertyChanged(nameof(ProjectEntities));
        OnPropertyChanged(nameof(FavoriteProjects));
        OnPropertyChanged(nameof(SectionEntities));
        OnPropertyChanged(nameof(LabelEntities));
        OnPropertyChanged(nameof(FavoriteLabels));
        OnPropertyChanged(nameof(FavoriteSavedViews));
        OnPropertyChanged(nameof(InboxCount));
        OnPropertyChanged(nameof(TodayCount));
        OnPropertyChanged(nameof(UpcomingCount));
        OnPropertyChanged(nameof(HeaderTitle));
        OnPropertyChanged(nameof(HeaderSubtitle));
        OnPropertyChanged(nameof(OverdueTaskIds));
        OnPropertyChanged(nameof(HasOverdueTasks));
    }
}

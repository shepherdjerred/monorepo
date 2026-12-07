using System.Collections.ObjectModel;
using System.Collections.Specialized;
using System.ComponentModel;
using System.Globalization;
using CommunityToolkit.Mvvm.ComponentModel;
using TaskNotes.Windows.Host;

namespace TaskNotes.Windows.Presentation;

/// <summary>Five-tier semantic due-date urgency classification aligned with Studio Moss tokens.</summary>
public enum TaskDueTone
{
    /// <summary>No parseable civil due date.</summary>
    None,

    /// <summary>Past due before today.</summary>
    Overdue,

    /// <summary>Due today.</summary>
    Today,

    /// <summary>Due tomorrow.</summary>
    Tomorrow,

    /// <summary>Due within the next seven days (days 2 through 7).</summary>
    ThisWeek,

    /// <summary>Due more than seven days from today.</summary>
    Later,
}

/// <summary>An observable collection-view group preserving core row order and in-place transitions.</summary>
public sealed class TaskRowGroup : ObservableCollection<TaskRowPresentation>
{
    private string _label;

    /// <summary>Initialize a group without reimplementing domain grouping.</summary>
    public TaskRowGroup(string label, IEnumerable<TaskRowPresentation> rows)
        : this(label, label, rows) { }

    /// <summary>Initialize a group with a stable grouping key and display label.</summary>
    public TaskRowGroup(string key, string label, IEnumerable<TaskRowPresentation> rows)
        : base(rows)
    {
        Key = key;
        _label = label;
    }

    /// <summary>Stable group key used to match groups across incremental state diffs.</summary>
    public string Key { get; }

    /// <summary>Configured display label, distinct from a workflow wire value.</summary>
    public string Label => _label;

    /// <summary>Accessible header including the visible count.</summary>
    public string Header => string.IsNullOrEmpty(_label) ? string.Empty : $"{_label} · {Count}";

    /// <summary>Updates the displayed group label in place without replacing the group instance.</summary>
    internal void UpdateLabel(string label)
    {
        if (string.Equals(_label, label, StringComparison.Ordinal))
            return;
        _label = label;
        OnPropertyChanged(new PropertyChangedEventArgs(nameof(Label)));
        OnPropertyChanged(new PropertyChangedEventArgs(nameof(Header)));
    }

    /// <inheritdoc />
    protected override void OnCollectionChanged(NotifyCollectionChangedEventArgs e)
    {
        base.OnCollectionChanged(e);
        OnPropertyChanged(new PropertyChangedEventArgs(nameof(Header)));
    }
}

/// <summary>Compact desktop row decoration; mutation identity remains the immutable core projection.</summary>
public sealed class TaskRowPresentation : ObservableObject
{
    private TaskItem _task = null!;
    private string _metadata = string.Empty;
    private string _date = string.Empty;
    private string _dateDescription = string.Empty;
    private string _descriptionPreview = string.Empty;
    private string _projectBadge = string.Empty;
    private string _deadlineLabel = string.Empty;
    private string _subtaskProgressLabel = string.Empty;
    private string _commentCountLabel = string.Empty;
    private TaskDueTone _dueTone;

    /// <summary>Initialize using the exact query scope and one shared civil day.</summary>
    public TaskRowPresentation(TaskItem task, TaskListQuery query, DateOnly today)
    {
        ArgumentNullException.ThrowIfNull(task);
        ArgumentNullException.ThrowIfNull(query);
        _ = Apply(task, query, today, notify: false);
    }

    /// <summary>Canonical row identity matching profile, task ID, and recurring occurrence date.</summary>
    public string RowKey => ComputeRowKey(_task);

    /// <summary>Immutable mutation owner and revision.</summary>
    public TaskItem Task => _task;

    /// <summary>Gets whether the row's task or occurrence is currently completed.</summary>
    public bool IsCompleted => _task.IsCompleted;

    /// <summary>Scope-specific trailing metadata.</summary>
    public string Metadata => _metadata;

    /// <summary>Markdown-stripped single-line description preview for editorial rows.</summary>
    public string DescriptionPreview => _descriptionPreview;

    /// <summary>Gets whether a description preview should be rendered.</summary>
    public bool HasDescriptionPreview => _descriptionPreview.Length > 0;

    /// <summary>Right-aligned project badge (hidden when already scoped to that project).</summary>
    public string ProjectBadge => _projectBadge;

    /// <summary>Gets whether the project badge should be rendered.</summary>
    public bool HasProjectBadge => _projectBadge.Length > 0;

    /// <summary>Gets the owning project color swatch or hex string.</summary>
    public string? ProjectColor => _task.ProjectColor;

    /// <summary>Formatted civil deadline label (e.g. <c>Oct 15</c>), when present.</summary>
    public string DeadlineLabel => _deadlineLabel;

    /// <summary>Gets whether a deadline badge should be rendered.</summary>
    public bool HasDeadline => _deadlineLabel.Length > 0;

    /// <summary>Compact subtask completion progress (e.g. <c>2/5</c>).</summary>
    public string SubtaskProgressLabel => _subtaskProgressLabel;

    /// <summary>Gets whether subtask progress should be rendered.</summary>
    public bool HasSubtasks => _subtaskProgressLabel.Length > 0;

    /// <summary>Compact comment count indicator (e.g. <c>3</c>).</summary>
    public string CommentCountLabel => _commentCountLabel;

    /// <summary>Gets whether a comment count badge should be rendered.</summary>
    public bool HasComments => _commentCountLabel.Length > 0;

    /// <summary>Colored label chips associated with this task.</summary>
    public IReadOnlyList<FacetLabelSummary> LabelChips => _task.LabelChips;

    /// <summary>Gets whether colored label chips should be rendered.</summary>
    public bool HasLabels => _task.LabelChips.Count > 0;

    /// <summary>Gets whether a due date is displayed.</summary>
    public bool HasDate => _date.Length > 0;

    /// <summary>Localized date column, retaining the core-selected date source.</summary>
    public string Date => _date;

    /// <summary>Date source and exact stored value for accessibility and tooltips.</summary>
    public string DateDescription => _dateDescription;

    /// <summary>Five-tier semantic due-date urgency bucket for this row.</summary>
    public TaskDueTone DueTone => _dueTone;

    /// <summary>Studio Moss light-theme hex color for <see cref="DueTone"/>, or <see langword="null"/> when undated.</summary>
    public string? DueColorHex => DueColorHexFor(_dueTone);

    /// <summary>Studio Moss dark-theme hex color for <see cref="DueTone"/>, or <see langword="null"/> when undated.</summary>
    public string? DueColorDarkHex => DueColorHexFor(_dueTone, darkTheme: true);

    /// <summary>Studio Moss priority ring hex color for the circular task checkbox.</summary>
    public string PriorityRingColorHex => PriorityColorHexFor(_task.Priority, _task.PriorityColor);

    /// <summary>Studio Moss 10%-opacity priority interior fill hex color in CSS RGBA format.</summary>
    public string PriorityTintColorHex => PriorityTintHexFor(_task.Priority, _task.PriorityColor);

    /// <summary>A visible recurrence marker; it never carries pending-sync semantics.</summary>
    public string RecurrenceMark => _task.IsRecurring ? "↻" : string.Empty;

    /// <summary>Configured priority, rather than guessed enum colors.</summary>
    public string Priority => _task.PriorityLabel;

    /// <summary>Unsupported colors produce a per-choice diagnostic without removing tasks or actions.</summary>
    public string ColorWarning =>
        string.Join(
            "\n",
            new[]
            {
                ConfiguredColor.Diagnostic(_task.StatusColor),
                ConfiguredColor.Diagnostic(_task.PriorityColor),
            }.Where(value => value.Length > 0)
        );

    /// <summary>Full row description accompanies compact truncated text.</summary>
    public string AccessibleLabel =>
        string.Join(
            ", ",
            new[]
            {
                _task.Title,
                _task.StatusLabel,
                _task.PriorityLabel,
                _task.IsRecurring ? "Repeats" : string.Empty,
                _dateDescription,
                _metadata,
                _task.PendingLabel,
                ColorWarning,
            }.Where(value => value.Length > 0)
        );

    /// <summary>Computes the canonical row identity key for incremental list diffing and selection.</summary>
    public static string ComputeRowKey(TaskItem task)
    {
        ArgumentNullException.ThrowIfNull(task);
        return string.Join("\u001f", task.ProfileId, task.Id, task.OccurrenceDate);
    }

    /// <summary>Classifies a raw date or timestamp into one of the five Studio Moss due-date tiers using <see cref="CivilDay"/>.</summary>
    public static TaskDueTone ClassifyDueTone(
        string? rawDate,
        DateOnly today,
        TimeZoneInfo? viewerTimeZone = null
    )
    {
        if (string.IsNullOrWhiteSpace(rawDate))
            return TaskDueTone.None;
        if (!CivilDay.TryParse(rawDate, out DateOnly date))
        {
            string? effective = CivilDay.EffectiveCivilDay(
                rawDate,
                rawDate.Contains('T', StringComparison.Ordinal) ? rawDate : null,
                viewerTimeZone ?? TimeZoneInfo.Local
            );
            if (!CivilDay.TryParse(effective, out date))
                return TaskDueTone.None;
        }
        int deltaDays = date.DayNumber - today.DayNumber;
        return deltaDays switch
        {
            < 0 => TaskDueTone.Overdue,
            0 => TaskDueTone.Today,
            1 => TaskDueTone.Tomorrow,
            <= 7 => TaskDueTone.ThisWeek,
            _ => TaskDueTone.Later,
        };
    }

    /// <summary>Returns the compiled Studio Moss hex color for a semantic due-date tier.</summary>
    public static string? DueColorHexFor(TaskDueTone tone, bool darkTheme = false)
    {
        FacetDueDatePalette palette = (
            darkTheme ? FacetDesignTokens.Dark : FacetDesignTokens.Light
        ).DueDate;
        return tone switch
        {
            TaskDueTone.Overdue => palette.Overdue.Hex,
            TaskDueTone.Today => palette.Today.Hex,
            TaskDueTone.Tomorrow => palette.Tomorrow.Hex,
            TaskDueTone.ThisWeek => palette.ThisWeek.Hex,
            TaskDueTone.Later => palette.Later.Hex,
            _ => null,
        };
    }

    /// <summary>Resolves the Studio Moss priority ring hex color for a task priority and optional configured color.</summary>
    public static string PriorityColorHexFor(
        string? priority,
        string? configuredColor,
        bool darkTheme = false
    )
    {
        FacetPriorityPalette palette = (
            darkTheme ? FacetDesignTokens.Dark : FacetDesignTokens.Light
        ).Priority;
        if (string.Equals(priority, "p1", StringComparison.OrdinalIgnoreCase))
            return palette.P1.Hex;
        if (string.Equals(priority, "p2", StringComparison.OrdinalIgnoreCase))
            return palette.P2.Hex;
        if (string.Equals(priority, "p3", StringComparison.OrdinalIgnoreCase))
            return palette.P3.Hex;
        if (string.Equals(priority, "p4", StringComparison.OrdinalIgnoreCase))
            return palette.P4.Hex;
        if (ConfiguredColor.Parse(configuredColor) is { } parsed)
            return $"#{parsed.Red:X2}{parsed.Green:X2}{parsed.Blue:X2}";
        return palette.P4.Hex;
    }

    /// <summary>Resolves the 10%-opacity Studio Moss priority tint fill hex color in CSS RGBA format.</summary>
    public static string PriorityTintHexFor(
        string? priority,
        string? configuredColor,
        bool darkTheme = false
    )
    {
        string ringHex = PriorityColorHexFor(priority, configuredColor, darkTheme);
        byte alpha = (byte)Math.Round(255.0 * FacetDesignTokens.PriorityTintOpacity);
        return $"{ringHex}{alpha:X2}";
    }

    /// <summary>Updates row decoration in place when the underlying task or query changes.</summary>
    internal bool Update(TaskItem task, TaskListQuery query, DateOnly today) =>
        Apply(task, query, today, notify: true);

    private bool Apply(TaskItem task, TaskListQuery query, DateOnly today, bool notify)
    {
        string metadata = string.Join(
            " · ",
            task.Projects.Where(value =>
                    !(query.Kind == TaskListKind.Project && value == query.Scope)
                )
                .Concat(
                    task.Contexts.Where(value =>
                            !(query.Kind == TaskListKind.Context && value == query.Scope)
                        )
                        .Select(value => $"@{value}")
                )
                .Concat(
                    task.Tags.Where(value =>
                            !(query.Kind == TaskListKind.Tag && value == query.Scope)
                        )
                        .Select(value => $"#{value}")
                )
        );
        string raw = task.DateLabel;
        string formattedDate = CivilDay.TryParse(raw, out DateOnly parsedDate)
            ? parsedDate == today
                ? "Today"
                : parsedDate == today.AddDays(1)
                    ? "Tomorrow"
                    : parsedDate.ToString("MMM d", CultureInfo.CurrentCulture)
            : raw;
        var sources = new[]
        {
            (Value: task.OccurrenceDate, Name: "Occurrence"),
            (Value: task.Due, Name: "Due"),
            (Value: task.Scheduled, Name: "Scheduled"),
        };
        var matches = sources.Where(value => value.Value == raw).ToArray();
        // The core record exposes the effective civil date, not its provenance.
        // Coincident dates or offset timestamps cannot prove which input supplied it.
        string source =
            matches.Length == 1
            && !sources.Any(value => value.Value?.Contains('T', StringComparison.Ordinal) == true)
                ? matches[0].Name
                : "Date";
        string dateDescription = raw.Length == 0 ? string.Empty : $"{source} {raw}";
        TaskDueTone dueTone = ClassifyDueTone(raw, today);
        string descriptionPreview = MarkdownPreviewFormatter.ToSingleLinePreview(task.Details);
        string projectBadge =
            task.Projects.Count > 0
            && !(
                query.Kind == TaskListKind.Project
                && (
                    string.Equals(task.Projects[0], query.Scope, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(task.ProjectId, query.Scope, StringComparison.Ordinal)
                )
            )
                ? $"{task.Projects[0]} #"
                : string.Empty;
        string deadlineLabel = CivilDay.TryParse(task.Deadline, out DateOnly parsedDeadline)
            ? parsedDeadline.ToString("MMM d", CultureInfo.CurrentCulture)
            : (task.Deadline ?? string.Empty);
        string subtaskProgressLabel =
            task.SubtaskCount > 0
                ? $"{task.CompletedSubtaskCount}/{task.SubtaskCount}"
                : string.Empty;
        string commentCountLabel =
            task.Comments.Count > 0
                ? task.Comments.Count.ToString(CultureInfo.InvariantCulture)
                : string.Empty;

        if (
            notify
            && Equals(_task, task)
            && string.Equals(_metadata, metadata, StringComparison.Ordinal)
            && string.Equals(_date, formattedDate, StringComparison.Ordinal)
            && string.Equals(_dateDescription, dateDescription, StringComparison.Ordinal)
            && string.Equals(_descriptionPreview, descriptionPreview, StringComparison.Ordinal)
            && string.Equals(_projectBadge, projectBadge, StringComparison.Ordinal)
            && string.Equals(_deadlineLabel, deadlineLabel, StringComparison.Ordinal)
            && string.Equals(_subtaskProgressLabel, subtaskProgressLabel, StringComparison.Ordinal)
            && string.Equals(_commentCountLabel, commentCountLabel, StringComparison.Ordinal)
            && _dueTone == dueTone
        )
        {
            return false;
        }

        _task = task;
        _metadata = metadata;
        _date = formattedDate;
        _dateDescription = dateDescription;
        _descriptionPreview = descriptionPreview;
        _projectBadge = projectBadge;
        _deadlineLabel = deadlineLabel;
        _subtaskProgressLabel = subtaskProgressLabel;
        _commentCountLabel = commentCountLabel;
        _dueTone = dueTone;

        if (notify)
        {
            OnPropertyChanged(nameof(Task));
            OnPropertyChanged(nameof(IsCompleted));
            OnPropertyChanged(nameof(Metadata));
            OnPropertyChanged(nameof(DescriptionPreview));
            OnPropertyChanged(nameof(HasDescriptionPreview));
            OnPropertyChanged(nameof(ProjectBadge));
            OnPropertyChanged(nameof(HasProjectBadge));
            OnPropertyChanged(nameof(ProjectColor));
            OnPropertyChanged(nameof(DeadlineLabel));
            OnPropertyChanged(nameof(HasDeadline));
            OnPropertyChanged(nameof(SubtaskProgressLabel));
            OnPropertyChanged(nameof(HasSubtasks));
            OnPropertyChanged(nameof(CommentCountLabel));
            OnPropertyChanged(nameof(HasComments));
            OnPropertyChanged(nameof(LabelChips));
            OnPropertyChanged(nameof(HasLabels));
            OnPropertyChanged(nameof(Date));
            OnPropertyChanged(nameof(HasDate));
            OnPropertyChanged(nameof(DateDescription));
            OnPropertyChanged(nameof(DueTone));
            OnPropertyChanged(nameof(DueColorHex));
            OnPropertyChanged(nameof(DueColorDarkHex));
            OnPropertyChanged(nameof(PriorityRingColorHex));
            OnPropertyChanged(nameof(PriorityTintColorHex));
            OnPropertyChanged(nameof(RecurrenceMark));
            OnPropertyChanged(nameof(Priority));
            OnPropertyChanged(nameof(ColorWarning));
            OnPropertyChanged(nameof(AccessibleLabel));
        }
        return true;
    }
}

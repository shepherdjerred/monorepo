using System.Collections.ObjectModel;
using TaskNotes.Windows.Host;

namespace TaskNotes.Windows.Presentation;

public sealed partial class TaskEditorViewModel
{
    private string? _deadline;
    private string? _recurrenceBasis;
    private string? _sectionId;

    /// <summary>Direct subtasks nested under the currently loaded task.</summary>
    public ObservableCollection<TaskItem> Subtasks { get; } = [];

    /// <summary>Chronological comments and attachments on the currently loaded task.</summary>
    public ObservableCollection<FacetCommentItem> Comments { get; } = [];

    /// <summary>Gets or sets the civil-date deadline (<c>YYYY-MM-DD</c>).</summary>
    public string? Deadline
    {
        get => _deadline;
        set => SetEditorProperty(ref _deadline, value);
    }

    /// <summary>Gets or sets the recurrence basis (<c>Scheduled</c> or <c>Completion</c>).</summary>
    public string? RecurrenceBasis
    {
        get => _recurrenceBasis;
        set => SetEditorProperty(ref _recurrenceBasis, value);
    }

    /// <summary>Gets or sets the target section ID within the selected project.</summary>
    public string? SectionId
    {
        get => _sectionId;
        set => SetEditorProperty(ref _sectionId, value);
    }

    /// <summary>Gets the active projects available for assignment.</summary>
    public IReadOnlyList<FacetProjectSummary> ProjectChoices => _store.State.ProjectEntities;

    /// <summary>Gets active sections belonging to the loaded task's current project.</summary>
    public IReadOnlyList<FacetSectionSummary> SectionChoices
    {
        get
        {
            string? projectId = ResolveCurrentProjectId();
            if (string.IsNullOrEmpty(projectId))
                return [];
            return _store.State.SectionEntities.Where(s => s.ProjectId == projectId).ToArray();
        }
    }

    /// <summary>Gets active labels available for assignment.</summary>
    public IReadOnlyList<FacetLabelSummary> LabelChoices => _store.State.LabelEntities;

    /// <summary>Gets the clean Todoist-style <c>Project › Section</c> breadcrumb for the loaded task.</summary>
    public string ProjectBreadcrumb
    {
        get
        {
            if (_original is null)
                return string.Empty;
            string projectLabel = _original.Projects.Count > 0 ? _original.Projects[0] : "Inbox";
            return string.IsNullOrWhiteSpace(_original.SectionName)
                ? projectLabel
                : $"{projectLabel} › {_original.SectionName}";
        }
    }

    /// <summary>Gets whether the currently loaded task has a previous sibling in the visible list.</summary>
    public bool CanNavigatePrevious => AdjacentVisibleTask(-1) is not null;

    /// <summary>Gets whether the currently loaded task has a next sibling in the visible list.</summary>
    public bool CanNavigateNext => AdjacentVisibleTask(1) is not null;

    /// <summary>Returns the adjacent visible task (<c>-1</c> for previous, <c>+1</c> for next), or <see langword="null"/>.</summary>
    public TaskItem? AdjacentVisibleTask(int delta)
    {
        if (_original is null)
            return null;
        IReadOnlyList<TaskItem> visible = _store.State.VisibleTasks;
        for (int i = 0; i < visible.Count; i++)
        {
            if (string.Equals(visible[i].Id, _original.Id, StringComparison.Ordinal))
            {
                int target = i + delta;
                return target >= 0 && target < visible.Count ? visible[target] : null;
            }
        }
        return null;
    }

    /// <summary>Adds a new subtask under the currently loaded task.</summary>
    public async Task<string> AddSubtaskAsync(
        string title,
        CancellationToken cancellationToken = default
    )
    {
        string taskId = TaskId
            ?? throw new InvalidOperationException("Load a task before adding a subtask.");
        string id = await _store.AddSubtaskAsync(
            _store.State.ResolveId(taskId),
            title,
            cancellationToken
        );
        RefreshSubtasksAndComments();
        return id;
    }

    /// <summary>Toggles completion state for a subtask.</summary>
    public async Task ToggleSubtaskAsync(
        TaskItem subtask,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(subtask);
        await _store.SetCompletionAsync(
            _store.State.ResolveId(subtask.Id),
            !subtask.IsCompleted,
            cancellationToken
        );
        RefreshSubtasksAndComments();
    }

    /// <summary>Appends a comment (and optional file attachment) to the loaded task.</summary>
    public async Task<FacetCommentItem> AddCommentAsync(
        string body,
        string? fileName = null,
        byte[]? attachmentBytes = null,
        CancellationToken cancellationToken = default
    )
    {
        string taskId = TaskId
            ?? throw new InvalidOperationException("Load a task before adding a comment.");
        FacetCommentItem created = await _store.AddCommentAsync(
            _store.State.ResolveId(taskId),
            body,
            fileName,
            attachmentBytes,
            cancellationToken
        );
        RefreshSubtasksAndComments();
        return created;
    }

    /// <summary>Deletes a comment from the loaded task.</summary>
    public async Task DeleteCommentAsync(
        string commentId,
        CancellationToken cancellationToken = default
    )
    {
        string taskId = TaskId
            ?? throw new InvalidOperationException("Load a task before deleting a comment.");
        await _store.DeleteCommentAsync(
            _store.State.ResolveId(taskId),
            commentId,
            cancellationToken
        );
        RefreshSubtasksAndComments();
    }

    /// <summary>Downloads attachment bytes for a comment on the loaded task.</summary>
    public Task<byte[]> DownloadAttachmentAsync(
        string commentId,
        CancellationToken cancellationToken = default
    )
    {
        string taskId = TaskId
            ?? throw new InvalidOperationException("Load a task before opening an attachment.");
        return _store.DownloadAttachmentAsync(
            _store.State.ResolveId(taskId),
            commentId,
            cancellationToken
        );
    }

    private string? ResolveCurrentProjectId()
    {
        IReadOnlyList<string> tokens = ProjectsTokens;
        if (tokens.Count > 0)
        {
            FacetProjectSummary? match = _store.State.ProjectEntities.FirstOrDefault(p =>
                string.Equals(p.Name, tokens[0], StringComparison.OrdinalIgnoreCase)
            );
            if (match is not null)
                return match.Id;
        }
        return _original?.ProjectId;
    }

    private void LoadFacetFields(TaskItem task)
    {
        Deadline = task.Deadline;
        RecurrenceBasis = task.RecurrenceBasis;
        SectionId = task.SectionId;
        RefreshSubtasksAndComments();
        NotifyFacetPropertiesChanged();
    }

    private void ClearFacetFields()
    {
        Deadline = null;
        RecurrenceBasis = null;
        SectionId = null;
        Subtasks.Clear();
        Comments.Clear();
        NotifyFacetPropertiesChanged();
    }

    private void RefreshSubtasksAndComments()
    {
        Subtasks.Clear();
        Comments.Clear();
        if (_original is null)
            return;
        string resolvedId = _store.State.ResolveId(_original.Id);
        foreach (
            TaskItem child in _store
                .State.AllTasks.Where(t =>
                    string.Equals(t.ParentId, resolvedId, StringComparison.Ordinal)
                )
                .OrderBy(t => t.ChildOrder)
        )
        {
            Subtasks.Add(child);
        }

        TaskItem? latest = _store.State.AllTasks.FirstOrDefault(t =>
            string.Equals(t.Id, resolvedId, StringComparison.Ordinal)
        );
        IReadOnlyList<FacetCommentItem> comments = latest?.Comments ?? _original.Comments;
        foreach (FacetCommentItem comment in comments)
            Comments.Add(comment);
    }

    private void NotifyFacetPropertiesChanged()
    {
        OnPropertyChanged(nameof(ProjectBreadcrumb));
        OnPropertyChanged(nameof(ProjectChoices));
        OnPropertyChanged(nameof(SectionChoices));
        OnPropertyChanged(nameof(LabelChoices));
        OnPropertyChanged(nameof(CanNavigatePrevious));
        OnPropertyChanged(nameof(CanNavigateNext));
    }
}

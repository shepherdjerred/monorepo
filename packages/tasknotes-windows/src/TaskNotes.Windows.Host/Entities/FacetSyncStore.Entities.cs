using System.Globalization;
using TaskNotes.Protocol;
using ProtocolTask = TaskNotes.Protocol.Task;
using Task = System.Threading.Tasks.Task;

namespace TaskNotes.Windows.Host;

public sealed partial class FacetSyncStore
{
    /// <summary>Creates a new project with optional color, favorite flag, and parent, queuing <c>project_add</c>.</summary>
    public async Task<string> CreateProjectAsync(
        string name,
        string? color = null,
        bool isFavorite = false,
        string? parentId = null,
        CancellationToken cancellationToken = default
    )
    {
        if (string.IsNullOrWhiteSpace(name))
            throw new FacetValidationException("Enter a project name.");
        string trimmed = name.Trim();
        string id = await RunLocalAsync(
                () =>
                {
                    string? resolvedParent = NullIfBlank(ResolveOptionalInputIdUnlocked(parentId));
                    if (
                        resolvedParent is not null
                        && !_snapshot.Projects.Any(p => !p.IsDeleted && p.Id == resolvedParent)
                    )
                    {
                        throw new FacetValidationException("Parent project no longer exists.");
                    }

                    string tempId = NewTempId("proj");
                    QueuedCommand command = new(
                        NewUuid(),
                        tempId,
                        new SyncCommand.ProjectAdd(
                            new ProjectAddArgs(
                                Name: trimmed,
                                Color: string.IsNullOrWhiteSpace(color)
                                    ? FacetSqliteCache.DefaultSwatchColor
                                    : color.Trim(),
                                ParentId: resolvedParent,
                                ChildOrder: _snapshot.Projects.Count(p => !p.IsDeleted),
                                IsFavorite: isFavorite
                            )
                        )
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                    return tempId;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
        return id;
    }

    /// <summary>Updates project metadata (name, color, favorite, parent, or archive state) via <c>project_update</c>.</summary>
    public async Task UpdateProjectAsync(
        string projectId,
        string? name = null,
        string? color = null,
        bool? isFavorite = null,
        string? parentId = null,
        bool? isArchived = null,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(projectId);
        if (name is not null && string.IsNullOrWhiteSpace(name))
            throw new FacetValidationException("Enter a project name.");

        bool mutated = await RunLocalAsync(
                () =>
                {
                    Project existing = RequireProject(projectId);
                    if (existing.IsInbox && isArchived == true)
                        throw new FacetValidationException("Inbox cannot be archived.");

                    string? resolvedParentPatch = null;
                    if (parentId is not null)
                    {
                        if (existing.IsInbox && parentId.Length > 0)
                            throw new FacetValidationException("Inbox cannot be nested.");
                        string? resolvedParent = ResolveOptionalInputIdUnlocked(parentId);
                        if (resolvedParent is not null && resolvedParent.Length > 0)
                        {
                            ValidateProjectParentUnlocked(existing.Id, resolvedParent);
                        }
                        resolvedParentPatch = resolvedParent;
                    }

                    QueuedCommand command = new(
                        NewUuid(),
                        null,
                        new SyncCommand.ProjectUpdate(
                            new ProjectUpdateArgs(
                                Id: existing.Id,
                                Name: name?.Trim(),
                                Color: string.IsNullOrWhiteSpace(color) ? null : color.Trim(),
                                ParentId: resolvedParentPatch,
                                IsFavorite: isFavorite,
                                IsArchived: isArchived
                            )
                        )
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                    return true;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        if (mutated)
            SignalMutationSync();
    }

    /// <summary>Deletes a non-Inbox project via <c>project_delete</c>.</summary>
    public async Task DeleteProjectAsync(
        string projectId,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(projectId);
        await RunLocalAsync(
                () =>
                {
                    Project existing = RequireProject(projectId);
                    if (existing.IsInbox)
                        throw new FacetValidationException("Inbox cannot be deleted.");
                    QueuedCommand command = new(
                        NewUuid(),
                        null,
                        new SyncCommand.ProjectDelete(new ProjectDeleteArgs(existing.Id))
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
    }

    /// <summary>Updates section metadata via <c>section_update</c>.</summary>
    public async Task UpdateSectionAsync(
        string sectionId,
        string? name = null,
        double? sectionOrder = null,
        bool? isArchived = null,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(sectionId);
        if (name is not null && string.IsNullOrWhiteSpace(name))
            throw new FacetValidationException("Enter a section name.");

        await RunLocalAsync(
                () =>
                {
                    Section existing = RequireSection(sectionId);
                    QueuedCommand command = new(
                        NewUuid(),
                        null,
                        new SyncCommand.SectionUpdate(
                            new SectionUpdateArgs(
                                Id: existing.Id,
                                Name: name?.Trim(),
                                SectionOrder: sectionOrder,
                                IsArchived: isArchived
                            )
                        )
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
    }

    /// <summary>Deletes a section via <c>section_delete</c>.</summary>
    public async Task DeleteSectionAsync(
        string sectionId,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(sectionId);
        await RunLocalAsync(
                () =>
                {
                    Section existing = RequireSection(sectionId);
                    QueuedCommand command = new(
                        NewUuid(),
                        null,
                        new SyncCommand.SectionDelete(new SectionDeleteArgs(existing.Id))
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
    }

    /// <summary>Creates a new label optimistically and queues <c>label_add</c>.</summary>
    public async Task<string> CreateLabelAsync(
        string name,
        string? color = null,
        bool isFavorite = false,
        CancellationToken cancellationToken = default
    )
    {
        if (string.IsNullOrWhiteSpace(name))
            throw new FacetValidationException("Enter a label name.");
        string trimmed = name.Trim();
        string id = await RunLocalAsync(
                () =>
                {
                    string tempId = NewTempId("lbl");
                    QueuedCommand command = new(
                        NewUuid(),
                        tempId,
                        new SyncCommand.LabelAdd(
                            new LabelAddArgs(
                                Name: trimmed,
                                Color: string.IsNullOrWhiteSpace(color)
                                    ? FacetSqliteCache.DefaultSwatchColor
                                    : color.Trim(),
                                ItemOrder: _snapshot.Labels.Count(l => !l.IsDeleted),
                                IsFavorite: isFavorite
                            )
                        )
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                    return tempId;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
        return id;
    }

    /// <summary>Updates label metadata via <c>label_update</c>.</summary>
    public async Task UpdateLabelAsync(
        string labelId,
        string? name = null,
        string? color = null,
        bool? isFavorite = null,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(labelId);
        if (name is not null && string.IsNullOrWhiteSpace(name))
            throw new FacetValidationException("Enter a label name.");

        await RunLocalAsync(
                () =>
                {
                    Label existing = RequireLabel(labelId);
                    QueuedCommand command = new(
                        NewUuid(),
                        null,
                        new SyncCommand.LabelUpdate(
                            new LabelUpdateArgs(
                                Id: existing.Id,
                                Name: name?.Trim(),
                                Color: string.IsNullOrWhiteSpace(color) ? null : color.Trim(),
                                IsFavorite: isFavorite
                            )
                        )
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
    }

    /// <summary>Deletes a label via <c>label_delete</c>.</summary>
    public async Task DeleteLabelAsync(
        string labelId,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(labelId);
        await RunLocalAsync(
                () =>
                {
                    Label existing = RequireLabel(labelId);
                    QueuedCommand command = new(
                        NewUuid(),
                        null,
                        new SyncCommand.LabelDelete(new LabelDeleteArgs(existing.Id))
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
    }

    /// <summary>Creates a subtask nested under an existing task via <c>task_add</c>.</summary>
    public async Task<string> AddSubtaskAsync(
        string parentTaskId,
        string title,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(parentTaskId);
        if (string.IsNullOrWhiteSpace(title))
            throw new FacetValidationException("Enter a subtask title.");
        string trimmed = title.Trim();
        FacetFeedbackLease? lease = CaptureFeedbackLease();
        string id = await RunLocalAsync(
                () =>
                {
                    ProtocolTask parent = RequireProtocolTask(parentTaskId);
                    double nextOrder =
                        _snapshot
                            .Tasks.Where(t => !t.IsDeleted && t.ParentId == parent.Id)
                            .Select(t => t.ChildOrder)
                            .DefaultIfEmpty(0)
                            .Max() + 1;
                    string tempId = NewTempId("task");
                    string uuid = NewUuid();
                    QueuedCommand command = new(
                        uuid,
                        tempId,
                        new SyncCommand.TaskAdd(
                            new TaskAddArgs(
                                Title: trimmed,
                                ProjectId: parent.ProjectId,
                                SectionId: parent.SectionId,
                                ParentId: parent.Id,
                                Priority: Priority.P4,
                                ChildOrder: nextOrder
                            )
                        )
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                    EmitFeedback(uuid, "created", lease, [tempId]);
                    return tempId;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
        return id;
    }

    /// <summary>Appends a comment (and optional attachment bytes) to a task via <c>task_update</c>.</summary>
    public async Task<FacetCommentItem> AddCommentAsync(
        string taskId,
        string body,
        string? fileName = null,
        byte[]? attachmentBytes = null,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(taskId);
        string trimmedBody = body?.Trim() ?? string.Empty;
        string? trimmedFile = NullIfBlank(fileName);
        if (trimmedBody.Length == 0 && trimmedFile is null)
            throw new FacetValidationException("Enter a comment or attach a file.");

        string? encodedAttachment = attachmentBytes is { Length: > 0 }
            ? Convert.ToBase64String(attachmentBytes)
            : null;

        FacetCommentItem created = await RunLocalAsync(
                () =>
                {
                    ProtocolTask existing = RequireProtocolTask(taskId);
                    DateTimeOffset now = _time.GetUtcNow();
                    string createdAt = now.UtcDateTime.ToString("O", CultureInfo.InvariantCulture);
                    string commentId = NewUuid();
                    TaskComment comment = new(commentId, trimmedBody, createdAt, trimmedFile);
                    QueuedCommand command = new(
                        NewUuid(),
                        null,
                        new SyncCommand.TaskUpdate(
                            new TaskUpdateArgs(
                                Id: existing.Id,
                                AppendComment: new CommentUpload(comment, encodedAttachment)
                            )
                        )
                    );
                    _snapshot = _cache.EnqueueAndApply([command], now);
                    CompleteLocalMutationUnlocked();
                    return new FacetCommentItem(commentId, trimmedBody, createdAt, trimmedFile);
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
        return created;
    }

    /// <summary>Removes a comment from a task via <c>task_update</c>.</summary>
    public async Task DeleteCommentAsync(
        string taskId,
        string commentId,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(taskId);
        ArgumentException.ThrowIfNullOrWhiteSpace(commentId);
        await RunLocalAsync(
                () =>
                {
                    ProtocolTask existing = RequireProtocolTask(taskId);
                    QueuedCommand command = new(
                        NewUuid(),
                        null,
                        new SyncCommand.TaskUpdate(
                            new TaskUpdateArgs(Id: existing.Id, RemoveCommentId: commentId.Trim())
                        )
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
    }

    /// <summary>Downloads attachment bytes for a task comment from the connected Facet server.</summary>
    public async Task<byte[]> DownloadAttachmentAsync(
        string taskId,
        string commentId,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(taskId);
        ArgumentException.ThrowIfNullOrWhiteSpace(commentId);
        (string serverUrl, string? token, string resolvedTaskId) = await RunLocalAsync(
                () =>
                {
                    if (string.IsNullOrWhiteSpace(_serverUrl))
                    {
                        throw new FacetValidationException(
                            "Connect to a Facet server before opening attachments."
                        );
                    }
                    return (_serverUrl, _token, ResolveIdUnlocked(taskId.Trim()));
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        return await _apiClient
            .DownloadAttachmentAsync(
                serverUrl,
                token,
                resolvedTaskId,
                commentId.Trim(),
                cancellationToken
            )
            .ConfigureAwait(false);
    }

    /// <summary>Disconnects from the configured server and clears cached data, guarding unsynced outbox items unless confirmed.</summary>
    public Task DisconnectAsync(
        bool allowDiscardPendingOutbox = false,
        CancellationToken cancellationToken = default
    ) =>
        RunLocalAsync(
            () =>
            {
                _snapshot = _cache.ResetForServer(null, allowDiscardPendingOutbox);
                _undoStack.Clear();
                Interlocked.Increment(ref _feedbackGeneration);
                Interlocked.Increment(ref _syncGeneration);
                _serverUrl = null;
                _token = null;
                _consecutiveTransientFailures = 0;
                CancelBackoffTimer();
                UpdatePollingTimer();
                PublishSnapshot(TaskNotesSyncState.Unconfigured, null);
            },
            cancellationToken
        );

    private Project RequireProject(string projectId)
    {
        string resolvedId = ResolveIdUnlocked(projectId.Trim());
        return _snapshot.Projects.FirstOrDefault(p => !p.IsDeleted && p.Id == resolvedId)
            ?? throw new FacetValidationException($"Project '{projectId}' no longer exists.");
    }

    private Section RequireSection(string sectionId)
    {
        string resolvedId = ResolveIdUnlocked(sectionId.Trim());
        return _snapshot.Sections.FirstOrDefault(s => !s.IsDeleted && s.Id == resolvedId)
            ?? throw new FacetValidationException($"Section '{sectionId}' no longer exists.");
    }

    private Label RequireLabel(string labelId)
    {
        string resolvedId = ResolveIdUnlocked(labelId.Trim());
        return _snapshot.Labels.FirstOrDefault(l => !l.IsDeleted && l.Id == resolvedId)
            ?? throw new FacetValidationException($"Label '{labelId}' no longer exists.");
    }

    private void ValidateProjectParentUnlocked(string projectId, string parentId)
    {
        if (string.Equals(projectId, parentId, StringComparison.Ordinal))
            throw new FacetValidationException("A project cannot be its own parent.");

        Dictionary<string, Project> live = _snapshot
            .Projects.Where(p => !p.IsDeleted)
            .ToDictionary(p => p.Id, StringComparer.Ordinal);
        if (!live.TryGetValue(parentId, out Project? cursor))
            throw new FacetValidationException("Parent project no longer exists.");

        HashSet<string> visited = new([projectId], StringComparer.Ordinal);
        while (cursor is not null)
        {
            if (!visited.Add(cursor.Id))
                throw new FacetValidationException("Project nesting cannot create a cycle.");
            if (string.IsNullOrEmpty(cursor.ParentId))
                break;
            _ = live.TryGetValue(cursor.ParentId, out cursor);
        }
    }

    private static List<FacetProjectSummary> BuildProjectSummariesDfs(
        IReadOnlyList<Project> projects,
        HashSet<string> inactiveProjects,
        Dictionary<string, int> taskCountsByProject
    )
    {
        List<Project> active = projects
            .Where(p => !inactiveProjects.Contains(p.Id) && !p.IsInbox)
            .OrderBy(p => p.ChildOrder)
            .ThenBy(p => p.Name, StringComparer.OrdinalIgnoreCase)
            .ToList();
        HashSet<string> activeIds = active.Select(p => p.Id).ToHashSet(StringComparer.Ordinal);
        Dictionary<string, List<Project>> childrenByParent = new(StringComparer.Ordinal);
        List<Project> roots = [];
        foreach (Project project in active)
        {
            if (
                !string.IsNullOrEmpty(project.ParentId)
                && activeIds.Contains(project.ParentId)
                && !string.Equals(project.ParentId, project.Id, StringComparison.Ordinal)
            )
            {
                if (!childrenByParent.TryGetValue(project.ParentId, out List<Project>? list))
                {
                    list = [];
                    childrenByParent[project.ParentId] = list;
                }
                list.Add(project);
            }
            else
            {
                roots.Add(project);
            }
        }

        List<FacetProjectSummary> ordered = [];
        HashSet<string> visited = new(StringComparer.Ordinal);

        void Visit(Project project, int depth)
        {
            if (!visited.Add(project.Id))
                return;
            ordered.Add(
                new FacetProjectSummary(
                    project.Id,
                    project.Name,
                    project.Color,
                    project.ParentId,
                    project.ChildOrder,
                    project.IsInbox,
                    project.IsFavorite,
                    project.IsArchived,
                    depth,
                    taskCountsByProject.GetValueOrDefault(project.Id)
                )
            );
            if (childrenByParent.TryGetValue(project.Id, out List<Project>? children))
            {
                foreach (Project child in children)
                    Visit(child, depth + 1);
            }
        }

        foreach (Project root in roots)
            Visit(root, 0);
        foreach (Project remaining in active)
            Visit(remaining, 0);

        return ordered;
    }

    private static FacetSectionSummary[] BuildSectionSummaries(
        IReadOnlyList<Section> sections,
        HashSet<string> inactiveProjects
    ) =>
        sections
            .Where(s => !s.IsDeleted && !s.IsArchived && !inactiveProjects.Contains(s.ProjectId))
            .OrderBy(s => s.SectionOrder)
            .ThenBy(s => s.Name, StringComparer.OrdinalIgnoreCase)
            .Select(s => new FacetSectionSummary(
                s.Id,
                s.ProjectId,
                s.Name,
                s.SectionOrder,
                s.IsArchived
            ))
            .ToArray();

    private static FacetLabelSummary[] BuildLabelSummaries(
        IReadOnlyList<Label> labels,
        Dictionary<string, int> taskCountsByLabel
    ) =>
        labels
            .Where(l => !l.IsDeleted)
            .OrderBy(l => l.ItemOrder)
            .ThenBy(l => l.Name, StringComparer.OrdinalIgnoreCase)
            .Select(l => new FacetLabelSummary(
                l.Id,
                l.Name,
                l.Color,
                l.ItemOrder,
                l.IsFavorite,
                taskCountsByLabel.GetValueOrDefault(l.Id)
            ))
            .ToArray();
}

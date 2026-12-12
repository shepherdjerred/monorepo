using System.Globalization;
using System.Text.Json;
using TaskNotes.Protocol;
using ProtocolTask = TaskNotes.Protocol.Task;
using Task = System.Threading.Tasks.Task;

namespace TaskNotes.Windows.Host;

public sealed partial class FacetSyncStore
{
    private enum UndoBatchKind
    {
        Mutation,
        Move,
        Reschedule,
    }

    private sealed record UndoTaskState(
        string TaskId,
        ProtocolTask Snapshot,
        bool WasDeleted = false
    );

    private sealed record UndoBatchEntry(
        string ReceiptId,
        IReadOnlyList<UndoTaskState> Tasks,
        UndoBatchKind Kind = UndoBatchKind.Mutation
    );

    private sealed record SavedFilterPayload(
        TaskListQuery Query,
        string Symbol = "Filter",
        string Tint = FacetSqliteCache.DefaultSwatchColor
    );

    private sealed record SavedViewSortDocument(TaskSortChoice Sort, bool Descending);

    private static readonly HashSet<string> DslReservedKeywords = new(
        StringComparer.OrdinalIgnoreCase
    )
    {
        "AND",
        "OR",
        "NOT",
        "TODAY",
        "TOMORROW",
        "OVERDUE",
        "UPCOMING",
        "NODATE",
        "DEADLINE",
        "RECURRING",
        "COMPLETED",
        "P1",
        "P2",
        "P3",
        "P4",
    };

    /// <inheritdoc />
    public FacetFeedbackLease? CaptureFeedbackLease() => FeedbackScene?.Capture();

    /// <inheritdoc />
    public Task<QuickAddPreview> PreviewQuickAddAsync(
        string input,
        CancellationToken cancellationToken = default
    ) =>
        RunLocalAsync(
            () =>
            {
                ParsedQuickCapture parsed = QuickCaptureParser.ParseWorkspace(
                    input ?? string.Empty,
                    CurrentLocalDate(),
                    _time.LocalTimeZone.Id,
                    _snapshot.Projects,
                    _snapshot.Sections,
                    _snapshot.Labels,
                    context: _query
                );
                return parsed.Preview;
            },
            cancellationToken
        );

    /// <inheritdoc />
    public async Task<QuickAddPreview> PreviewCaptureAsync(
        string input,
        TaskListQuery context,
        string? profile,
        FacetCaptureOptions options,
        CancellationToken cancellationToken = default
    ) =>
        (
            await PrepareCaptureAsync(input, context, profile, options, cancellationToken)
                .ConfigureAwait(false)
        ).Preview;

    /// <inheritdoc />
    public Task<FacetPreparedCapture> PrepareCaptureAsync(
        string input,
        TaskListQuery context,
        string? profile,
        FacetCaptureOptions options,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(options);
        FacetCaptureOptions frozen = options.Freeze() with
        {
            FeedbackLease = options.FeedbackLease ?? CaptureFeedbackLease(),
        };
        return RunLocalAsync(
            () =>
            {
                if (profile is not null && profile != SelectedProfileId)
                {
                    throw new ArgumentException(
                        "Return to this capture's original workspace before previewing it."
                    );
                }
                ParsedQuickCapture parsed = QuickCaptureParser.ParseWorkspace(
                    input ?? string.Empty,
                    CurrentLocalDate(),
                    _time.LocalTimeZone.Id,
                    _snapshot.Projects,
                    _snapshot.Sections,
                    _snapshot.Labels,
                    context: context,
                    options: frozen
                );
                return new FacetPreparedCapture(
                    profile ?? SelectedProfileId,
                    _feedbackSessionId,
                    Interlocked.Read(ref _feedbackGeneration),
                    parsed.Preview,
                    parsed.Description,
                    frozen
                );
            },
            cancellationToken
        );
    }

    /// <inheritdoc />
    public async Task SubmitPreparedCaptureAsync(
        FacetPreparedCapture capture,
        Action<string> admitted,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(capture);
        ArgumentNullException.ThrowIfNull(admitted);
        await RunLocalAsync(
                () =>
                {
                    if (
                        capture.Session != _feedbackSessionId
                        || capture.Generation != Interlocked.Read(ref _feedbackGeneration)
                    )
                    {
                        throw new ArgumentException(
                            "This prepared capture belongs to an older session. Preview it again."
                        );
                    }
                    if (capture.AdmittedActionId is string existingId)
                    {
                        throw new ArgumentException(
                            $"This capture was already submitted as {existingId}."
                        );
                    }
                    if (string.IsNullOrWhiteSpace(capture.Preview.Title))
                        throw new ArgumentException("Add a task title.");

                    string mutationId = EnqueueTaskFromPreviewUnlocked(
                        capture.Preview,
                        capture.Body,
                        capture.Options.FeedbackLease
                    );
                    capture.RecordAdmission(mutationId);
                    admitted(mutationId);
                    CompleteLocalMutationUnlocked();
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
    }

    /// <inheritdoc />
    public Task AddAsync(
        string input,
        TaskListQuery context,
        CancellationToken cancellationToken = default
    ) =>
        AddDetailedCaptureAsync(
            input,
            context,
            SelectedProfileId,
            new(),
            _ => { },
            cancellationToken
        );

    /// <inheritdoc />
    public Task AddCaptureAsync(
        string input,
        TaskListQuery context,
        string? profile,
        Action<string> actionAdmitted,
        CancellationToken cancellationToken = default
    ) => AddDetailedCaptureAsync(input, context, profile, new(), actionAdmitted, cancellationToken);

    /// <inheritdoc />
    public async Task AddDetailedCaptureAsync(
        string input,
        TaskListQuery context,
        string? profile,
        FacetCaptureOptions options,
        Action<string> admitted,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(admitted);
        FacetFeedbackLease? lease = options.FeedbackLease ?? CaptureFeedbackLease();
        await RunLocalAsync(
                () =>
                {
                    if (profile is not null && profile != SelectedProfileId)
                    {
                        throw new ArgumentException(
                            "The capture's owning workspace changed before submission."
                        );
                    }
                    ParsedQuickCapture parsed = QuickCaptureParser.ParseWorkspace(
                        input ?? string.Empty,
                        CurrentLocalDate(),
                        _time.LocalTimeZone.Id,
                        _snapshot.Projects,
                        _snapshot.Sections,
                        _snapshot.Labels,
                        context: context,
                        options: options
                    );
                    if (string.IsNullOrWhiteSpace(parsed.Preview.Title))
                        throw new FacetValidationException("Add a task title.");

                    string mutationId = EnqueueTaskFromPreviewUnlocked(
                        parsed.Preview,
                        parsed.Description,
                        lease
                    );
                    admitted(mutationId);
                    CompleteLocalMutationUnlocked();
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
    }

    /// <inheritdoc />
    public async Task UpdateTaskAsync(
        TaskEditInput input,
        CancellationToken cancellationToken = default
    )
    {
        _ = await SaveTaskEditAsync(input, null, cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public Task<TaskItem> SaveTaskEditAsync(
        TaskEditInput input,
        CancellationToken cancellationToken = default
    ) => SaveTaskEditAsync(input, null, cancellationToken);

    /// <summary>Applies an atomic task edit (including nullable <c>""</c> clears) and returns the updated projection.</summary>
    public async Task<TaskItem> SaveTaskEditAsync(
        TaskEditInput input,
        Action<string>? actionAdmitted,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(input);
        FacetFeedbackLease? lease = CaptureFeedbackLease();
        TaskItem result = await RunLocalAsync(
                () =>
                {
                    string title = input.Title.Trim();
                    if (title.Length == 0)
                        throw new FacetValidationException("A task title is required.");

                    ProtocolTask existing = RequireProtocolTask(input.Id);
                    DateTimeOffset now = _time.GetUtcNow();
                    List<QueuedCommand> commands = [];

                    string? targetProjectId = ResolveProjectUpdate(input, existing, commands);
                    IReadOnlyList<string>? targetLabelIds = ResolveLabelsUpdate(
                        input,
                        existing,
                        commands
                    );

                    (
                        string? dueDatePatch,
                        string? dueDatetimePatch,
                        string? dueTimezonePatch,
                        string? dueStringPatch
                    ) = ComputeDuePatches(input, existing);

                    string? desiredRule = NullIfBlank(input.Recurrence);
                    string? recurrencePatch = string.Equals(
                        desiredRule,
                        existing.RecurrenceRule,
                        StringComparison.Ordinal
                    )
                        ? null
                        : (desiredRule ?? string.Empty);

                    string desiredDetails = input.Details ?? string.Empty;
                    string? descriptionPatch = string.Equals(
                        desiredDetails,
                        existing.Description,
                        StringComparison.Ordinal
                    )
                        ? null
                        : desiredDetails;

                    Priority desiredPriority = QuickCaptureParser.ParseProtocolPriority(
                        input.Priority
                    );
                    Priority? priorityPatch =
                        desiredPriority == existing.Priority ? null : desiredPriority;

                    string? resolvedInputSection = ResolveOptionalInputIdUnlocked(input.SectionId);
                    string? sectionPatch = resolvedInputSection is null
                        ? null
                        : (
                            string.Equals(
                                NullIfBlank(resolvedInputSection),
                                existing.SectionId,
                                StringComparison.Ordinal
                            )
                                ? null
                                : resolvedInputSection
                        );

                    string? resolvedInputParent = ResolveOptionalInputIdUnlocked(input.ParentId);
                    string? parentPatch = resolvedInputParent is null
                        ? null
                        : (
                            string.Equals(
                                NullIfBlank(resolvedInputParent),
                                existing.ParentId,
                                StringComparison.Ordinal
                            )
                                ? null
                                : resolvedInputParent
                        );

                    string updateUuid = NewUuid();
                    List<ProtocolTask> undoOriginals = [existing];

                    bool projectChanged = targetProjectId is not null;
                    if (projectChanged)
                    {
                        string? destinationSection = ResolveDestinationSectionUnlocked(
                            targetProjectId!,
                            resolvedInputSection
                        );
                        string? destinationParent = resolvedInputParent is null
                            ? null
                            : NullIfBlank(resolvedInputParent);
                        double destinationOrder = input.ChildOrder ?? existing.ChildOrder;
                        (List<ProtocolTask> movedTasks, List<TaskMoveEntry> moveEntries) =
                            BuildTaskMoveBatchUnlocked(
                                [existing],
                                targetProjectId!,
                                destinationSection,
                                destinationParent,
                                destinationOrder,
                                overrideParent: true
                            );
                        undoOriginals = movedTasks;
                        commands.Add(
                            new QueuedCommand(
                                Uuid: NewUuid(),
                                TempId: null,
                                Command: new SyncCommand.TaskMove(new TaskMoveArgs(moveEntries))
                            )
                        );
                    }

                    string? titlePatch = string.Equals(
                        title,
                        existing.Title,
                        StringComparison.Ordinal
                    )
                        ? null
                        : title;
                    bool hasTaskUpdateFields =
                        titlePatch is not null
                        || descriptionPatch is not null
                        || priorityPatch is not null
                        || (
                            !projectChanged
                            && (
                                sectionPatch is not null
                                || parentPatch is not null
                                || input.ChildOrder is not null
                            )
                        )
                        || dueDatePatch is not null
                        || dueDatetimePatch is not null
                        || dueTimezonePatch is not null
                        || dueStringPatch is not null
                        || recurrencePatch is not null
                        || targetLabelIds is not null;

                    if (hasTaskUpdateFields || !projectChanged)
                    {
                        commands.Add(
                            new QueuedCommand(
                                Uuid: updateUuid,
                                TempId: null,
                                Command: new SyncCommand.TaskUpdate(
                                    new TaskUpdateArgs(
                                        Id: existing.Id,
                                        Title: titlePatch,
                                        Description: descriptionPatch,
                                        Priority: priorityPatch,
                                        ProjectId: null,
                                        SectionId: projectChanged ? null : sectionPatch,
                                        ParentId: projectChanged ? null : parentPatch,
                                        ChildOrder: projectChanged ? null : input.ChildOrder,
                                        DueDate: dueDatePatch,
                                        DueDatetime: dueDatetimePatch,
                                        DueTimezone: dueTimezonePatch,
                                        DueString: dueStringPatch,
                                        RecurrenceRule: recurrencePatch,
                                        LabelIds: targetLabelIds
                                    )
                                )
                            )
                        );
                    }

                    bool wantCompleted = string.Equals(
                        input.Status,
                        "done",
                        StringComparison.OrdinalIgnoreCase
                    );
                    if (wantCompleted != existing.Completed)
                    {
                        commands.Add(
                            new QueuedCommand(
                                Uuid: NewUuid(),
                                TempId: null,
                                Command: wantCompleted
                                    ? new SyncCommand.TaskComplete(
                                        new TaskCompleteArgs(
                                            existing.Id,
                                            now.ToString("O", CultureInfo.InvariantCulture)
                                        )
                                    )
                                    : new SyncCommand.TaskUncomplete(
                                        new TaskUncompleteArgs(existing.Id)
                                    )
                            )
                        );
                    }

                    RecordUndoSnapshot(updateUuid, undoOriginals);
                    _snapshot = _cache.EnqueueAndApply(commands, now);
                    actionAdmitted?.Invoke(updateUuid);
                    CompleteLocalMutationUnlocked();
                    EmitFeedback(updateUuid, "saved", lease, [existing.Id]);

                    return State.AllTasks.FirstOrDefault(t => t.Id == existing.Id)
                        ?? State.AllTasks.First(t => t.Title == title);
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
        return result;
    }

    /// <inheritdoc />
    public Task DeleteTaskAsync(string taskId, CancellationToken cancellationToken = default) =>
        DeleteTasksAsync([taskId], cancellationToken);

    /// <inheritdoc />
    public async Task DeleteTasksAsync(
        IReadOnlyList<string> taskIds,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(taskIds);
        FacetFeedbackLease? lease = CaptureFeedbackLease();
        bool mutated = await RunLocalAsync(
                () =>
                {
                    List<ProtocolTask> originals = ResolveDistinctTasksUnlocked(taskIds);
                    if (originals.Count == 0)
                        return false;
                    QueuedCommand[] commands = originals
                        .Select(task => new QueuedCommand(
                            NewUuid(),
                            null,
                            new SyncCommand.TaskDelete(new TaskDeleteArgs(task.Id))
                        ))
                        .ToArray();
                    string receiptId = commands[0].Uuid;
                    RecordUndoSnapshot(receiptId, originals, wasDeleted: true);
                    _snapshot = _cache.EnqueueAndApply(commands, _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                    EmitFeedback(
                        receiptId,
                        "deleted",
                        lease,
                        originals.Select(t => t.Id).ToArray()
                    );
                    return true;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        if (mutated)
            SignalMutationSync();
    }

    /// <summary>Moves one or more tasks (and their subtasks) to a target project, optional section, parent, and child order via <c>task_move</c>.</summary>
    public async Task MoveTasksAsync(
        IReadOnlyList<string> taskIds,
        string targetProjectId,
        string? targetSectionId = null,
        string? targetParentId = null,
        double? childOrder = null,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(taskIds);
        ArgumentException.ThrowIfNullOrWhiteSpace(targetProjectId);
        FacetFeedbackLease? lease = CaptureFeedbackLease();
        bool mutated = await RunLocalAsync(
                () =>
                {
                    List<ProtocolTask> roots = ResolveDistinctTasksUnlocked(taskIds);
                    if (roots.Count == 0)
                        return false;

                    string resolvedProjectId = ResolveIdUnlocked(targetProjectId.Trim());
                    string? resolvedSectionId = ResolveDestinationSectionUnlocked(
                        resolvedProjectId,
                        ResolveOptionalInputIdUnlocked(targetSectionId)
                    );
                    string? resolvedParentId = NullIfBlank(
                        ResolveOptionalInputIdUnlocked(targetParentId)
                    );

                    double baseOrder = childOrder
                        ?? (
                            _snapshot.Tasks.Count == 0
                                ? 1
                                : _snapshot.Tasks.Max(t => t.ChildOrder) + 1
                        );
                    (List<ProtocolTask> movedTasks, List<TaskMoveEntry> entries) =
                        BuildTaskMoveBatchUnlocked(
                            roots,
                            resolvedProjectId,
                            resolvedSectionId,
                            resolvedParentId,
                            baseOrder,
                            overrideParent: targetParentId is not null
                        );

                    string uuid = NewUuid();
                    RecordUndoSnapshot(uuid, movedTasks, kind: UndoBatchKind.Move);
                    QueuedCommand command = new(
                        uuid,
                        null,
                        new SyncCommand.TaskMove(new TaskMoveArgs(entries))
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                    EmitFeedback(uuid, "moved", lease, movedTasks.Select(t => t.Id).ToArray());
                    return true;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        if (mutated)
            SignalMutationSync();
    }

    /// <inheritdoc />
    public Task SetStatusAsync(
        string taskId,
        string status,
        CancellationToken cancellationToken = default
    ) => MoveTaskToBoardColumnAsync(taskId, status, null, cancellationToken);

    /// <summary>Moves a task across Todoist-style Board columns (section columns via <c>task_move</c>, priority columns via <c>task_update</c>).</summary>
    public async Task MoveTaskToBoardColumnAsync(
        string taskId,
        string columnValue,
        double? childOrder = null,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(taskId);
        ArgumentNullException.ThrowIfNull(columnValue);

        if (
            columnValue.Equals("done", StringComparison.OrdinalIgnoreCase)
            || columnValue.Equals("completed", StringComparison.OrdinalIgnoreCase)
        )
        {
            await SetCompletionAsync(taskId, completed: true, cancellationToken)
                .ConfigureAwait(false);
            return;
        }
        if (columnValue.Equals("open", StringComparison.OrdinalIgnoreCase))
        {
            await SetCompletionAsync(taskId, completed: false, cancellationToken)
                .ConfigureAwait(false);
            return;
        }

        await RunLocalAsync(
                () =>
                {
                    ProtocolTask existing = RequireProtocolTask(taskId);
                    double order = childOrder
                        ?? (
                            _snapshot.Tasks.Count == 0
                                ? 1
                                : _snapshot.Tasks.Max(t => t.ChildOrder) + 1
                        );
                    string resolvedColumn = ResolveIdUnlocked(columnValue);

                    QueuedCommand command;
                    if (
                        resolvedColumn.Length == 0
                        || resolvedColumn.Equals(
                            NoSectionColumnValue,
                            StringComparison.OrdinalIgnoreCase
                        )
                    )
                    {
                        (List<ProtocolTask> movedTasks, List<TaskMoveEntry> entries) =
                            BuildTaskMoveBatchUnlocked(
                                [existing],
                                existing.ProjectId,
                                destinationSectionId: null,
                                destinationParentId: existing.ParentId,
                                baseOrder: order,
                                overrideParent: false
                            );
                        string uuid = NewUuid();
                        RecordUndoSnapshot(uuid, movedTasks, kind: UndoBatchKind.Move);
                        command = new QueuedCommand(
                            uuid,
                            null,
                            new SyncCommand.TaskMove(new TaskMoveArgs(entries))
                        );
                    }
                    else if (
                        _snapshot.Sections.FirstOrDefault(s =>
                            !s.IsDeleted && s.Id == resolvedColumn
                        )
                        is Section targetSection
                    )
                    {
                        bool crossProject = !string.Equals(
                            targetSection.ProjectId,
                            existing.ProjectId,
                            StringComparison.Ordinal
                        );
                        (List<ProtocolTask> movedTasks, List<TaskMoveEntry> entries) =
                            BuildTaskMoveBatchUnlocked(
                                [existing],
                                targetSection.ProjectId,
                                destinationSectionId: targetSection.Id,
                                destinationParentId: crossProject ? null : existing.ParentId,
                                baseOrder: order,
                                overrideParent: crossProject
                            );
                        string uuid = NewUuid();
                        RecordUndoSnapshot(uuid, movedTasks, kind: UndoBatchKind.Move);
                        command = new QueuedCommand(
                            uuid,
                            null,
                            new SyncCommand.TaskMove(new TaskMoveArgs(entries))
                        );
                    }
                    else
                    {
                        Priority priority = QuickCaptureParser.ParseProtocolPriority(
                            resolvedColumn
                        );
                        string uuid = NewUuid();
                        RecordUndoSnapshot(uuid, [existing]);
                        command = new QueuedCommand(
                            uuid,
                            null,
                            new SyncCommand.TaskUpdate(
                                new TaskUpdateArgs(
                                    Id: existing.Id,
                                    Priority: priority,
                                    ChildOrder: order
                                )
                            )
                        );
                    }

                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
    }

    /// <inheritdoc />
    public async Task SetCompletionAsync(
        string taskId,
        bool completed,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(taskId);
        FacetFeedbackLease? lease = CaptureFeedbackLease();
        await RunLocalAsync(
                () =>
                {
                    ProtocolTask existing = RequireProtocolTask(taskId);
                    DateTimeOffset now = _time.GetUtcNow();
                    string uuid = NewUuid();

                    RecordUndoSnapshot(uuid, [existing]);
                    QueuedCommand command = new(
                        Uuid: uuid,
                        TempId: null,
                        Command: completed
                            ? new SyncCommand.TaskComplete(
                                new TaskCompleteArgs(
                                    existing.Id,
                                    now.ToString("O", CultureInfo.InvariantCulture)
                                )
                            )
                            : new SyncCommand.TaskUncomplete(new TaskUncompleteArgs(existing.Id))
                    );

                    _snapshot = _cache.EnqueueAndApply([command], now);
                    CompleteLocalMutationUnlocked();
                    EmitFeedback(uuid, completed ? "completed" : "reopened", lease, [existing.Id]);
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
    }

    /// <inheritdoc />
    public async Task CompleteTasksAsync(
        IReadOnlyList<string> taskIds,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(taskIds);
        FacetFeedbackLease? lease = CaptureFeedbackLease();
        bool mutated = await RunLocalAsync(
                () =>
                {
                    List<ProtocolTask> originals = ResolveDistinctTasksUnlocked(taskIds);
                    if (originals.Count == 0)
                        return false;

                    DateTimeOffset now = _time.GetUtcNow();
                    string iso = now.ToString("O", CultureInfo.InvariantCulture);
                    QueuedCommand[] commands = originals
                        .Select(task => new QueuedCommand(
                            NewUuid(),
                            null,
                            new SyncCommand.TaskComplete(new TaskCompleteArgs(task.Id, iso))
                        ))
                        .ToArray();

                    string receiptId = commands[0].Uuid;
                    RecordUndoSnapshot(receiptId, originals);
                    _snapshot = _cache.EnqueueAndApply(commands, now);
                    CompleteLocalMutationUnlocked();
                    EmitFeedback(
                        receiptId,
                        "completed",
                        lease,
                        originals.Select(t => t.Id).ToArray()
                    );
                    return true;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        if (mutated)
            SignalMutationSync();
    }

    /// <inheritdoc />
    public async Task UndoCompletionAsync(CancellationToken cancellationToken = default)
    {
        FacetFeedbackLease? lease = CaptureFeedbackLease();
        bool mutated = await RunLocalAsync(
                () =>
                {
                    if (_undoStack.Count == 0)
                        throw new InvalidOperationException("No action is available to undo.");

                    UndoBatchEntry entry = _undoStack[^1];
                    _undoStack.RemoveAt(_undoStack.Count - 1);

                    DateTimeOffset now = _time.GetUtcNow();
                    List<QueuedCommand> commands = [];
                    List<string> affected = [];

                    if (entry.Kind == UndoBatchKind.Move)
                    {
                        List<TaskMoveEntry> restoreMoves = [];
                        foreach (UndoTaskState item in entry.Tasks)
                        {
                            string resolvedId = ResolveIdUnlocked(item.TaskId);
                            ProtocolTask? current = _snapshot.Tasks.FirstOrDefault(t =>
                                t.Id == resolvedId && !t.IsDeleted
                            );
                            if (current is null)
                                continue;
                            affected.Add(current.Id);
                            restoreMoves.Add(
                                new TaskMoveEntry(
                                    Id: current.Id,
                                    ProjectId: ResolveIdUnlocked(item.Snapshot.ProjectId),
                                    SectionId: item.Snapshot.SectionId is null
                                        ? null
                                        : ResolveIdUnlocked(item.Snapshot.SectionId),
                                    ParentId: item.Snapshot.ParentId is null
                                        ? null
                                        : ResolveIdUnlocked(item.Snapshot.ParentId),
                                    ChildOrder: item.Snapshot.ChildOrder
                                )
                            );
                        }
                        if (restoreMoves.Count > 0)
                        {
                            commands.Add(
                                new QueuedCommand(
                                    NewUuid(),
                                    null,
                                    new SyncCommand.TaskMove(new TaskMoveArgs(restoreMoves))
                                )
                            );
                        }
                    }
                    else if (entry.Kind == UndoBatchKind.Reschedule)
                    {
                        List<TaskScheduleEntry> restoreSchedules = [];
                        foreach (UndoTaskState item in entry.Tasks)
                        {
                            string resolvedId = ResolveIdUnlocked(item.TaskId);
                            ProtocolTask? current = _snapshot.Tasks.FirstOrDefault(t =>
                                t.Id == resolvedId && !t.IsDeleted
                            );
                            if (current is null)
                                continue;
                            affected.Add(current.Id);
                            ProtocolTask original = item.Snapshot;
                            restoreSchedules.Add(
                                new TaskScheduleEntry(
                                    Id: current.Id,
                                    DueDate: DiffNullableField(original.DueDate, current.DueDate),
                                    DueDatetime: DiffNullableField(
                                        original.DueDatetime,
                                        current.DueDatetime
                                    ),
                                    DueTimezone: DiffNullableField(
                                        original.DueTimezone,
                                        current.DueTimezone
                                    ),
                                    DueString: DiffNullableField(
                                        original.DueString,
                                        current.DueString
                                    )
                                )
                            );
                        }
                        if (restoreSchedules.Count > 0)
                        {
                            commands.Add(
                                new QueuedCommand(
                                    NewUuid(),
                                    null,
                                    new SyncCommand.TaskReschedule(
                                        new TaskRescheduleArgs(restoreSchedules)
                                    )
                                )
                            );
                        }
                    }
                    else
                    {
                        List<TaskMoveEntry> hierarchyRestores = [];
                        foreach (UndoTaskState item in entry.Tasks)
                        {
                            string resolvedId = ResolveIdUnlocked(item.TaskId);
                            ProtocolTask original = item.Snapshot;
                            if (item.WasDeleted)
                            {
                                affected.Add(resolvedId);
                                commands.Add(
                                    new QueuedCommand(
                                        NewUuid(),
                                        null,
                                        new SyncCommand.TaskUpdate(
                                            new TaskUpdateArgs(
                                                Id: resolvedId,
                                                Title: original.Title,
                                                Description: original.Description,
                                                Priority: original.Priority,
                                                ProjectId: ResolveIdUnlocked(original.ProjectId),
                                                SectionId: original.SectionId is null
                                                    ? string.Empty
                                                    : ResolveIdUnlocked(original.SectionId),
                                                ParentId: original.ParentId is null
                                                    ? string.Empty
                                                    : ResolveIdUnlocked(original.ParentId),
                                                ChildOrder: original.ChildOrder,
                                                DueDate: original.DueDate,
                                                DueDatetime: original.DueDatetime,
                                                DueTimezone: original.DueTimezone,
                                                DueString: original.DueString,
                                                RecurrenceRule: original.RecurrenceRule,
                                                LabelIds: original
                                                    .LabelIds.Select(ResolveIdUnlocked)
                                                    .ToArray(),
                                                Deadline: original.Deadline,
                                                RecurrenceBasis: original.RecurrenceBasis,
                                                RestoreDeleted: true
                                            )
                                        )
                                    )
                                );
                                if (original.Completed)
                                {
                                    commands.Add(
                                        new QueuedCommand(
                                            NewUuid(),
                                            null,
                                            new SyncCommand.TaskComplete(
                                                new TaskCompleteArgs(
                                                    resolvedId,
                                                    original.CompletedAt
                                                )
                                            )
                                        )
                                    );
                                }
                                continue;
                            }

                            ProtocolTask? current = _snapshot.Tasks.FirstOrDefault(t =>
                                t.Id == resolvedId && !t.IsDeleted
                            );
                            if (current is null)
                                continue;

                            affected.Add(current.Id);
                            string origProject = ResolveIdUnlocked(original.ProjectId);
                            string? origSection = original.SectionId is null
                                ? null
                                : ResolveIdUnlocked(original.SectionId);
                            string? origParent = original.ParentId is null
                                ? null
                                : ResolveIdUnlocked(original.ParentId);

                            bool placementChanged =
                                !string.Equals(
                                    origProject,
                                    current.ProjectId,
                                    StringComparison.Ordinal
                                )
                                || !string.Equals(
                                    origSection,
                                    current.SectionId,
                                    StringComparison.Ordinal
                                )
                                || !string.Equals(
                                    origParent,
                                    current.ParentId,
                                    StringComparison.Ordinal
                                );
                            if (placementChanged)
                            {
                                hierarchyRestores.Add(
                                    new TaskMoveEntry(
                                        Id: current.Id,
                                        ProjectId: origProject,
                                        SectionId: origSection,
                                        ParentId: origParent,
                                        ChildOrder: original.ChildOrder
                                    )
                                );
                            }

                            if (original.Completed != current.Completed)
                            {
                                commands.Add(
                                    new QueuedCommand(
                                        NewUuid(),
                                        null,
                                        original.Completed
                                            ? new SyncCommand.TaskComplete(
                                                new TaskCompleteArgs(
                                                    current.Id,
                                                    original.CompletedAt
                                                )
                                            )
                                            : new SyncCommand.TaskUncomplete(
                                                new TaskUncompleteArgs(current.Id)
                                            )
                                    )
                                );
                            }

                            TaskUpdateArgs? restoreArgs = BuildUndoUpdateArgs(
                                current,
                                original,
                                placementHandledByMove: placementChanged
                            );
                            if (restoreArgs is not null)
                            {
                                commands.Add(
                                    new QueuedCommand(
                                        NewUuid(),
                                        null,
                                        new SyncCommand.TaskUpdate(restoreArgs)
                                    )
                                );
                            }
                        }

                        if (hierarchyRestores.Count > 0)
                        {
                            commands.Insert(
                                0,
                                new QueuedCommand(
                                    NewUuid(),
                                    null,
                                    new SyncCommand.TaskMove(new TaskMoveArgs(hierarchyRestores))
                                )
                            );
                        }
                    }

                    if (commands.Count > 0)
                    {
                        _snapshot = _cache.EnqueueAndApply(commands, now);
                        CompleteLocalMutationUnlocked();
                        EmitFeedback(commands[0].Uuid, "undone", lease, affected);
                        return true;
                    }

                    PublishSnapshot(_syncState, _userFacingError);
                    return false;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        if (mutated)
            SignalMutationSync();
    }

    /// <inheritdoc />
    public async Task ScheduleTasksAsync(
        IReadOnlyList<string> taskIds,
        string? scheduled,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(taskIds);
        string patch = string.IsNullOrWhiteSpace(scheduled) ? string.Empty : scheduled.Trim();
        if (patch.Length > 0 && !RecurrenceCodec.TryParseCivilDate(patch, out _))
            throw new FacetValidationException("Schedule date must be YYYY-MM-DD.");

        FacetFeedbackLease? lease = CaptureFeedbackLease();
        bool mutated = await RunLocalAsync(
                () =>
                {
                    List<ProtocolTask> originals = ResolveDistinctTasksUnlocked(taskIds);
                    if (originals.Count == 0)
                        return false;

                    List<TaskScheduleEntry> entries = [];
                    foreach (ProtocolTask existing in originals)
                    {
                        if (patch.Length == 0)
                        {
                            entries.Add(
                                new TaskScheduleEntry(
                                    Id: existing.Id,
                                    DueDate: string.Empty,
                                    DueDatetime: existing.DueDatetime is not null
                                        ? string.Empty
                                        : null,
                                    DueTimezone: existing.DueTimezone is not null
                                        ? string.Empty
                                        : null,
                                    DueString: existing.DueString is not null ? string.Empty : null
                                )
                            );
                        }
                        else
                        {
                            string? rebasedDatetime = RebaseDueDatetime(
                                existing.DueDatetime,
                                existing.DueTimezone,
                                patch
                            );
                            entries.Add(
                                new TaskScheduleEntry(
                                    Id: existing.Id,
                                    DueDate: patch,
                                    DueDatetime: rebasedDatetime
                                )
                            );
                        }
                    }

                    if (entries.Count == 0)
                        return false;

                    string uuid = NewUuid();
                    RecordUndoSnapshot(uuid, originals, kind: UndoBatchKind.Reschedule);
                    QueuedCommand command = new(
                        uuid,
                        null,
                        new SyncCommand.TaskReschedule(new TaskRescheduleArgs(entries))
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                    EmitFeedback(uuid, "rescheduled", lease, originals.Select(t => t.Id).ToArray());
                    return true;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        if (mutated)
            SignalMutationSync();
    }

    /// <inheritdoc />
    public async Task PrioritizeTasksAsync(
        IReadOnlyList<string> taskIds,
        string priority,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(taskIds);
        Priority parsed = QuickCaptureParser.ParseProtocolPriority(priority);
        bool mutated = await RunLocalAsync(
                () =>
                {
                    List<ProtocolTask> originals = ResolveDistinctTasksUnlocked(taskIds);
                    if (originals.Count == 0)
                        return false;
                    QueuedCommand[] commands = originals
                        .Select(existing => new QueuedCommand(
                            NewUuid(),
                            null,
                            new SyncCommand.TaskUpdate(
                                new TaskUpdateArgs(Id: existing.Id, Priority: parsed)
                            )
                        ))
                        .ToArray();
                    RecordUndoSnapshot(commands[0].Uuid, originals);
                    _snapshot = _cache.EnqueueAndApply(commands, _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                    return true;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        if (mutated)
            SignalMutationSync();
    }

    /// <summary>Creates a new project optimistically and queues <c>project_add</c>.</summary>
    public async Task<string> CreateProjectAsync(
        string name,
        string? color = null,
        bool isFavorite = false,
        CancellationToken cancellationToken = default
    )
    {
        if (string.IsNullOrWhiteSpace(name))
            throw new FacetValidationException("Enter a project name.");
        string trimmed = name.Trim();
        string id = await RunLocalAsync(
                () =>
                {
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
                                ChildOrder: _snapshot.Projects.Count,
                                IsFavorite: isFavorite
                            )
                        )
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                    return _snapshot
                        .Projects.First(p =>
                            !p.IsDeleted && string.Equals(p.Name, trimmed, StringComparison.Ordinal)
                        )
                        .Id;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
        return id;
    }

    /// <summary>Creates a new section within a project optimistically and queues <c>section_add</c>.</summary>
    public async Task<string> CreateSectionAsync(
        string projectId,
        string name,
        double? sectionOrder = null,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(projectId);
        if (string.IsNullOrWhiteSpace(name))
            throw new FacetValidationException("Enter a section name.");
        string trimmed = name.Trim();
        string id = await RunLocalAsync(
                () =>
                {
                    string resolvedProjectId = ResolveIdUnlocked(projectId.Trim());
                    string tempId = NewTempId("sec");
                    QueuedCommand command = new(
                        NewUuid(),
                        tempId,
                        new SyncCommand.SectionAdd(
                            new SectionAddArgs(
                                ProjectId: resolvedProjectId,
                                Name: trimmed,
                                SectionOrder: sectionOrder
                                    ?? _snapshot.Sections.Count(s =>
                                        s.ProjectId == resolvedProjectId
                                    )
                            )
                        )
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                    return _snapshot
                        .Sections.First(s =>
                            !s.IsDeleted
                            && s.ProjectId == resolvedProjectId
                            && string.Equals(s.Name, trimmed, StringComparison.Ordinal)
                        )
                        .Id;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
        return id;
    }

    /// <summary>Creates a new label optimistically and queues <c>label_add</c>.</summary>
    public async Task<string> CreateLabelAsync(
        string name,
        string? color = null,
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
                                ItemOrder: _snapshot.Labels.Count
                            )
                        )
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                    return _snapshot
                        .Labels.First(l =>
                            !l.IsDeleted && string.Equals(l.Name, trimmed, StringComparison.Ordinal)
                        )
                        .Id;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
        return id;
    }

    /// <inheritdoc />
    public async Task<SavedViewDefinition> CreateSavedViewAsync(
        string name,
        string symbol,
        string tint,
        bool favorite,
        TaskListQuery query,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(query);
        string trimmed = name?.Trim() ?? string.Empty;
        if (trimmed.Length == 0)
            throw new FacetValidationException("Enter a saved-view name.");

        SavedViewDefinition created = await RunLocalAsync(
                () =>
                {
                    string tempId = NewTempId("flt");
                    string serializedQuery = FormatQueryAsDsl(query);
                    SavedViewPreferences prefs = new(
                        Sort: query.Sort,
                        Descending: query.Descending,
                        Group: query.Group,
                        Symbol: string.IsNullOrWhiteSpace(symbol) ? "Filter" : symbol.Trim()
                    );
                    QueuedCommand command = new(
                        NewUuid(),
                        tempId,
                        new SyncCommand.FilterAdd(
                            new FilterAddArgs(
                                Name: trimmed,
                                Query: serializedQuery,
                                Color: string.IsNullOrWhiteSpace(tint)
                                    ? FacetSqliteCache.DefaultSwatchColor
                                    : tint.Trim(),
                                ItemOrder: _snapshot.Filters.Count(f => !f.IsDeleted),
                                IsFavorite: favorite
                            )
                        )
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    _snapshot = _cache.SetSavedViewPreferences(tempId, prefs);
                    CompleteLocalMutationUnlocked();
                    return State.SavedViews.FirstOrDefault(v => v.Id == tempId)
                        ?? State.SavedViews.Last(v => v.Name == trimmed);
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
        return created;
    }

    /// <inheritdoc />
    public async Task UpdateSavedViewAsync(
        SavedViewDefinition view,
        CancellationToken cancellationToken = default
    )
    {
        ArgumentNullException.ThrowIfNull(view);
        if (string.IsNullOrWhiteSpace(view.Name))
            throw new FacetValidationException("Enter a saved-view name.");
        await RunLocalAsync(
                () =>
                {
                    Filter existing = RequireFilter(view.Id);
                    bool hasSort = TryParseSortDocument(
                        view.SortJson,
                        out SavedViewSortDocument? sortDoc
                    );
                    bool isLegacy = TryParseLegacyFilterQuery(
                        view.FilterJson,
                        out SavedFilterPayload? legacy
                    );
                    TaskSortChoice sort = hasSort
                        ? sortDoc!.Sort
                        : (isLegacy ? legacy!.Query.Sort : TaskSortChoice.AsSynchronized);
                    bool descending = hasSort
                        ? sortDoc!.Descending
                        : (isLegacy && legacy!.Query.Descending);
                    string normalizedSymbol = string.IsNullOrWhiteSpace(view.Symbol)
                        ? "Filter"
                        : view.Symbol.Trim();
                    SavedViewPreferences prefs = new(
                        sort,
                        descending,
                        view.Group,
                        normalizedSymbol
                    );
                    string queryPayload = isLegacy
                        ? SerializeSavedFilterPayload(
                            legacy!.Query with
                            {
                                Sort = sort,
                                Descending = descending,
                                Group = view.Group,
                            },
                            normalizedSymbol,
                            view.Tint
                        )
                        : view.FilterJson;
                    QueuedCommand command = new(
                        NewUuid(),
                        null,
                        new SyncCommand.FilterUpdate(
                            new FilterUpdateArgs(
                                Id: existing.Id,
                                Name: view.Name.Trim(),
                                Query: queryPayload,
                                Color: view.Tint,
                                ItemOrder: view.Order,
                                IsFavorite: view.IsFavorite
                            )
                        )
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    _snapshot = _cache.SetSavedViewPreferences(existing.Id, prefs);
                    CompleteLocalMutationUnlocked();
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
    }

    /// <inheritdoc />
    public async Task<SavedViewDefinition> DuplicateSavedViewAsync(
        string viewId,
        CancellationToken cancellationToken = default
    )
    {
        SavedViewDefinition copy = await RunLocalAsync(
                () =>
                {
                    Filter source = RequireFilter(viewId);
                    _ = _snapshot.SavedViewPreferences.TryGetValue(
                        source.Id,
                        out SavedViewPreferences? sourcePrefs
                    );
                    string copyName = $"{source.Name} copy";
                    string tempId = NewTempId("flt");
                    QueuedCommand command = new(
                        NewUuid(),
                        tempId,
                        new SyncCommand.FilterAdd(
                            new FilterAddArgs(
                                Name: copyName,
                                Query: source.Query,
                                Color: source.Color,
                                ItemOrder: _snapshot.Filters.Count(f => !f.IsDeleted),
                                IsFavorite: source.IsFavorite
                            )
                        )
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    if (sourcePrefs is not null)
                        _snapshot = _cache.SetSavedViewPreferences(tempId, sourcePrefs);
                    CompleteLocalMutationUnlocked();
                    return State.SavedViews.FirstOrDefault(v => v.Id == tempId)
                        ?? State.SavedViews.Last(v => v.Name == copyName);
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
        return copy;
    }

    /// <inheritdoc />
    public async Task DeleteSavedViewAsync(
        string viewId,
        CancellationToken cancellationToken = default
    )
    {
        await RunLocalAsync(
                () =>
                {
                    Filter existing = RequireFilter(viewId);
                    QueuedCommand command = new(
                        NewUuid(),
                        null,
                        new SyncCommand.FilterDelete(new FilterDeleteArgs(existing.Id))
                    );
                    _snapshot = _cache.EnqueueAndApply([command], _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
    }

    /// <inheritdoc />
    public async Task MoveSavedViewAsync(
        string viewId,
        int index,
        CancellationToken cancellationToken = default
    )
    {
        bool mutated = await RunLocalAsync(
                () =>
                {
                    string resolvedId = ResolveIdUnlocked(viewId);
                    List<Filter> ordered = _snapshot
                        .Filters.Where(f => !f.IsDeleted)
                        .OrderBy(f => f.ItemOrder)
                        .ToList();
                    int currentIdx = ordered.FindIndex(f => f.Id == resolvedId);
                    if (currentIdx < 0)
                        throw new ArgumentException("Unknown saved view.", nameof(viewId));

                    Filter moving = ordered[currentIdx];
                    ordered.RemoveAt(currentIdx);
                    int clamped = Math.Clamp(index, 0, ordered.Count);
                    ordered.Insert(clamped, moving);

                    List<QueuedCommand> commands = [];
                    for (int i = 0; i < ordered.Count; i++)
                    {
                        if ((int)ordered[i].ItemOrder != i)
                        {
                            commands.Add(
                                new QueuedCommand(
                                    NewUuid(),
                                    null,
                                    new SyncCommand.FilterUpdate(
                                        new FilterUpdateArgs(Id: ordered[i].Id, ItemOrder: i)
                                    )
                                )
                            );
                        }
                    }
                    if (commands.Count == 0)
                        return false;
                    _snapshot = _cache.EnqueueAndApply(commands, _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                    return true;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        if (mutated)
            SignalMutationSync();
    }

    /// <inheritdoc />
    public async Task RestoreDefaultSavedViewsAsync(CancellationToken cancellationToken = default)
    {
        bool mutated = await RunLocalAsync(
                () =>
                {
                    (string Name, string Tint, string Query)[] defaults =
                    [
                        ("Priority 1", "blue", "p1"),
                        ("No Due Date", FacetSqliteCache.DefaultSwatchColor, "no date"),
                    ];

                    List<QueuedCommand> commands = [];
                    int nextOrder = _snapshot.Filters.Count(f => !f.IsDeleted);
                    foreach (var item in defaults)
                    {
                        if (
                            _snapshot.Filters.Any(f =>
                                !f.IsDeleted
                                && string.Equals(
                                    f.Name,
                                    item.Name,
                                    StringComparison.OrdinalIgnoreCase
                                )
                            )
                        )
                        {
                            continue;
                        }
                        commands.Add(
                            new QueuedCommand(
                                NewUuid(),
                                NewTempId("flt"),
                                new SyncCommand.FilterAdd(
                                    new FilterAddArgs(
                                        Name: item.Name,
                                        Query: item.Query,
                                        Color: item.Tint,
                                        ItemOrder: nextOrder++,
                                        IsFavorite: true
                                    )
                                )
                            )
                        );
                    }

                    if (commands.Count == 0)
                        return false;
                    _snapshot = _cache.EnqueueAndApply(commands, _time.GetUtcNow());
                    CompleteLocalMutationUnlocked();
                    return true;
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        if (mutated)
            SignalMutationSync();
    }

    /// <inheritdoc />
    public async Task RetryParkedMutationAsync(
        string mutationId,
        CancellationToken cancellationToken = default
    )
    {
        await RunLocalAsync(
                () =>
                {
                    _snapshot = _cache.RetryParkedMutation(
                        mutationId,
                        NewUuid(),
                        _time.GetUtcNow()
                    );
                    CompleteLocalMutationUnlocked();
                },
                cancellationToken
            )
            .ConfigureAwait(false);
        SignalMutationSync();
    }

    /// <inheritdoc />
    public Task DiscardParkedMutationAsync(
        string mutationId,
        CancellationToken cancellationToken = default
    ) =>
        RunLocalAsync(
            () =>
            {
                _snapshot = _cache.DiscardParkedMutation(mutationId);
                PublishSnapshot(_syncState, _userFacingError);
            },
            cancellationToken
        );

    private string EnqueueTaskFromPreviewUnlocked(
        QuickAddPreview preview,
        string? description,
        FacetFeedbackLease? lease
    )
    {
        List<QueuedCommand> commands = [];
        HashSet<string> inactiveProjects = FacetWorkspaceViews.InactiveProjectIds(
            _snapshot.Projects
        );
        string projectId = _snapshot
            .Projects.FirstOrDefault(p => !inactiveProjects.Contains(p.Id) && p.IsInbox)
            ?.Id
            ?? string.Empty;
        if (preview.Projects.Count > 0)
        {
            Project? matched = _snapshot.Projects.FirstOrDefault(p =>
                !inactiveProjects.Contains(p.Id)
                && string.Equals(p.Name, preview.Projects[0], StringComparison.OrdinalIgnoreCase)
            );
            if (matched is not null)
                projectId = matched.Id;
        }

        List<string> labelIds = [];
        foreach (string labelName in preview.Tags.Concat(preview.Contexts))
        {
            string id = EnsureLabelIdUnlocked(labelName, commands);
            if (!labelIds.Contains(id, StringComparer.Ordinal))
                labelIds.Add(id);
        }

        string tempTaskId = NewTempId("task");
        string taskUuid = NewUuid();
        string? effectiveDue = preview.Due ?? preview.Scheduled;
        RecurrenceBasis? basis =
            !string.IsNullOrWhiteSpace(preview.RecurrenceBasis)
            && Enum.TryParse<RecurrenceBasis>(
                preview.RecurrenceBasis,
                ignoreCase: true,
                out RecurrenceBasis parsedBasis
            )
                ? parsedBasis
                : null;
        commands.Add(
            new QueuedCommand(
                Uuid: taskUuid,
                TempId: tempTaskId,
                Command: new SyncCommand.TaskAdd(
                    new TaskAddArgs(
                        Title: preview.Title.Trim(),
                        ProjectId: projectId,
                        SectionId: preview.SectionId,
                        Description: string.IsNullOrEmpty(description) ? null : description,
                        Priority: QuickCaptureParser.ParseProtocolPriority(preview.Priority),
                        DueDate: effectiveDue,
                        DueDatetime: preview.DueDatetime,
                        DueTimezone: preview.DueTimezone,
                        DueString: preview.DueString,
                        RecurrenceRule: preview.Recurrence,
                        LabelIds: labelIds.Count > 0 ? labelIds : null,
                        Deadline: preview.Deadline,
                        RecurrenceBasis: basis
                    )
                )
            )
        );

        _snapshot = _cache.EnqueueAndApply(commands, _time.GetUtcNow());
        EmitFeedback(taskUuid, "created", lease, [tempTaskId]);
        return taskUuid;
    }

    private (
        string? DueDatePatch,
        string? DueDatetimePatch,
        string? DueTimezonePatch,
        string? DueStringPatch
    ) ComputeDuePatches(TaskEditInput input, ProtocolTask existing)
    {
        bool explicitDueDatetime = input.DueDatetime is not null;
        bool explicitDueTimezone = input.DueTimezone is not null;
        bool explicitDueString = input.DueString is not null;

        string? desiredDue = NullIfBlank(input.Due) ?? NullIfBlank(input.Scheduled);
        string? currentDue = CivilDay.EffectiveCivilDay(existing, _time.LocalTimeZone);

        string? dueDatePatch = null;
        string? dueDatetimePatch = null;
        string? dueTimezonePatch = null;
        string? dueStringPatch = null;

        bool clearingSchedule =
            desiredDue is null
            && !explicitDueDatetime
            && (
                currentDue is not null
                || existing.DueDate is not null
                || existing.DueDatetime is not null
                || existing.DueTimezone is not null
                || existing.DueString is not null
            );

        if (clearingSchedule)
        {
            dueDatePatch =
                existing.DueDate is not null || currentDue is not null ? string.Empty : null;
            dueDatetimePatch = existing.DueDatetime is not null ? string.Empty : null;
            dueTimezonePatch = existing.DueTimezone is not null ? string.Empty : null;
            dueStringPatch = existing.DueString is not null ? string.Empty : null;
        }
        else if (
            desiredDue is not null
            && !string.Equals(desiredDue, currentDue, StringComparison.Ordinal)
        )
        {
            dueDatePatch = desiredDue;
            if (explicitDueDatetime)
            {
                string? desiredDt = NullIfBlank(input.DueDatetime);
                dueDatetimePatch = desiredDt
                    ?? (existing.DueDatetime is not null ? string.Empty : null);
                if (desiredDt is null && !explicitDueTimezone && existing.DueTimezone is not null)
                {
                    dueTimezonePatch = string.Empty;
                }
            }
            else if (existing.DueDatetime is not null)
            {
                dueDatetimePatch = RebaseDueDatetime(
                    existing.DueDatetime,
                    existing.DueTimezone,
                    desiredDue
                );
            }
        }
        else if (explicitDueDatetime)
        {
            string? desiredDt = NullIfBlank(input.DueDatetime);
            if (!string.Equals(desiredDt, existing.DueDatetime, StringComparison.Ordinal))
            {
                dueDatetimePatch = desiredDt ?? string.Empty;
                if (desiredDt is null)
                {
                    if (!explicitDueTimezone && existing.DueTimezone is not null)
                        dueTimezonePatch = string.Empty;
                    if (existing.DueDate is null && currentDue is not null)
                        dueDatePatch = currentDue;
                }
            }
        }

        if (explicitDueTimezone)
        {
            string? desiredTz = NullIfBlank(input.DueTimezone);
            if (!string.Equals(desiredTz, existing.DueTimezone, StringComparison.Ordinal))
                dueTimezonePatch = desiredTz ?? string.Empty;
        }

        if (explicitDueString)
        {
            string? desiredStr = NullIfBlank(input.DueString);
            if (!string.Equals(desiredStr, existing.DueString, StringComparison.Ordinal))
                dueStringPatch = desiredStr ?? string.Empty;
        }

        return (dueDatePatch, dueDatetimePatch, dueTimezonePatch, dueStringPatch);
    }

    private string? RebaseDueDatetime(
        string? existingDueDatetime,
        string? existingDueTimezone,
        string newCivilDate
    )
    {
        if (
            string.IsNullOrWhiteSpace(existingDueDatetime)
            || !CivilDay.TryParse(newCivilDate, out DateOnly targetDate)
            || !DateTimeOffset.TryParse(
                existingDueDatetime,
                CultureInfo.InvariantCulture,
                DateTimeStyles.RoundtripKind,
                out DateTimeOffset existingInstant
            )
        )
        {
            return null;
        }

        TimeZoneInfo zone = string.IsNullOrWhiteSpace(existingDueTimezone)
            ? _time.LocalTimeZone
            : CivilDay.ResolveTimeZone(existingDueTimezone);
        DateTime localWall = CivilDay.ToLocalWallClock(existingInstant.UtcDateTime, zone);
        DateTime rebasedWall = new(
            targetDate.Year,
            targetDate.Month,
            targetDate.Day,
            localWall.Hour,
            localWall.Minute,
            localWall.Second,
            localWall.Millisecond,
            DateTimeKind.Unspecified
        );
        return CivilDay.FormatUtcIso(CivilDay.ResolveWallClockToUtc(rebasedWall, zone));
    }

    private (List<ProtocolTask> Tasks, List<TaskMoveEntry> Entries) BuildTaskMoveBatchUnlocked(
        IReadOnlyList<ProtocolTask> roots,
        string destinationProjectId,
        string? destinationSectionId,
        string? destinationParentId,
        double baseOrder,
        bool overrideParent
    )
    {
        List<ProtocolTask> allMoved = [];
        List<TaskMoveEntry> entries = [];
        HashSet<string> included = new(StringComparer.Ordinal);
        double nextOrder = baseOrder;

        foreach (ProtocolTask root in roots)
        {
            if (!included.Add(root.Id))
                continue;
            allMoved.Add(root);
            entries.Add(
                new TaskMoveEntry(
                    Id: root.Id,
                    ProjectId: destinationProjectId,
                    SectionId: destinationSectionId,
                    ParentId: overrideParent ? destinationParentId : root.ParentId,
                    ChildOrder: nextOrder
                )
            );
            nextOrder += 1;

            Queue<string> frontier = new();
            frontier.Enqueue(root.Id);
            while (frontier.Count > 0)
            {
                string parentId = frontier.Dequeue();
                foreach (
                    ProtocolTask child in _snapshot.Tasks.Where(t =>
                        !t.IsDeleted
                        && string.Equals(t.ParentId, parentId, StringComparison.Ordinal)
                    )
                )
                {
                    if (!included.Add(child.Id))
                        continue;
                    allMoved.Add(child);
                    entries.Add(
                        new TaskMoveEntry(
                            Id: child.Id,
                            ProjectId: destinationProjectId,
                            SectionId: destinationSectionId,
                            ParentId: child.ParentId,
                            ChildOrder: child.ChildOrder
                        )
                    );
                    frontier.Enqueue(child.Id);
                }
            }
        }

        return (allMoved, entries);
    }

    private string? ResolveDestinationSectionUnlocked(
        string destinationProjectId,
        string? candidateSectionId
    )
    {
        string? trimmed = NullIfBlank(candidateSectionId);
        if (trimmed is null)
            return null;
        Section? section = _snapshot.Sections.FirstOrDefault(s =>
            !s.IsDeleted && !s.IsArchived && s.Id == trimmed
        );
        return
            section is not null
            && string.Equals(section.ProjectId, destinationProjectId, StringComparison.Ordinal)
            ? section.Id
            : null;
    }

    private string? ResolveProjectUpdate(
        TaskEditInput input,
        ProtocolTask existing,
        List<QueuedCommand> commands
    )
    {
        if (input.Projects.Count == 0)
        {
            if (
                input.ChangedProperties is not null
                && !input.ChangedProperties.ContainsKey("projects")
            )
            {
                return null;
            }
            HashSet<string> inactiveProjects = FacetWorkspaceViews.InactiveProjectIds(
                _snapshot.Projects
            );
            if (inactiveProjects.Contains(existing.ProjectId))
                return null;

            string inboxId = _snapshot.Projects.FirstOrDefault(p => !p.IsDeleted && p.IsInbox)?.Id
                ?? string.Empty;
            return inboxId.Length > 0 && inboxId != existing.ProjectId ? inboxId : null;
        }

        string resolved = EnsureProjectIdUnlocked(input.Projects[0], commands);
        return resolved == existing.ProjectId ? null : resolved;
    }

    private List<string>? ResolveLabelsUpdate(
        TaskEditInput input,
        ProtocolTask existing,
        List<QueuedCommand> commands
    )
    {
        List<string> nextIds = [];
        foreach (string token in input.Tags.Concat(input.Contexts))
        {
            string id = EnsureLabelIdUnlocked(token, commands);
            if (!nextIds.Contains(id, StringComparer.Ordinal))
                nextIds.Add(id);
        }

        if (nextIds.SequenceEqual(existing.LabelIds, StringComparer.Ordinal))
            return null;
        return nextIds;
    }

    private string EnsureProjectIdUnlocked(string name, List<QueuedCommand> commands)
    {
        string trimmed = name.Trim();
        Project? existing = _snapshot.Projects.FirstOrDefault(p =>
            !p.IsDeleted && string.Equals(p.Name, trimmed, StringComparison.OrdinalIgnoreCase)
        );
        if (existing is not null)
            return existing.Id;

        QueuedCommand? pending = commands.FirstOrDefault(c =>
            c.Command is SyncCommand.ProjectAdd { Args.Name: var n }
            && string.Equals(n, trimmed, StringComparison.OrdinalIgnoreCase)
        );
        if (pending?.TempId is string pendingId)
            return pendingId;

        string tempId = NewTempId("proj");
        commands.Add(
            new QueuedCommand(
                NewUuid(),
                tempId,
                new SyncCommand.ProjectAdd(
                    new ProjectAddArgs(
                        Name: trimmed,
                        Color: FacetSqliteCache.DefaultSwatchColor,
                        ChildOrder: _snapshot.Projects.Count
                    )
                )
            )
        );
        return tempId;
    }

    private string EnsureLabelIdUnlocked(string name, List<QueuedCommand> commands)
    {
        string trimmed = name.Trim();
        Label? existing = _snapshot.Labels.FirstOrDefault(l =>
            !l.IsDeleted && string.Equals(l.Name, trimmed, StringComparison.OrdinalIgnoreCase)
        );
        if (existing is not null)
            return existing.Id;

        QueuedCommand? pending = commands.FirstOrDefault(c =>
            c.Command is SyncCommand.LabelAdd { Args.Name: var n }
            && string.Equals(n, trimmed, StringComparison.OrdinalIgnoreCase)
        );
        if (pending?.TempId is string pendingId)
            return pendingId;

        string tempId = NewTempId("lbl");
        commands.Add(
            new QueuedCommand(
                NewUuid(),
                tempId,
                new SyncCommand.LabelAdd(
                    new LabelAddArgs(
                        Name: trimmed,
                        Color: FacetSqliteCache.DefaultSwatchColor,
                        ItemOrder: _snapshot.Labels.Count
                    )
                )
            )
        );
        return tempId;
    }

    private void RecordUndoSnapshot(
        string receiptId,
        IReadOnlyList<ProtocolTask> originals,
        bool wasDeleted = false,
        UndoBatchKind kind = UndoBatchKind.Mutation
    )
    {
        UndoTaskState[] states = originals
            .Select(t => new UndoTaskState(t.Id, t, wasDeleted))
            .ToArray();
        _undoStack.Add(new UndoBatchEntry(receiptId, states, kind));
        if (_undoStack.Count > 32)
            _undoStack.RemoveAt(0);
    }

    private void RemapUndoStack(IReadOnlyDictionary<string, string> mapping)
    {
        string MapReq(string value) =>
            mapping.TryGetValue(value, out string? mapped) ? mapped : value;
        string? MapOpt(string? value) =>
            value is not null && mapping.TryGetValue(value, out string? mapped) ? mapped : value;

        for (int i = 0; i < _undoStack.Count; i++)
        {
            UndoBatchEntry batch = _undoStack[i];
            UndoTaskState[] remapped = batch
                .Tasks.Select(item =>
                {
                    string mappedId = MapReq(item.TaskId);
                    ProtocolTask snap = item.Snapshot with
                    {
                        Id = MapReq(item.Snapshot.Id),
                        ProjectId = MapReq(item.Snapshot.ProjectId),
                        SectionId = MapOpt(item.Snapshot.SectionId),
                        ParentId = MapOpt(item.Snapshot.ParentId),
                        LabelIds = item.Snapshot.LabelIds.Select(MapReq).ToArray(),
                    };
                    return item with { TaskId = mappedId, Snapshot = snap };
                })
                .ToArray();
            _undoStack[i] = batch with { Tasks = remapped };
        }
    }

    private TaskUpdateArgs? BuildUndoUpdateArgs(
        ProtocolTask current,
        ProtocolTask original,
        bool placementHandledByMove
    )
    {
        string? title = string.Equals(original.Title, current.Title, StringComparison.Ordinal)
            ? null
            : original.Title;
        string? description = string.Equals(
            original.Description,
            current.Description,
            StringComparison.Ordinal
        )
            ? null
            : original.Description;
        Priority? priority = original.Priority == current.Priority ? null : original.Priority;
        double? childOrder =
            !placementHandledByMove && Math.Abs(original.ChildOrder - current.ChildOrder) > 1e-9
                ? original.ChildOrder
                : null;
        string? dueDate = DiffNullableField(original.DueDate, current.DueDate);
        string? dueDatetime = DiffNullableField(original.DueDatetime, current.DueDatetime);
        string? dueTimezone = DiffNullableField(original.DueTimezone, current.DueTimezone);
        string? dueString = DiffNullableField(original.DueString, current.DueString);
        string? recurrenceRule = DiffNullableField(original.RecurrenceRule, current.RecurrenceRule);
        string? deadline = DiffNullableField(original.Deadline, current.Deadline);
        RecurrenceBasis? recurrenceBasis =
            original.RecurrenceBasis != current.RecurrenceBasis ? original.RecurrenceBasis : null;
        string[] origLabels = original.LabelIds.Select(ResolveIdUnlocked).ToArray();
        IReadOnlyList<string>? labelIds = origLabels.SequenceEqual(
            current.LabelIds,
            StringComparer.Ordinal
        )
            ? null
            : origLabels;

        if (
            title is null
            && description is null
            && priority is null
            && childOrder is null
            && dueDate is null
            && dueDatetime is null
            && dueTimezone is null
            && dueString is null
            && recurrenceRule is null
            && deadline is null
            && recurrenceBasis is null
            && labelIds is null
        )
        {
            return null;
        }

        return new TaskUpdateArgs(
            Id: current.Id,
            Title: title,
            Description: description,
            Priority: priority,
            ChildOrder: childOrder,
            DueDate: dueDate,
            DueDatetime: dueDatetime,
            DueTimezone: dueTimezone,
            DueString: dueString,
            RecurrenceRule: recurrenceRule,
            LabelIds: labelIds,
            Deadline: deadline,
            RecurrenceBasis: recurrenceBasis
        );
    }

    private static string? DiffNullableField(string? target, string? current) =>
        string.Equals(target, current, StringComparison.Ordinal) ? null : (target ?? string.Empty);

    private void EmitFeedback(
        string mutationId,
        string eventKind,
        FacetFeedbackLease? lease,
        IReadOnlyList<string> paths
    )
    {
        long gen = Interlocked.Read(ref _feedbackGeneration);
        FacetNoticeOwner owner = new("default", mutationId, 1, gen);
        AppliedFeedback?.Invoke(
            new FacetAppliedFeedback(
                EngineSessionId: _feedbackSessionId,
                Owner: owner,
                Event: eventKind,
                Changed: true,
                OwnsAdmission: true,
                LifecycleGeneration: gen,
                Origin: lease,
                Paths: paths
            )
        );
    }

    private string ResolveIdUnlocked(string id) =>
        FacetSqliteCache.ResolveEntityId(id, _snapshot.TempIdMapping);

    private string? ResolveOptionalInputIdUnlocked(string? value)
    {
        if (value is null)
            return null;
        if (value.Length == 0)
            return string.Empty;
        return ResolveIdUnlocked(value.Trim());
    }

    private List<ProtocolTask> ResolveDistinctTasksUnlocked(IReadOnlyList<string> taskIds)
    {
        List<ProtocolTask> resolved = [];
        HashSet<string> seen = new(StringComparer.Ordinal);
        foreach (string rawId in taskIds)
        {
            ProtocolTask task = RequireProtocolTask(rawId);
            if (seen.Add(task.Id))
                resolved.Add(task);
        }
        return resolved;
    }

    private ProtocolTask RequireProtocolTask(string taskId)
    {
        string resolvedId = ResolveIdUnlocked(taskId);
        return _snapshot.Tasks.FirstOrDefault(t => !t.IsDeleted && t.Id == resolvedId)
            ?? throw new FacetValidationException($"Task '{taskId}' no longer exists.");
    }

    private Filter RequireFilter(string viewId)
    {
        string resolvedId = ResolveIdUnlocked(viewId);
        return _snapshot.Filters.FirstOrDefault(f => !f.IsDeleted && f.Id == resolvedId)
            ?? throw new FacetValidationException($"Saved view '{viewId}' no longer exists.");
    }

    private static SavedViewDefinition MapSavedView(
        Filter filter,
        int fallbackOrder,
        IReadOnlyDictionary<string, SavedViewPreferences> savedPreferences
    )
    {
        bool hasPrefs = savedPreferences.TryGetValue(filter.Id, out SavedViewPreferences? prefs);
        bool isLegacy = TryParseLegacyFilterQuery(filter.Query, out SavedFilterPayload? legacy);
        TaskSortChoice sort = hasPrefs
            ? prefs!.Sort
            : (isLegacy ? legacy!.Query.Sort : TaskSortChoice.AsSynchronized);
        bool descending = hasPrefs ? prefs!.Descending : (isLegacy && legacy!.Query.Descending);
        TaskGroupChoice group = hasPrefs
            ? prefs!.Group
            : (isLegacy ? legacy!.Query.Group : TaskGroupChoice.None);
        string symbol = hasPrefs ? prefs!.Symbol : (isLegacy ? legacy!.Symbol : "Filter");
        string? sortJson =
            sort != TaskSortChoice.AsSynchronized || descending
                ? JsonSerializer.Serialize(new SavedViewSortDocument(sort, descending))
                : null;
        return new SavedViewDefinition
        {
            Id = filter.Id,
            Name = filter.Name,
            Symbol = symbol,
            Tint = string.IsNullOrWhiteSpace(filter.Color)
                ? (isLegacy ? legacy!.Tint : FacetSqliteCache.DefaultSwatchColor)
                : filter.Color,
            IsFavorite = filter.IsFavorite,
            Order = (int)filter.ItemOrder >= 0 ? (int)filter.ItemOrder : fallbackOrder,
            FilterJson = filter.Query,
            SortJson = sortJson,
            Group = group,
        };
    }

    private static bool TryParseSortDocument(
        string? raw,
        [System.Diagnostics.CodeAnalysis.NotNullWhen(true)] out SavedViewSortDocument? document
    )
    {
        document = null;
        if (string.IsNullOrWhiteSpace(raw))
            return false;
        try
        {
            document = JsonSerializer.Deserialize<SavedViewSortDocument>(raw);
            return document is not null;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static string FormatQueryAsDsl(TaskListQuery query)
    {
        List<string> clauses = [];
        switch (query.Kind)
        {
            case TaskListKind.Today:
                clauses.Add("today");
                break;
            case TaskListKind.Upcoming:
                clauses.Add("upcoming");
                break;
            case TaskListKind.Completed:
                clauses.Add("completed");
                break;
            case TaskListKind.Inbox:
                clauses.Add("#Inbox");
                break;
            case TaskListKind.Project when !string.IsNullOrWhiteSpace(query.Scope):
                clauses.Add(FormatSigilTerm('#', query.Scope));
                break;
            case TaskListKind.Tag when !string.IsNullOrWhiteSpace(query.Scope):
            case TaskListKind.Context when !string.IsNullOrWhiteSpace(query.Scope):
                clauses.Add(FormatSigilTerm('@', query.Scope));
                break;
        }

        if (query.Priorities.Count == 1)
            clauses.Add(QuickCaptureParser.NormalizePriorityWire(query.Priorities[0]));
        else if (query.Priorities.Count > 1)
            clauses.Add(
                $"({string.Join(" | ", query.Priorities.Select(QuickCaptureParser.NormalizePriorityWire))})"
            );

        if (query.Projects.Count == 1)
            clauses.Add(FormatSigilTerm('#', query.Projects[0]));
        else if (query.Projects.Count > 1)
            clauses.Add(
                $"({string.Join(" | ", query.Projects.Select(p => FormatSigilTerm('#', p)))})"
            );

        if (query.Tags.Count == 1)
            clauses.Add(FormatSigilTerm('@', query.Tags[0]));
        else if (query.Tags.Count > 1)
            clauses.Add($"({string.Join(" | ", query.Tags.Select(t => FormatSigilTerm('@', t)))})");

        if (query.HasNoDueDate)
            clauses.Add("no date");
        if (query.Statuses.Contains("done", StringComparer.OrdinalIgnoreCase))
            clauses.Add("completed");
        if (!string.IsNullOrWhiteSpace(query.Search))
            clauses.Add(FormatSearchTerm(query.Search));

        return string.Join(" & ", clauses);
    }

    private static string FormatSearchTerm(string value)
    {
        string trimmed = value.Trim();
        return NeedsSearchQuoting(trimmed) ? QuoteDslLiteral(trimmed) : trimmed;
    }

    private static bool NeedsSearchQuoting(string trimmed)
    {
        if (DslReservedKeywords.Contains(trimmed))
            return true;
        if (trimmed[0] is '#' or '@' or '/' or '{')
            return true;
        foreach (char c in trimmed)
        {
            if (char.IsWhiteSpace(c) || c is '(' or ')' or '!' or '|' or '&' or ':' or '"' or '\\')
                return true;
        }
        return false;
    }

    private static string FormatSigilTerm(char sigil, string value)
    {
        string trimmed = value.Trim();
        return NeedsSigilQuoting(trimmed)
            ? $"{sigil}{QuoteDslLiteral(trimmed)}"
            : $"{sigil}{trimmed}";
    }

    private static bool NeedsSigilQuoting(string trimmed)
    {
        if (trimmed is "AND" or "OR" or "NOT")
            return true;
        foreach (char c in trimmed)
        {
            if (char.IsWhiteSpace(c) || c is '(' or ')' or '!' or '|' or '&' or ':' or '"' or '\\')
                return true;
        }
        return false;
    }

    private static string QuoteDslLiteral(string trimmed)
    {
        string escaped = trimmed
            .Replace("\\", "\\\\", StringComparison.Ordinal)
            .Replace("\"", "\\\"", StringComparison.Ordinal);
        return $"\"{escaped}\"";
    }

    private static string SerializeSavedFilterPayload(
        TaskListQuery query,
        string symbol,
        string tint
    ) =>
        JsonSerializer.Serialize(
            new SavedFilterPayload(
                query,
                string.IsNullOrWhiteSpace(symbol) ? "Filter" : symbol,
                string.IsNullOrWhiteSpace(tint) ? FacetSqliteCache.DefaultSwatchColor : tint
            )
        );

    private static bool TryParseLegacyFilterQuery(
        string raw,
        [System.Diagnostics.CodeAnalysis.NotNullWhen(true)] out SavedFilterPayload? payload
    )
    {
        payload = null;
        if (string.IsNullOrWhiteSpace(raw) || !raw.TrimStart().StartsWith('{'))
            return false;
        try
        {
            using JsonDocument doc = JsonDocument.Parse(raw);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
                return false;
            if (doc.RootElement.TryGetProperty("Query", out _))
            {
                SavedFilterPayload? wrapped = JsonSerializer.Deserialize<SavedFilterPayload>(raw);
                if (wrapped?.Query is not null)
                {
                    payload = wrapped;
                    return true;
                }
            }
            TaskListQuery? direct = JsonSerializer.Deserialize<TaskListQuery>(raw);
            if (direct is not null)
            {
                payload = new SavedFilterPayload(direct);
                return true;
            }
        }
        catch (JsonException)
        {
            return false;
        }
        return false;
    }

    private static string? NullIfBlank(string? value) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static string NewUuid() => Guid.NewGuid().ToString("D");

    private static string NewTempId(string prefix) => $"tmp-{prefix}-{Guid.NewGuid():N}";
}

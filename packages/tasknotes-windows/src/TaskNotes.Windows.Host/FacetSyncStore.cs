using System.Text.Json;
using TaskNotes.Protocol;
using ProtocolTask = TaskNotes.Protocol.Task;
using Task = System.Threading.Tasks.Task;

namespace TaskNotes.Windows.Host;

/// <summary>Pure C# store synchronizing Windows presentation state with <c>/api/v1/sync</c> and local SQLite.</summary>
public sealed partial class FacetSyncStore
    : ITaskNotesStore,
        IFacetDetailedCaptureStore,
        IFacetTaskEditorStore,
        IFacetDependencyEditorStore
{
    /// <summary>Board column value representing tasks in a project with no assigned section.</summary>
    public const string NoSectionColumnValue = "no-section";

    private static readonly WorkflowChoice[] DefaultStatusChoices =
    [
        new("open", "Open"),
        new("done", "Completed"),
    ];

    private static readonly WorkflowChoice[] DefaultPriorityChoices =
    [
        new("p1", "Priority 1") { Color = "#D1453B" },
        new("p2", "Priority 2") { Color = "#EB8909" },
        new("p3", "Priority 3") { Color = "#246FE0" },
        new("p4", "Priority 4"),
    ];

    private static readonly string[] DefaultRelationshipTypes =
    [
        "FINISHTOSTART",
        "STARTTOSTART",
        "FINISHTOFINISH",
        "STARTTOFINISH",
    ];

    private readonly FacetSqliteCache _cache;
    private readonly FacetApiClient _apiClient;
    private readonly TimeProvider _time;
    private readonly bool _autoSyncOnMutate;
    private readonly bool _ownsCache;
    private readonly bool _ownsClient;
    private readonly SemaphoreSlim _operations = new(1, 1);
    private readonly List<UndoBatchEntry> _undoStack = [];
    private readonly string _feedbackSessionId = Guid.NewGuid().ToString("N");
    private long _feedbackGeneration;
    private long _publicationSequence;
    private string? _serverUrl;
    private string? _token;
    private TaskNotesSyncState _syncState = TaskNotesSyncState.Unconfigured;
    private string? _userFacingError;
    private TaskListQuery _query = TaskListQuery.Today;
    private FacetCacheSnapshot _snapshot;
    private bool _disposed;

    /// <summary>Initializes a directory-backed sync store opening <c>facet-sync.sqlite3</c>.</summary>
    public FacetSyncStore(
        string directory,
        HttpClient? httpClient = null,
        TimeProvider? timeProvider = null,
        bool autoSyncOnMutate = true
    )
        : this(
            FacetSqliteCache.OpenDirectory(directory),
            httpClient is null
                ? new FacetApiClient()
                : new FacetApiClient(httpClient, ownsClient: false),
            timeProvider,
            autoSyncOnMutate,
            ownsCache: true,
            ownsClient: true
        ) { }

    /// <summary>Initializes a sync store over explicit SQLite cache and HTTP client instances.</summary>
    public FacetSyncStore(
        FacetSqliteCache cache,
        FacetApiClient apiClient,
        TimeProvider? timeProvider = null,
        bool autoSyncOnMutate = true,
        bool ownsCache = true,
        bool ownsClient = true
    )
    {
        ArgumentNullException.ThrowIfNull(cache);
        ArgumentNullException.ThrowIfNull(apiClient);
        _cache = cache;
        _apiClient = apiClient;
        _time = timeProvider ?? TimeProvider.System;
        _autoSyncOnMutate = autoSyncOnMutate;
        _ownsCache = ownsCache;
        _ownsClient = ownsClient;
        _snapshot = _cache.ReadSnapshot();
        State = BuildState(_snapshot, TaskNotesSyncState.Unconfigured, null);
    }

    /// <inheritdoc />
    public event EventHandler? StateChanged;

    /// <summary>Occurs when a local mutation completes so native sound/toast feedback can play.</summary>
    public event Action<FacetAppliedFeedback>? AppliedFeedback;

    /// <summary>Gets or sets the owning window's activation lifetime scene.</summary>
    public FacetFeedbackScene? FeedbackScene { get; set; }

    /// <inheritdoc />
    public TaskNotesState State { get; private set; }

    /// <inheritdoc />
    public string? SelectedProfileId => "default";

    /// <summary>Checks whether an applied feedback event still belongs to this active store session.</summary>
    public bool OwnsFeedback(FacetAppliedFeedback feedback)
    {
        ArgumentNullException.ThrowIfNull(feedback);
        return !_disposed
            && feedback.EngineSessionId == _feedbackSessionId
            && feedback.LifecycleGeneration == Interlocked.Read(ref _feedbackGeneration)
            && feedback.Origin?.IsCurrent != false;
    }

    /// <summary>Checks whether the specified applied outcome sits at the top of the Undo stack.</summary>
    public bool CanUndoOutcome(FacetAppliedFeedback outcome)
    {
        ArgumentNullException.ThrowIfNull(outcome);
        return OwnsFeedback(outcome)
            && _undoStack.Count > 0
            && _undoStack[^1].ReceiptId == outcome.Owner.MutationId;
    }

    /// <summary>Undoes the latest completion outcome when its receipt matches.</summary>
    public Task UndoCurrentSavedAsync(
        string? expectedReceipt = null,
        CancellationToken cancellationToken = default
    )
    {
        if (
            expectedReceipt is not null
            && (_undoStack.Count == 0 || _undoStack[^1].ReceiptId != expectedReceipt)
        )
        {
            throw new FacetValidationException(
                "A newer change owns Undo. Review the task list before continuing."
            );
        }
        return UndoCompletionAsync(cancellationToken);
    }

    /// <inheritdoc />
    public Task InitializeAsync(
        string? serverUrl,
        string? token,
        CancellationToken cancellationToken = default
    ) =>
        RunSerializedAsync(
            async () =>
            {
                string? normalizedUrl = NormalizeServerUrl(serverUrl);
                _token = string.IsNullOrWhiteSpace(token) ? null : token.Trim();
                _snapshot = _cache.ReadSnapshot();

                if (normalizedUrl is null)
                {
                    _serverUrl = null;
                    PublishSnapshot(TaskNotesSyncState.Unconfigured, null);
                    return;
                }

                if (
                    _snapshot.ServerUrl is string previousUrl
                    && !string.Equals(
                        previousUrl,
                        normalizedUrl,
                        StringComparison.OrdinalIgnoreCase
                    )
                )
                {
                    _undoStack.Clear();
                    Interlocked.Increment(ref _feedbackGeneration);
                    _snapshot = _cache.ResetForServer(normalizedUrl);
                }

                _serverUrl = normalizedUrl;
                PublishSnapshot(TaskNotesSyncState.Synchronizing, null);
                await SynchronizeUnlockedAsync(cancellationToken).ConfigureAwait(false);
            },
            cancellationToken
        );

    /// <inheritdoc />
    public Task ReconfigureAsync(
        string? serverUrl,
        string? token,
        CancellationToken cancellationToken = default
    ) => InitializeAsync(serverUrl, token, cancellationToken);

    /// <inheritdoc />
    public Task RefreshAsync(CancellationToken cancellationToken = default) =>
        RunSerializedAsync(
            async () =>
            {
                _snapshot = _cache.ReadSnapshot();
                if (_serverUrl is null)
                {
                    PublishSnapshot(TaskNotesSyncState.Unconfigured, null);
                    return;
                }
                PublishSnapshot(TaskNotesSyncState.Synchronizing, null);
                await SynchronizeUnlockedAsync(cancellationToken).ConfigureAwait(false);
            },
            cancellationToken
        );

    /// <inheritdoc />
    public Task SetQueryAsync(TaskListQuery query, CancellationToken cancellationToken = default) =>
        RunSerializedAsync(
            () =>
            {
                ArgumentNullException.ThrowIfNull(query);
                _query = query;
                PublishSnapshot(_syncState, _userFacingError);
                return Task.CompletedTask;
            },
            cancellationToken
        );

    /// <inheritdoc />
    public Task<DependencyEditorMetadata> ReadDependencyEditorMetadataAsync(
        string profileId,
        CancellationToken cancellationToken = default
    )
    {
        cancellationToken.ThrowIfCancellationRequested();
        ArgumentException.ThrowIfNullOrWhiteSpace(profileId);
        return Task.FromResult(
            new DependencyEditorMetadata(DefaultRelationshipTypes, "FINISHTOSTART")
        );
    }

    /// <inheritdoc />
    public async ValueTask DisposeAsync()
    {
        if (_disposed)
            return;
        await _operations.WaitAsync().ConfigureAwait(false);
        try
        {
            if (_disposed)
                return;
            _disposed = true;
            Interlocked.Increment(ref _feedbackGeneration);
            if (_ownsClient)
                _apiClient.Dispose();
            if (_ownsCache)
                _cache.Dispose();
        }
        finally
        {
            _operations.Release();
            _operations.Dispose();
        }
    }

    private async Task SynchronizeUnlockedAsync(CancellationToken cancellationToken)
    {
        if (_serverUrl is null)
        {
            PublishSnapshot(TaskNotesSyncState.Unconfigured, null);
            return;
        }

        IReadOnlyList<QueuedCommand> outbox = _snapshot.Outbox;
        HashSet<string> sentUuids = outbox.Select(c => c.Uuid).ToHashSet(StringComparer.Ordinal);
        SyncRequest request = new(
            SyncToken: _snapshot.SyncToken,
            ResourceTypes: null,
            Commands: outbox
        );

        try
        {
            SyncResponse response = await _apiClient
                .SyncAsync(_serverUrl, _token, request, cancellationToken)
                .ConfigureAwait(false);
            DateTimeOffset syncedAt = _time.GetUtcNow();
            _snapshot = _cache.ApplySyncResponse(response, sentUuids, syncedAt, _serverUrl);
            if (response.TempIdMapping.Count > 0)
                RemapUndoStack(response.TempIdMapping);
            PublishSnapshot(TaskNotesSyncState.Connected, null);
        }
        catch (FacetAuthenticationException auth)
        {
            PublishSnapshot(TaskNotesSyncState.AuthenticationFailure, auth.Message);
        }
        catch (FacetNetworkException network)
        {
            PublishSnapshot(TaskNotesSyncState.CachedOffline, network.Message);
        }
        catch (FacetApiException api)
        {
            PublishSnapshot(
                TaskNotesSyncState.SynchronizationError,
                $"{api.Message} (HTTP {api.StatusCode})"
            );
        }
    }

    private async Task SyncAfterLocalMutationUnlockedAsync(CancellationToken cancellationToken)
    {
        if (!_autoSyncOnMutate || _serverUrl is null)
        {
            TaskNotesSyncState offlineState = _serverUrl is null
                ? TaskNotesSyncState.Unconfigured
                : TaskNotesSyncState.CachedOffline;
            PublishSnapshot(
                _syncState == TaskNotesSyncState.Connected
                    ? TaskNotesSyncState.Connected
                    : offlineState,
                _userFacingError
            );
            return;
        }

        PublishSnapshot(_syncState, _userFacingError);
        await SynchronizeUnlockedAsync(cancellationToken).ConfigureAwait(false);
    }

    private void PublishSnapshot(TaskNotesSyncState syncState, string? error)
    {
        _syncState = syncState;
        _userFacingError = error;
        State = BuildState(_snapshot, syncState, error);
        StateChanged?.Invoke(this, EventArgs.Empty);
    }

    private TaskNotesState BuildState(
        FacetCacheSnapshot snapshot,
        TaskNotesSyncState syncState,
        string? error
    )
    {
        DateOnly today = CurrentLocalDate();
        TimeZoneInfo viewerZone = _time.LocalTimeZone;
        HashSet<string> pendingIds = CollectPendingTaskIds(snapshot.Outbox);
        HashSet<string> inactiveProjects = FacetWorkspaceViews.InactiveProjectIds(
            snapshot.Projects
        );

        Dictionary<string, Project> activeProjectsById = snapshot
            .Projects.Where(p => !inactiveProjects.Contains(p.Id))
            .ToDictionary(p => p.Id, StringComparer.Ordinal);
        string? inboxProjectId = activeProjectsById.Values.FirstOrDefault(p => p.IsInbox)?.Id;
        Dictionary<string, Label> labelsById = snapshot
            .Labels.Where(l => !l.IsDeleted)
            .ToDictionary(l => l.Id, StringComparer.Ordinal);

        List<ProtocolTask> sortedProtocolTasks = snapshot.Tasks.Where(t => !t.IsDeleted).ToList();
        sortedProtocolTasks.Sort(FacetWorkspaceViews.CompareTasks);
        TaskListQuery activeQuery = ResolveSavedViewPresentation(snapshot, _query);

        List<TaskItem> allTasks = sortedProtocolTasks
            .Select(task =>
                MapTaskItem(
                    task,
                    activeProjectsById,
                    inboxProjectId,
                    labelsById,
                    pendingIds.Contains(task.Id),
                    activeQuery,
                    today,
                    viewerZone
                )
            )
            .ToList();
        Dictionary<string, TaskItem> itemsById = allTasks.ToDictionary(
            t => t.Id,
            StringComparer.Ordinal
        );

        IReadOnlyList<FacetViewGroup> todayGroups = FacetWorkspaceViews.ProjectToday(
            snapshot.Tasks,
            snapshot.Projects,
            today,
            viewerZone
        );
        List<TodayTask> todayTasks = todayGroups
            .SelectMany(group => group.Tasks)
            .Select(task =>
            {
                TaskItem item = itemsById[task.Id];
                return new TodayTask(
                    item.Id,
                    item.Title,
                    item.Due,
                    item.Scheduled,
                    item.IsCompleted,
                    item.IsRecurring,
                    item.IsPending
                );
            })
            .ToList();

        IReadOnlyList<SavedViewDefinition> savedViews = snapshot
            .Filters.Where(f => !f.IsDeleted)
            .OrderBy(f => f.ItemOrder)
            .ThenBy(f => f.Name, StringComparer.OrdinalIgnoreCase)
            .Select((filter, index) => MapSavedView(filter, index, snapshot.SavedViewPreferences))
            .ToArray();

        IReadOnlyList<TaskItem> visibleTasks = BuildVisibleTasks(
            snapshot,
            itemsById,
            inactiveProjects,
            activeQuery,
            today,
            viewerZone
        );

        string[] projectNames = activeProjectsById
            .Values.Where(p => !p.IsInbox)
            .OrderBy(p => p.ChildOrder)
            .ThenBy(p => p.Name, StringComparer.OrdinalIgnoreCase)
            .Select(p => p.Name)
            .Distinct(StringComparer.Ordinal)
            .ToArray();

        string[] tagNames = snapshot
            .Labels.Where(l => !l.IsDeleted)
            .OrderBy(l => l.ItemOrder)
            .ThenBy(l => l.Name, StringComparer.OrdinalIgnoreCase)
            .Select(l => l.Name)
            .Distinct(StringComparer.Ordinal)
            .ToArray();

        IReadOnlyList<FacetBoardColumnSnapshot> boardColumns = BuildBoardColumns(
            snapshot,
            itemsById,
            inactiveProjects,
            activeQuery
        );

        return new TaskNotesState(
            todayTasks: todayTasks,
            pendingIds: pendingIds,
            pendingCount: checked((uint)snapshot.Outbox.Count),
            parkedChanges: snapshot.ParkedMutations.Select(p => p.ToParkedChange()).ToArray(),
            syncState: syncState,
            userFacingError: error,
            lastSyncTime: snapshot.LastSyncTime
        )
        {
            PublicationSequence = Interlocked.Increment(ref _publicationSequence),
            AllTasks = allTasks,
            VisibleTasks = visibleTasks,
            Query = activeQuery,
            Projects = projectNames,
            Contexts = [],
            Tags = tagNames,
            StatusChoices = DefaultStatusChoices,
            PriorityChoices = DefaultPriorityChoices,
            BoardColumns = boardColumns,
            SavedViews = savedViews,
            CanUndoCompletion = _undoStack.Count > 0,
            CompletionUndoDepth = _undoStack.Count,
        };
    }

    private static TaskItem MapTaskItem(
        ProtocolTask task,
        Dictionary<string, Project> activeProjectsById,
        string? inboxProjectId,
        Dictionary<string, Label> labelsById,
        bool isPending,
        TaskListQuery query,
        DateOnly today,
        TimeZoneInfo viewerZone
    )
    {
        string priorityWire = QuickCaptureParser.ToPriorityWire(task.Priority);
        WorkflowChoice priorityChoice = DefaultPriorityChoices.FirstOrDefault(c =>
            c.Value == priorityWire
        ) ?? DefaultPriorityChoices[3];
        string statusWire = task.Completed ? "done" : "open";
        string statusLabel = task.Completed ? "Completed" : "Open";

        IReadOnlyList<string> projectNames = [];
        if (
            !string.IsNullOrEmpty(task.ProjectId)
            && task.ProjectId != inboxProjectId
            && activeProjectsById.TryGetValue(task.ProjectId, out Project? project)
            && !project.IsInbox
        )
        {
            projectNames = [project.Name];
        }

        string[] tagNames = task
            .LabelIds.Select(id => labelsById.TryGetValue(id, out Label? label) ? label.Name : null)
            .Where(name => !string.IsNullOrEmpty(name))
            .Select(name => name!)
            .Distinct(StringComparer.Ordinal)
            .ToArray();

        string? effectiveDue = CivilDay.EffectiveCivilDay(task, viewerZone);
        string groupLabel = ComputeGroupLabel(
            query.Group,
            statusWire,
            priorityWire,
            projectNames,
            effectiveDue,
            today
        );

        JsonElement properties = JsonSerializer.SerializeToElement(
            new
            {
                dateCreated = task.CreatedAt,
                completedDate = ExtractDatePrefix(task.CompletedAt),
                deadline = task.Deadline,
            }
        );

        return new TaskItem(
            id: task.Id,
            title: task.Title,
            details: string.IsNullOrEmpty(task.Description) ? null : task.Description,
            status: statusWire,
            statusLabel: statusLabel,
            priority: priorityWire,
            priorityLabel: priorityChoice.Label,
            due: effectiveDue,
            scheduled: null,
            recurrence: task.RecurrenceRule,
            recurrenceAnchor: effectiveDue,
            projects: projectNames,
            contexts: [],
            tags: tagNames,
            isBlocked: false,
            isBlocking: false,
            isCompleted: task.Completed,
            isRecurring: task.IsRecurring,
            isPending: isPending,
            occurrenceDate: null,
            groupLabel: groupLabel
        )
        {
            ProfileId = "default",
            VaultPath = task.Id,
            ExpectedRevision = task.UpdatedAt,
            EffectiveDate = effectiveDue,
            HasCoreEffectiveDate = true,
            PriorityColor = priorityChoice.Color,
            Properties = properties,
            ProjectId = task.ProjectId,
            SectionId = task.SectionId,
            ParentId = task.ParentId,
            ChildOrder = task.ChildOrder,
        };
    }

    private static IReadOnlyList<FacetBoardColumnSnapshot> BuildBoardColumns(
        FacetCacheSnapshot snapshot,
        Dictionary<string, TaskItem> itemsById,
        HashSet<string> inactiveProjects,
        TaskListQuery query
    )
    {
        Project? scopedProject = null;
        if (query.Kind == TaskListKind.Project && !string.IsNullOrWhiteSpace(query.Scope))
        {
            scopedProject = snapshot.Projects.FirstOrDefault(p =>
                !inactiveProjects.Contains(p.Id)
                && (
                    string.Equals(p.Name, query.Scope, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(p.Id, query.Scope, StringComparison.Ordinal)
                )
            );
        }

        if (scopedProject is not null)
        {
            IReadOnlyList<FacetViewGroup> groups = FacetWorkspaceViews.ProjectProject(
                snapshot.Tasks,
                snapshot.Projects,
                snapshot.Sections,
                scopedProject.Id,
                grouping: "section",
                sort: "manual"
            );
            List<FacetBoardColumnSnapshot> columns = [];
            bool hasNoSection = groups.Any(g => g.SectionId is null);
            if (!hasNoSection)
            {
                columns.Add(
                    new FacetBoardColumnSnapshot(
                        NoSectionColumnValue,
                        "No section",
                        [],
                        IsSectionColumn: true
                    )
                );
            }
            foreach (FacetViewGroup group in groups)
            {
                columns.Add(
                    new FacetBoardColumnSnapshot(
                        group.SectionId ?? NoSectionColumnValue,
                        group.Title,
                        group.Tasks.Select(t => itemsById[t.Id]).ToArray(),
                        IsSectionColumn: true
                    )
                );
            }
            return columns;
        }

        IReadOnlyList<FacetViewGroup> priorityGroups =
            FacetWorkspaceViews.ProjectGlobalPriorityBoard(snapshot.Tasks, snapshot.Projects);
        return DefaultPriorityChoices
            .Select(
                (choice, idx) =>
                    new FacetBoardColumnSnapshot(
                        choice.Value,
                        choice.Label,
                        priorityGroups[idx].Tasks.Select(t => itemsById[t.Id]).ToArray(),
                        IsSectionColumn: false
                    )
            )
            .ToArray();
    }

    private static TaskListQuery ResolveSavedViewPresentation(
        FacetCacheSnapshot snapshot,
        TaskListQuery query
    )
    {
        if (query.Kind != TaskListKind.SavedView || string.IsNullOrWhiteSpace(query.Scope))
            return query;
        Filter? filter = snapshot.Filters.FirstOrDefault(f => !f.IsDeleted && f.Id == query.Scope);
        if (filter is null)
            return query;

        TaskSortChoice savedSort = TaskSortChoice.AsSynchronized;
        bool savedDescending = false;
        TaskGroupChoice savedGroup = TaskGroupChoice.None;
        if (snapshot.SavedViewPreferences.TryGetValue(filter.Id, out SavedViewPreferences? prefs))
        {
            savedSort = prefs.Sort;
            savedDescending = prefs.Descending;
            savedGroup = prefs.Group;
        }
        else if (TryParseLegacyFilterQuery(filter.Query, out SavedFilterPayload? legacy))
        {
            savedSort = legacy.Query.Sort;
            savedDescending = legacy.Query.Descending;
            savedGroup = legacy.Query.Group;
        }

        bool callerOverrodeSort = query.Sort != TaskSortChoice.AsSynchronized || query.Descending;
        return query with
        {
            Sort = callerOverrodeSort ? query.Sort : savedSort,
            Descending = callerOverrodeSort ? query.Descending : savedDescending,
            Group = query.Group != TaskGroupChoice.None ? query.Group : savedGroup,
        };
    }

    private static TaskItem[] BuildVisibleTasks(
        FacetCacheSnapshot snapshot,
        Dictionary<string, TaskItem> itemsById,
        HashSet<string> inactiveProjects,
        TaskListQuery query,
        DateOnly today,
        TimeZoneInfo viewerZone
    )
    {
        TaskListQuery effectiveQuery = query;
        IEnumerable<ProtocolTask> baseTasks;

        if (query.Kind == TaskListKind.SavedView && !string.IsNullOrWhiteSpace(query.Scope))
        {
            Filter? filter = snapshot.Filters.FirstOrDefault(f =>
                !f.IsDeleted && f.Id == query.Scope
            );
            if (filter is null)
            {
                baseTasks = FacetWorkspaceViews.TopLevelOpenTasks(
                    snapshot.Tasks,
                    snapshot.Projects
                );
            }
            else if (TryParseLegacyFilterQuery(filter.Query, out SavedFilterPayload? legacy))
            {
                effectiveQuery = legacy.Query with
                {
                    Search = string.IsNullOrWhiteSpace(query.Search)
                        ? legacy.Query.Search
                        : query.Search,
                    Sort = query.Sort,
                    Descending = query.Descending,
                    Group = query.Group,
                };
                baseTasks = SelectDestinationTasks(
                    snapshot,
                    inactiveProjects,
                    effectiveQuery,
                    today,
                    viewerZone
                );
            }
            else
            {
                try
                {
                    FacetFilterContext evalContext = new(
                        snapshot.Tasks,
                        snapshot.Projects,
                        snapshot.Sections,
                        snapshot.Labels,
                        today,
                        viewerZone
                    );
                    baseTasks = FacetFilterEvaluator.Parse(filter.Query).Evaluate(evalContext);
                }
                catch (FacetFilterParseException)
                {
                    baseTasks = [];
                }
            }
        }
        else
        {
            baseTasks = SelectDestinationTasks(
                snapshot,
                inactiveProjects,
                effectiveQuery,
                today,
                viewerZone
            );
        }

        IEnumerable<TaskItem> filtered = baseTasks.Select(t => itemsById[t.Id]);
        return ApplyQueryRefinements(filtered, effectiveQuery, today);
    }

    private static IEnumerable<ProtocolTask> SelectDestinationTasks(
        FacetCacheSnapshot snapshot,
        HashSet<string> inactiveProjects,
        TaskListQuery query,
        DateOnly today,
        TimeZoneInfo viewerZone
    )
    {
        switch (query.Kind)
        {
            case TaskListKind.Inbox:
                return FacetWorkspaceViews.ProjectInbox(snapshot.Tasks, snapshot.Projects)[0].Tasks;

            case TaskListKind.Today:
                return FacetWorkspaceViews
                    .ProjectToday(snapshot.Tasks, snapshot.Projects, today, viewerZone)
                    .SelectMany(g => g.Tasks);

            case TaskListKind.Upcoming:
                return FacetWorkspaceViews
                    .ProjectUpcoming(
                        snapshot.Tasks,
                        snapshot.Projects,
                        today,
                        viewerZone,
                        offset: 0
                    )
                    .SelectMany(g => g.Tasks);

            case TaskListKind.Completed:
                return FacetWorkspaceViews.ProjectCompleted(snapshot.Tasks)[0].Tasks;

            case TaskListKind.Project:
            {
                if (string.IsNullOrWhiteSpace(query.Scope))
                    return [];
                Project? project = snapshot.Projects.FirstOrDefault(p =>
                    !inactiveProjects.Contains(p.Id)
                    && (
                        string.Equals(p.Id, query.Scope, StringComparison.Ordinal)
                        || string.Equals(p.Name, query.Scope, StringComparison.OrdinalIgnoreCase)
                    )
                );
                if (project is null)
                    return [];
                List<ProtocolTask> projectTasks = FacetWorkspaceViews
                    .TopLevelOpenTasks(snapshot.Tasks, snapshot.Projects)
                    .Where(t => t.ProjectId == project.Id)
                    .ToList();
                projectTasks.Sort(FacetWorkspaceViews.CompareTasks);
                return projectTasks;
            }

            case TaskListKind.Tag:
            case TaskListKind.Context:
            {
                if (string.IsNullOrWhiteSpace(query.Scope))
                    return [];
                Label? label = snapshot.Labels.FirstOrDefault(l =>
                    !l.IsDeleted
                    && (
                        string.Equals(l.Id, query.Scope, StringComparison.Ordinal)
                        || string.Equals(l.Name, query.Scope, StringComparison.OrdinalIgnoreCase)
                    )
                );
                if (label is null)
                    return [];
                return FacetWorkspaceViews
                    .ProjectLabel(snapshot.Tasks, snapshot.Projects, snapshot.Labels, label.Id)[0]
                    .Tasks;
            }

            case TaskListKind.Board:
            {
                List<ProtocolTask> open = FacetWorkspaceViews.TopLevelOpenTasks(
                    snapshot.Tasks,
                    snapshot.Projects
                );
                open.Sort(FacetWorkspaceViews.CompareTasks);
                return open;
            }

            default:
            {
                bool includeCompleted = query.Statuses.Contains(
                    "done",
                    StringComparer.OrdinalIgnoreCase
                );
                List<ProtocolTask> browse = snapshot
                    .Tasks.Where(t =>
                        !t.IsDeleted
                        && string.IsNullOrEmpty(t.ParentId)
                        && !inactiveProjects.Contains(t.ProjectId)
                        && (!t.Completed || includeCompleted)
                    )
                    .ToList();
                browse.Sort(FacetWorkspaceViews.CompareTasks);
                return browse;
            }
        }
    }

    private static TaskItem[] ApplyQueryRefinements(
        IEnumerable<TaskItem> filtered,
        TaskListQuery query,
        DateOnly today
    )
    {
        if (!string.IsNullOrWhiteSpace(query.Search))
        {
            string needle = query.Search.Trim();
            filtered = filtered.Where(t =>
                t.Title.Contains(needle, StringComparison.OrdinalIgnoreCase)
                || (t.Details?.Contains(needle, StringComparison.OrdinalIgnoreCase) == true)
                || t.Projects.Any(p => p.Contains(needle, StringComparison.OrdinalIgnoreCase))
                || t.Tags.Any(tag => tag.Contains(needle, StringComparison.OrdinalIgnoreCase))
            );
        }

        if (query.Statuses.Count > 0)
        {
            filtered = filtered.Where(t =>
                query.Statuses.Contains(t.Status, StringComparer.OrdinalIgnoreCase)
            );
        }

        if (query.Priorities.Count > 0)
        {
            filtered = filtered.Where(t =>
                query.Priorities.Contains(t.Priority, StringComparer.OrdinalIgnoreCase)
            );
        }

        if (query.Projects.Count > 0)
        {
            filtered = filtered.Where(t =>
                t.Projects.Any(p => query.Projects.Contains(p, StringComparer.OrdinalIgnoreCase))
            );
        }

        if (query.Tags.Count > 0)
        {
            filtered = filtered.Where(t =>
                t.Tags.Any(tag => query.Tags.Contains(tag, StringComparer.OrdinalIgnoreCase))
            );
        }

        if (query.Contexts.Count > 0)
        {
            filtered = filtered.Where(t =>
                t.Contexts.Any(ctx =>
                    query.Contexts.Contains(ctx, StringComparer.OrdinalIgnoreCase)
                )
            );
        }

        if (query.HasNoDueDate)
        {
            filtered = filtered.Where(t => string.IsNullOrEmpty(t.Due));
        }

        IEnumerable<TaskItem> sorted = query.Sort switch
        {
            TaskSortChoice.DueDate or TaskSortChoice.EffectiveDate => query.Descending
                ? filtered
                    .OrderByDescending(t => t.Due is not null)
                    .ThenByDescending(t => t.Due, StringComparer.Ordinal)
                    .ThenBy(t => t.ChildOrder)
                : filtered
                    .OrderBy(t => t.Due is null)
                    .ThenBy(t => t.Due, StringComparer.Ordinal)
                    .ThenBy(t => t.ChildOrder),
            TaskSortChoice.Priority => query.Descending
                ? filtered
                    .OrderByDescending(t => PriorityRank(t.Priority))
                    .ThenBy(t => t.ChildOrder)
                : filtered.OrderBy(t => PriorityRank(t.Priority)).ThenBy(t => t.ChildOrder),
            TaskSortChoice.Title => query.Descending
                ? filtered.OrderByDescending(t => t.Title, StringComparer.OrdinalIgnoreCase)
                : filtered.OrderBy(t => t.Title, StringComparer.OrdinalIgnoreCase),
            _ => query.Descending ? filtered.Reverse() : filtered,
        };

        return sorted
            .Select(task =>
            {
                string label = ComputeGroupLabel(
                    query.Group,
                    task.Status,
                    task.Priority,
                    task.Projects,
                    task.Due,
                    today
                );
                return label == task.GroupLabel ? task : MakeTaskWithGroup(task, label);
            })
            .ToArray();
    }

    private static TaskItem MakeTaskWithGroup(TaskItem source, string groupLabel) =>
        new(
            source.Id,
            source.Title,
            source.Details,
            source.Status,
            source.StatusLabel,
            source.Priority,
            source.PriorityLabel,
            source.Due,
            source.Scheduled,
            source.Recurrence,
            source.RecurrenceAnchor,
            source.Projects,
            source.Contexts,
            source.Tags,
            source.IsBlocked,
            source.IsBlocking,
            source.IsCompleted,
            source.IsRecurring,
            source.IsPending,
            source.OccurrenceDate,
            groupLabel
        )
        {
            ProfileId = source.ProfileId,
            VaultPath = source.VaultPath,
            ExpectedRevision = source.ExpectedRevision,
            EffectiveDate = source.EffectiveDate,
            HasCoreEffectiveDate = source.HasCoreEffectiveDate,
            StatusColor = source.StatusColor,
            PriorityColor = source.PriorityColor,
            Properties = source.Properties,
            ProjectId = source.ProjectId,
            SectionId = source.SectionId,
            ParentId = source.ParentId,
            ChildOrder = source.ChildOrder,
        };

    private static string ComputeGroupLabel(
        TaskGroupChoice group,
        string status,
        string priority,
        IReadOnlyList<string> projects,
        string? due,
        DateOnly today
    ) =>
        group switch
        {
            TaskGroupChoice.Status => status,
            TaskGroupChoice.Priority => priority,
            TaskGroupChoice.Project => projects.Count > 0 ? projects[0] : "Inbox",
            TaskGroupChoice.Date => ClassifyDateBucket(due, today),
            _ => string.Empty,
        };

    private static string ClassifyDateBucket(string? due, DateOnly today)
    {
        if (!CivilDay.TryParse(due, out DateOnly date))
            return "No date";
        if (date < today)
            return "Overdue";
        if (date == today)
            return "Today";
        if (date == today.AddDays(1))
            return "Tomorrow";
        return "Upcoming";
    }

    private static int PriorityRank(string priority) =>
        priority switch
        {
            "p1" => 1,
            "p2" => 2,
            "p3" => 3,
            _ => 4,
        };

    private static HashSet<string> CollectPendingTaskIds(IReadOnlyList<QueuedCommand> outbox)
    {
        HashSet<string> ids = new(StringComparer.Ordinal);
        foreach (QueuedCommand item in outbox)
        {
            switch (item.Command)
            {
                case SyncCommand.TaskAdd:
                    ids.Add(item.TempId ?? item.Uuid);
                    break;
                case SyncCommand.TaskUpdate { Args.Id: var id }:
                    ids.Add(id);
                    break;
                case SyncCommand.TaskComplete { Args.Id: var id }:
                    ids.Add(id);
                    break;
                case SyncCommand.TaskUncomplete { Args.Id: var id }:
                    ids.Add(id);
                    break;
                case SyncCommand.TaskReorder { Args.Id: var id }:
                    ids.Add(id);
                    break;
                case SyncCommand.TaskDelete { Args.Id: var id }:
                    ids.Add(id);
                    break;
            }
        }
        return ids;
    }

    private DateOnly CurrentLocalDate() =>
        DateOnly.FromDateTime(
            TimeZoneInfo.ConvertTime(_time.GetUtcNow(), _time.LocalTimeZone).DateTime
        );

    private static string? NormalizeServerUrl(string? serverUrl)
    {
        if (string.IsNullOrWhiteSpace(serverUrl))
            return null;
        string trimmed = serverUrl.Trim();
        if (
            !Uri.TryCreate(trimmed, UriKind.Absolute, out Uri? uri)
            || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps)
        )
        {
            throw new FacetValidationException("Enter an absolute HTTP or HTTPS Facet server URL.");
        }
        return trimmed.TrimEnd('/');
    }

    private static string? ExtractDatePrefix(string? value) =>
        !string.IsNullOrWhiteSpace(value) && value.Length >= 10 ? value[..10] : null;

    private async Task RunSerializedAsync(Func<Task> operation, CancellationToken cancellationToken)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        await _operations.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            await operation().ConfigureAwait(false);
        }
        finally
        {
            _operations.Release();
        }
    }

    private async Task<T> RunSerializedAsync<T>(
        Func<Task<T>> operation,
        CancellationToken cancellationToken
    )
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        await _operations.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            return await operation().ConfigureAwait(false);
        }
        finally
        {
            _operations.Release();
        }
    }
}

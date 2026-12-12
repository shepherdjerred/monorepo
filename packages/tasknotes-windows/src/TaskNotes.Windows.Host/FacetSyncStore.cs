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

    /// <summary>Default foreground incremental sync polling interval.</summary>
    public static readonly TimeSpan DefaultPollInterval = TimeSpan.FromSeconds(45);

    /// <summary>Default initial backoff delay after a transient sync failure.</summary>
    public static readonly TimeSpan DefaultInitialBackoffDelay = TimeSpan.FromSeconds(2);

    /// <summary>Default maximum backoff delay after repeated transient sync failures.</summary>
    public static readonly TimeSpan DefaultMaxBackoffDelay = TimeSpan.FromSeconds(60);

    private static readonly WorkflowChoice[] DefaultStatusChoices =
    [
        new("open", "Open"),
        new("done", "Completed"),
    ];

    private static readonly WorkflowChoice[] DefaultPriorityChoices =
    [
        new("p1", "Priority 1") { Color = FacetDesignTokens.Light.Priority.P1.Hex },
        new("p2", "Priority 2") { Color = FacetDesignTokens.Light.Priority.P2.Hex },
        new("p3", "Priority 3") { Color = FacetDesignTokens.Light.Priority.P3.Hex },
        new("p4", "Priority 4") { Color = FacetDesignTokens.Light.Priority.P4.Hex },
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
    private readonly INetworkConnectivityMonitor? _networkMonitor;
    private readonly bool _ownsNetworkMonitor;
    private readonly TimeSpan _pollInterval;
    private readonly TimeSpan _initialBackoffDelay;
    private readonly TimeSpan _maxBackoffDelay;
    private readonly SemaphoreSlim _localLock = new(1, 1);
    private readonly SemaphoreSlim _syncLock = new(1, 1);
    private readonly CancellationTokenSource _disposeCts = new();
    private readonly CoalescingTaskPump _syncPump;
    private readonly ITimer _pollTimer;
    private readonly ITimer _backoffTimer;
    private readonly List<UndoBatchEntry> _undoStack = [];
    private readonly string _feedbackSessionId = Guid.NewGuid().ToString("N");
    private long _feedbackGeneration;
    private long _publicationSequence;
    private long _syncGeneration;
    private long _syncRequestedVersion;
    private long _lastSyncStartedVersion;
    private int _consecutiveTransientFailures;
    private bool _isForegroundActive = true;
    private string? _serverUrl;
    private string? _token;
    private TaskNotesSyncState _syncState = TaskNotesSyncState.Unconfigured;
    private string? _userFacingError;
    private TaskListQuery _query = TaskListQuery.Today;
    private FacetCacheSnapshot _snapshot;
    private int _disposed;

    /// <summary>Initializes a directory-backed sync store opening <c>facet-sync.sqlite3</c>.</summary>
    public FacetSyncStore(
        string directory,
        HttpClient? httpClient = null,
        TimeProvider? timeProvider = null,
        bool autoSyncOnMutate = true,
        INetworkConnectivityMonitor? networkMonitor = null,
        TimeSpan? pollInterval = null,
        bool ownsNetworkMonitor = false
    )
        : this(
            FacetSqliteCache.OpenDirectory(directory),
            httpClient is null
                ? new FacetApiClient()
                : new FacetApiClient(httpClient, ownsClient: false),
            timeProvider,
            autoSyncOnMutate,
            ownsCache: true,
            ownsClient: true,
            networkMonitor: networkMonitor,
            pollInterval: pollInterval,
            ownsNetworkMonitor: ownsNetworkMonitor
        ) { }

    /// <summary>Initializes a sync store over explicit SQLite cache and HTTP client instances.</summary>
    public FacetSyncStore(
        FacetSqliteCache cache,
        FacetApiClient apiClient,
        TimeProvider? timeProvider = null,
        bool autoSyncOnMutate = true,
        bool ownsCache = true,
        bool ownsClient = true,
        INetworkConnectivityMonitor? networkMonitor = null,
        TimeSpan? pollInterval = null,
        bool ownsNetworkMonitor = false,
        TimeSpan? initialBackoffDelay = null,
        TimeSpan? maxBackoffDelay = null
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
        _networkMonitor = networkMonitor;
        _ownsNetworkMonitor = ownsNetworkMonitor;
        _pollInterval = pollInterval ?? DefaultPollInterval;
        _initialBackoffDelay = initialBackoffDelay ?? DefaultInitialBackoffDelay;
        _maxBackoffDelay = maxBackoffDelay ?? DefaultMaxBackoffDelay;
        _syncPump = new CoalescingTaskPump(PumpSyncAsync);
        _pollTimer = _time.CreateTimer(
            static state => ((FacetSyncStore)state!).OnPollTimerTick(),
            this,
            Timeout.InfiniteTimeSpan,
            Timeout.InfiniteTimeSpan
        );
        _backoffTimer = _time.CreateTimer(
            static state => ((FacetSyncStore)state!).OnBackoffTimerTick(),
            this,
            Timeout.InfiniteTimeSpan,
            Timeout.InfiniteTimeSpan
        );
        if (_networkMonitor is not null)
            _networkMonitor.ConnectivityRestored += OnConnectivityRestored;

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

    /// <summary>Computes bounded exponential backoff delay for transient sync failures.</summary>
    public static TimeSpan ComputeBackoffDelay(
        int consecutiveFailures,
        TimeSpan? initialDelay = null,
        TimeSpan? maxDelay = null
    )
    {
        TimeSpan initial = initialDelay ?? DefaultInitialBackoffDelay;
        TimeSpan max = maxDelay ?? DefaultMaxBackoffDelay;
        int exponent = Math.Clamp(consecutiveFailures - 1, 0, 10);
        double scaledMs = initial.TotalMilliseconds * Math.Pow(2, exponent);
        double boundedMs = Math.Min(scaledMs, max.TotalMilliseconds);
        return TimeSpan.FromMilliseconds(Math.Max(1, boundedMs));
    }

    /// <summary>Resolves an entity ID through persisted <c>temp_id_mapping</c> entries.</summary>
    public string ResolveId(string id) => State.ResolveId(id);

    /// <summary>Pauses or resumes periodic foreground incremental sync polling.</summary>
    public void SetForegroundActive(bool active)
    {
        if (IsDisposed)
            return;
        _isForegroundActive = active;
        UpdatePollingTimer();
    }

    /// <summary>Checks whether an applied feedback event still belongs to this active store session.</summary>
    public bool OwnsFeedback(FacetAppliedFeedback feedback)
    {
        ArgumentNullException.ThrowIfNull(feedback);
        return !IsDisposed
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

    /// <summary>Undoes the latest outcome when its receipt matches.</summary>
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
    ) => InitializeAsync(serverUrl, token, allowDiscardPendingOutbox: false, cancellationToken);

    /// <summary>Restores cached state and synchronizes the configured server, guarding unsynced outbox items on origin switches.</summary>
    public async Task InitializeAsync(
        string? serverUrl,
        string? token,
        bool allowDiscardPendingOutbox,
        CancellationToken cancellationToken = default
    )
    {
        bool shouldSync = false;
        await RunLocalAsync(
                () =>
                {
                    string? normalizedUrl = NormalizeServerUrl(serverUrl);
                    string? normalizedToken = string.IsNullOrWhiteSpace(token)
                        ? null
                        : token.Trim();
                    _snapshot = _cache.ReadSnapshot();

                    if (normalizedUrl is null)
                    {
                        Interlocked.Increment(ref _syncGeneration);
                        _serverUrl = null;
                        _token = null;
                        _consecutiveTransientFailures = 0;
                        CancelBackoffTimer();
                        UpdatePollingTimer();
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
                        _snapshot = _cache.ResetForServer(normalizedUrl, allowDiscardPendingOutbox);
                        _undoStack.Clear();
                        Interlocked.Increment(ref _feedbackGeneration);
                    }

                    Interlocked.Increment(ref _syncGeneration);
                    _serverUrl = normalizedUrl;
                    _token = normalizedToken;
                    _consecutiveTransientFailures = 0;
                    CancelBackoffTimer();
                    UpdatePollingTimer();
                    PublishSnapshot(TaskNotesSyncState.Synchronizing, null);
                    shouldSync = true;
                },
                cancellationToken
            )
            .ConfigureAwait(false);

        if (shouldSync)
            await SynchronizeAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public Task ReconfigureAsync(
        string? serverUrl,
        string? token,
        CancellationToken cancellationToken = default
    ) => InitializeAsync(serverUrl, token, allowDiscardPendingOutbox: false, cancellationToken);

    /// <inheritdoc />
    public Task ReconfigureAsync(
        string? serverUrl,
        string? token,
        bool allowDiscardPendingOutbox,
        CancellationToken cancellationToken = default
    ) => InitializeAsync(serverUrl, token, allowDiscardPendingOutbox, cancellationToken);

    /// <inheritdoc />
    public async Task RefreshAsync(CancellationToken cancellationToken = default)
    {
        bool shouldSync = false;
        await RunLocalAsync(
                () =>
                {
                    _snapshot = _cache.ReadSnapshot();
                    if (_serverUrl is null)
                    {
                        PublishSnapshot(TaskNotesSyncState.Unconfigured, null);
                        return;
                    }
                    _consecutiveTransientFailures = 0;
                    CancelBackoffTimer();
                    PublishSnapshot(TaskNotesSyncState.Synchronizing, null);
                    shouldSync = true;
                },
                cancellationToken
            )
            .ConfigureAwait(false);

        if (shouldSync)
            await SynchronizeAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public Task SetQueryAsync(TaskListQuery query, CancellationToken cancellationToken = default) =>
        RunLocalAsync(
            () =>
            {
                ArgumentNullException.ThrowIfNull(query);
                _query = RemapQuery(query, _snapshot.TempIdMapping);
                PublishSnapshot(_syncState, _userFacingError);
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
        if (Interlocked.Exchange(ref _disposed, 1) == 1)
            return;

        Interlocked.Increment(ref _feedbackGeneration);
        Interlocked.Increment(ref _syncGeneration);

        _pollTimer.Dispose();
        _backoffTimer.Dispose();

        if (_networkMonitor is not null)
        {
            _networkMonitor.ConnectivityRestored -= OnConnectivityRestored;
            if (_ownsNetworkMonitor)
                _networkMonitor.Dispose();
        }

        await _disposeCts.CancelAsync().ConfigureAwait(false);
        await _syncPump.DisposeAsync().ConfigureAwait(false);

        await _syncLock.WaitAsync().ConfigureAwait(false);
        try
        {
            await _localLock.WaitAsync().ConfigureAwait(false);
            try
            {
                if (_ownsClient)
                    _apiClient.Dispose();
                if (_ownsCache)
                    _cache.Dispose();
            }
            finally
            {
                _localLock.Release();
            }
        }
        finally
        {
            _syncLock.Release();
        }

        _disposeCts.Dispose();
        _syncLock.Dispose();
        _localLock.Dispose();
    }

    private bool IsDisposed => Volatile.Read(ref _disposed) == 1;

    private async Task PumpSyncAsync()
    {
        if (IsDisposed)
            return;
        try
        {
            await SynchronizeAsync(_disposeCts.Token, skipIfAlreadySynced: true)
                .ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (_disposeCts.IsCancellationRequested)
        {
            // Expected during store disposal.
        }
    }

    private async Task SynchronizeAsync(
        CancellationToken cancellationToken,
        bool skipIfAlreadySynced = false
    )
    {
        using CancellationTokenSource linked = CancellationTokenSource.CreateLinkedTokenSource(
            cancellationToken,
            _disposeCts.Token
        );
        CancellationToken token = linked.Token;

        await _syncLock.WaitAsync(token).ConfigureAwait(false);
        try
        {
            if (
                skipIfAlreadySynced
                && Volatile.Read(ref _lastSyncStartedVersion)
                    >= Volatile.Read(ref _syncRequestedVersion)
            )
            {
                return;
            }
            await RunSyncPassUnderSyncLockAsync(forceFullSync: false, token).ConfigureAwait(false);
        }
        finally
        {
            _syncLock.Release();
        }
    }

    private async Task RunSyncPassUnderSyncLockAsync(
        bool forceFullSync,
        CancellationToken cancellationToken
    )
    {
        string? serverUrl = null;
        string? authToken = null;
        long generation = 0;
        string? syncToken = null;
        IReadOnlyList<QueuedCommand> outbox = [];
        HashSet<string> sentUuids = new(StringComparer.Ordinal);

        await _localLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (IsDisposed)
                return;
            _snapshot = _cache.ReadSnapshot();
            if (_serverUrl is null)
            {
                PublishSnapshot(TaskNotesSyncState.Unconfigured, null);
                return;
            }
            serverUrl = _serverUrl;
            authToken = _token;
            generation = Volatile.Read(ref _syncGeneration);
            Volatile.Write(ref _lastSyncStartedVersion, Volatile.Read(ref _syncRequestedVersion));
            syncToken = forceFullSync ? null : _snapshot.SyncToken;
            outbox = forceFullSync ? [] : _snapshot.Outbox;
            sentUuids = outbox.Select(c => c.Uuid).ToHashSet(StringComparer.Ordinal);
        }
        finally
        {
            _localLock.Release();
        }

        SyncRequest request = new(SyncToken: syncToken, ResourceTypes: null, Commands: outbox);
        bool needsRecovery = false;

        try
        {
            SyncResponse response = await _apiClient
                .SyncAsync(serverUrl, authToken, request, cancellationToken)
                .ConfigureAwait(false);
            DateTimeOffset syncedAt = _time.GetUtcNow();

            await _localLock.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                if (IsDisposed || generation != Volatile.Read(ref _syncGeneration))
                    return;

                ApplySyncResponseOutcome outcome = _cache.ApplySyncResponseWithOutcome(
                    response,
                    sentUuids,
                    syncedAt,
                    serverUrl
                );
                _snapshot = outcome.Snapshot;
                if (response.TempIdMapping.Count > 0)
                {
                    RemapUndoStack(response.TempIdMapping);
                    _query = RemapQuery(_query, _snapshot.TempIdMapping);
                }

                _consecutiveTransientFailures = 0;
                CancelBackoffTimer();
                UpdatePollingTimer();
                PublishSnapshot(TaskNotesSyncState.Connected, null);
                needsRecovery =
                    outcome.NewlyParkedCount > 0 && !response.FullSync && !forceFullSync;
            }
            finally
            {
                _localLock.Release();
            }
        }
        catch (FacetAuthenticationException auth)
        {
            await ApplySyncFailureAsync(
                    generation,
                    TaskNotesSyncState.AuthenticationFailure,
                    auth.Message,
                    scheduleBackoff: false
                )
                .ConfigureAwait(false);
            return;
        }
        catch (FacetNetworkException network)
        {
            await ApplySyncFailureAsync(
                    generation,
                    TaskNotesSyncState.CachedOffline,
                    network.Message,
                    scheduleBackoff: true
                )
                .ConfigureAwait(false);
            return;
        }
        catch (FacetApiException api)
        {
            await ApplySyncFailureAsync(
                    generation,
                    TaskNotesSyncState.SynchronizationError,
                    $"{api.Message} (HTTP {api.StatusCode})",
                    scheduleBackoff: IsTransientStatusCode(api.StatusCode)
                )
                .ConfigureAwait(false);
            return;
        }

        if (needsRecovery)
        {
            await RunSyncPassUnderSyncLockAsync(forceFullSync: true, cancellationToken)
                .ConfigureAwait(false);
        }
    }

    private async Task ApplySyncFailureAsync(
        long generation,
        TaskNotesSyncState failureState,
        string errorMessage,
        bool scheduleBackoff
    )
    {
        if (IsDisposed)
            return;
        await _localLock.WaitAsync().ConfigureAwait(false);
        try
        {
            if (IsDisposed || generation != Volatile.Read(ref _syncGeneration))
                return;

            PublishSnapshot(failureState, errorMessage);
            if (scheduleBackoff)
            {
                _consecutiveTransientFailures++;
                TimeSpan delay = ComputeBackoffDelay(
                    _consecutiveTransientFailures,
                    _initialBackoffDelay,
                    _maxBackoffDelay
                );
                _ = _backoffTimer.Change(delay, Timeout.InfiniteTimeSpan);
            }
            else
            {
                _consecutiveTransientFailures = 0;
                CancelBackoffTimer();
                UpdatePollingTimer();
            }
        }
        finally
        {
            _localLock.Release();
        }
    }

    private static bool IsTransientStatusCode(ushort statusCode) =>
        statusCode is >= 500 or 408 or 429;

    private void CompleteLocalMutationUnlocked()
    {
        TaskNotesSyncState nextState =
            _serverUrl is null ? TaskNotesSyncState.Unconfigured
            : _syncState == TaskNotesSyncState.Connected ? TaskNotesSyncState.Connected
            : _syncState == TaskNotesSyncState.AuthenticationFailure
                ? TaskNotesSyncState.AuthenticationFailure
            : TaskNotesSyncState.CachedOffline;
        PublishSnapshot(nextState, _userFacingError);
    }

    private void SignalMutationSync()
    {
        if (IsDisposed || !_autoSyncOnMutate || _serverUrl is null)
            return;
        RequestPumpSync();
    }

    private void RequestPumpSync()
    {
        if (IsDisposed || _serverUrl is null)
            return;
        Interlocked.Increment(ref _syncRequestedVersion);
        try
        {
            _syncPump.Request();
        }
        catch (ObjectDisposedException)
        {
            // Store disposed concurrently with timer/event callback.
        }
    }

    private void OnPollTimerTick()
    {
        if (
            IsDisposed
            || !_isForegroundActive
            || _serverUrl is null
            || _syncState == TaskNotesSyncState.AuthenticationFailure
        )
        {
            return;
        }
        RequestPumpSync();
    }

    private void OnBackoffTimerTick()
    {
        if (
            IsDisposed
            || _serverUrl is null
            || _syncState == TaskNotesSyncState.AuthenticationFailure
        )
        {
            return;
        }
        RequestPumpSync();
    }

    private void OnConnectivityRestored(object? sender, EventArgs args)
    {
        _ = sender;
        _ = args;
        if (
            IsDisposed
            || _serverUrl is null
            || _syncState == TaskNotesSyncState.AuthenticationFailure
        )
        {
            return;
        }
        Interlocked.Exchange(ref _consecutiveTransientFailures, 0);
        CancelBackoffTimer();
        RequestPumpSync();
    }

    private void UpdatePollingTimer()
    {
        if (
            IsDisposed
            || !_isForegroundActive
            || _serverUrl is null
            || _syncState == TaskNotesSyncState.AuthenticationFailure
            || _pollInterval <= TimeSpan.Zero
            || _pollInterval == Timeout.InfiniteTimeSpan
        )
        {
            _ = _pollTimer.Change(Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan);
            return;
        }
        _ = _pollTimer.Change(_pollInterval, _pollInterval);
    }

    private void CancelBackoffTimer()
    {
        if (!IsDisposed)
            _ = _backoffTimer.Change(Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan);
    }

    private static TaskListQuery RemapQuery(
        TaskListQuery query,
        IReadOnlyDictionary<string, string> mapping
    )
    {
        if (string.IsNullOrWhiteSpace(query.Scope) || mapping.Count == 0)
            return query;
        string resolved = FacetSqliteCache.ResolveEntityId(query.Scope, mapping);
        return string.Equals(resolved, query.Scope, StringComparison.Ordinal)
            ? query
            : query with
            {
                Scope = resolved,
            };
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
        TaskListQuery activeQuery = ResolveSavedViewPresentation(
            snapshot,
            RemapQuery(_query, snapshot.TempIdMapping)
        );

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
            TempIdMapping = snapshot.TempIdMapping,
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
            string resolvedScope = FacetSqliteCache.ResolveEntityId(
                query.Scope,
                snapshot.TempIdMapping
            );
            scopedProject = snapshot.Projects.FirstOrDefault(p =>
                !inactiveProjects.Contains(p.Id)
                && (
                    string.Equals(p.Name, resolvedScope, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(p.Id, resolvedScope, StringComparison.Ordinal)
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
            string resolvedScope = FacetSqliteCache.ResolveEntityId(
                query.Scope,
                snapshot.TempIdMapping
            );
            Filter? filter = snapshot.Filters.FirstOrDefault(f =>
                !f.IsDeleted && f.Id == resolvedScope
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
                string resolvedScope = FacetSqliteCache.ResolveEntityId(
                    query.Scope,
                    snapshot.TempIdMapping
                );
                Project? project = snapshot.Projects.FirstOrDefault(p =>
                    !inactiveProjects.Contains(p.Id)
                    && (
                        string.Equals(p.Id, resolvedScope, StringComparison.Ordinal)
                        || string.Equals(p.Name, resolvedScope, StringComparison.OrdinalIgnoreCase)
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
                string resolvedScope = FacetSqliteCache.ResolveEntityId(
                    query.Scope,
                    snapshot.TempIdMapping
                );
                Label? label = snapshot.Labels.FirstOrDefault(l =>
                    !l.IsDeleted
                    && (
                        string.Equals(l.Id, resolvedScope, StringComparison.Ordinal)
                        || string.Equals(l.Name, resolvedScope, StringComparison.OrdinalIgnoreCase)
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
                case SyncCommand.TaskMove { Args.Tasks: var moved }:
                    foreach (TaskMoveEntry entry in moved)
                        ids.Add(entry.Id);
                    break;
                case SyncCommand.TaskReschedule { Args.Tasks: var rescheduled }:
                    foreach (TaskScheduleEntry entry in rescheduled)
                        ids.Add(entry.Id);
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

    private async Task RunLocalAsync(Action operation, CancellationToken cancellationToken)
    {
        ObjectDisposedException.ThrowIf(IsDisposed, this);
        await _localLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            ObjectDisposedException.ThrowIf(IsDisposed, this);
            operation();
        }
        finally
        {
            _localLock.Release();
        }
    }

    private async Task<T> RunLocalAsync<T>(Func<T> operation, CancellationToken cancellationToken)
    {
        ObjectDisposedException.ThrowIf(IsDisposed, this);
        await _localLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            ObjectDisposedException.ThrowIf(IsDisposed, this);
            return operation();
        }
        finally
        {
            _localLock.Release();
        }
    }
}

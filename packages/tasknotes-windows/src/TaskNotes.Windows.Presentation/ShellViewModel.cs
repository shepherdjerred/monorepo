using System.Collections.ObjectModel;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Microsoft.Extensions.Logging;
using TaskNotes.Windows.Host;

namespace TaskNotes.Windows.Presentation
{
    /// <summary>Portable state and commands for the main TaskNotes shell.</summary>
    public sealed partial class ShellViewModel : ObservableObject, IDisposable
    {
        /// <summary>Every configured workflow value remains a real board column.</summary>
        public ObservableCollection<BoardColumn> BoardColumns { get; } = [];

        /// <summary>Core-derived observable task groups diffed in place for smooth native list transitions.</summary>
        public ObservableCollection<TaskRowGroup> TaskGroups { get; } = [];

        private readonly ITaskNotesStore _store;
        private readonly IUiDispatcher _dispatcher;
        private readonly ILogger<ShellViewModel> _logger;
        private readonly TimeProvider _time;
        private TaskNotesState _state;
        private NavigationRoute _route = NavigationRoute.Parse("today");
        private bool _disposed;

        /// <summary>Initializes shell state over the serialized store facade.</summary>
        public ShellViewModel(
            ITaskNotesStore store,
            IUiDispatcher dispatcher,
            ILogger<ShellViewModel> logger,
            TimeProvider? timeProvider = null
        )
        {
            _store = store ?? throw new ArgumentNullException(nameof(store));
            _dispatcher = dispatcher ?? throw new ArgumentNullException(nameof(dispatcher));
            _logger = logger ?? throw new ArgumentNullException(nameof(logger));
            _time = timeProvider ?? TimeProvider.System;
            _state = store.State;
            RefreshCommand = new AsyncRelayCommand(token =>
                ExecuteAsync("refresh", actionToken => _store.RefreshAsync(actionToken), token)
            );
            UndoCompletionCommand = new AsyncRelayCommand(
                token =>
                    ExecuteAsync(
                        "undo-completion",
                        actionToken => _store.UndoCompletionAsync(actionToken),
                        token
                    ),
                () => State.CanUndoCompletion
            );
            _store.StateChanged += StoreStateChanged;
            ApplyState();
        }

        /// <summary>Gets the latest store snapshot.</summary>
        public TaskNotesState State
        {
            get => _state;
            private set
            {
                if (SetProperty(ref _state, value))
                {
                    OnPropertyChanged(nameof(VisibleTasks));
                    OnPropertyChanged(nameof(TaskCountLabel));
                    OnPropertyChanged(nameof(EmptyTitle));
                    OnPropertyChanged(nameof(EmptyDescription));
                    OnPropertyChanged(nameof(SavedViews));
                    OnPropertyChanged(nameof(ParkedChanges));
                    OnPropertyChanged(nameof(StatusMessage));
                    OnPropertyChanged(nameof(StatusSeverity));
                    OnPropertyChanged(nameof(SavedNotice));
                    OnPropertyChanged(nameof(SavedMaintenance));
                    NotifyWorkspacePropertiesChanged();
                    UndoCompletionCommand.NotifyCanExecuteChanged();
                }
            }
        }

        /// <summary>Gets the current destination descriptor.</summary>
        public NavigationRoute Route
        {
            get => _route;
            private set
            {
                if (SetProperty(ref _route, value))
                {
                    OnPropertyChanged(nameof(CurrentQuery));
                    OnPropertyChanged(nameof(HeaderTitle));
                    OnPropertyChanged(nameof(HeaderSubtitle));
                    OnPropertyChanged(nameof(IsTodayView));
                    OnPropertyChanged(nameof(IsUpcomingView));
                    OnPropertyChanged(nameof(IsProjectView));
                }
            }
        }

        /// <summary>Gets the current core-backed query.</summary>
        public TaskListQuery CurrentQuery => Route.Query ?? State.Query;

        /// <summary>Gets visible task rows.</summary>
        public IReadOnlyList<TaskItem> VisibleTasks => State.VisibleTasks;

        /// <summary>
        /// Selects the next row identifier to focus when <paramref name="removedId"/> leaves the list,
        /// preferring the next surviving sibling, then the preceding surviving sibling, then the first remaining row, or <see langword="null"/> when empty.
        /// </summary>
        public static string? SelectFocusTargetAfterRemoval(
            IReadOnlyList<string> previousIds,
            IReadOnlyList<string> remainingIds,
            string? removedId
        )
        {
            ArgumentNullException.ThrowIfNull(previousIds);
            ArgumentNullException.ThrowIfNull(remainingIds);
            if (string.IsNullOrEmpty(removedId) || remainingIds.Count == 0)
                return null;
            HashSet<string> remaining = new(remainingIds, StringComparer.Ordinal);
            if (remaining.Contains(removedId))
                return removedId;
            int removedIndex = -1;
            for (int index = 0; index < previousIds.Count; index++)
            {
                if (string.Equals(previousIds[index], removedId, StringComparison.Ordinal))
                {
                    removedIndex = index;
                    break;
                }
            }
            if (removedIndex < 0)
                return remainingIds[0];
            for (int next = removedIndex + 1; next < previousIds.Count; next++)
            {
                if (remaining.Contains(previousIds[next]))
                    return previousIds[next];
            }
            for (int previous = removedIndex - 1; previous >= 0; previous--)
            {
                if (remaining.Contains(previousIds[previous]))
                    return previousIds[previous];
            }
            return remainingIds[0];
        }

        /// <summary>Count is scoped to the visible query, never invented from a page.</summary>
        public string TaskCountLabel =>
            $"{VisibleTasks.Count} {(VisibleTasks.Count == 1 ? "task" : "tasks")}";

        /// <summary>Empty, loading and configuration states retain distinct meanings.</summary>
        public string EmptyTitle =>
            State.SyncState switch
            {
                TaskNotesSyncState.Unconfigured => "Connect to Facet",
                TaskNotesSyncState.Loading => "Loading your tasks…",
                _ when State.Query.Search.Length > 0 => "No matching tasks",
                _ => State.Query.Kind == TaskListKind.Today
                    ? "You’re all caught up"
                    : "No tasks here yet",
            };

        /// <summary>Actionable empty copy without treating an offline cache as empty success.</summary>
        public string EmptyDescription =>
            State.SyncState switch
            {
                TaskNotesSyncState.Unconfigured =>
                    "Open Settings to configure your Facet server URL and API token.",
                TaskNotesSyncState.Loading => "Reading saved tasks on this device.",
                TaskNotesSyncState.AuthenticationFailure =>
                    "Update your API token in Settings. Saved tasks remain on this device.",
                TaskNotesSyncState.SynchronizationError => State.UserFacingError
                    ?? "Refresh or review parked changes in Settings.",
                TaskNotesSyncState.CachedOffline =>
                    "You’re viewing saved tasks offline. New changes will sync when connected.",
                _ when State.Query.Search.Length > 0 =>
                    "Try a different search or clear the filters.",
                _ => "Add a task below, or use Ctrl+N for Quick Add.",
            };

        private string GroupTitle(string key) =>
            State.Query.Group switch
            {
                TaskGroupChoice.Status => State
                    .StatusChoices.FirstOrDefault(choice => choice.Value == key)
                    ?.Label
                    ?? key,
                TaskGroupChoice.Priority => State
                    .PriorityChoices.FirstOrDefault(choice => choice.Value == key)
                    ?.Label
                    ?? key,
                _ => key,
            };

        /// <summary>Gets saved-view navigation entries.</summary>
        public IReadOnlyList<SavedViewDefinition> SavedViews => State.SavedViews;

        /// <summary>Gets parked mutations.</summary>
        public IReadOnlyList<ParkedChange> ParkedChanges => State.ParkedChanges;

        /// <summary>Gets fixed Saved copy only for the complete current owner fence.</summary>
        public FacetSavedNotice? SavedNotice =>
            State.SavedNotice is { } notice
            && State.SavedNoticeOwner is { } owner
            && notice.BelongsTo(owner)
                ? notice
                : null;

        /// <summary>Gets cleanup information without replacing the applied Saved outcome.</summary>
        public string? SavedMaintenance => State.SavedMaintenance;

        /// <summary>Gets Open board rows.</summary>
        public ObservableCollection<TaskItem> OpenBoardTasks { get; } = [];

        /// <summary>Gets in-progress board rows.</summary>
        public ObservableCollection<TaskItem> InProgressBoardTasks { get; } = [];

        /// <summary>Gets waiting board rows.</summary>
        public ObservableCollection<TaskItem> WaitingBoardTasks { get; } = [];

        /// <summary>Gets delegated board rows.</summary>
        public ObservableCollection<TaskItem> DelegatedBoardTasks { get; } = [];

        /// <summary>Gets completed board rows.</summary>
        public ObservableCollection<TaskItem> DoneBoardTasks { get; } = [];

        /// <summary>Gets cancelled board rows.</summary>
        public ObservableCollection<TaskItem> CancelledBoardTasks { get; } = [];

        /// <summary>Gets the connection status announcement.</summary>
        public string StatusMessage
        {
            get
            {
                string pending =
                    State.PendingCount == 0 ? string.Empty : $" · {State.PendingCount} pending";
                string parked =
                    State.ParkedChanges.Count == 0
                        ? string.Empty
                        : $" · {State.ParkedChanges.Count} parked";
                string detail = State.UserFacingError is null
                    ? string.Empty
                    : $" · {State.UserFacingError}";
                return $"{SyncStatusDisplay.Label(State.SyncState)}{pending}{parked}{detail}";
            }
        }

        /// <summary>Gets semantic status severity without a WinUI dependency.</summary>
        public PresentationStatusSeverity StatusSeverity =>
            State.SyncState switch
            {
                TaskNotesSyncState.AuthenticationFailure
                or TaskNotesSyncState.SynchronizationError => PresentationStatusSeverity.Error,
                TaskNotesSyncState.CachedOffline => PresentationStatusSeverity.Warning,
                TaskNotesSyncState.Connected => PresentationStatusSeverity.Success,
                TaskNotesSyncState.Unconfigured
                or TaskNotesSyncState.Loading
                or TaskNotesSyncState.Synchronizing => PresentationStatusSeverity.Information,
                _ => throw new InvalidOperationException(
                    $"Unknown synchronization state {State.SyncState}."
                ),
            };

        /// <summary>Gets the refresh command.</summary>
        public IAsyncRelayCommand RefreshCommand { get; }

        /// <summary>Gets the completion-undo command.</summary>
        public IAsyncRelayCommand UndoCompletionCommand { get; }

        /// <summary>Navigates and applies the destination query.</summary>
        public async Task NavigateAsync(string route, CancellationToken cancellationToken = default)
        {
            NavigationRoute next = NavigationRoute.Parse(route);
            if (next.Query is not null)
            {
                await _store.SetQueryAsync(next.Query, cancellationToken);
                if (
                    next.Query.Kind == TaskListKind.SavedView
                    && _store.State.Query.Kind == TaskListKind.SavedView
                    && string.Equals(
                        _store.State.Query.Scope,
                        next.Query.Scope,
                        StringComparison.Ordinal
                    )
                )
                {
                    next = next with { Query = _store.State.Query };
                }
            }
            Route = next;
        }

        /// <summary>Applies search, sort, filter, or grouping state.</summary>
        public async Task ApplyQueryAsync(
            TaskListQuery query,
            CancellationToken cancellationToken = default
        )
        {
            ArgumentNullException.ThrowIfNull(query);
            await _store.SetQueryAsync(query, cancellationToken);
            Route = Route with { Query = query };
        }

        /// <summary>Moves a task between board columns.</summary>
        public Task MoveBoardTaskAsync(
            TaskItem task,
            string status,
            CancellationToken cancellationToken = default
        )
        {
            ArgumentNullException.ThrowIfNull(task);
            return _store is FacetSyncStore sync
                ? sync.MoveTaskToBoardColumnAsync(task.Id, status, null, cancellationToken)
                : _store.SetStatusAsync(task.Id, status, cancellationToken);
        }

        /// <summary>Moves a legacy task between board columns.</summary>
        public Task MoveBoardTaskAsync(
            string taskId,
            string status,
            CancellationToken cancellationToken = default
        )
        {
            return _store.SetStatusAsync(taskId, status, cancellationToken);
        }

        /// <summary>Stops observing the store.</summary>
        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
            _store.StateChanged -= StoreStateChanged;
        }

        private async Task ExecuteAsync(
            string operation,
            Func<CancellationToken, Task> action,
            CancellationToken cancellationToken
        )
        {
            LogOperationStarted(_logger, operation);
            await action(cancellationToken);
            LogOperationCompleted(_logger, operation);
        }

        private void StoreStateChanged(object? sender, EventArgs eventArgs)
        {
            _ = sender;
            _ = eventArgs;
            if (_dispatcher.HasThreadAccess)
            {
                ApplyState();
            }
            else
            {
                _dispatcher.Enqueue(ApplyState);
            }
        }

        [LoggerMessage(
            EventId = 2000,
            Level = LogLevel.Debug,
            Message = "Starting presentation operation {Operation}."
        )]
        private static partial void LogOperationStarted(ILogger logger, string operation);

        [LoggerMessage(
            EventId = 2001,
            Level = LogLevel.Debug,
            Message = "Completed presentation operation {Operation}."
        )]
        private static partial void LogOperationCompleted(ILogger logger, string operation);

        private void ApplyState()
        {
            if (_disposed)
                return;
            State = _store.State;
            SyncTaskGroups(State);
            IEnumerable<BoardColumn> projectedColumns =
                State.BoardColumns.Count > 0
                    ? State.BoardColumns.Select(col => new BoardColumn(
                        col.Value,
                        col.Label,
                        col.Tasks,
                        col.IsSectionColumn
                    ))
                    : State.StatusChoices.Select(choice => new BoardColumn(
                        choice.Value,
                        choice.Label,
                        State.AllTasks.Where(task => task.Status == choice.Value).ToArray()
                    ));
            Replace(BoardColumns, projectedColumns);
            RebuildUpcomingWeekStrip();
            Replace(OpenBoardTasks, State.AllTasks.Where(task => task.Status == "open"));
            Replace(
                InProgressBoardTasks,
                State.AllTasks.Where(task => task.Status == "in-progress")
            );
            Replace(WaitingBoardTasks, State.AllTasks.Where(task => task.Status == "waiting"));
            Replace(DelegatedBoardTasks, State.AllTasks.Where(task => task.Status == "delegated"));
            Replace(DoneBoardTasks, State.AllTasks.Where(task => task.Status == "done"));
            Replace(CancelledBoardTasks, State.AllTasks.Where(task => task.Status == "cancelled"));
        }

        private void SyncTaskGroups(TaskNotesState state)
        {
            DateOnly today = DateOnly.FromDateTime(_time.GetLocalNow().DateTime);
            (string Key, string Label, TaskItem[] Tasks)[] desiredGroups = state
                .VisibleTasks.GroupBy(task => task.GroupLabel, StringComparer.Ordinal)
                .Select(group => (group.Key, GroupTitle(group.Key), group.ToArray()))
                .ToArray();

            HashSet<string> desiredKeys = new(
                desiredGroups.Select(group => group.Key),
                StringComparer.Ordinal
            );
            for (int index = TaskGroups.Count - 1; index >= 0; index--)
            {
                if (!desiredKeys.Contains(TaskGroups[index].Key))
                    TaskGroups.RemoveAt(index);
            }

            for (int targetIndex = 0; targetIndex < desiredGroups.Length; targetIndex++)
            {
                (string key, string label, TaskItem[] desiredTasks) = desiredGroups[targetIndex];
                int existingIndex = FindGroupIndex(key, targetIndex);
                if (existingIndex >= 0)
                {
                    if (existingIndex != targetIndex)
                        TaskGroups.Move(existingIndex, targetIndex);
                    TaskRowGroup group = TaskGroups[targetIndex];
                    group.UpdateLabel(label);
                    SyncGroupRows(group, desiredTasks, state.Query, today);
                }
                else
                {
                    TaskRowGroup created = new(
                        key,
                        label,
                        desiredTasks.Select(task => new TaskRowPresentation(
                            task,
                            state.Query,
                            today
                        ))
                    );
                    TaskGroups.Insert(targetIndex, created);
                }
            }
        }

        private int FindGroupIndex(string key, int startIndex)
        {
            for (int index = startIndex; index < TaskGroups.Count; index++)
            {
                if (string.Equals(TaskGroups[index].Key, key, StringComparison.Ordinal))
                    return index;
            }
            return -1;
        }

        private static void SyncGroupRows(
            TaskRowGroup group,
            TaskItem[] desiredTasks,
            TaskListQuery query,
            DateOnly today
        )
        {
            HashSet<string> desiredRowKeys = new(
                desiredTasks.Select(TaskRowPresentation.ComputeRowKey),
                StringComparer.Ordinal
            );
            for (int index = group.Count - 1; index >= 0; index--)
            {
                if (!desiredRowKeys.Contains(group[index].RowKey))
                    group.RemoveAt(index);
            }

            for (int targetIndex = 0; targetIndex < desiredTasks.Length; targetIndex++)
            {
                TaskItem task = desiredTasks[targetIndex];
                string rowKey = TaskRowPresentation.ComputeRowKey(task);
                int existingIndex = FindRowIndex(group, rowKey, targetIndex);
                if (existingIndex >= 0)
                {
                    if (existingIndex != targetIndex)
                        group.Move(existingIndex, targetIndex);
                    _ = group[targetIndex].Update(task, query, today);
                }
                else
                {
                    group.Insert(targetIndex, new TaskRowPresentation(task, query, today));
                }
            }
        }

        private static int FindRowIndex(TaskRowGroup group, string rowKey, int startIndex)
        {
            for (int index = startIndex; index < group.Count; index++)
            {
                if (string.Equals(group[index].RowKey, rowKey, StringComparison.Ordinal))
                    return index;
            }
            return -1;
        }

        private static void Replace<T>(ObservableCollection<T> target, IEnumerable<T> values)
        {
            target.Clear();
            foreach (T value in values)
            {
                target.Add(value);
            }
        }
    }

    /// <summary>Portable semantic severity mapped to platform colors by the view.</summary>
    public enum PresentationStatusSeverity
    {
        /// <summary>Neutral progress or configuration information.</summary>
        Information,

        /// <summary>Successful connection.</summary>
        Success,

        /// <summary>Offline cached state.</summary>
        Warning,

        /// <summary>Authentication or synchronization failure.</summary>
        Error,
    }

    /// <summary>A board column displays one section or priority column.</summary>
    public sealed record BoardColumn(
        string Value,
        string Label,
        IReadOnlyList<TaskItem> Tasks,
        bool IsSectionColumn = false
    )
    {
        /// <summary>Stable automation identity retains the exact column value.</summary>
        public string AutomationId => AutomationIds.BoardColumn(Value);

        /// <summary>Gets the count of tasks in this column.</summary>
        public int Count => Tasks.Count;
    }
}

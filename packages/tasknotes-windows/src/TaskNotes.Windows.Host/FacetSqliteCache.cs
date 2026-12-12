using System.Globalization;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using TaskNotes.Protocol;
using ProtocolTask = TaskNotes.Protocol.Task;

namespace TaskNotes.Windows.Host;

/// <summary>Persisted parked command envelope retaining the original <see cref="QueuedCommand"/> for retry.</summary>
public sealed record ParkedCommandRecord(
    string Id,
    string ErrorName,
    string Message,
    ushort? Status,
    DateTimeOffset FailedAt,
    QueuedCommand Command
)
{
    /// <summary>Projects the UI-facing <see cref="ParkedChange"/> summary.</summary>
    public ParkedChange ToParkedChange() => new(Id, ErrorName, Message, Status, FailedAt);
}

/// <summary>Device-local presentation preferences retained alongside a synced saved filter.</summary>
public sealed record SavedViewPreferences(
    TaskSortChoice Sort = TaskSortChoice.AsSynchronized,
    bool Descending = false,
    TaskGroupChoice Group = TaskGroupChoice.None,
    string Symbol = "Filter"
);

/// <summary>Complete point-in-time reading of the local SQLite sync cache.</summary>
public sealed record FacetCacheSnapshot(
    string? SyncToken,
    string? ServerUrl,
    DateTimeOffset? LastSyncTime,
    IReadOnlyList<ProtocolTask> Tasks,
    IReadOnlyList<Project> Projects,
    IReadOnlyList<Section> Sections,
    IReadOnlyList<Label> Labels,
    IReadOnlyList<Filter> Filters,
    IReadOnlyList<QueuedCommand> Outbox,
    IReadOnlyList<ParkedCommandRecord> ParkedMutations,
    IReadOnlyDictionary<string, SavedViewPreferences> SavedViewPreferences
)
{
    /// <summary>Persisted temp-ID to server-ID remappings retained across restarts.</summary>
    public IReadOnlyDictionary<string, string> TempIdMapping { get; init; } =
        new Dictionary<string, string>(StringComparer.Ordinal);
}

/// <summary>Result of reconciling a server <see cref="SyncResponse"/> against the local SQLite cache.</summary>
public sealed record ApplySyncResponseOutcome(FacetCacheSnapshot Snapshot, int NewlyParkedCount);

/// <summary>Mutable dictionary set of protocol entities used during transactional cache updates.</summary>
public sealed class MutableEntitySet
{
    /// <summary>Active tasks keyed by ID.</summary>
    public Dictionary<string, ProtocolTask> Tasks { get; } = new(StringComparer.Ordinal);

    /// <summary>Active projects keyed by ID.</summary>
    public Dictionary<string, Project> Projects { get; } = new(StringComparer.Ordinal);

    /// <summary>Active sections keyed by ID.</summary>
    public Dictionary<string, Section> Sections { get; } = new(StringComparer.Ordinal);

    /// <summary>Active labels keyed by ID.</summary>
    public Dictionary<string, Label> Labels { get; } = new(StringComparer.Ordinal);

    /// <summary>Active filters keyed by ID.</summary>
    public Dictionary<string, Filter> Filters { get; } = new(StringComparer.Ordinal);

    /// <summary>Device-local saved-view presentation preferences keyed by filter ID.</summary>
    public Dictionary<string, SavedViewPreferences> SavedViewPreferences { get; } =
        new(StringComparer.Ordinal);
}

/// <summary>Transactional <c>Microsoft.Data.Sqlite</c> persistence for <c>/api/v1/sync</c> entities and outbox commands.</summary>
public sealed class FacetSqliteCache : IDisposable
{
    /// <summary>Current SQLite <c>PRAGMA user_version</c> schema version.</summary>
    public const int CurrentSchemaVersion = 2;

    /// <summary>Maximum number of persisted <c>temp_id_mapping</c> rows retained in SQLite.</summary>
    public const int MaxTempIdMappings = 2048;

    /// <summary>Canonical default protocol swatch name for new Projects, Labels, and Filters.</summary>
    public const string DefaultSwatchColor = "charcoal";

    private const string DependentCommandErrorName = "DependentCommandParked";

    private const string SchemaSql = """
        CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY NOT NULL,
            json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS projects (
            id TEXT PRIMARY KEY NOT NULL,
            json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sections (
            id TEXT PRIMARY KEY NOT NULL,
            json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS labels (
            id TEXT PRIMARY KEY NOT NULL,
            json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS filters (
            id TEXT PRIMARY KEY NOT NULL,
            json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS saved_view_preferences (
            id TEXT PRIMARY KEY NOT NULL,
            json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_meta (
            key TEXT PRIMARY KEY NOT NULL,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS outbox (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            temp_id TEXT,
            command_json TEXT NOT NULL,
            queued_at TEXT
        );
        CREATE TABLE IF NOT EXISTS parked_mutations (
            id TEXT PRIMARY KEY NOT NULL,
            error_name TEXT NOT NULL,
            message TEXT NOT NULL,
            status INTEGER,
            failed_at TEXT NOT NULL,
            command_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS temp_id_mapping (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            temp_id TEXT NOT NULL UNIQUE,
            real_id TEXT NOT NULL
        );
        DROP TABLE IF EXISTS reminders;
        DELETE FROM outbox
        WHERE command_json LIKE '%"type":"ReminderAdd"%'
           OR command_json LIKE '%"type":"ReminderUpdate"%'
           OR command_json LIKE '%"type":"ReminderDelete"%'
           OR command_json LIKE '%"type":"reminder_%';
        DELETE FROM parked_mutations
        WHERE command_json LIKE '%"type":"ReminderAdd"%'
           OR command_json LIKE '%"type":"ReminderUpdate"%'
           OR command_json LIKE '%"type":"ReminderDelete"%'
           OR command_json LIKE '%"type":"reminder_%';
        """;

    private sealed record OutboxEntry(QueuedCommand Command, DateTimeOffset QueuedAt);

    private readonly string _connectionString;
    private readonly SqliteConnection? _keepAlive;
    private bool _disposed;

    private FacetSqliteCache(string connectionString, SqliteConnection? keepAlive)
    {
        _connectionString = connectionString;
        _keepAlive = keepAlive;
        InitializeSchema();
    }

    /// <summary>Opens <c>facet-sync.sqlite3</c> inside the specified directory.</summary>
    public static FacetSqliteCache OpenDirectory(string directory)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(directory);
        Directory.CreateDirectory(directory);
        return OpenFile(Path.Combine(directory, "facet-sync.sqlite3"));
    }

    /// <summary>Opens a file-backed SQLite sync cache at an explicit file path.</summary>
    public static FacetSqliteCache OpenFile(string filePath)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(filePath);
        string? parent = Path.GetDirectoryName(Path.GetFullPath(filePath));
        if (!string.IsNullOrEmpty(parent))
            Directory.CreateDirectory(parent);
        SqliteConnectionStringBuilder builder = new()
        {
            DataSource = filePath,
            Mode = SqliteOpenMode.ReadWriteCreate,
            Pooling = false,
        };
        return new FacetSqliteCache(builder.ToString(), keepAlive: null);
    }

    /// <summary>Opens a shared in-memory SQLite sync cache suitable for isolated unit tests.</summary>
    public static FacetSqliteCache OpenSharedMemory(string? databaseName = null)
    {
        string name = string.IsNullOrWhiteSpace(databaseName)
            ? $"facet-mem-{Guid.NewGuid():N}"
            : databaseName;
        SqliteConnectionStringBuilder builder = new()
        {
            DataSource = name,
            Mode = SqliteOpenMode.Memory,
            Cache = SqliteCacheMode.Shared,
            Pooling = false,
        };
        string connectionString = builder.ToString();
        SqliteConnection keepAlive = new(connectionString);
        keepAlive.Open();
        return new FacetSqliteCache(connectionString, keepAlive);
    }

    /// <summary>Reads the complete projected entity state (<c>base + outbox</c>), sync token, outbox, parked mutations, and temp-ID mappings.</summary>
    public FacetCacheSnapshot ReadSnapshot()
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        using SqliteConnection connection = OpenConnection();
        using SqliteTransaction tx = connection.BeginTransaction();
        FacetCacheSnapshot snapshot = ReadSnapshotInternal(connection, tx);
        tx.Commit();
        return snapshot;
    }

    /// <summary>Persists device-local presentation preferences for a saved filter.</summary>
    public FacetCacheSnapshot SetSavedViewPreferences(
        string filterId,
        SavedViewPreferences preferences
    )
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentException.ThrowIfNullOrWhiteSpace(filterId);
        ArgumentNullException.ThrowIfNull(preferences);

        using SqliteConnection connection = OpenConnection();
        using SqliteTransaction tx = connection.BeginTransaction();
        UpsertTableRow(connection, tx, "saved_view_preferences", filterId, preferences);
        FacetCacheSnapshot result = ReadSnapshotInternal(connection, tx);
        tx.Commit();
        return result;
    }

    /// <summary>Atomically appends one or more optimistic commands to the outbox and returns the updated projection.</summary>
    public FacetCacheSnapshot EnqueueAndApply(
        IReadOnlyList<QueuedCommand> commands,
        DateTimeOffset now
    )
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(commands);
        using SqliteConnection connection = OpenConnection();
        using SqliteTransaction tx = connection.BeginTransaction();

        foreach (QueuedCommand command in commands)
            InsertOutboxCommand(connection, tx, command, now);

        FacetCacheSnapshot result = ReadSnapshotInternal(connection, tx);
        tx.Commit();
        return result;
    }

    /// <summary>Atomically reconciles a <see cref="SyncResponse"/> against authoritative base tables, temp IDs, outbox, and parked errors.</summary>
    public FacetCacheSnapshot ApplySyncResponse(
        SyncResponse response,
        IReadOnlySet<string> sentCommandUuids,
        DateTimeOffset syncedAt,
        string serverUrl
    ) => ApplySyncResponseWithOutcome(response, sentCommandUuids, syncedAt, serverUrl).Snapshot;

    /// <summary>Atomically reconciles a <see cref="SyncResponse"/> and reports how many commands were newly parked.</summary>
    public ApplySyncResponseOutcome ApplySyncResponseWithOutcome(
        SyncResponse response,
        IReadOnlySet<string> sentCommandUuids,
        DateTimeOffset syncedAt,
        string serverUrl
    )
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(response);
        ArgumentNullException.ThrowIfNull(sentCommandUuids);

        using SqliteConnection connection = OpenConnection();
        using SqliteTransaction tx = connection.BeginTransaction();

        List<OutboxEntry> outbox = ReadOutboxEntries(connection, tx);
        List<ParkedCommandRecord> parked = ReadParked(connection, tx);

        if (response.TempIdMapping.Count > 0)
        {
            PersistTempIdMappings(connection, tx, response.TempIdMapping);
            RemapSavedViewPreferences(connection, tx, response.TempIdMapping);
            outbox = outbox
                .Select(entry =>
                    entry with
                    {
                        Command = RemapQueuedCommand(entry.Command, response.TempIdMapping),
                    }
                )
                .ToList();
            parked = parked
                .Select(item =>
                    item with
                    {
                        Command = RemapQueuedCommand(item.Command, response.TempIdMapping),
                    }
                )
                .ToList();
        }

        HashSet<string> rejectedTempIds = new(StringComparer.Ordinal);
        List<OutboxEntry> remainingOutbox = [];
        int newlyParkedCount = 0;

        foreach (OutboxEntry entry in outbox)
        {
            QueuedCommand queued = entry.Command;
            if (
                rejectedTempIds.Count > 0
                && FindReferencedId(queued, rejectedTempIds) is string blockedTempId
            )
            {
                if (queued.TempId is string dependentTempId)
                    rejectedTempIds.Add(dependentTempId);

                parked.RemoveAll(existing => existing.Id == queued.Uuid);
                parked.Add(
                    new ParkedCommandRecord(
                        queued.Uuid,
                        DependentCommandErrorName,
                        $"Blocked because creating '{blockedTempId}' was rejected by the server.",
                        null,
                        syncedAt,
                        queued
                    )
                );
                newlyParkedCount++;
                continue;
            }

            if (
                sentCommandUuids.Contains(queued.Uuid)
                && response.SyncStatus.TryGetValue(queued.Uuid, out string? status)
            )
            {
                if (string.Equals(status, "ok", StringComparison.OrdinalIgnoreCase))
                    continue;

                if (
                    queued.TempId is string rejectedTempId
                    && !response.TempIdMapping.ContainsKey(rejectedTempId)
                )
                {
                    rejectedTempIds.Add(rejectedTempId);
                }

                string errorMessage = ExtractCommandError(status);
                parked.RemoveAll(existing => existing.Id == queued.Uuid);
                parked.Add(
                    new ParkedCommandRecord(
                        queued.Uuid,
                        "SyncCommandError",
                        errorMessage,
                        null,
                        syncedAt,
                        queued
                    )
                );
                newlyParkedCount++;
                continue;
            }

            remainingOutbox.Add(entry);
        }

        if (response.FullSync)
        {
            ReplaceTable(
                connection,
                tx,
                "tasks",
                ToLiveDictionary(response.Tasks, t => t.Id, t => t.IsDeleted)
            );
            ReplaceTable(
                connection,
                tx,
                "projects",
                ToLiveDictionary(response.Projects, p => p.Id, p => p.IsDeleted)
            );
            ReplaceTable(
                connection,
                tx,
                "sections",
                ToLiveDictionary(response.Sections, s => s.Id, s => s.IsDeleted)
            );
            ReplaceTable(
                connection,
                tx,
                "labels",
                ToLiveDictionary(response.Labels, l => l.Id, l => l.IsDeleted)
            );
            Dictionary<string, Filter> liveFilters = ToLiveDictionary(
                response.Filters,
                f => f.Id,
                f => f.IsDeleted
            );
            ReplaceTable(connection, tx, "filters", liveFilters);
            PruneSavedViewPreferences(connection, tx, liveFilters, remainingOutbox);
        }
        else
        {
            ApplyIncrementalUpdates(
                connection,
                tx,
                "tasks",
                response.Tasks,
                t => t.Id,
                t => t.IsDeleted
            );
            ApplyIncrementalUpdates(
                connection,
                tx,
                "projects",
                response.Projects,
                p => p.Id,
                p => p.IsDeleted
            );
            ApplyIncrementalUpdates(
                connection,
                tx,
                "sections",
                response.Sections,
                s => s.Id,
                s => s.IsDeleted
            );
            ApplyIncrementalUpdates(
                connection,
                tx,
                "labels",
                response.Labels,
                l => l.Id,
                l => l.IsDeleted
            );
            ApplyIncrementalUpdates(
                connection,
                tx,
                "filters",
                response.Filters,
                f => f.Id,
                f => f.IsDeleted
            );
            foreach (Filter filter in response.Filters)
            {
                if (filter.IsDeleted)
                    DeleteTableRow(connection, tx, "saved_view_preferences", filter.Id);
            }
        }

        foreach (string rejectedTempId in rejectedTempIds)
            DeleteTableRow(connection, tx, "saved_view_preferences", rejectedTempId);

        if (sentCommandUuids.Count > 0 || response.TempIdMapping.Count > 0 || newlyParkedCount > 0)
        {
            ReplaceOutbox(connection, tx, remainingOutbox);
        }

        if (newlyParkedCount > 0 || response.TempIdMapping.Count > 0)
            ReplaceParked(connection, tx, parked);
        SetMeta(connection, tx, "sync_token", response.SyncToken);
        SetMeta(
            connection,
            tx,
            "last_sync_time",
            syncedAt.ToString("O", CultureInfo.InvariantCulture)
        );
        SetMeta(connection, tx, "server_url", serverUrl);

        FacetCacheSnapshot result = ReadSnapshotInternal(connection, tx);
        tx.Commit();
        return new ApplySyncResponseOutcome(result, newlyParkedCount);
    }

    /// <summary>Moves a parked mutation (and any cascaded temp-ID dependents) back into the outbox with fresh command UUIDs.</summary>
    public FacetCacheSnapshot RetryParkedMutation(
        string parkedId,
        string newCommandUuid,
        DateTimeOffset now
    )
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentException.ThrowIfNullOrWhiteSpace(parkedId);
        ArgumentException.ThrowIfNullOrWhiteSpace(newCommandUuid);

        using SqliteConnection connection = OpenConnection();
        using SqliteTransaction tx = connection.BeginTransaction();

        List<ParkedCommandRecord> parked = ReadParked(connection, tx);
        ParkedCommandRecord target = parked.FirstOrDefault(item => item.Id == parkedId)
            ?? throw new FacetValidationException(
                $"Parked mutation '{parkedId}' no longer exists."
            );

        parked.RemoveAll(item => item.Id == parkedId);
        QueuedCommand reissued = target.Command with { Uuid = newCommandUuid };
        InsertOutboxCommand(connection, tx, reissued, now);

        if (target.Command.TempId is string revivedTempId)
        {
            HashSet<string> revivedIds = new([revivedTempId], StringComparer.Ordinal);
            bool foundMore;
            do
            {
                foundMore = false;
                for (int i = 0; i < parked.Count; i++)
                {
                    ParkedCommandRecord candidate = parked[i];
                    if (
                        string.Equals(
                            candidate.ErrorName,
                            DependentCommandErrorName,
                            StringComparison.Ordinal
                        ) && FindReferencedId(candidate.Command, revivedIds) is not null
                    )
                    {
                        parked.RemoveAt(i);
                        i--;
                        if (candidate.Command.TempId is string childTempId)
                            revivedIds.Add(childTempId);
                        QueuedCommand childReissued = candidate.Command with
                        {
                            Uuid = Guid.NewGuid().ToString("D"),
                        };
                        InsertOutboxCommand(connection, tx, childReissued, now);
                        foundMore = true;
                    }
                }
            } while (foundMore);
        }

        ReplaceParked(connection, tx, parked);

        FacetCacheSnapshot result = ReadSnapshotInternal(connection, tx);
        tx.Commit();
        return result;
    }

    /// <summary>Removes a parked mutation and cascades removal to any dependent parked or queued commands referencing its temp ID.</summary>
    public FacetCacheSnapshot DiscardParkedMutation(string parkedId)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentException.ThrowIfNullOrWhiteSpace(parkedId);

        using SqliteConnection connection = OpenConnection();
        using SqliteTransaction tx = connection.BeginTransaction();

        List<ParkedCommandRecord> parked = ReadParked(connection, tx);
        ParkedCommandRecord target = parked.FirstOrDefault(item => item.Id == parkedId)
            ?? throw new FacetValidationException(
                $"Parked mutation '{parkedId}' no longer exists."
            );

        parked.RemoveAll(item => item.Id == parkedId);

        if (target.Command.TempId is string discardedTempId)
        {
            HashSet<string> discardedIds = new([discardedTempId], StringComparer.Ordinal);
            bool foundMore;
            do
            {
                foundMore = false;
                for (int i = 0; i < parked.Count; i++)
                {
                    if (FindReferencedId(parked[i].Command, discardedIds) is not null)
                    {
                        if (parked[i].Command.TempId is string childTempId)
                            discardedIds.Add(childTempId);
                        parked.RemoveAt(i);
                        i--;
                        foundMore = true;
                    }
                }
            } while (foundMore);

            List<OutboxEntry> outbox = ReadOutboxEntries(connection, tx);
            List<OutboxEntry> filteredOutbox = [];
            bool outboxChanged = false;
            foreach (OutboxEntry entry in outbox)
            {
                if (FindReferencedId(entry.Command, discardedIds) is not null)
                {
                    if (entry.Command.TempId is string childTempId)
                        discardedIds.Add(childTempId);
                    outboxChanged = true;
                    continue;
                }
                filteredOutbox.Add(entry);
            }
            if (outboxChanged)
                ReplaceOutbox(connection, tx, filteredOutbox);
        }

        ReplaceParked(connection, tx, parked);

        FacetCacheSnapshot result = ReadSnapshotInternal(connection, tx);
        tx.Commit();
        return result;
    }

    /// <summary>Clears cached server state when switching to a different server origin, refusing to drop unsynced outbox items unless confirmed.</summary>
    public FacetCacheSnapshot ResetForServer(
        string? serverUrl,
        bool allowDiscardPendingOutbox = false
    )
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        using SqliteConnection connection = OpenConnection();
        using SqliteTransaction tx = connection.BeginTransaction();

        long pendingCount = CountOutboxRows(connection, tx);
        if (pendingCount > 0 && !allowDiscardPendingOutbox)
        {
            throw new FacetValidationException(
                $"Cannot switch servers while {pendingCount} unsynced local {(pendingCount == 1 ? "change is" : "changes are")} pending. Sync first or confirm discarding pending changes."
            );
        }

        foreach (
            string table in new[]
            {
                "tasks",
                "projects",
                "sections",
                "labels",
                "filters",
                "saved_view_preferences",
                "outbox",
                "parked_mutations",
                "temp_id_mapping",
                "sync_meta",
            }
        )
        {
            using SqliteCommand clear = connection.CreateCommand();
            clear.Transaction = tx;
            clear.CommandText = $"DELETE FROM {table};";
            clear.ExecuteNonQuery();
        }

        if (!string.IsNullOrWhiteSpace(serverUrl))
            SetMeta(connection, tx, "server_url", serverUrl.Trim());

        FacetCacheSnapshot result = ReadSnapshotInternal(connection, tx);
        tx.Commit();
        return result;
    }

    /// <summary>Resolves an entity ID through a persisted <c>temp_id_mapping</c> dictionary.</summary>
    public static string ResolveEntityId(string id, IReadOnlyDictionary<string, string> mapping)
    {
        ArgumentNullException.ThrowIfNull(id);
        ArgumentNullException.ThrowIfNull(mapping);
        string current = id;
        for (int hop = 0; hop < 8 && mapping.TryGetValue(current, out string? mapped); hop++)
        {
            if (string.Equals(mapped, current, StringComparison.Ordinal))
                break;
            current = mapped;
        }
        return current;
    }

    /// <summary>Applies a single <see cref="QueuedCommand"/> optimistically to an in-memory entity set.</summary>
    public static void ApplyCommandToEntities(
        MutableEntitySet entities,
        QueuedCommand queued,
        DateTimeOffset now
    )
    {
        ArgumentNullException.ThrowIfNull(entities);
        ArgumentNullException.ThrowIfNull(queued);

        string timestamp = now.ToString("O", CultureInfo.InvariantCulture);
        DateOnly today = DateOnly.FromDateTime(now.UtcDateTime);
        string createdId = queued.TempId ?? queued.Uuid;

        switch (queued.Command)
        {
            case SyncCommand.TaskAdd { Args: var args }:
            {
                string? rule = NullIfEmpty(args.RecurrenceRule);
                entities.Tasks[createdId] = new ProtocolTask(
                    Id: createdId,
                    UserId: "local",
                    ProjectId: args.ProjectId,
                    SectionId: NullIfEmpty(args.SectionId),
                    ParentId: NullIfEmpty(args.ParentId),
                    Title: args.Title,
                    Description: args.Description ?? string.Empty,
                    Priority: args.Priority ?? Priority.P4,
                    ChildOrder: args.ChildOrder ?? NextTaskOrder(entities.Tasks.Values),
                    DueDate: NullIfEmpty(args.DueDate),
                    DueDatetime: NullIfEmpty(args.DueDatetime),
                    DueTimezone: NullIfEmpty(args.DueTimezone),
                    DueString: NullIfEmpty(args.DueString),
                    IsRecurring: rule is not null,
                    RecurrenceRule: rule,
                    LabelIds: args.LabelIds?.ToArray() ?? [],
                    Completed: false,
                    CompletedAt: null,
                    IsDeleted: false,
                    CreatedAt: timestamp,
                    UpdatedAt: timestamp,
                    Deadline: NullIfEmpty(args.Deadline),
                    RecurrenceBasis: args.RecurrenceBasis
                );
                break;
            }

            case SyncCommand.TaskUpdate { Args: var args }:
            {
                if (!entities.Tasks.TryGetValue(args.Id, out ProtocolTask? current))
                {
                    if (args.RestoreDeleted != true)
                        break;
                    string? restoredRule = NullIfEmpty(args.RecurrenceRule);
                    entities.Tasks[args.Id] = new ProtocolTask(
                        Id: args.Id,
                        UserId: "local",
                        ProjectId: args.ProjectId ?? string.Empty,
                        SectionId: NullIfEmpty(args.SectionId),
                        ParentId: NullIfEmpty(args.ParentId),
                        Title: args.Title ?? string.Empty,
                        Description: args.Description ?? string.Empty,
                        Priority: args.Priority ?? Priority.P4,
                        ChildOrder: args.ChildOrder ?? NextTaskOrder(entities.Tasks.Values),
                        DueDate: NullIfEmpty(args.DueDate),
                        DueDatetime: NullIfEmpty(args.DueDatetime),
                        DueTimezone: NullIfEmpty(args.DueTimezone),
                        DueString: NullIfEmpty(args.DueString),
                        IsRecurring: restoredRule is not null,
                        RecurrenceRule: restoredRule,
                        LabelIds: args.LabelIds?.ToArray() ?? [],
                        Completed: false,
                        CompletedAt: null,
                        IsDeleted: false,
                        CreatedAt: timestamp,
                        UpdatedAt: timestamp,
                        Deadline: NullIfEmpty(args.Deadline),
                        RecurrenceBasis: args.RecurrenceBasis
                    );
                    break;
                }
                string? nextRule = ResolveNullableUpdate(
                    args.RecurrenceRule,
                    current.RecurrenceRule
                );
                IReadOnlyList<TaskComment>? nextComments = ApplyCommentUpdate(
                    current.Comments,
                    args.AppendComment,
                    args.RemoveCommentId,
                    args.RemoveAttachmentId
                );
                entities.Tasks[args.Id] = current with
                {
                    Title = args.Title ?? current.Title,
                    Description = args.Description ?? current.Description,
                    Priority = args.Priority ?? current.Priority,
                    ProjectId = args.ProjectId ?? current.ProjectId,
                    SectionId = ResolveNullableUpdate(args.SectionId, current.SectionId),
                    ParentId = ResolveNullableUpdate(args.ParentId, current.ParentId),
                    ChildOrder = args.ChildOrder ?? current.ChildOrder,
                    DueDate = ResolveNullableUpdate(args.DueDate, current.DueDate),
                    DueDatetime = ResolveNullableUpdate(args.DueDatetime, current.DueDatetime),
                    DueTimezone = ResolveNullableUpdate(args.DueTimezone, current.DueTimezone),
                    DueString = ResolveNullableUpdate(args.DueString, current.DueString),
                    RecurrenceRule = nextRule,
                    IsRecurring = args.RecurrenceRule is null
                        ? current.IsRecurring
                        : nextRule is not null,
                    LabelIds = args.LabelIds is null ? current.LabelIds : [.. args.LabelIds],
                    Comments = nextComments,
                    Deadline = ResolveNullableUpdate(args.Deadline, current.Deadline),
                    RecurrenceBasis = args.RecurrenceBasis ?? current.RecurrenceBasis,
                    IsDeleted = args.RestoreDeleted == true ? false : current.IsDeleted,
                    UpdatedAt = timestamp,
                };
                break;
            }

            case SyncCommand.TaskDelete { Args: var args }:
                entities.Tasks.Remove(args.Id);
                break;

            case SyncCommand.TaskComplete { Args: var args }:
            {
                if (!entities.Tasks.TryGetValue(args.Id, out ProtocolTask? current))
                    break;
                DateTimeOffset completedAt =
                    args.CompletedAt is not null
                    && DateTimeOffset.TryParse(
                        args.CompletedAt,
                        CultureInfo.InvariantCulture,
                        DateTimeStyles.RoundtripKind,
                        out DateTimeOffset parsedCompleted
                    )
                        ? parsedCompleted
                        : now;
                if (current.IsRecurring && !string.IsNullOrWhiteSpace(current.RecurrenceRule))
                {
                    NextOccurrenceResult next = RecurrenceCodec.ComputeNextOccurrence(
                        current.RecurrenceRule,
                        current.DueDate,
                        current.DueDatetime,
                        current.DueTimezone,
                        current.RecurrenceBasis,
                        completedAt,
                        today
                    );
                    if (!next.ShouldComplete && next.NextDate is not null)
                    {
                        bool hasDueDatetime = !string.IsNullOrWhiteSpace(current.DueDatetime);
                        bool hasDueDate = !string.IsNullOrWhiteSpace(current.DueDate);
                        entities.Tasks[args.Id] = current with
                        {
                            DueDate = hasDueDatetime
                                ? (hasDueDate ? next.NextDate : current.DueDate)
                                : next.NextDate,
                            DueDatetime = hasDueDatetime ? next.NextDatetime : current.DueDatetime,
                            RecurrenceRule = next.UpdatedRule,
                            Completed = false,
                            CompletedAt = null,
                            UpdatedAt = timestamp,
                        };
                        break;
                    }
                }
                entities.Tasks[args.Id] = current with
                {
                    Completed = true,
                    CompletedAt = args.CompletedAt ?? timestamp,
                    UpdatedAt = timestamp,
                };
                break;
            }

            case SyncCommand.TaskUncomplete { Args: var args }:
            {
                if (!entities.Tasks.TryGetValue(args.Id, out ProtocolTask? current))
                    break;
                entities.Tasks[args.Id] = current with
                {
                    Completed = false,
                    CompletedAt = null,
                    UpdatedAt = timestamp,
                };
                break;
            }

            case SyncCommand.TaskReorder { Args: var args }:
            {
                if (!entities.Tasks.TryGetValue(args.Id, out ProtocolTask? current))
                    break;
                entities.Tasks[args.Id] = current with
                {
                    ChildOrder = args.ChildOrder,
                    UpdatedAt = timestamp,
                };
                break;
            }

            case SyncCommand.TaskMove { Args: var args }:
            {
                foreach (TaskMoveEntry entry in args.Tasks)
                {
                    if (!entities.Tasks.TryGetValue(entry.Id, out ProtocolTask? current))
                        continue;
                    entities.Tasks[entry.Id] = current with
                    {
                        ProjectId = entry.ProjectId,
                        SectionId = NullIfEmpty(entry.SectionId),
                        ParentId = NullIfEmpty(entry.ParentId),
                        ChildOrder = entry.ChildOrder,
                        UpdatedAt = timestamp,
                    };
                }
                break;
            }

            case SyncCommand.TaskReschedule { Args: var args }:
            {
                foreach (TaskScheduleEntry entry in args.Tasks)
                {
                    if (!entities.Tasks.TryGetValue(entry.Id, out ProtocolTask? current))
                        continue;
                    entities.Tasks[entry.Id] = current with
                    {
                        DueDate = ResolveNullableUpdate(entry.DueDate, current.DueDate),
                        DueDatetime = ResolveNullableUpdate(entry.DueDatetime, current.DueDatetime),
                        DueTimezone = ResolveNullableUpdate(entry.DueTimezone, current.DueTimezone),
                        DueString = ResolveNullableUpdate(entry.DueString, current.DueString),
                        UpdatedAt = timestamp,
                    };
                }
                break;
            }

            case SyncCommand.ProjectAdd { Args: var args }:
            {
                entities.Projects[createdId] = new Project(
                    Id: createdId,
                    UserId: "local",
                    Name: args.Name,
                    Color: args.Color ?? DefaultSwatchColor,
                    ParentId: NullIfEmpty(args.ParentId),
                    ChildOrder: args.ChildOrder ?? entities.Projects.Count,
                    IsInbox: false,
                    IsFavorite: args.IsFavorite ?? false,
                    IsArchived: false,
                    IsDeleted: false,
                    CreatedAt: timestamp,
                    UpdatedAt: timestamp
                );
                break;
            }

            case SyncCommand.ProjectUpdate { Args: var args }:
            {
                if (!entities.Projects.TryGetValue(args.Id, out Project? current))
                    break;
                entities.Projects[args.Id] = current with
                {
                    Name = args.Name ?? current.Name,
                    Color = args.Color ?? current.Color,
                    ParentId = ResolveNullableUpdate(args.ParentId, current.ParentId),
                    ChildOrder = args.ChildOrder ?? current.ChildOrder,
                    IsFavorite = args.IsFavorite ?? current.IsFavorite,
                    IsArchived = args.IsArchived ?? current.IsArchived,
                    UpdatedAt = timestamp,
                };
                break;
            }

            case SyncCommand.ProjectDelete { Args: var args }:
                entities.Projects.Remove(args.Id);
                break;

            case SyncCommand.SectionAdd { Args: var args }:
            {
                entities.Sections[createdId] = new Section(
                    Id: createdId,
                    ProjectId: args.ProjectId,
                    UserId: "local",
                    Name: args.Name,
                    SectionOrder: args.SectionOrder ?? entities.Sections.Count,
                    IsArchived: false,
                    IsDeleted: false,
                    CreatedAt: timestamp,
                    UpdatedAt: timestamp
                );
                break;
            }

            case SyncCommand.SectionUpdate { Args: var args }:
            {
                if (!entities.Sections.TryGetValue(args.Id, out Section? current))
                    break;
                entities.Sections[args.Id] = current with
                {
                    Name = args.Name ?? current.Name,
                    SectionOrder = args.SectionOrder ?? current.SectionOrder,
                    IsArchived = args.IsArchived ?? current.IsArchived,
                    UpdatedAt = timestamp,
                };
                break;
            }

            case SyncCommand.SectionDelete { Args: var args }:
            {
                entities.Sections.Remove(args.Id);
                foreach (
                    ProtocolTask task in entities
                        .Tasks.Values.Where(t => t.SectionId == args.Id)
                        .ToArray()
                )
                {
                    entities.Tasks[task.Id] = task with { SectionId = null, UpdatedAt = timestamp };
                }
                break;
            }

            case SyncCommand.LabelAdd { Args: var args }:
            {
                entities.Labels[createdId] = new Label(
                    Id: createdId,
                    UserId: "local",
                    Name: args.Name,
                    Color: args.Color ?? DefaultSwatchColor,
                    ItemOrder: args.ItemOrder ?? entities.Labels.Count,
                    IsFavorite: args.IsFavorite ?? false,
                    IsDeleted: false
                );
                break;
            }

            case SyncCommand.LabelUpdate { Args: var args }:
            {
                if (!entities.Labels.TryGetValue(args.Id, out Label? current))
                    break;
                entities.Labels[args.Id] = current with
                {
                    Name = args.Name ?? current.Name,
                    Color = args.Color ?? current.Color,
                    ItemOrder = args.ItemOrder ?? current.ItemOrder,
                    IsFavorite = args.IsFavorite ?? current.IsFavorite,
                };
                break;
            }

            case SyncCommand.LabelDelete { Args: var args }:
            {
                entities.Labels.Remove(args.Id);
                foreach (
                    ProtocolTask task in entities
                        .Tasks.Values.Where(t =>
                            t.LabelIds.Contains(args.Id, StringComparer.Ordinal)
                        )
                        .ToArray()
                )
                {
                    entities.Tasks[task.Id] = task with
                    {
                        LabelIds = task.LabelIds.Where(id => id != args.Id).ToArray(),
                        UpdatedAt = timestamp,
                    };
                }
                break;
            }

            case SyncCommand.FilterAdd { Args: var args }:
            {
                entities.Filters[createdId] = new Filter(
                    Id: createdId,
                    UserId: "local",
                    Name: args.Name,
                    Query: args.Query,
                    Color: args.Color ?? DefaultSwatchColor,
                    ItemOrder: args.ItemOrder ?? entities.Filters.Count,
                    IsFavorite: args.IsFavorite ?? false,
                    IsDeleted: false
                );
                break;
            }

            case SyncCommand.FilterUpdate { Args: var args }:
            {
                if (!entities.Filters.TryGetValue(args.Id, out Filter? current))
                    break;
                entities.Filters[args.Id] = current with
                {
                    Name = args.Name ?? current.Name,
                    Query = args.Query ?? current.Query,
                    Color = args.Color ?? current.Color,
                    ItemOrder = args.ItemOrder ?? current.ItemOrder,
                    IsFavorite = args.IsFavorite ?? current.IsFavorite,
                };
                break;
            }

            case SyncCommand.FilterDelete { Args: var args }:
                entities.Filters.Remove(args.Id);
                entities.SavedViewPreferences.Remove(args.Id);
                break;
        }
    }

    /// <summary>Rewrites <c>tmp-*</c> references inside a <see cref="QueuedCommand"/> using <c>temp_id_mapping</c>.</summary>
    public static QueuedCommand RemapQueuedCommand(
        QueuedCommand queued,
        IReadOnlyDictionary<string, string> mapping
    )
    {
        ArgumentNullException.ThrowIfNull(queued);
        ArgumentNullException.ThrowIfNull(mapping);
        if (mapping.Count == 0)
            return queued;

        string? MapNullable(string? value) =>
            value is not null && mapping.TryGetValue(value, out string? mapped) ? mapped : value;
        string MapRequired(string value) =>
            mapping.TryGetValue(value, out string? mapped) ? mapped : value;
        IReadOnlyList<string>? MapList(IReadOnlyList<string>? list) =>
            list is null ? null : list.Select(MapRequired).ToArray();

        SyncCommand remapped = queued.Command switch
        {
            SyncCommand.TaskAdd { Args: var a } => new SyncCommand.TaskAdd(
                a with
                {
                    ProjectId = MapRequired(a.ProjectId),
                    SectionId = MapNullable(a.SectionId),
                    ParentId = MapNullable(a.ParentId),
                    LabelIds = MapList(a.LabelIds),
                }
            ),
            SyncCommand.TaskUpdate { Args: var a } => new SyncCommand.TaskUpdate(
                a with
                {
                    Id = MapRequired(a.Id),
                    ProjectId = MapNullable(a.ProjectId),
                    SectionId = MapNullable(a.SectionId),
                    ParentId = MapNullable(a.ParentId),
                    LabelIds = MapList(a.LabelIds),
                }
            ),
            SyncCommand.TaskDelete { Args: var a } => new SyncCommand.TaskDelete(
                a with
                {
                    Id = MapRequired(a.Id),
                }
            ),
            SyncCommand.TaskComplete { Args: var a } => new SyncCommand.TaskComplete(
                a with
                {
                    Id = MapRequired(a.Id),
                }
            ),
            SyncCommand.TaskUncomplete { Args: var a } => new SyncCommand.TaskUncomplete(
                a with
                {
                    Id = MapRequired(a.Id),
                }
            ),
            SyncCommand.TaskReorder { Args: var a } => new SyncCommand.TaskReorder(
                a with
                {
                    Id = MapRequired(a.Id),
                }
            ),
            SyncCommand.TaskMove { Args: var a } => new SyncCommand.TaskMove(
                new TaskMoveArgs(
                    a.Tasks.Select(entry =>
                            entry with
                            {
                                Id = MapRequired(entry.Id),
                                ProjectId = MapRequired(entry.ProjectId),
                                SectionId = MapNullable(entry.SectionId),
                                ParentId = MapNullable(entry.ParentId),
                            }
                        )
                        .ToArray()
                )
            ),
            SyncCommand.TaskReschedule { Args: var a } => new SyncCommand.TaskReschedule(
                new TaskRescheduleArgs(
                    a.Tasks.Select(entry => entry with { Id = MapRequired(entry.Id) }).ToArray()
                )
            ),
            SyncCommand.ProjectAdd { Args: var a } => new SyncCommand.ProjectAdd(
                a with
                {
                    ParentId = MapNullable(a.ParentId),
                }
            ),
            SyncCommand.ProjectUpdate { Args: var a } => new SyncCommand.ProjectUpdate(
                a with
                {
                    Id = MapRequired(a.Id),
                    ParentId = MapNullable(a.ParentId),
                }
            ),
            SyncCommand.ProjectDelete { Args: var a } => new SyncCommand.ProjectDelete(
                a with
                {
                    Id = MapRequired(a.Id),
                }
            ),
            SyncCommand.SectionAdd { Args: var a } => new SyncCommand.SectionAdd(
                a with
                {
                    ProjectId = MapRequired(a.ProjectId),
                }
            ),
            SyncCommand.SectionUpdate { Args: var a } => new SyncCommand.SectionUpdate(
                a with
                {
                    Id = MapRequired(a.Id),
                }
            ),
            SyncCommand.SectionDelete { Args: var a } => new SyncCommand.SectionDelete(
                a with
                {
                    Id = MapRequired(a.Id),
                }
            ),
            SyncCommand.LabelUpdate { Args: var a } => new SyncCommand.LabelUpdate(
                a with
                {
                    Id = MapRequired(a.Id),
                }
            ),
            SyncCommand.LabelDelete { Args: var a } => new SyncCommand.LabelDelete(
                a with
                {
                    Id = MapRequired(a.Id),
                }
            ),
            SyncCommand.FilterUpdate { Args: var a } => new SyncCommand.FilterUpdate(
                a with
                {
                    Id = MapRequired(a.Id),
                }
            ),
            SyncCommand.FilterDelete { Args: var a } => new SyncCommand.FilterDelete(
                a with
                {
                    Id = MapRequired(a.Id),
                }
            ),
            _ => queued.Command,
        };

        return queued with
        {
            TempId = MapNullable(queued.TempId),
            Command = remapped,
        };
    }

    /// <summary>Releases any retained shared-memory keep-alive connection.</summary>
    public void Dispose()
    {
        if (_disposed)
            return;
        _disposed = true;
        _keepAlive?.Dispose();
    }

    private void InitializeSchema()
    {
        using SqliteConnection connection = OpenConnection();
        using (SqliteCommand wal = connection.CreateCommand())
        {
            wal.CommandText =
                "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;";
            wal.ExecuteNonQuery();
        }

        using SqliteTransaction tx = connection.BeginTransaction();
        using (SqliteCommand command = connection.CreateCommand())
        {
            command.Transaction = tx;
            command.CommandText = SchemaSql;
            command.ExecuteNonQuery();
        }
        EnsureOutboxQueuedAtColumn(connection, tx);
        using (SqliteCommand version = connection.CreateCommand())
        {
            version.Transaction = tx;
            version.CommandText = $"PRAGMA user_version = {CurrentSchemaVersion};";
            version.ExecuteNonQuery();
        }
        tx.Commit();
    }

    private static void EnsureOutboxQueuedAtColumn(
        SqliteConnection connection,
        SqliteTransaction tx
    )
    {
        bool hasQueuedAt = false;
        using (SqliteCommand info = connection.CreateCommand())
        {
            info.Transaction = tx;
            info.CommandText = "PRAGMA table_info(outbox);";
            using SqliteDataReader reader = info.ExecuteReader();
            while (reader.Read())
            {
                if (
                    string.Equals(
                        reader.GetString(1),
                        "queued_at",
                        StringComparison.OrdinalIgnoreCase
                    )
                )
                {
                    hasQueuedAt = true;
                    break;
                }
            }
        }
        if (!hasQueuedAt)
        {
            using SqliteCommand alter = connection.CreateCommand();
            alter.Transaction = tx;
            alter.CommandText = "ALTER TABLE outbox ADD COLUMN queued_at TEXT;";
            alter.ExecuteNonQuery();
        }
    }

    private SqliteConnection OpenConnection()
    {
        SqliteConnection connection = new(_connectionString);
        connection.Open();
        using SqliteCommand pragma = connection.CreateCommand();
        pragma.CommandText = "PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;";
        pragma.ExecuteNonQuery();
        return connection;
    }

    private static FacetCacheSnapshot ReadSnapshotInternal(
        SqliteConnection connection,
        SqliteTransaction tx
    )
    {
        Dictionary<string, string> meta = ReadMeta(connection, tx);
        meta.TryGetValue("sync_token", out string? syncToken);
        meta.TryGetValue("server_url", out string? serverUrl);
        DateTimeOffset? lastSync =
            meta.TryGetValue("last_sync_time", out string? lastSyncRaw)
            && DateTimeOffset.TryParse(
                lastSyncRaw,
                CultureInfo.InvariantCulture,
                DateTimeStyles.RoundtripKind,
                out DateTimeOffset parsed
            )
                ? parsed
                : null;

        MutableEntitySet projected = LoadMutableEntities(connection, tx);
        List<OutboxEntry> outboxEntries = ReadOutboxEntries(connection, tx);
        foreach (OutboxEntry entry in outboxEntries)
            ApplyCommandToEntities(projected, entry.Command, entry.QueuedAt);

        return new FacetCacheSnapshot(
            SyncToken: syncToken,
            ServerUrl: serverUrl,
            LastSyncTime: lastSync,
            Tasks: projected.Tasks.Values.ToArray(),
            Projects: projected.Projects.Values.ToArray(),
            Sections: projected.Sections.Values.ToArray(),
            Labels: projected.Labels.Values.ToArray(),
            Filters: projected.Filters.Values.ToArray(),
            Outbox: outboxEntries.Select(e => e.Command).ToArray(),
            ParkedMutations: ReadParked(connection, tx),
            SavedViewPreferences: projected.SavedViewPreferences
        )
        {
            TempIdMapping = ReadTempIdMappings(connection, tx),
        };
    }

    private static MutableEntitySet LoadMutableEntities(
        SqliteConnection connection,
        SqliteTransaction tx
    )
    {
        MutableEntitySet set = new();
        foreach (ProtocolTask item in ReadTable<ProtocolTask>(connection, tx, "tasks"))
            set.Tasks[item.Id] = item;
        foreach (Project item in ReadTable<Project>(connection, tx, "projects"))
            set.Projects[item.Id] = item;
        foreach (Section item in ReadTable<Section>(connection, tx, "sections"))
            set.Sections[item.Id] = item;
        foreach (Label item in ReadTable<Label>(connection, tx, "labels"))
            set.Labels[item.Id] = item;
        foreach (Filter item in ReadTable<Filter>(connection, tx, "filters"))
            set.Filters[item.Id] = item;
        foreach ((string id, SavedViewPreferences pref) in ReadSavedViewPreferences(connection, tx))
        {
            set.SavedViewPreferences[id] = pref;
        }
        return set;
    }

    private static Dictionary<string, SavedViewPreferences> ReadSavedViewPreferences(
        SqliteConnection connection,
        SqliteTransaction tx
    )
    {
        Dictionary<string, SavedViewPreferences> prefs = new(StringComparer.Ordinal);
        using SqliteCommand cmd = connection.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = "SELECT id, json FROM saved_view_preferences;";
        using SqliteDataReader reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            string id = reader.GetString(0);
            string json = reader.GetString(1);
            SavedViewPreferences item = JsonSerializer.Deserialize<SavedViewPreferences>(
                json,
                FacetProtocolJson.Options
            )
                ?? throw new InvalidDataException(
                    "Corrupt JSON row in SQLite table 'saved_view_preferences'."
                );
            prefs[id] = item;
        }
        return prefs;
    }

    private static void RemapSavedViewPreferences(
        SqliteConnection connection,
        SqliteTransaction tx,
        IReadOnlyDictionary<string, string> mapping
    )
    {
        Dictionary<string, SavedViewPreferences> prefs = ReadSavedViewPreferences(connection, tx);
        if (prefs.Count == 0)
            return;
        bool changed = false;
        Dictionary<string, SavedViewPreferences> remapped = new(StringComparer.Ordinal);
        foreach ((string key, SavedViewPreferences value) in prefs)
        {
            if (mapping.TryGetValue(key, out string? mapped))
            {
                remapped[mapped] = value;
                changed = true;
            }
            else
            {
                remapped[key] = value;
            }
        }
        if (changed)
            ReplaceTable(connection, tx, "saved_view_preferences", remapped);
    }

    private static void PruneSavedViewPreferences(
        SqliteConnection connection,
        SqliteTransaction tx,
        Dictionary<string, Filter> liveFilters,
        IReadOnlyList<OutboxEntry> remainingOutbox
    )
    {
        Dictionary<string, SavedViewPreferences> prefs = ReadSavedViewPreferences(connection, tx);
        if (prefs.Count == 0)
            return;
        HashSet<string> pendingFilterIds = new(StringComparer.Ordinal);
        foreach (OutboxEntry entry in remainingOutbox)
        {
            if (entry.Command.Command is SyncCommand.FilterAdd)
                pendingFilterIds.Add(entry.Command.TempId ?? entry.Command.Uuid);
        }
        foreach (string id in prefs.Keys)
        {
            if (!liveFilters.ContainsKey(id) && !pendingFilterIds.Contains(id))
                DeleteTableRow(connection, tx, "saved_view_preferences", id);
        }
    }

    private static List<T> ReadTable<T>(
        SqliteConnection connection,
        SqliteTransaction tx,
        string table
    )
    {
        List<T> items = [];
        using SqliteCommand cmd = connection.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = $"SELECT json FROM {table};";
        using SqliteDataReader reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            string json = reader.GetString(0);
            T item = JsonSerializer.Deserialize<T>(json, FacetProtocolJson.Options)
                ?? throw new InvalidDataException($"Corrupt JSON row in SQLite table '{table}'.");
            items.Add(item);
        }
        return items;
    }

    private static Dictionary<string, T> ToLiveDictionary<T>(
        IReadOnlyList<T> incoming,
        Func<T, string> getId,
        Func<T, bool> isDeleted
    )
    {
        Dictionary<string, T> live = new(StringComparer.Ordinal);
        foreach (T item in incoming)
        {
            string id = getId(item);
            if (isDeleted(item))
                live.Remove(id);
            else
                live[id] = item;
        }
        return live;
    }

    private static void ReplaceTable<T>(
        SqliteConnection connection,
        SqliteTransaction tx,
        string table,
        Dictionary<string, T> items
    )
    {
        using (SqliteCommand clear = connection.CreateCommand())
        {
            clear.Transaction = tx;
            clear.CommandText = $"DELETE FROM {table};";
            clear.ExecuteNonQuery();
        }
        foreach ((string id, T value) in items)
            UpsertTableRow(connection, tx, table, id, value);
    }

    private static void ApplyIncrementalUpdates<T>(
        SqliteConnection connection,
        SqliteTransaction tx,
        string table,
        IReadOnlyList<T> incoming,
        Func<T, string> getId,
        Func<T, bool> isDeleted
    )
    {
        foreach (T item in incoming)
        {
            string id = getId(item);
            if (isDeleted(item))
                DeleteTableRow(connection, tx, table, id);
            else
                UpsertTableRow(connection, tx, table, id, item);
        }
    }

    private static void UpsertTableRow<T>(
        SqliteConnection connection,
        SqliteTransaction tx,
        string table,
        string id,
        T value
    )
    {
        using SqliteCommand upsert = connection.CreateCommand();
        upsert.Transaction = tx;
        upsert.CommandText = $"INSERT OR REPLACE INTO {table} (id, json) VALUES ($id, $json);";
        upsert.Parameters.AddWithValue("$id", id);
        upsert.Parameters.AddWithValue(
            "$json",
            JsonSerializer.Serialize(value, FacetProtocolJson.Options)
        );
        upsert.ExecuteNonQuery();
    }

    private static void DeleteTableRow(
        SqliteConnection connection,
        SqliteTransaction tx,
        string table,
        string id
    )
    {
        using SqliteCommand delete = connection.CreateCommand();
        delete.Transaction = tx;
        delete.CommandText = $"DELETE FROM {table} WHERE id = $id;";
        delete.Parameters.AddWithValue("$id", id);
        delete.ExecuteNonQuery();
    }

    private static long CountOutboxRows(SqliteConnection connection, SqliteTransaction tx)
    {
        using SqliteCommand count = connection.CreateCommand();
        count.Transaction = tx;
        count.CommandText = "SELECT COUNT(*) FROM outbox;";
        return (long)(count.ExecuteScalar() ?? 0L);
    }

    private static List<OutboxEntry> ReadOutboxEntries(
        SqliteConnection connection,
        SqliteTransaction tx
    )
    {
        List<OutboxEntry> items = [];
        using SqliteCommand cmd = connection.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = "SELECT command_json, queued_at FROM outbox ORDER BY seq ASC;";
        using SqliteDataReader reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            string json = reader.GetString(0);
            QueuedCommand item = JsonSerializer.Deserialize<QueuedCommand>(
                json,
                FacetProtocolJson.Options
            ) ?? throw new InvalidDataException("Corrupt QueuedCommand in outbox.");
            DateTimeOffset queuedAt =
                !reader.IsDBNull(1)
                && DateTimeOffset.TryParse(
                    reader.GetString(1),
                    CultureInfo.InvariantCulture,
                    DateTimeStyles.RoundtripKind,
                    out DateTimeOffset parsed
                )
                    ? parsed
                    : DateTimeOffset.UtcNow;
            items.Add(new OutboxEntry(item, queuedAt));
        }
        return items;
    }

    private static void InsertOutboxCommand(
        SqliteConnection connection,
        SqliteTransaction tx,
        QueuedCommand command,
        DateTimeOffset queuedAt
    )
    {
        using SqliteCommand insert = connection.CreateCommand();
        insert.Transaction = tx;
        insert.CommandText =
            "INSERT INTO outbox (uuid, temp_id, command_json, queued_at) VALUES ($uuid, $tempId, $json, $queuedAt);";
        insert.Parameters.AddWithValue("$uuid", command.Uuid);
        insert.Parameters.AddWithValue(
            "$tempId",
            command.TempId is null ? DBNull.Value : command.TempId
        );
        insert.Parameters.AddWithValue(
            "$json",
            JsonSerializer.Serialize(command, FacetProtocolJson.Options)
        );
        insert.Parameters.AddWithValue(
            "$queuedAt",
            queuedAt.ToString("O", CultureInfo.InvariantCulture)
        );
        insert.ExecuteNonQuery();
    }

    private static void ReplaceOutbox(
        SqliteConnection connection,
        SqliteTransaction tx,
        IReadOnlyList<OutboxEntry> outbox
    )
    {
        using (SqliteCommand clear = connection.CreateCommand())
        {
            clear.Transaction = tx;
            clear.CommandText = "DELETE FROM outbox;";
            clear.ExecuteNonQuery();
        }
        foreach (OutboxEntry item in outbox)
            InsertOutboxCommand(connection, tx, item.Command, item.QueuedAt);
    }

    private static List<ParkedCommandRecord> ReadParked(
        SqliteConnection connection,
        SqliteTransaction tx
    )
    {
        List<ParkedCommandRecord> items = [];
        using SqliteCommand cmd = connection.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText =
            "SELECT id, error_name, message, status, failed_at, command_json FROM parked_mutations ORDER BY failed_at ASC;";
        using SqliteDataReader reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            string id = reader.GetString(0);
            string errorName = reader.GetString(1);
            string message = reader.GetString(2);
            ushort? status = reader.IsDBNull(3) ? null : checked((ushort)reader.GetInt32(3));
            DateTimeOffset failedAt = DateTimeOffset.Parse(
                reader.GetString(4),
                CultureInfo.InvariantCulture,
                DateTimeStyles.RoundtripKind
            );
            QueuedCommand command = JsonSerializer.Deserialize<QueuedCommand>(
                reader.GetString(5),
                FacetProtocolJson.Options
            ) ?? throw new InvalidDataException("Corrupt parked QueuedCommand.");
            items.Add(new ParkedCommandRecord(id, errorName, message, status, failedAt, command));
        }
        return items;
    }

    private static void ReplaceParked(
        SqliteConnection connection,
        SqliteTransaction tx,
        IReadOnlyList<ParkedCommandRecord> parked
    )
    {
        using (SqliteCommand clear = connection.CreateCommand())
        {
            clear.Transaction = tx;
            clear.CommandText = "DELETE FROM parked_mutations;";
            clear.ExecuteNonQuery();
        }
        foreach (ParkedCommandRecord item in parked)
        {
            using SqliteCommand insert = connection.CreateCommand();
            insert.Transaction = tx;
            insert.CommandText = """
                INSERT INTO parked_mutations (id, error_name, message, status, failed_at, command_json)
                VALUES ($id, $errorName, $message, $status, $failedAt, $json);
                """;
            insert.Parameters.AddWithValue("$id", item.Id);
            insert.Parameters.AddWithValue("$errorName", item.ErrorName);
            insert.Parameters.AddWithValue("$message", item.Message);
            insert.Parameters.AddWithValue(
                "$status",
                item.Status is ushort code ? (int)code : DBNull.Value
            );
            insert.Parameters.AddWithValue(
                "$failedAt",
                item.FailedAt.ToString("O", CultureInfo.InvariantCulture)
            );
            insert.Parameters.AddWithValue(
                "$json",
                JsonSerializer.Serialize(item.Command, FacetProtocolJson.Options)
            );
            insert.ExecuteNonQuery();
        }
    }

    private static Dictionary<string, string> ReadTempIdMappings(
        SqliteConnection connection,
        SqliteTransaction tx
    )
    {
        Dictionary<string, string> mapping = new(StringComparer.Ordinal);
        using SqliteCommand cmd = connection.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = "SELECT temp_id, real_id FROM temp_id_mapping ORDER BY seq ASC;";
        using SqliteDataReader reader = cmd.ExecuteReader();
        while (reader.Read())
            mapping[reader.GetString(0)] = reader.GetString(1);
        return mapping;
    }

    private static void PersistTempIdMappings(
        SqliteConnection connection,
        SqliteTransaction tx,
        IReadOnlyDictionary<string, string> incoming
    )
    {
        foreach ((string tempId, string realId) in incoming)
        {
            using SqliteCommand upsert = connection.CreateCommand();
            upsert.Transaction = tx;
            upsert.CommandText =
                "INSERT OR REPLACE INTO temp_id_mapping (temp_id, real_id) VALUES ($tempId, $realId);";
            upsert.Parameters.AddWithValue("$tempId", tempId);
            upsert.Parameters.AddWithValue("$realId", realId);
            upsert.ExecuteNonQuery();
        }

        using SqliteCommand prune = connection.CreateCommand();
        prune.Transaction = tx;
        prune.CommandText = """
            DELETE FROM temp_id_mapping
            WHERE seq NOT IN (
                SELECT seq FROM temp_id_mapping ORDER BY seq DESC LIMIT $limit
            );
            """;
        prune.Parameters.AddWithValue("$limit", MaxTempIdMappings);
        prune.ExecuteNonQuery();
    }

    private static Dictionary<string, string> ReadMeta(
        SqliteConnection connection,
        SqliteTransaction tx
    )
    {
        Dictionary<string, string> meta = new(StringComparer.Ordinal);
        using SqliteCommand cmd = connection.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = "SELECT key, value FROM sync_meta;";
        using SqliteDataReader reader = cmd.ExecuteReader();
        while (reader.Read())
            meta[reader.GetString(0)] = reader.GetString(1);
        return meta;
    }

    private static void SetMeta(
        SqliteConnection connection,
        SqliteTransaction tx,
        string key,
        string value
    )
    {
        using SqliteCommand cmd = connection.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = """
            INSERT INTO sync_meta (key, value) VALUES ($key, $value)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value;
            """;
        cmd.Parameters.AddWithValue("$key", key);
        cmd.Parameters.AddWithValue("$value", value);
        cmd.ExecuteNonQuery();
    }

    private static string? FindReferencedId(QueuedCommand queued, HashSet<string> ids)
    {
        string? Match(params string?[] candidates)
        {
            foreach (string? candidate in candidates)
            {
                if (candidate is not null && ids.Contains(candidate))
                    return candidate;
            }
            return null;
        }

        string? MatchList(IReadOnlyList<string>? list)
        {
            if (list is null)
                return null;
            foreach (string candidate in list)
            {
                if (ids.Contains(candidate))
                    return candidate;
            }
            return null;
        }

        return queued.Command switch
        {
            SyncCommand.TaskAdd { Args: var a } => Match(a.ProjectId, a.SectionId, a.ParentId)
                ?? MatchList(a.LabelIds),
            SyncCommand.TaskUpdate { Args: var a } => Match(
                a.Id,
                a.ProjectId,
                a.SectionId,
                a.ParentId
            ) ?? MatchList(a.LabelIds),
            SyncCommand.TaskDelete { Args: var a } => Match(a.Id),
            SyncCommand.TaskComplete { Args: var a } => Match(a.Id),
            SyncCommand.TaskUncomplete { Args: var a } => Match(a.Id),
            SyncCommand.TaskReorder { Args: var a } => Match(a.Id),
            SyncCommand.TaskMove { Args: var a } => a
                .Tasks.Select(e => Match(e.Id, e.ProjectId, e.SectionId, e.ParentId))
                .FirstOrDefault(m => m is not null),
            SyncCommand.TaskReschedule { Args: var a } => a
                .Tasks.Select(e => Match(e.Id))
                .FirstOrDefault(m => m is not null),
            SyncCommand.ProjectAdd { Args: var a } => Match(a.ParentId),
            SyncCommand.ProjectUpdate { Args: var a } => Match(a.Id, a.ParentId),
            SyncCommand.ProjectDelete { Args: var a } => Match(a.Id),
            SyncCommand.SectionAdd { Args: var a } => Match(a.ProjectId),
            SyncCommand.SectionUpdate { Args: var a } => Match(a.Id),
            SyncCommand.SectionDelete { Args: var a } => Match(a.Id),
            SyncCommand.LabelUpdate { Args: var a } => Match(a.Id),
            SyncCommand.LabelDelete { Args: var a } => Match(a.Id),
            SyncCommand.FilterUpdate { Args: var a } => Match(a.Id),
            SyncCommand.FilterDelete { Args: var a } => Match(a.Id),
            _ => null,
        };
    }

    private static string ExtractCommandError(string status) =>
        status.StartsWith("error:", StringComparison.OrdinalIgnoreCase)
            ? status[6..].Trim()
            : status;

    private static string? NullIfEmpty(string? value) => string.IsNullOrEmpty(value) ? null : value;

    private static string? ResolveNullableUpdate(string? update, string? current) =>
        update is null ? current : (update.Length == 0 ? null : update);

    private static IReadOnlyList<TaskComment>? ApplyCommentUpdate(
        IReadOnlyList<TaskComment>? current,
        CommentUpload? append,
        string? removeCommentId,
        string? removeAttachmentId
    )
    {
        if (append is null && removeCommentId is null && removeAttachmentId is null)
            return current;

        List<TaskComment> list = current is null ? [] : [.. current];
        if (append is not null && !list.Any(c => c.Id == append.Comment.Id))
        {
            list.Add(append.Comment);
            list.Sort((a, b) => string.CompareOrdinal(a.CreatedAt, b.CreatedAt));
        }
        if (!string.IsNullOrEmpty(removeCommentId))
            list.RemoveAll(c => c.Id == removeCommentId);
        if (!string.IsNullOrEmpty(removeAttachmentId))
        {
            for (int i = 0; i < list.Count; i++)
            {
                if (list[i].Id == removeAttachmentId)
                    list[i] = list[i] with { FileName = null };
            }
        }
        return list.Count == 0 ? null : list;
    }

    private static double NextTaskOrder(IEnumerable<ProtocolTask> tasks)
    {
        double max = 0;
        foreach (ProtocolTask task in tasks)
        {
            if (task.ChildOrder > max)
                max = task.ChildOrder;
        }
        return max + 1;
    }
}

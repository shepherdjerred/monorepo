using System.Net;
using System.Text.Json;
using TaskNotes.Protocol;
using TaskNotes.Windows.Host;
using TaskNotes.Windows.Presentation;
using ProtocolTask = TaskNotes.Protocol.Task;
using Task = System.Threading.Tasks.Task;

namespace TaskNotes.Windows.Tests;

/// <summary>Covers Wave 2 non-blocking sync pump, polling/backoff/reconnect, rejection recovery, expanded Undo, TaskMove/TaskReschedule, archived edits, temp_id persistence, and ResetForServer guards.</summary>
[TestClass]
public sealed class FacetSyncWave2Tests
{
    /// <summary>Gets or sets the MSTest execution context.</summary>
    public required TestContext TestContext { get; set; }

    /// <summary>Verifies local mutations complete immediately without blocking behind a slow HTTP sync and coalesce into one follow-up sync pass.</summary>
    [TestMethod]
    public async Task LocalMutationsNeverBlockBehindSlowHttpSyncAndCoalesceFollowUpPass()
    {
        ManualClock clock = new();
        RecordingHttpHandler handler = new();
        using HttpClient http = new(handler);
        using TemporaryDirectory directory = new();

        Project inbox = ProtocolTestFactory.MakeProject("proj-inbox", "Inbox", isInbox: true);
        TaskCompletionSource slowRequestStarted = new(
            TaskCreationOptions.RunContinuationsAsynchronously
        );
        TaskCompletionSource releaseSlowRequest = new(
            TaskCreationOptions.RunContinuationsAsynchronously
        );
        TaskCompletionSource followUpCompleted = new(
            TaskCreationOptions.RunContinuationsAsynchronously
        );
        int callCount = 0;

        handler.Responder = async (captured, ct) =>
        {
            int seq = Interlocked.Increment(ref callCount);
            if (seq == 1)
            {
                return RecordingHttpHandler.JsonResponse(
                    HttpStatusCode.OK,
                    JsonSerializer.Serialize(
                        ProtocolTestFactory.EmptySyncResponse(
                            syncToken: "seq:1",
                            fullSync: true,
                            projects: [inbox]
                        ),
                        FacetProtocolJson.Options
                    )
                );
            }

            if (seq == 2)
            {
                _ = slowRequestStarted.TrySetResult();
                await releaseSlowRequest.Task.WaitAsync(ct);
                return RecordingHttpHandler.JsonResponse(
                    HttpStatusCode.OK,
                    JsonSerializer.Serialize(
                        ProtocolTestFactory.EmptySyncResponse(syncToken: "seq:2", fullSync: false),
                        FacetProtocolJson.Options
                    )
                );
            }

            SyncRequest req = captured.DeserializeSyncRequest();
            Dictionary<string, string> status = req.Commands.ToDictionary(
                c => c.Uuid,
                _ => "ok",
                StringComparer.Ordinal
            );
            Dictionary<string, string> mapping = new(StringComparer.Ordinal);
            List<ProtocolTask> createdTasks = [];
            int idx = 1;
            foreach (QueuedCommand cmd in req.Commands)
            {
                if (cmd.TempId is string tmp && cmd.Command is SyncCommand.TaskAdd add)
                {
                    string realId = $"srv-task-{idx++}";
                    mapping[tmp] = realId;
                    createdTasks.Add(
                        ProtocolTestFactory.MakeTask(realId, "proj-inbox", add.Args.Title)
                    );
                }
            }
            _ = followUpCompleted.TrySetResult();
            return RecordingHttpHandler.JsonResponse(
                HttpStatusCode.OK,
                JsonSerializer.Serialize(
                    ProtocolTestFactory.EmptySyncResponse(
                        syncToken: $"seq:{seq}",
                        fullSync: false,
                        tempIdMapping: mapping,
                        syncStatus: status,
                        tasks: createdTasks
                    ),
                    FacetProtocolJson.Options
                )
            );
        };

        await using FacetSyncStore store = new(directory.Path, http, clock);
        await store.InitializeAsync("https://facet.example", "tok", TestContext.CancellationToken);

        // Start a slow HTTP refresh that blocks inside the HTTP layer.
        Task slowRefresh = store.RefreshAsync(TestContext.CancellationToken);
        await slowRequestStarted.Task.WaitAsync(TestContext.CancellationToken);

        // Perform multiple local mutations while HTTP is blocked — all must complete immediately without waiting for HTTP!
        await store.AddAsync(
            "First offline edit",
            TaskListQuery.Today,
            TestContext.CancellationToken
        );
        await store.AddAsync(
            "Second offline edit",
            TaskListQuery.Today,
            TestContext.CancellationToken
        );
        await store.AddAsync(
            "Third offline edit",
            TaskListQuery.Today,
            TestContext.CancellationToken
        );
        Assert.HasCount(3, store.State.AllTasks);
        Assert.AreEqual(3u, store.State.PendingCount);
        Assert.IsFalse(slowRefresh.IsCompleted);

        // Release the blocked HTTP pass and wait for the coalesced background pass to drain all 3 edits.
        _ = releaseSlowRequest.TrySetResult();
        await slowRefresh.WaitAsync(TestContext.CancellationToken);
        await followUpCompleted.Task.WaitAsync(TestContext.CancellationToken);

        // Wait briefly for post-HTTP ApplySyncResponse to publish.
        await WaitUntilAsync(() => store.State.PendingCount == 0, TestContext.CancellationToken);
        Assert.AreEqual(3, callCount);
        Assert.AreEqual(0u, store.State.PendingCount);
        Assert.HasCount(3, store.State.AllTasks);
        Assert.IsTrue(
            store.State.AllTasks.All(t => t.Id.StartsWith("srv-task-", StringComparison.Ordinal))
        );
    }

    /// <summary>Triggers clean full-sync recovery when a server sync response parks a rejected command on an existing task.</summary>
    [TestMethod]
    public async Task RejectionTriggersCleanFullSyncRecoveryWithoutCacheDivergence()
    {
        ManualClock clock = new();
        RecordingHttpHandler handler = new();
        using HttpClient http = new(handler);
        using TemporaryDirectory directory = new();

        Project inbox = ProtocolTestFactory.MakeProject("proj-inbox", "Inbox", isInbox: true);
        ProtocolTask serverV1 = ProtocolTestFactory.MakeTask("srv-1", "proj-inbox", "Server v1");
        ProtocolTask serverV2 = ProtocolTestFactory.MakeTask("srv-1", "proj-inbox", "Server v2");
        int step = 0;

        handler.Responder = (captured, _) =>
        {
            int current = Interlocked.Increment(ref step);
            SyncRequest req = captured.DeserializeSyncRequest();
            if (current == 1)
            {
                return Task.FromResult(
                    RecordingHttpHandler.JsonResponse(
                        HttpStatusCode.OK,
                        JsonSerializer.Serialize(
                            ProtocolTestFactory.EmptySyncResponse(
                                syncToken: "seq:1",
                                fullSync: true,
                                projects: [inbox],
                                tasks: [serverV1]
                            ),
                            FacetProtocolJson.Options
                        )
                    )
                );
            }
            if (current == 2)
            {
                string rejectedUuid = req.Commands.Single().Uuid;
                return Task.FromResult(
                    RecordingHttpHandler.JsonResponse(
                        HttpStatusCode.OK,
                        JsonSerializer.Serialize(
                            ProtocolTestFactory.EmptySyncResponse(
                                syncToken: "seq:2",
                                fullSync: false,
                                syncStatus: new Dictionary<string, string>(StringComparer.Ordinal)
                                {
                                    [rejectedUuid] = "error: Stale revision",
                                }
                            ),
                            FacetProtocolJson.Options
                        )
                    )
                );
            }

            Assert.IsNull(req.SyncToken);
            Assert.IsEmpty(req.Commands);
            return Task.FromResult(
                RecordingHttpHandler.JsonResponse(
                    HttpStatusCode.OK,
                    JsonSerializer.Serialize(
                        ProtocolTestFactory.EmptySyncResponse(
                            syncToken: "seq:3",
                            fullSync: true,
                            projects: [inbox],
                            tasks: [serverV2]
                        ),
                        FacetProtocolJson.Options
                    )
                )
            );
        };

        await using FacetSyncStore store = new(
            directory.Path,
            http,
            clock,
            autoSyncOnMutate: false
        );
        await store.InitializeAsync("https://facet.example", "tok", TestContext.CancellationToken);
        Assert.AreEqual("Server v1", store.State.AllTasks.Single().Title);

        _ = await store.SaveTaskEditAsync(
            new TaskEditInput
            {
                Id = "srv-1",
                Title = "Bad Local Edit",
                Status = "open",
                Priority = "p4",
            },
            TestContext.CancellationToken
        );
        Assert.AreEqual("Bad Local Edit", store.State.AllTasks.Single().Title);

        await store.RefreshAsync(TestContext.CancellationToken);
        Assert.AreEqual(3, step);
        Assert.AreEqual("Server v2", store.State.AllTasks.Single().Title);
        Assert.HasCount(1, store.State.ParkedChanges);
        Assert.AreEqual("Stale revision", store.State.ParkedChanges[0].Message);
    }

    /// <summary>Verifies foreground polling, pause/resume, network-reconnect trigger, and bounded exponential backoff that skips 401/403.</summary>
    [TestMethod]
    public async Task PollingNetworkReconnectAndBoundedExponentialBackoffSkipAuthFailures()
    {
        Assert.AreEqual(TimeSpan.FromSeconds(2), FacetSyncStore.ComputeBackoffDelay(1));
        Assert.AreEqual(TimeSpan.FromSeconds(4), FacetSyncStore.ComputeBackoffDelay(2));
        Assert.AreEqual(TimeSpan.FromSeconds(8), FacetSyncStore.ComputeBackoffDelay(3));
        Assert.AreEqual(TimeSpan.FromSeconds(60), FacetSyncStore.ComputeBackoffDelay(10));

        ControllableTimeProvider clock = new();
        FakeNetworkMonitor network = new();
        RecordingHttpHandler handler = new();
        using HttpClient http = new(handler);
        using FacetSqliteCache cache = FacetSqliteCache.OpenSharedMemory();
        using FacetApiClient api = new(http, ownsClient: false);

        TaskCompletionSource nextSyncHit = new(TaskCreationOptions.RunContinuationsAsynchronously);
        Func<CapturedHttpRequest, CancellationToken, Task<HttpResponseMessage>> okResponder = (
            _,
            _
        ) =>
        {
            _ = nextSyncHit.TrySetResult();
            return Task.FromResult(
                RecordingHttpHandler.JsonResponse(
                    HttpStatusCode.OK,
                    JsonSerializer.Serialize(
                        ProtocolTestFactory.EmptySyncResponse(syncToken: "seq:1", fullSync: true),
                        FacetProtocolJson.Options
                    )
                )
            );
        };
        handler.Responder = okResponder;

        await using FacetSyncStore store = new(
            cache,
            api,
            clock,
            autoSyncOnMutate: false,
            ownsCache: false,
            ownsClient: false,
            networkMonitor: network,
            pollInterval: TimeSpan.FromSeconds(45),
            initialBackoffDelay: TimeSpan.FromSeconds(2),
            maxBackoffDelay: TimeSpan.FromSeconds(60)
        );

        await store.InitializeAsync("https://facet.example", "tok", TestContext.CancellationToken);
        Assert.HasCount(1, handler.Requests);

        // Foreground polling fires when timer elapses.
        nextSyncHit = new(TaskCreationOptions.RunContinuationsAsynchronously);
        clock.TriggerAllDueTimers(TimeSpan.FromSeconds(45));
        await nextSyncHit.Task.WaitAsync(TestContext.CancellationToken);
        Assert.HasCount(2, handler.Requests);

        // Pausing foreground stops poll timer; resuming re-arms it.
        store.SetForegroundActive(false);
        Assert.AreEqual(0, clock.ActiveTimerCount);
        store.SetForegroundActive(true);
        Assert.AreEqual(1, clock.ActiveTimerCount);

        // Transient 503 schedules bounded exponential backoff; timer triggers retry.
        handler.Responder = (_, _) =>
            Task.FromResult(
                RecordingHttpHandler.JsonResponse(
                    HttpStatusCode.ServiceUnavailable,
                    """{"error":"Temporarily unavailable"}"""
                )
            );
        await store.RefreshAsync(TestContext.CancellationToken);
        Assert.AreEqual(TaskNotesSyncState.SynchronizationError, store.State.SyncState);
        Assert.AreEqual(2, clock.ActiveTimerCount); // poll + backoff

        nextSyncHit = new(TaskCreationOptions.RunContinuationsAsynchronously);
        handler.Responder = okResponder;
        clock.TriggerAllDueTimers(TimeSpan.FromSeconds(2));
        await nextSyncHit.Task.WaitAsync(TestContext.CancellationToken);
        await WaitUntilAsync(
            () => store.State.SyncState == TaskNotesSyncState.Connected,
            TestContext.CancellationToken
        );

        // Network failure schedules backoff, and ConnectivityRestored immediately triggers recovery.
        handler.Responder = (_, _) => throw new HttpRequestException("offline");
        await store.RefreshAsync(TestContext.CancellationToken);
        Assert.AreEqual(TaskNotesSyncState.CachedOffline, store.State.SyncState);

        nextSyncHit = new(TaskCreationOptions.RunContinuationsAsynchronously);
        handler.Responder = okResponder;
        network.RaiseRestored();
        await nextSyncHit.Task.WaitAsync(TestContext.CancellationToken);
        await WaitUntilAsync(
            () => store.State.SyncState == TaskNotesSyncState.Connected,
            TestContext.CancellationToken
        );

        // 401/403 must NOT schedule backoff and pauses polling until reconfigured.
        handler.Responder = (_, _) =>
            Task.FromResult(
                RecordingHttpHandler.JsonResponse(
                    HttpStatusCode.Unauthorized,
                    """{"error":"Expired token"}"""
                )
            );
        await store.RefreshAsync(TestContext.CancellationToken);
        Assert.AreEqual(TaskNotesSyncState.AuthenticationFailure, store.State.SyncState);
        Assert.AreEqual(0, clock.ActiveTimerCount);

        int requestsBeforeReconnect = handler.Requests.Count;
        network.RaiseRestored();
        Assert.AreEqual(requestsBeforeReconnect, handler.Requests.Count);
    }

    /// <summary>Preserves due_datetime/due_timezone/due_string on date edits, clears them cleanly when clearing schedule, and covers expanded Undo across timed recurring, Delete, Update, Move, and Reschedule.</summary>
    [TestMethod]
    public async Task PreservesDueFieldsOnDateEditAndSupportsExpandedUndoAcrossAllMutations()
    {
        ManualClock clock = new();
        RecordingHttpHandler handler = new();
        using HttpClient http = new(handler);
        using FacetSqliteCache cache = FacetSqliteCache.OpenSharedMemory();
        using FacetApiClient api = new(http, ownsClient: false);

        Project inbox = ProtocolTestFactory.MakeProject("p-inbox", "Inbox", isInbox: true);
        Project work = ProtocolTestFactory.MakeProject("p-work", "Work");
        Section secInbox = ProtocolTestFactory.MakeSection("s-inbox", "p-inbox", "Triage");
        ProtocolTask timedRecurring = ProtocolTestFactory.MakeTask(
            "t-timed",
            "p-inbox",
            "Standup",
            priority: Priority.P2,
            dueDate: "2026-10-08",
            sectionId: "s-inbox",
            recurrenceRule: "FREQ=DAILY"
        ) with
        {
            DueDatetime = "2026-10-08T14:30:00.000Z",
            DueTimezone = "America/New_York",
            DueString = "every day at 10:30am",
            RecurrenceBasis = RecurrenceBasis.Scheduled,
        };
        ProtocolTask subtask = ProtocolTestFactory.MakeTask(
            "t-sub",
            "p-inbox",
            "Prep notes",
            sectionId: "s-inbox"
        ) with
        {
            ParentId = "t-timed",
        };

        _ = cache.ApplySyncResponse(
            ProtocolTestFactory.EmptySyncResponse(
                syncToken: "seq:1",
                fullSync: true,
                projects: [inbox, work],
                sections: [secInbox],
                tasks: [timedRecurring, subtask]
            ),
            new HashSet<string>(StringComparer.Ordinal),
            clock.GetUtcNow(),
            "https://facet.example"
        );

        await using FacetSyncStore store = new(
            cache,
            api,
            clock,
            autoSyncOnMutate: false,
            ownsCache: false,
            ownsClient: false
        );

        // 1. Timed recurring completion + Undo preserves DueDatetime, DueTimezone, DueString, RecurrenceBasis!
        await store.SetCompletionAsync("t-timed", true, TestContext.CancellationToken);
        ProtocolTask advanced = cache.ReadSnapshot().Tasks.Single(t => t.Id == "t-timed");
        Assert.AreEqual("2026-10-09", advanced.DueDate);
        Assert.AreEqual("2026-10-09T14:30:00.000Z", advanced.DueDatetime);

        await store.UndoCompletionAsync(TestContext.CancellationToken);
        ProtocolTask restoredTimed = cache.ReadSnapshot().Tasks.Single(t => t.Id == "t-timed");
        Assert.AreEqual("2026-10-08", restoredTimed.DueDate);
        Assert.AreEqual("2026-10-08T14:30:00.000Z", restoredTimed.DueDatetime);
        Assert.AreEqual("America/New_York", restoredTimed.DueTimezone);
        Assert.AreEqual("every day at 10:30am", restoredTimed.DueString);
        Assert.AreEqual(RecurrenceBasis.Scheduled, restoredTimed.RecurrenceBasis);

        // 2. Date edit preserves wall-clock time-of-day instead of wiping due_datetime = ""!
        _ = await store.SaveTaskEditAsync(
            new TaskEditInput
            {
                Id = "t-timed",
                Title = "Standup Updated",
                Status = "open",
                Priority = "p1",
                Due = "2026-10-12",
                Recurrence = "FREQ=DAILY",
            },
            TestContext.CancellationToken
        );
        ProtocolTask movedDate = cache.ReadSnapshot().Tasks.Single(t => t.Id == "t-timed");
        Assert.AreEqual("2026-10-12", movedDate.DueDate);
        Assert.AreEqual("2026-10-12T14:30:00.000Z", movedDate.DueDatetime);
        Assert.AreEqual("America/New_York", movedDate.DueTimezone);
        Assert.AreEqual("every day at 10:30am", movedDate.DueString);

        // Undo TaskUpdate restores original title, priority, and due date/datetime.
        await store.UndoCompletionAsync(TestContext.CancellationToken);
        ProtocolTask undoneEdit = cache.ReadSnapshot().Tasks.Single(t => t.Id == "t-timed");
        Assert.AreEqual("Standup", undoneEdit.Title);
        Assert.AreEqual(Priority.P2, undoneEdit.Priority);
        Assert.AreEqual("2026-10-08T14:30:00.000Z", undoneEdit.DueDatetime);

        // 3. Clearing schedule clears due_date, due_datetime, due_timezone, and due_string cleanly.
        _ = await store.SaveTaskEditAsync(
            new TaskEditInput
            {
                Id = "t-timed",
                Title = "Standup",
                Status = "open",
                Priority = "p2",
                Due = null,
                Recurrence = "FREQ=DAILY",
            },
            TestContext.CancellationToken
        );
        ProtocolTask cleared = cache.ReadSnapshot().Tasks.Single(t => t.Id == "t-timed");
        Assert.IsNull(cleared.DueDate);
        Assert.IsNull(cleared.DueDatetime);
        Assert.IsNull(cleared.DueTimezone);
        Assert.IsNull(cleared.DueString);
        // Undo restores all four due fields!
        await store.UndoCompletionAsync(TestContext.CancellationToken);
        ProtocolTask afterUndoClear = cache.ReadSnapshot().Tasks.Single(t => t.Id == "t-timed");
        Assert.AreEqual("2026-10-08T14:30:00.000Z", afterUndoClear.DueDatetime);
        Assert.AreEqual("America/New_York", afterUndoClear.DueTimezone);
        Assert.AreEqual("every day at 10:30am", afterUndoClear.DueString);

        // 4. TaskMove moves parent + subtask together across projects, clears section, and Undo reverses via TaskMove!
        await store.MoveTasksAsync(
            ["t-timed"],
            "p-work",
            cancellationToken: TestContext.CancellationToken
        );
        SyncCommand.TaskMove emittedMove = cache
            .ReadSnapshot()
            .Outbox.Select(q => q.Command)
            .OfType<SyncCommand.TaskMove>()
            .Last();
        Assert.HasCount(2, emittedMove.Args.Tasks);
        ProtocolTask movedParent = cache.ReadSnapshot().Tasks.Single(t => t.Id == "t-timed");
        ProtocolTask movedSub = cache.ReadSnapshot().Tasks.Single(t => t.Id == "t-sub");
        Assert.AreEqual("p-work", movedParent.ProjectId);
        Assert.IsNull(movedParent.SectionId);
        Assert.AreEqual("p-work", movedSub.ProjectId);
        Assert.IsNull(movedSub.SectionId);
        Assert.AreEqual("t-timed", movedSub.ParentId);

        await store.UndoCompletionAsync(TestContext.CancellationToken);
        ProtocolTask unmovedParent = cache.ReadSnapshot().Tasks.Single(t => t.Id == "t-timed");
        ProtocolTask unmovedSub = cache.ReadSnapshot().Tasks.Single(t => t.Id == "t-sub");
        Assert.AreEqual("p-inbox", unmovedParent.ProjectId);
        Assert.AreEqual("s-inbox", unmovedParent.SectionId);
        Assert.AreEqual("p-inbox", unmovedSub.ProjectId);
        Assert.AreEqual("s-inbox", unmovedSub.SectionId);

        // 5. TaskReschedule bulk schedule preserves timed task wall-clock and supports Undo!
        await store.ScheduleTasksAsync(
            ["t-timed", "t-sub"],
            "2026-10-20",
            TestContext.CancellationToken
        );
        SyncCommand.TaskReschedule emittedResched = cache
            .ReadSnapshot()
            .Outbox.Select(q => q.Command)
            .OfType<SyncCommand.TaskReschedule>()
            .Last();
        Assert.HasCount(2, emittedResched.Args.Tasks);
        Assert.AreEqual(
            "2026-10-20T14:30:00.000Z",
            cache.ReadSnapshot().Tasks.Single(t => t.Id == "t-timed").DueDatetime
        );
        await store.UndoCompletionAsync(TestContext.CancellationToken);
        Assert.AreEqual(
            "2026-10-08T14:30:00.000Z",
            cache.ReadSnapshot().Tasks.Single(t => t.Id == "t-timed").DueDatetime
        );
        Assert.IsNull(cache.ReadSnapshot().Tasks.Single(t => t.Id == "t-sub").DueDate);

        // 6. TaskDelete + Undo emits TaskUpdate(RestoreDeleted: true) and restores the task!
        await store.DeleteTaskAsync("t-sub", TestContext.CancellationToken);
        Assert.IsFalse(store.State.AllTasks.Any(t => t.Id == "t-sub"));

        await store.UndoCompletionAsync(TestContext.CancellationToken);
        SyncCommand.TaskUpdate restoreCmd = cache
            .ReadSnapshot()
            .Outbox.Select(q => q.Command)
            .OfType<SyncCommand.TaskUpdate>()
            .Last();
        Assert.IsTrue(restoreCmd.Args.RestoreDeleted);
        Assert.IsTrue(store.State.AllTasks.Any(t => t.Id == "t-sub" && t.Title == "Prep notes"));
    }

    /// <summary>Editing a task inside an archived project preserves its ProjectId instead of silently moving it to Inbox.</summary>
    [TestMethod]
    public async Task EditingArchivedProjectTaskPreservesProjectId()
    {
        ManualClock clock = new();
        RecordingHttpHandler handler = new();
        using HttpClient http = new(handler);
        using FacetSqliteCache cache = FacetSqliteCache.OpenSharedMemory();
        using FacetApiClient api = new(http, ownsClient: false);

        Project inbox = ProtocolTestFactory.MakeProject("p-inbox", "Inbox", isInbox: true);
        Project archived = ProtocolTestFactory.MakeProject("p-arch", "Archived Legacy") with
        {
            IsArchived = true,
        };
        ProtocolTask archivedTask = ProtocolTestFactory.MakeTask(
            "t-arch",
            "p-arch",
            "Old archived task"
        );

        _ = cache.ApplySyncResponse(
            ProtocolTestFactory.EmptySyncResponse(
                syncToken: "seq:1",
                fullSync: true,
                projects: [inbox, archived],
                tasks: [archivedTask]
            ),
            new HashSet<string>(StringComparer.Ordinal),
            clock.GetUtcNow(),
            "https://facet.example"
        );

        await using FacetSyncStore store = new(
            cache,
            api,
            clock,
            autoSyncOnMutate: false,
            ownsCache: false,
            ownsClient: false
        );

        // Direct SaveTaskEditAsync with empty Projects (complete-edit contract).
        TaskItem edited = await store.SaveTaskEditAsync(
            new TaskEditInput
            {
                Id = "t-arch",
                Title = "Updated archived title",
                Status = "open",
                Priority = "p1",
                Projects = [],
            },
            TestContext.CancellationToken
        );
        Assert.AreEqual("p-arch", edited.ProjectId);
        Assert.AreEqual("p-arch", cache.ReadSnapshot().Tasks.Single().ProjectId);

        // Editing through TaskEditorViewModel also preserves ProjectId.
        using TaskEditorViewModel editor = new(store, new ImmediateDispatcher());
        editor.Load(edited);
        editor.Title = "Edited via ViewModel";
        Assert.IsTrue(await editor.SaveAsync(TestContext.CancellationToken));
        Assert.AreEqual("p-arch", cache.ReadSnapshot().Tasks.Single().ProjectId);
    }

    /// <summary>Persists temp_id_mapping across sync and restart so SaveTaskEditAsync, TaskEditorViewModel, and active SavedView navigation resolve tmp-* IDs seamlessly.</summary>
    [TestMethod]
    public async Task PersistedTempIdMappingResolvesEditsViewModelAndActiveSavedViewAcrossSync()
    {
        ManualClock clock = new();
        RecordingHttpHandler handler = new();
        using HttpClient http = new(handler);
        using TemporaryDirectory directory = new();

        Project inbox = ProtocolTestFactory.MakeProject("p-inbox", "Inbox", isInbox: true);
        string? capturedTmpTaskId = null;
        string? capturedTmpFilterId = null;

        handler.Responder = (captured, _) =>
        {
            SyncRequest req = captured.DeserializeSyncRequest();
            Dictionary<string, string> mapping = new(StringComparer.Ordinal);
            Dictionary<string, string> status = req.Commands.ToDictionary(
                c => c.Uuid,
                _ => "ok",
                StringComparer.Ordinal
            );
            List<ProtocolTask> tasks = [];
            List<Filter> filters = [];

            foreach (QueuedCommand cmd in req.Commands)
            {
                if (cmd.Command is SyncCommand.TaskAdd add && cmd.TempId is string tmpTask)
                {
                    capturedTmpTaskId = tmpTask;
                    mapping[tmpTask] = "srv-task-42";
                    tasks.Add(
                        ProtocolTestFactory.MakeTask(
                            "srv-task-42",
                            "p-inbox",
                            add.Args.Title,
                            priority: add.Args.Priority ?? Priority.P4
                        )
                    );
                }
                else if (cmd.Command is SyncCommand.FilterAdd flt && cmd.TempId is string tmpFlt)
                {
                    capturedTmpFilterId = tmpFlt;
                    mapping[tmpFlt] = "srv-flt-99";
                    filters.Add(
                        new Filter(
                            Id: "srv-flt-99",
                            UserId: ProtocolTestFactory.UserId,
                            Name: flt.Args.Name,
                            Query: flt.Args.Query,
                            Color: flt.Args.Color ?? "charcoal",
                            ItemOrder: 0,
                            IsFavorite: true,
                            IsDeleted: false
                        )
                    );
                }
            }

            return Task.FromResult(
                RecordingHttpHandler.JsonResponse(
                    HttpStatusCode.OK,
                    JsonSerializer.Serialize(
                        ProtocolTestFactory.EmptySyncResponse(
                            syncToken: "seq:2",
                            fullSync: req.SyncToken is null,
                            tempIdMapping: mapping,
                            syncStatus: status,
                            projects: [inbox],
                            tasks: tasks,
                            filters: filters
                        ),
                        FacetProtocolJson.Options
                    )
                )
            );
        };

        string originalTmpTaskId;
        string originalTmpFilterId;
        await using (
            FacetSyncStore store = new(directory.Path, http, clock, autoSyncOnMutate: false)
        )
        {
            await store.AddAsync(
                "Offline item p1",
                TaskListQuery.Today,
                TestContext.CancellationToken
            );
            TaskItem tmpTask = store.State.AllTasks.Single();
            originalTmpTaskId = tmpTask.Id;
            Assert.IsTrue(originalTmpTaskId.StartsWith("tmp-task-", StringComparison.Ordinal));

            SavedViewDefinition tmpView = await store.CreateSavedViewAsync(
                "Offline P1",
                "Filter",
                "",
                true,
                new TaskListQuery(TaskListKind.Browse) { Priorities = ["p1"] },
                TestContext.CancellationToken
            );
            originalTmpFilterId = tmpView.Id;
            Assert.AreEqual("charcoal", tmpView.Tint);

            // Navigate active query to the offline tmp-flt-* SavedView and load tmp-task-* into TaskEditorViewModel!
            await store.SetQueryAsync(
                new TaskListQuery(TaskListKind.SavedView, originalTmpFilterId),
                TestContext.CancellationToken
            );
            Assert.HasCount(1, store.State.VisibleTasks);

            using TaskEditorViewModel editor = new(store, new ImmediateDispatcher());
            editor.Load(tmpTask);
            Assert.AreEqual(originalTmpTaskId, editor.TaskId);

            // Sync remaps both IDs on the server!
            await store.InitializeAsync(
                "https://facet.example",
                "tok",
                TestContext.CancellationToken
            );
            Assert.AreEqual(originalTmpTaskId, capturedTmpTaskId);
            Assert.AreEqual(originalTmpFilterId, capturedTmpFilterId);

            // Active _query remapped seamlessly and SavedView still renders the task!
            Assert.AreEqual("srv-flt-99", store.State.Query.Scope);
            Assert.HasCount(1, store.State.VisibleTasks);

            // TaskEditorViewModel resolved the remapped ID and saves cleanly!
            Assert.AreEqual("srv-task-42", editor.TaskId);
            editor.Title = "Discardable draft";
            editor.Discard();
            Assert.AreEqual("Offline item", editor.Title);
            editor.Title = "Edited after sync";
            Assert.IsTrue(await editor.SaveAsync(TestContext.CancellationToken));
            Assert.AreEqual("Edited after sync", store.State.AllTasks.Single().Title);
        }

        // Reopen store from SQLite — persisted temp_id_mapping still resolves stale tmp-* IDs!
        await using FacetSyncStore reopened = new(
            directory.Path,
            http,
            clock,
            autoSyncOnMutate: false
        );
        TaskItem editedByOldTmpId = await reopened.SaveTaskEditAsync(
            new TaskEditInput
            {
                Id = originalTmpTaskId,
                Title = "Edited via stale tmp ID after restart",
                Status = "open",
                Priority = "p1",
            },
            TestContext.CancellationToken
        );
        Assert.AreEqual("srv-task-42", editedByOldTmpId.Id);
        Assert.AreEqual("Edited via stale tmp ID after restart", editedByOldTmpId.Title);

        await reopened.SetQueryAsync(
            new TaskListQuery(TaskListKind.SavedView, originalTmpFilterId),
            TestContext.CancellationToken
        );
        Assert.AreEqual("srv-flt-99", reopened.State.Query.Scope);
    }

    /// <summary>Guards ResetForServer in both FacetSyncStore and SettingsViewModel so unsynced offline edits cannot be silently wiped.</summary>
    [TestMethod]
    public async Task SettingsViewModelAndStoreGuardUnsyncedOutboxOnServerSwitch()
    {
        ManualClock clock = new();
        RecordingHttpHandler handler = new();
        using HttpClient http = new(handler);
        using TemporaryDirectory directory = new();

        Project inbox = ProtocolTestFactory.MakeProject("p-inbox", "Inbox", isInbox: true);
        handler.Responder = (_, _) =>
            Task.FromResult(
                RecordingHttpHandler.JsonResponse(
                    HttpStatusCode.OK,
                    JsonSerializer.Serialize(
                        ProtocolTestFactory.EmptySyncResponse(
                            syncToken: "seq:1",
                            fullSync: true,
                            projects: [inbox]
                        ),
                        FacetProtocolJson.Options
                    )
                )
            );

        await using FacetSyncStore store = new(
            directory.Path,
            http,
            clock,
            autoSyncOnMutate: false
        );
        await store.InitializeAsync("https://one.example", "tok-1", TestContext.CancellationToken);

        InMemoryConfigStore configStore = new(
            new ServerConfiguration("https://one.example", "tok-1")
        );
        using SettingsViewModel settings = new(store, configStore, new ImmediateDispatcher());
        settings.Load();
        Assert.IsFalse(settings.HasUnsyncedMutations);
        Assert.AreEqual(0, settings.PendingMutationCount);

        await store.AddAsync(
            "Unsynced offline draft",
            TaskListQuery.Today,
            TestContext.CancellationToken
        );
        Assert.IsTrue(settings.HasUnsyncedMutations);
        Assert.AreEqual(1, settings.PendingMutationCount);

        // Switching server without confirmation is blocked in SettingsViewModel!
        settings.ServerUrl = "https://two.example";
        settings.Token = "tok-2";
        Assert.IsFalse(await settings.SaveAndSyncAsync(TestContext.CancellationToken));
        Assert.IsTrue(settings.RequiresDiscardConfirmation);
        Assert.Contains("unsynced", settings.ValidationError!, StringComparison.OrdinalIgnoreCase);
        Assert.HasCount(1, store.State.AllTasks);

        // Direct store ReconfigureAsync without confirmation also throws and preserves outbox!
        _ = await Assert.ThrowsExactlyAsync<FacetValidationException>(() =>
            store.ReconfigureAsync("https://two.example", "tok-2", TestContext.CancellationToken)
        );
        Assert.AreEqual(1u, store.State.PendingCount);

        // Even if config store has no saved previous URL, SettingsViewModel catches the store's guard cleanly.
        InMemoryConfigStore emptyConfig = new(new ServerConfiguration(null, null));
        using (
            SettingsViewModel unseededSettings = new(store, emptyConfig, new ImmediateDispatcher())
        )
        {
            unseededSettings.ServerUrl = "https://two.example";
            unseededSettings.Token = "tok-2";
            Assert.IsFalse(await unseededSettings.SaveAndSyncAsync(TestContext.CancellationToken));
            Assert.IsTrue(unseededSettings.RequiresDiscardConfirmation);
        }

        // Explicit confirmation succeeds and switches server cleanly.
        Assert.IsTrue(
            await settings.SaveAndSyncAsync(
                allowDiscardPendingOutbox: true,
                TestContext.CancellationToken
            )
        );
        Assert.IsFalse(settings.RequiresDiscardConfirmation);
        Assert.IsFalse(settings.HasUnsyncedMutations);
        Assert.AreEqual("https://two.example", configStore.Current.ServerUrl);
    }

    private static async Task WaitUntilAsync(Func<bool> predicate, CancellationToken ct)
    {
        for (int i = 0; i < 200; i++)
        {
            if (predicate())
                return;
            await Task.Delay(10, ct);
        }
        Assert.Fail("Condition was not satisfied within timeout.");
    }

    private sealed class ImmediateDispatcher : IUiDispatcher
    {
        public bool HasThreadAccess => true;

        public void Enqueue(Action action) => action();
    }

    private sealed class InMemoryConfigStore(ServerConfiguration initial)
        : IServerConfigurationStore
    {
        internal ServerConfiguration Current { get; private set; } = initial;

        public ServerConfiguration Load() => Current;

        public void Save(string serverUrl, string? token) =>
            Current = new ServerConfiguration(serverUrl, token);

        public void Clear() => Current = new ServerConfiguration(null, null);
    }

    private sealed class FakeNetworkMonitor : INetworkConnectivityMonitor
    {
        public event EventHandler? ConnectivityRestored;

        public bool IsConnected { get; private set; } = true;

        internal void RaiseRestored()
        {
            IsConnected = true;
            ConnectivityRestored?.Invoke(this, EventArgs.Empty);
        }

        public void Dispose() { }
    }

    private sealed class ControllableTimeProvider : TimeProvider
    {
        private DateTimeOffset _utcNow = new(2026, 10, 8, 12, 0, 0, TimeSpan.Zero);
        private readonly List<ControllableTimer> _timers = [];

        public override DateTimeOffset GetUtcNow() => _utcNow;

        public override TimeZoneInfo LocalTimeZone => TimeZoneInfo.Utc;

        internal int ActiveTimerCount
        {
            get
            {
                lock (_timers)
                {
                    return _timers.Count(t => !t.Disposed && t.DueTime != Timeout.InfiniteTimeSpan);
                }
            }
        }

        public override ITimer CreateTimer(
            TimerCallback callback,
            object? state,
            TimeSpan dueTime,
            TimeSpan period
        )
        {
            ControllableTimer timer = new(this, callback, state, dueTime, period);
            lock (_timers)
                _timers.Add(timer);
            return timer;
        }

        internal void TriggerAllDueTimers(TimeSpan advance)
        {
            _utcNow = _utcNow.Add(advance);
            List<ControllableTimer> ready;
            lock (_timers)
            {
                ready = _timers
                    .Where(t =>
                        !t.Disposed && t.DueTime != Timeout.InfiniteTimeSpan && t.DueTime <= advance
                    )
                    .ToList();
            }
            foreach (ControllableTimer timer in ready)
                timer.Fire();
        }

        private sealed class ControllableTimer(
            ControllableTimeProvider owner,
            TimerCallback callback,
            object? state,
            TimeSpan dueTime,
            TimeSpan period
        ) : ITimer
        {
            private readonly ControllableTimeProvider _owner = owner;

            internal TimeSpan DueTime { get; private set; } = dueTime;
            internal TimeSpan Period { get; private set; } = period;
            internal bool Disposed { get; private set; }

            public bool Change(TimeSpan dueTime, TimeSpan period)
            {
                lock (_owner._timers)
                {
                    if (Disposed)
                        return false;
                    DueTime = dueTime;
                    Period = period;
                    return true;
                }
            }

            internal void Fire()
            {
                lock (_owner._timers)
                {
                    if (Disposed)
                        return;
                    if (Period == Timeout.InfiniteTimeSpan)
                        DueTime = Timeout.InfiniteTimeSpan;
                }
                callback(state);
            }

            public void Dispose()
            {
                lock (_owner._timers)
                    Disposed = true;
            }

            public ValueTask DisposeAsync()
            {
                Dispose();
                return ValueTask.CompletedTask;
            }
        }
    }
}

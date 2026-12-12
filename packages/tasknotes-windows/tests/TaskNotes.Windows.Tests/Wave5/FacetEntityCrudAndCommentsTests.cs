using System.Net;
using System.Text;
using System.Text.Json;
using TaskNotes.Protocol;
using TaskNotes.Windows.Host;
using ProtocolTask = TaskNotes.Protocol.Task;
using Task = System.Threading.Tasks.Task;

namespace TaskNotes.Windows.Tests.Wave5;

/// <summary>Covers Wave 5 Host entity CRUD, subtasks, comments/attachments, disconnect guard, grouping, and inline NL highlights.</summary>
[TestClass]
public sealed class FacetEntityCrudAndCommentsTests
{
    private static readonly DateTimeOffset FixedUtc = new(2026, 12, 7, 15, 0, 0, TimeSpan.Zero);

    /// <summary>Gets or sets the MSTest execution context.</summary>
    public required TestContext TestContext { get; set; }

    /// <summary>Covers Project, Section, and Label CRUD, DFS nesting order, task counts, and validation guards.</summary>
    [TestMethod]
    public async Task EntityCrudCoversProjectsDfsNestingSectionsLabelsAndValidationGuards()
    {
        using TemporaryDirectory dir = new();
        await using FacetSyncStore store = CreateStore(dir.Path);
        await store.InitializeAsync(
            "https://facet.example.test",
            "tok",
            TestContext.CancellationToken
        );

        string inboxId = "inbox";
        string rootId = await store.CreateProjectAsync(
            "Work",
            "#5c7c5a",
            isFavorite: true,
            parentId: null,
            TestContext.CancellationToken
        );
        string childId = await store.CreateProjectAsync(
            "Windows",
            null,
            isFavorite: false,
            parentId: rootId,
            TestContext.CancellationToken
        );
        string siblingId = await store.CreateProjectAsync(
            "Personal",
            "#c28b42",
            cancellationToken: TestContext.CancellationToken
        );

        Assert.HasCount(3, store.State.ProjectEntities);
        Assert.AreEqual("Work", store.State.ProjectEntities[0].Name);
        Assert.AreEqual(0, store.State.ProjectEntities[0].Depth);
        Assert.IsTrue(store.State.ProjectEntities[0].IsFavorite);
        Assert.AreEqual("Windows", store.State.ProjectEntities[1].Name);
        Assert.AreEqual(1, store.State.ProjectEntities[1].Depth);
        Assert.AreEqual("Personal", store.State.ProjectEntities[2].Name);
        Assert.AreEqual(0, store.State.ProjectEntities[2].Depth);

        await store.UpdateProjectAsync(
            childId,
            name: "WinUI 3",
            color: "#3f7a8c",
            isFavorite: true,
            parentId: siblingId,
            isArchived: false,
            TestContext.CancellationToken
        );
        FacetProjectSummary updatedChild = store.State.ProjectEntities.Single(p => p.Id == childId);
        Assert.AreEqual("WinUI 3", updatedChild.Name);
        Assert.AreEqual("#3f7a8c", updatedChild.Color);
        Assert.IsTrue(updatedChild.IsFavorite);
        Assert.AreEqual(siblingId, updatedChild.ParentId);

        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.CreateProjectAsync("   ", null, false, null, TestContext.CancellationToken)
        );
        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.CreateProjectAsync("Bad", null, false, "missing", TestContext.CancellationToken)
        );
        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.UpdateProjectAsync(
                rootId,
                name: " ",
                cancellationToken: TestContext.CancellationToken
            )
        );
        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.UpdateProjectAsync(
                inboxId,
                isArchived: true,
                cancellationToken: TestContext.CancellationToken
            )
        );
        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.UpdateProjectAsync(
                inboxId,
                parentId: rootId,
                cancellationToken: TestContext.CancellationToken
            )
        );
        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.UpdateProjectAsync(
                rootId,
                parentId: rootId,
                cancellationToken: TestContext.CancellationToken
            )
        );
        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.UpdateProjectAsync(
                siblingId,
                parentId: childId,
                cancellationToken: TestContext.CancellationToken
            )
        );
        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.UpdateProjectAsync(
                rootId,
                parentId: "missing",
                cancellationToken: TestContext.CancellationToken
            )
        );
        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.UpdateProjectAsync(
                "missing",
                name: "X",
                cancellationToken: TestContext.CancellationToken
            )
        );
        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.DeleteProjectAsync(inboxId, TestContext.CancellationToken)
        );

        string sectionId = await store.CreateSectionAsync(
            rootId,
            "Backlog",
            1,
            TestContext.CancellationToken
        );
        Assert.HasCount(1, store.State.SectionEntities);
        await store.UpdateSectionAsync(
            sectionId,
            name: "In Progress",
            sectionOrder: 2,
            isArchived: false,
            TestContext.CancellationToken
        );
        Assert.AreEqual("In Progress", store.State.SectionEntities.Single().Name);
        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.UpdateSectionAsync(
                sectionId,
                name: " ",
                cancellationToken: TestContext.CancellationToken
            )
        );
        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.UpdateSectionAsync(
                "missing",
                name: "X",
                cancellationToken: TestContext.CancellationToken
            )
        );
        await store.DeleteSectionAsync(sectionId, TestContext.CancellationToken);
        Assert.IsEmpty(store.State.SectionEntities);

        string labelId = await store.CreateLabelAsync(
            "urgent",
            "#c94a4a",
            isFavorite: true,
            TestContext.CancellationToken
        );
        string label2Id = await store.CreateLabelAsync(
            "deep-work",
            null,
            TestContext.CancellationToken
        );
        Assert.HasCount(2, store.State.LabelEntities);
        await store.UpdateLabelAsync(
            labelId,
            name: "critical",
            color: "#8c4a6b",
            isFavorite: false,
            TestContext.CancellationToken
        );
        Assert.AreEqual("critical", store.State.LabelEntities.Single(l => l.Id == labelId).Name);
        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.CreateLabelAsync(" ", null, false, TestContext.CancellationToken)
        );
        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.UpdateLabelAsync(
                labelId,
                name: " ",
                cancellationToken: TestContext.CancellationToken
            )
        );
        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.UpdateLabelAsync(
                "missing",
                name: "X",
                cancellationToken: TestContext.CancellationToken
            )
        );
        await store.DeleteLabelAsync(labelId, TestContext.CancellationToken);
        await store.DeleteLabelAsync(label2Id, TestContext.CancellationToken);
        Assert.IsEmpty(store.State.LabelEntities);

        await store.DeleteProjectAsync(childId, TestContext.CancellationToken);
        Assert.HasCount(2, store.State.ProjectEntities);
    }

    /// <summary>Covers subtasks, comments, attachments, optimistic RemoveAttachmentId, DownloadAttachmentAsync, and Deadline/RecurrenceBasis saves.</summary>
    [TestMethod]
    public async Task SubtasksCommentsAttachmentsDeadlineAndDownloadFlow()
    {
        byte[] expectedBytes = Encoding.UTF8.GetBytes("facet-attachment-payload");
        StubHttpHandler handler = new(req =>
        {
            if (
                req.Method == HttpMethod.Get
                && req.RequestUri!.AbsolutePath.EndsWith("/file", StringComparison.Ordinal)
            )
            {
                return req.RequestUri.AbsolutePath.Contains("/missing/", StringComparison.Ordinal)
                    ? new HttpResponseMessage(HttpStatusCode.NotFound)
                    : new HttpResponseMessage(HttpStatusCode.OK)
                    {
                        Content = new ByteArrayContent(expectedBytes),
                    };
            }
            return EmptySyncResponse();
        });

        using TemporaryDirectory dir = new();
        await using FacetSyncStore store = CreateStore(dir.Path, handler);

        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.DownloadAttachmentAsync("t1", "c1", TestContext.CancellationToken)
        );

        await store.InitializeAsync(
            "https://facet.example.test",
            "tok",
            TestContext.CancellationToken
        );
        await store.AddAsync(
            "Parent task",
            new TaskListQuery(TaskListKind.Inbox),
            TestContext.CancellationToken
        );
        TaskItem parent = store.State.AllTasks.Single();

        TaskItem edited = await store.SaveTaskEditAsync(
            new TaskEditInput
            {
                Id = parent.Id,
                Title = "Parent task",
                Status = "open",
                Priority = "p2",
                Due = "2026-12-10",
                Deadline = "2026-12-15",
                Recurrence = "every day",
                RecurrenceBasis = "Completion",
                Projects = parent.Projects,
            },
            TestContext.CancellationToken
        );
        Assert.AreEqual("2026-12-15", edited.Deadline);
        Assert.AreEqual("Completion", edited.RecurrenceBasis);

        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.SaveTaskEditAsync(
                new TaskEditInput
                {
                    Id = parent.Id,
                    Title = "Parent task",
                    Status = "open",
                    Priority = "p2",
                    Deadline = "not-a-date",
                    Projects = parent.Projects,
                },
                TestContext.CancellationToken
            )
        );

        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.AddSubtaskAsync(parent.Id, "   ", TestContext.CancellationToken)
        );
        string sub1 = await store.AddSubtaskAsync(
            parent.Id,
            "Subtask one",
            TestContext.CancellationToken
        );
        string sub2 = await store.AddSubtaskAsync(
            parent.Id,
            "Subtask two",
            TestContext.CancellationToken
        );
        await store.SetCompletionAsync(sub1, true, TestContext.CancellationToken);
        TaskItem refreshedParent = store.State.AllTasks.Single(t => t.Id == parent.Id);
        Assert.AreEqual(2, refreshedParent.SubtaskCount);
        Assert.AreEqual(1, refreshedParent.CompletedSubtaskCount);
        Assert.IsTrue(store.State.AllTasks.Any(t => t.Id == sub2 && t.ParentId == parent.Id));

        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.AddCommentAsync(parent.Id, "  ", null, null, TestContext.CancellationToken)
        );
        FacetCommentItem comment = await store.AddCommentAsync(
            parent.Id,
            "Looks great",
            "spec.txt",
            expectedBytes,
            TestContext.CancellationToken
        );
        Assert.AreEqual("Looks great", comment.Body);
        Assert.AreEqual("spec.txt", comment.FileName);
        Assert.HasCount(1, store.State.AllTasks.Single(t => t.Id == parent.Id).Comments);

        byte[] downloaded = await store.DownloadAttachmentAsync(
            parent.Id,
            comment.Id,
            TestContext.CancellationToken
        );
        CollectionAssert.AreEqual(expectedBytes, downloaded);

        await Assert.ThrowsAsync<FacetApiException>(() =>
            store.DownloadAttachmentAsync(parent.Id, "missing", TestContext.CancellationToken)
        );

        await store.DeleteCommentAsync(parent.Id, comment.Id, TestContext.CancellationToken);
        Assert.IsEmpty(store.State.AllTasks.Single(t => t.Id == parent.Id).Comments);
    }

    /// <summary>Covers optimistic SQLite cache comment append idempotency and RemoveAttachmentId clearing.</summary>
    [TestMethod]
    public void CacheApplyCommentUpdateHandlesAppendIdempotencyAndRemoveAttachmentId()
    {
        using TemporaryDirectory dir = new();
        using FacetSqliteCache cache = FacetSqliteCache.OpenDirectory(dir.Path);
        cache.ApplySyncResponse(
            ProtocolTestFactory.EmptySyncResponse(
                syncToken: "s1",
                fullSync: true,
                projects: [ProtocolTestFactory.MakeProject("inbox", "Inbox", isInbox: true)],
                tasks: [ProtocolTestFactory.MakeTask("t1", "inbox", "Doc review")]
            ),
            new HashSet<string>(StringComparer.Ordinal),
            FixedUtc,
            "https://facet.example.test"
        );

        TaskComment initial = new("c1", "First body", "2026-12-07T15:00:00Z", "note.txt");
        FacetCacheSnapshot afterFirst = cache.EnqueueAndApply(
            [
                new QueuedCommand(
                    "u1",
                    null,
                    new SyncCommand.TaskUpdate(
                        new TaskUpdateArgs(
                            Id: "t1",
                            AppendComment: new CommentUpload(initial, "AA==")
                        )
                    )
                ),
                new QueuedCommand(
                    "u2",
                    null,
                    new SyncCommand.TaskUpdate(
                        new TaskUpdateArgs(
                            Id: "t1",
                            AppendComment: new CommentUpload(
                                initial with
                                {
                                    Body = "Updated body",
                                },
                                null
                            )
                        )
                    )
                ),
            ],
            FixedUtc
        );
        TaskComment stored = afterFirst.Tasks.Single().Comments!.Single();
        Assert.AreEqual("First body", stored.Body);
        Assert.AreEqual("note.txt", stored.FileName);

        FacetCacheSnapshot afterStrip = cache.EnqueueAndApply(
            [
                new QueuedCommand(
                    "u3",
                    null,
                    new SyncCommand.TaskUpdate(
                        new TaskUpdateArgs(Id: "t1", RemoveAttachmentId: "c1")
                    )
                ),
            ],
            FixedUtc
        );
        Assert.IsNull(afterStrip.Tasks.Single().Comments!.Single().FileName);
    }

    /// <summary>Covers DisconnectAsync guarding unsynced outbox items until confirmed.</summary>
    [TestMethod]
    public async Task DisconnectGuardsPendingOutboxAndResetsStateWhenConfirmed()
    {
        StubHttpHandler unreachable = new(_ => throw new HttpRequestException("offline"));
        using TemporaryDirectory dir = new();
        await using FacetSyncStore store = CreateStore(dir.Path, unreachable);
        await store.InitializeAsync(
            "https://facet.example.test",
            "tok",
            TestContext.CancellationToken
        );
        await store.AddAsync(
            "Offline task",
            new TaskListQuery(TaskListKind.Inbox),
            TestContext.CancellationToken
        );
        Assert.IsGreaterThan((uint)0, store.State.PendingCount);

        await Assert.ThrowsAsync<FacetValidationException>(() =>
            store.DisconnectAsync(allowDiscardPendingOutbox: false, TestContext.CancellationToken)
        );

        await store.DisconnectAsync(allowDiscardPendingOutbox: true, TestContext.CancellationToken);
        Assert.AreEqual(TaskNotesSyncState.Unconfigured, store.State.SyncState);
        Assert.IsEmpty(store.State.AllTasks);
        Assert.AreEqual((uint)0, store.State.PendingCount);
    }

    /// <summary>Covers natural grouping (Today/Upcoming/Completed/Section), ShowCompleted, and live sidebar badge counts.</summary>
    [TestMethod]
    public async Task QueriesGroupTodayUpcomingCompletedSectionsAndComputeBadgeCounts()
    {
        using TemporaryDirectory dir = new();
        ProtocolTask doneToday = ProtocolTestFactory.MakeTask(
            "t-done-today",
            "inbox",
            "Done today",
            completed: true
        ) with
        {
            CompletedAt = "2026-12-07T10:00:00Z",
        };
        ProtocolTask doneYest = ProtocolTestFactory.MakeTask(
            "t-done-yest",
            "inbox",
            "Done yesterday",
            completed: true
        ) with
        {
            CompletedAt = "2026-12-06T10:00:00Z",
        };
        ProtocolTask doneOld = ProtocolTestFactory.MakeTask(
            "t-done-old",
            "inbox",
            "Done old",
            completed: true
        ) with
        {
            CompletedAt = "2026-11-20T10:00:00Z",
        };

        StubHttpHandler handler = new(_ =>
            JsonSyncResponse(
                ProtocolTestFactory.EmptySyncResponse(
                    syncToken: "s1",
                    fullSync: true,
                    projects:
                    [
                        ProtocolTestFactory.MakeProject("inbox", "Inbox", isInbox: true),
                        ProtocolTestFactory.MakeProject("p-work", "Work") with
                        {
                            IsFavorite = true,
                        },
                    ],
                    sections: [ProtocolTestFactory.MakeSection("sec-1", "p-work", "Ready", 1)],
                    labels: [ProtocolTestFactory.MakeLabel("l-1", "focus", "#5c7c5a")],
                    tasks:
                    [
                        ProtocolTestFactory.MakeTask("t-inbox", "inbox", "Inbox item"),
                        ProtocolTestFactory.MakeTask(
                            "t-overdue",
                            "p-work",
                            "Overdue item",
                            dueDate: "2026-12-05",
                            sectionId: "sec-1"
                        ),
                        ProtocolTestFactory.MakeTask(
                            "t-today",
                            "p-work",
                            "Today item",
                            dueDate: "2026-12-07",
                            sectionId: "sec-1"
                        ),
                        ProtocolTestFactory.MakeTask(
                            "t-next",
                            "p-work",
                            "Upcoming item",
                            dueDate: "2026-12-09"
                        ),
                        doneToday,
                        doneYest,
                        doneOld,
                    ]
                )
            )
        );
        await using FacetSyncStore store = CreateStore(dir.Path, handler);
        await store.InitializeAsync(
            "https://facet.example.test",
            "tok",
            TestContext.CancellationToken
        );

        Assert.AreEqual(1, store.State.InboxCount);
        Assert.AreEqual(2, store.State.TodayCount);
        Assert.AreEqual(3, store.State.UpcomingCount);

        await store.SetQueryAsync(TaskListQuery.Today, TestContext.CancellationToken);
        Assert.AreEqual(
            "Overdue",
            store.State.VisibleTasks.Single(t => t.Id == "t-overdue").GroupLabel
        );
        Assert.AreEqual(
            "Today",
            store.State.VisibleTasks.Single(t => t.Id == "t-today").GroupLabel
        );

        await store.SetQueryAsync(
            new TaskListQuery(TaskListKind.Upcoming),
            TestContext.CancellationToken
        );
        Assert.AreEqual(
            "Overdue",
            store.State.VisibleTasks.Single(t => t.Id == "t-overdue").GroupLabel
        );
        Assert.Contains(
            "Dec",
            store.State.VisibleTasks.Single(t => t.Id == "t-next").GroupLabel ?? string.Empty
        );

        await store.SetQueryAsync(
            new TaskListQuery(TaskListKind.Project, "p-work") { Group = TaskGroupChoice.Section },
            TestContext.CancellationToken
        );
        Assert.AreEqual(
            "Ready",
            store.State.VisibleTasks.Single(t => t.Id == "t-today").GroupLabel
        );
        Assert.AreEqual(
            "No section",
            store.State.VisibleTasks.Single(t => t.Id == "t-next").GroupLabel
        );

        await store.SetQueryAsync(
            new TaskListQuery(TaskListKind.Completed),
            TestContext.CancellationToken
        );
        Assert.AreEqual(
            "Today",
            store.State.VisibleTasks.Single(t => t.Id == "t-done-today").GroupLabel
        );
        Assert.AreEqual(
            "Yesterday",
            store.State.VisibleTasks.Single(t => t.Id == "t-done-yest").GroupLabel
        );
        Assert.Contains(
            "Nov 20",
            store.State.VisibleTasks.Single(t => t.Id == "t-done-old").GroupLabel ?? string.Empty
        );

        await store.SetQueryAsync(
            new TaskListQuery(TaskListKind.Inbox) { ShowCompleted = true },
            TestContext.CancellationToken
        );
        Assert.HasCount(4, store.State.VisibleTasks);
    }

    /// <summary>Covers QuickCaptureParser.HighlightTokens for every inline NL token kind.</summary>
    [TestMethod]
    public void QuickCaptureHighlightTokensCoversAllNaturalLanguageKinds()
    {
        Assert.IsEmpty(QuickCaptureParser.HighlightTokens(null));
        Assert.IsEmpty(QuickCaptureParser.HighlightTokens("   "));

        string input =
            "Ship release {2026-12-20} #Work/Launch @windows p1 every! 2 weeks tomorrow 3pm";
        IReadOnlyList<FacetQuickAddHighlightToken> tokens = QuickCaptureParser.HighlightTokens(
            input
        );
        string[] kinds = tokens.Select(t => t.Kind).ToArray();
        CollectionAssert.Contains(kinds, "deadline");
        CollectionAssert.Contains(kinds, "project");
        CollectionAssert.Contains(kinds, "label");
        CollectionAssert.Contains(kinds, "priority");
        CollectionAssert.Contains(kinds, "recurrence");
        CollectionAssert.Contains(kinds, "date");

        for (int i = 1; i < tokens.Count; i++)
        {
            Assert.IsGreaterThanOrEqualTo(
                tokens[i - 1].Start + tokens[i - 1].Length,
                tokens[i].Start
            );
        }
    }

    private static FacetSyncStore CreateStore(string dir, HttpMessageHandler? handler = null) =>
        new(
            dir,
            httpClient: new HttpClient(handler ?? new StubHttpHandler(_ => EmptySyncResponse())),
            timeProvider: new FixedTimeProvider(FixedUtc),
            autoSyncOnMutate: false,
            pollInterval: Timeout.InfiniteTimeSpan
        );

    private static HttpResponseMessage EmptySyncResponse() =>
        JsonSyncResponse(
            ProtocolTestFactory.EmptySyncResponse(
                syncToken: "s0",
                fullSync: true,
                projects: [ProtocolTestFactory.MakeProject("inbox", "Inbox", isInbox: true)]
            )
        );

    private static HttpResponseMessage JsonSyncResponse(SyncResponse payload) =>
        new(HttpStatusCode.OK)
        {
            Content = new StringContent(
                JsonSerializer.Serialize(payload, FacetProtocolJson.Options),
                Encoding.UTF8,
                "application/json"
            ),
        };

    private sealed class StubHttpHandler(Func<HttpRequestMessage, HttpResponseMessage> responder)
        : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken
        ) => Task.FromResult(responder(request));
    }

    private sealed class FixedTimeProvider(DateTimeOffset utcNow) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => utcNow;

        public override TimeZoneInfo LocalTimeZone => TimeZoneInfo.Utc;
    }
}

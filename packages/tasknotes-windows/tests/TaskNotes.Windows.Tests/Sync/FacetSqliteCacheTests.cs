using Microsoft.Data.Sqlite;
using TaskNotes.Protocol;
using TaskNotes.Windows.Host;
using ProtocolTask = TaskNotes.Protocol.Task;

namespace TaskNotes.Windows.Tests;

/// <summary>Verifies transactional Microsoft.Data.Sqlite cache mutations, outbox reconciliation, and temp_id remapping.</summary>
[TestClass]
public sealed class FacetSqliteCacheTests
{
    private static readonly DateTimeOffset Now = new(2026, 10, 8, 12, 0, 0, TimeSpan.Zero);

    /// <summary>Applies SyncCommand variants optimistically and persists state across file reopens.</summary>
    [TestMethod]
    public void EnqueueAndApplyCoversAllCommandVariantsAndPersistsToDisk()
    {
        using TemporaryDirectory directory = new();
        using (FacetSqliteCache cache = FacetSqliteCache.OpenDirectory(directory.Path))
        {
            FacetCacheSnapshot seeded = cache.EnqueueAndApply(
                [
                    new QueuedCommand(
                        "u-p1",
                        "tmp-proj",
                        new SyncCommand.ProjectAdd(
                            new ProjectAddArgs(Name: "Work", Color: "#112233", IsFavorite: true)
                        )
                    ),
                    new QueuedCommand(
                        "u-s1",
                        "tmp-sec",
                        new SyncCommand.SectionAdd(
                            new SectionAddArgs(
                                ProjectId: "tmp-proj",
                                Name: "Sprint",
                                SectionOrder: 1
                            )
                        )
                    ),
                    new QueuedCommand(
                        "u-l1",
                        "tmp-lbl",
                        new SyncCommand.LabelAdd(new LabelAddArgs(Name: "urgent", Color: "#FF0000"))
                    ),
                    new QueuedCommand(
                        "u-f1",
                        "tmp-flt",
                        new SyncCommand.FilterAdd(
                            new FilterAddArgs(Name: "Focus", Query: "p1", Color: "#00FF00")
                        )
                    ),
                    new QueuedCommand(
                        "u-t1",
                        "tmp-task",
                        new SyncCommand.TaskAdd(
                            new TaskAddArgs(
                                ProjectId: "tmp-proj",
                                Title: "Ship",
                                Description: "v1",
                                Priority: Priority.P2,
                                SectionId: "tmp-sec",
                                DueDate: "2026-10-08",
                                RecurrenceRule: "FREQ=DAILY",
                                LabelIds: ["tmp-lbl"]
                            )
                        )
                    ),
                ],
                Now
            );

            Assert.HasCount(1, seeded.Projects);
            Assert.HasCount(1, seeded.Sections);
            Assert.HasCount(1, seeded.Labels);
            Assert.HasCount(1, seeded.Filters);
            Assert.HasCount(1, seeded.Tasks);
            Assert.HasCount(5, seeded.Outbox);

            FacetCacheSnapshot mutated = cache.EnqueueAndApply(
                [
                    new QueuedCommand(
                        "u-pu",
                        null,
                        new SyncCommand.ProjectUpdate(
                            new ProjectUpdateArgs(
                                Id: "tmp-proj",
                                Name: "Work Updated",
                                ParentId: "",
                                IsArchived: false
                            )
                        )
                    ),
                    new QueuedCommand(
                        "u-su",
                        null,
                        new SyncCommand.SectionUpdate(
                            new SectionUpdateArgs(Id: "tmp-sec", Name: "Sprint 2", SectionOrder: 3)
                        )
                    ),
                    new QueuedCommand(
                        "u-lu",
                        null,
                        new SyncCommand.LabelUpdate(
                            new LabelUpdateArgs(Id: "tmp-lbl", Name: "critical", IsFavorite: true)
                        )
                    ),
                    new QueuedCommand(
                        "u-fu",
                        null,
                        new SyncCommand.FilterUpdate(
                            new FilterUpdateArgs(Id: "tmp-flt", Name: "Top Focus", Query: "today")
                        )
                    ),
                    new QueuedCommand(
                        "u-tr",
                        null,
                        new SyncCommand.TaskReorder(new TaskReorderArgs("tmp-task", 7.5))
                    ),
                    new QueuedCommand(
                        "u-tc",
                        null,
                        new SyncCommand.TaskComplete(new TaskCompleteArgs("tmp-task"))
                    ),
                ],
                Now
            );

            ProtocolTask advancedRecurring = mutated.Tasks.Single();
            Assert.IsFalse(advancedRecurring.Completed);
            Assert.AreEqual("2026-10-09", advancedRecurring.DueDate);
            Assert.AreEqual(7.5, advancedRecurring.ChildOrder);
            Assert.AreEqual("Work Updated", mutated.Projects.Single().Name);
            Assert.AreEqual("Sprint 2", mutated.Sections.Single().Name);
            Assert.AreEqual("critical", mutated.Labels.Single().Name);
            Assert.AreEqual("Top Focus", mutated.Filters.Single().Name);

            FacetCacheSnapshot cleared = cache.EnqueueAndApply(
                [
                    new QueuedCommand(
                        "u-tu",
                        null,
                        new SyncCommand.TaskUpdate(
                            new TaskUpdateArgs(
                                Id: "tmp-task",
                                Title: "One-off",
                                DueDate: "",
                                RecurrenceRule: "",
                                SectionId: "",
                                ParentId: ""
                            )
                        )
                    ),
                    new QueuedCommand(
                        "u-tc2",
                        null,
                        new SyncCommand.TaskComplete(new TaskCompleteArgs("tmp-task"))
                    ),
                    new QueuedCommand(
                        "u-tuc",
                        null,
                        new SyncCommand.TaskUncomplete(new TaskUncompleteArgs("tmp-task"))
                    ),
                ],
                Now
            );
            ProtocolTask oneOff = cleared.Tasks.Single();
            Assert.IsNull(oneOff.DueDate);
            Assert.IsNull(oneOff.RecurrenceRule);
            Assert.IsFalse(oneOff.IsRecurring);
            Assert.IsNull(oneOff.SectionId);
            Assert.IsFalse(oneOff.Completed);
        }

        using FacetSqliteCache reopened = FacetSqliteCache.OpenDirectory(directory.Path);
        FacetCacheSnapshot diskSnapshot = reopened.ReadSnapshot();
        Assert.AreEqual("One-off", diskSnapshot.Tasks.Single().Title);
        Assert.HasCount(14, diskSnapshot.Outbox);

        FacetCacheSnapshot deleted = reopened.EnqueueAndApply(
            [
                new QueuedCommand(
                    "u-sd",
                    null,
                    new SyncCommand.SectionDelete(new SectionDeleteArgs("tmp-sec"))
                ),
                new QueuedCommand(
                    "u-ld",
                    null,
                    new SyncCommand.LabelDelete(new LabelDeleteArgs("tmp-lbl"))
                ),
                new QueuedCommand(
                    "u-fd",
                    null,
                    new SyncCommand.FilterDelete(new FilterDeleteArgs("tmp-flt"))
                ),
                new QueuedCommand(
                    "u-td",
                    null,
                    new SyncCommand.TaskDelete(new TaskDeleteArgs("tmp-task"))
                ),
                new QueuedCommand(
                    "u-pd",
                    null,
                    new SyncCommand.ProjectDelete(new ProjectDeleteArgs("tmp-proj"))
                ),
            ],
            Now
        );
        Assert.IsEmpty(deleted.Sections);
        Assert.IsEmpty(deleted.Labels);
        Assert.IsEmpty(deleted.Filters);
        Assert.IsEmpty(deleted.Tasks);
        Assert.IsEmpty(deleted.Projects);
    }

    /// <summary>Remaps temp_id across entities and queued outbox commands, parks errors, and handles full + delta sync.</summary>
    [TestMethod]
    public void ApplySyncResponseRemapsTempIdsReplaysUnsentOutboxAndManagesParkedErrors()
    {
        using FacetSqliteCache cache = FacetSqliteCache.OpenSharedMemory();
        cache.EnqueueAndApply(
            [
                new QueuedCommand(
                    "cmd-proj",
                    "tmp-proj",
                    new SyncCommand.ProjectAdd(new ProjectAddArgs(Name: "Roadmap"))
                ),
                new QueuedCommand(
                    "cmd-lbl",
                    "tmp-lbl",
                    new SyncCommand.LabelAdd(new LabelAddArgs(Name: "next"))
                ),
                new QueuedCommand(
                    "cmd-task",
                    "tmp-task",
                    new SyncCommand.TaskAdd(
                        new TaskAddArgs(
                            ProjectId: "tmp-proj",
                            Title: "Draft",
                            LabelIds: ["tmp-lbl"]
                        )
                    )
                ),
                new QueuedCommand(
                    "cmd-bad-temp",
                    "tmp-rejected",
                    new SyncCommand.ProjectAdd(new ProjectAddArgs(Name: "Rejected"))
                ),
                new QueuedCommand(
                    "cmd-later-edit",
                    null,
                    new SyncCommand.TaskUpdate(
                        new TaskUpdateArgs(
                            Id: "tmp-task",
                            ProjectId: "tmp-proj",
                            Title: "Unsent Edit",
                            LabelIds: ["tmp-lbl"]
                        )
                    )
                ),
            ],
            Now
        );

        SyncResponse fullResponse = ProtocolTestFactory.EmptySyncResponse(
            syncToken: "seq:10",
            fullSync: true,
            tempIdMapping: new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["tmp-proj"] = "srv-proj",
                ["tmp-lbl"] = "srv-lbl",
                ["tmp-task"] = "srv-task",
            },
            syncStatus: new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["cmd-proj"] = "ok",
                ["cmd-lbl"] = "ok",
                ["cmd-task"] = "ok",
                ["cmd-bad-temp"] = "error: Project limit exceeded",
            },
            projects: [ProtocolTestFactory.MakeProject("srv-proj", "Roadmap")],
            labels: [ProtocolTestFactory.MakeLabel("srv-lbl", "next")],
            tasks:
            [
                ProtocolTestFactory.MakeTask(
                    "srv-task",
                    "srv-proj",
                    "Draft",
                    labelIds: ["srv-lbl"]
                ),
            ]
        );

        HashSet<string> sent = ["cmd-proj", "cmd-lbl", "cmd-task", "cmd-bad-temp"];
        FacetCacheSnapshot afterFull = cache.ApplySyncResponse(
            fullResponse,
            sent,
            Now,
            "https://facet.example"
        );

        Assert.AreEqual("seq:10", afterFull.SyncToken);
        Assert.AreEqual("https://facet.example", afterFull.ServerUrl);
        Assert.HasCount(1, afterFull.Projects);
        Assert.AreEqual("srv-proj", afterFull.Projects[0].Id);
        Assert.HasCount(1, afterFull.Tasks);
        Assert.AreEqual("srv-task", afterFull.Tasks[0].Id);
        Assert.AreEqual("Unsent Edit", afterFull.Tasks[0].Title);

        QueuedCommand remaining = afterFull.Outbox.Single();
        Assert.AreEqual("cmd-later-edit", remaining.Uuid);
        SyncCommand.TaskUpdate remappedEdit = Assert.IsInstanceOfType<SyncCommand.TaskUpdate>(
            remaining.Command
        );
        Assert.AreEqual("srv-task", remappedEdit.Args.Id);
        Assert.AreEqual("srv-proj", remappedEdit.Args.ProjectId);
        Assert.AreSequenceEqual(["srv-lbl"], remappedEdit.Args.LabelIds!);

        ParkedCommandRecord parked = afterFull.ParkedMutations.Single();
        Assert.AreEqual("cmd-bad-temp", parked.Id);
        Assert.AreEqual("Project limit exceeded", parked.Message);

        FacetCacheSnapshot retried = cache.RetryParkedMutation("cmd-bad-temp", "cmd-retry", Now);
        Assert.IsEmpty(retried.ParkedMutations);
        Assert.HasCount(2, retried.Outbox);

        SyncResponse deltaResponse = ProtocolTestFactory.EmptySyncResponse(
            syncToken: "seq:12",
            fullSync: false,
            syncStatus: new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["cmd-later-edit"] = "ok",
                ["cmd-retry"] = "error: Still rejected",
            },
            tasks:
            [
                ProtocolTestFactory.MakeTask("srv-task", "srv-proj", "Deleted", isDeleted: true),
            ]
        );
        FacetCacheSnapshot afterDelta = cache.ApplySyncResponse(
            deltaResponse,
            new HashSet<string>(["cmd-later-edit", "cmd-retry"], StringComparer.Ordinal),
            Now,
            "https://facet.example"
        );
        Assert.IsEmpty(afterDelta.Tasks);
        Assert.IsEmpty(afterDelta.Outbox);
        Assert.HasCount(1, afterDelta.ParkedMutations);

        FacetCacheSnapshot discarded = cache.DiscardParkedMutation("cmd-retry");
        Assert.IsEmpty(discarded.ParkedMutations);

        FacetCacheSnapshot reset = cache.ResetForServer("https://other.example");
        Assert.IsNull(reset.SyncToken);
        Assert.AreEqual("https://other.example", reset.ServerUrl);
        Assert.IsEmpty(reset.Projects);

        cache.Dispose();
        _ = Assert.ThrowsExactly<ObjectDisposedException>(() => cache.ReadSnapshot());
    }

    /// <summary>Enables WAL, busy_timeout, schema user_version, and performs incremental per-row SQLite delta updates without wiping untouched rows.</summary>
    [TestMethod]
    public void FileCacheEnablesWalVersioningAndIncrementalDeltaUpserts()
    {
        using TemporaryDirectory directory = new();
        string dbPath = Path.Combine(directory.Path, "facet-sync.sqlite3");

        using (FacetSqliteCache cache = FacetSqliteCache.OpenDirectory(directory.Path))
        {
            _ = cache.ApplySyncResponse(
                ProtocolTestFactory.EmptySyncResponse(
                    syncToken: "seq:1",
                    fullSync: true,
                    projects: [ProtocolTestFactory.MakeProject("p1", "Inbox", isInbox: true)],
                    tasks:
                    [
                        ProtocolTestFactory.MakeTask("t-keep", "p1", "Keep untouched"),
                        ProtocolTestFactory.MakeTask("t-edit", "p1", "Original"),
                        ProtocolTestFactory.MakeTask("t-del", "p1", "To delete"),
                    ]
                ),
                new HashSet<string>(StringComparer.Ordinal),
                Now,
                "https://facet.example"
            );

            long initialKeepRowId = ReadScalar<long>(
                dbPath,
                "SELECT rowid FROM tasks WHERE id = 't-keep';"
            );
            string journalMode = ReadScalar<string>(dbPath, "PRAGMA journal_mode;");
            long schemaVersion = ReadScalar<long>(dbPath, "PRAGMA user_version;");
            Assert.IsTrue(string.Equals("wal", journalMode, StringComparison.OrdinalIgnoreCase));
            Assert.AreEqual(FacetSqliteCache.CurrentSchemaVersion, schemaVersion);

            FacetCacheSnapshot afterDelta = cache.ApplySyncResponse(
                ProtocolTestFactory.EmptySyncResponse(
                    syncToken: "seq:2",
                    fullSync: false,
                    tasks:
                    [
                        ProtocolTestFactory.MakeTask("t-edit", "p1", "Updated"),
                        ProtocolTestFactory.MakeTask("t-del", "p1", "Gone", isDeleted: true),
                        ProtocolTestFactory.MakeTask("t-new", "p1", "Added incrementally"),
                    ]
                ),
                new HashSet<string>(StringComparer.Ordinal),
                Now,
                "https://facet.example"
            );

            long afterDeltaKeepRowId = ReadScalar<long>(
                dbPath,
                "SELECT rowid FROM tasks WHERE id = 't-keep';"
            );
            Assert.AreEqual(initialKeepRowId, afterDeltaKeepRowId);
            Assert.HasCount(3, afterDelta.Tasks);
            Assert.AreEqual("Updated", afterDelta.Tasks.Single(t => t.Id == "t-edit").Title);
            Assert.AreEqual(
                "Added incrementally",
                afterDelta.Tasks.Single(t => t.Id == "t-new").Title
            );
            Assert.IsFalse(afterDelta.Tasks.Any(t => t.Id == "t-del"));
        }
    }

    /// <summary>Reverts rejected edits on existing tasks back to authoritative base and cascades temp-ID rejections across park/retry/discard.</summary>
    [TestMethod]
    public void RejectionRecoveryRevertsDivergenceAndCascadesTempIdDependencies()
    {
        using FacetSqliteCache cache = FacetSqliteCache.OpenSharedMemory();
        _ = cache.ApplySyncResponse(
            ProtocolTestFactory.EmptySyncResponse(
                syncToken: "seq:1",
                fullSync: true,
                projects: [ProtocolTestFactory.MakeProject("p1", "Inbox", isInbox: true)],
                tasks: [ProtocolTestFactory.MakeTask("srv-1", "p1", "Authoritative Title")]
            ),
            new HashSet<string>(StringComparer.Ordinal),
            Now,
            "https://facet.example"
        );

        FacetCacheSnapshot optimistic = cache.EnqueueAndApply(
            [
                new QueuedCommand(
                    "cmd-bad-edit",
                    null,
                    new SyncCommand.TaskUpdate(
                        new TaskUpdateArgs(Id: "srv-1", Title: "Rejected Local Edit")
                    )
                ),
                new QueuedCommand(
                    "cmd-add-parent",
                    "tmp-parent",
                    new SyncCommand.TaskAdd(new TaskAddArgs(Title: "Parent", ProjectId: "p1"))
                ),
                new QueuedCommand(
                    "cmd-edit-parent",
                    null,
                    new SyncCommand.TaskUpdate(
                        new TaskUpdateArgs(Id: "tmp-parent", Title: "Parent Edited")
                    )
                ),
                new QueuedCommand(
                    "cmd-add-child",
                    "tmp-child",
                    new SyncCommand.TaskAdd(
                        new TaskAddArgs(Title: "Child", ProjectId: "p1", ParentId: "tmp-parent")
                    )
                ),
                new QueuedCommand(
                    "cmd-complete-child",
                    null,
                    new SyncCommand.TaskComplete(new TaskCompleteArgs("tmp-child"))
                ),
            ],
            Now
        );
        Assert.AreEqual("Rejected Local Edit", optimistic.Tasks.Single(t => t.Id == "srv-1").Title);
        Assert.HasCount(3, optimistic.Tasks);

        ApplySyncResponseOutcome outcome = cache.ApplySyncResponseWithOutcome(
            ProtocolTestFactory.EmptySyncResponse(
                syncToken: "seq:2",
                fullSync: false,
                syncStatus: new Dictionary<string, string>(StringComparer.Ordinal)
                {
                    ["cmd-bad-edit"] = "error: Conflict on server",
                    ["cmd-add-parent"] = "error: Parent creation failed",
                }
            ),
            new HashSet<string>(["cmd-bad-edit", "cmd-add-parent"], StringComparer.Ordinal),
            Now,
            "https://facet.example"
        );

        Assert.AreEqual(5, outcome.NewlyParkedCount);
        Assert.IsEmpty(outcome.Snapshot.Outbox);
        Assert.HasCount(5, outcome.Snapshot.ParkedMutations);
        Assert.HasCount(1, outcome.Snapshot.Tasks);
        Assert.AreEqual("Authoritative Title", outcome.Snapshot.Tasks.Single().Title);

        FacetCacheSnapshot retried = cache.RetryParkedMutation(
            "cmd-add-parent",
            "cmd-retry-p",
            Now
        );
        Assert.HasCount(1, retried.ParkedMutations);
        Assert.HasCount(4, retried.Outbox);
        Assert.IsTrue(retried.Tasks.Any(t => t.Id == "tmp-parent"));
        Assert.IsTrue(retried.Tasks.Any(t => t.Id == "tmp-child"));

        _ = cache.ApplySyncResponseWithOutcome(
            ProtocolTestFactory.EmptySyncResponse(
                syncToken: "seq:3",
                fullSync: false,
                syncStatus: new Dictionary<string, string>(StringComparer.Ordinal)
                {
                    ["cmd-retry-p"] = "error: Still rejected",
                }
            ),
            new HashSet<string>(["cmd-retry-p"], StringComparer.Ordinal),
            Now,
            "https://facet.example"
        );

        FacetCacheSnapshot discarded = cache.DiscardParkedMutation("cmd-retry-p");
        Assert.HasCount(1, discarded.ParkedMutations);
        Assert.AreEqual("cmd-bad-edit", discarded.ParkedMutations[0].Id);
        Assert.IsEmpty(discarded.Outbox);
    }

    /// <summary>Supports TaskMove, TaskReschedule, RestoreDeleted, persisted temp_id_mapping, canonical swatches, and guarded ResetForServer.</summary>
    [TestMethod]
    public void TaskMoveRescheduleRestoreDeletedTempIdPersistenceAndResetGuardWork()
    {
        using TemporaryDirectory directory = new();
        using (FacetSqliteCache cache = FacetSqliteCache.OpenDirectory(directory.Path))
        {
            FacetCacheSnapshot created = cache.EnqueueAndApply(
                [
                    new QueuedCommand(
                        "u-p1",
                        "tmp-p1",
                        new SyncCommand.ProjectAdd(new ProjectAddArgs(Name: "One"))
                    ),
                    new QueuedCommand(
                        "u-p2",
                        "tmp-p2",
                        new SyncCommand.ProjectAdd(new ProjectAddArgs(Name: "Two"))
                    ),
                    new QueuedCommand(
                        "u-l1",
                        "tmp-l1",
                        new SyncCommand.LabelAdd(new LabelAddArgs(Name: "ops"))
                    ),
                    new QueuedCommand(
                        "u-f1",
                        "tmp-f1",
                        new SyncCommand.FilterAdd(new FilterAddArgs(Name: "All", Query: "today"))
                    ),
                    new QueuedCommand(
                        "u-s2",
                        "tmp-s2",
                        new SyncCommand.SectionAdd(
                            new SectionAddArgs(ProjectId: "tmp-p2", Name: "Ready")
                        )
                    ),
                    new QueuedCommand(
                        "u-t1",
                        "tmp-t1",
                        new SyncCommand.TaskAdd(
                            new TaskAddArgs(Title: "Movable", ProjectId: "tmp-p1")
                        )
                    ),
                    new QueuedCommand(
                        "u-move",
                        null,
                        new SyncCommand.TaskMove(
                            new TaskMoveArgs([
                                new TaskMoveEntry("tmp-t1", "tmp-p2", "tmp-s2", null, 4.0),
                            ])
                        )
                    ),
                    new QueuedCommand(
                        "u-resched",
                        null,
                        new SyncCommand.TaskReschedule(
                            new TaskRescheduleArgs([
                                new TaskScheduleEntry(
                                    Id: "tmp-t1",
                                    DueDate: "2026-10-15",
                                    DueDatetime: "2026-10-15T14:30:00.000Z",
                                    DueTimezone: "UTC",
                                    DueString: "Oct 15 14:30"
                                ),
                            ])
                        )
                    ),
                    new QueuedCommand(
                        "u-del",
                        null,
                        new SyncCommand.TaskDelete(new TaskDeleteArgs("tmp-t1"))
                    ),
                    new QueuedCommand(
                        "u-restore",
                        null,
                        new SyncCommand.TaskUpdate(
                            new TaskUpdateArgs(
                                Id: "tmp-t1",
                                Title: "Movable",
                                ProjectId: "tmp-p2",
                                SectionId: "tmp-s2",
                                ChildOrder: 4.0,
                                DueDate: "2026-10-15",
                                DueDatetime: "2026-10-15T14:30:00.000Z",
                                DueTimezone: "UTC",
                                DueString: "Oct 15 14:30",
                                RestoreDeleted: true
                            )
                        )
                    ),
                ],
                Now
            );

            Assert.AreEqual("charcoal", created.Projects.First(p => p.Id == "tmp-p1").Color);
            Assert.AreEqual("charcoal", created.Labels.Single().Color);
            Assert.AreEqual("charcoal", created.Filters.Single().Color);
            ProtocolTask moved = created.Tasks.Single();
            Assert.AreEqual("tmp-p2", moved.ProjectId);
            Assert.AreEqual("tmp-s2", moved.SectionId);
            Assert.AreEqual(4.0, moved.ChildOrder);
            Assert.AreEqual("2026-10-15", moved.DueDate);
            Assert.AreEqual("2026-10-15T14:30:00.000Z", moved.DueDatetime);

            // Remapping covers TaskMove and TaskReschedule entries.
            Dictionary<string, string> mapping = new(StringComparer.Ordinal)
            {
                ["tmp-t1"] = "srv-t1",
                ["tmp-p2"] = "srv-p2",
                ["tmp-s2"] = "srv-s2",
            };
            QueuedCommand remappedMove = FacetSqliteCache.RemapQueuedCommand(
                created.Outbox.Single(c => c.Uuid == "u-move"),
                mapping
            );
            SyncCommand.TaskMove moveCmd = Assert.IsInstanceOfType<SyncCommand.TaskMove>(
                remappedMove.Command
            );
            Assert.AreEqual("srv-t1", moveCmd.Args.Tasks[0].Id);
            Assert.AreEqual("srv-p2", moveCmd.Args.Tasks[0].ProjectId);
            Assert.AreEqual("srv-s2", moveCmd.Args.Tasks[0].SectionId);

            QueuedCommand remappedResched = FacetSqliteCache.RemapQueuedCommand(
                created.Outbox.Single(c => c.Uuid == "u-resched"),
                mapping
            );
            SyncCommand.TaskReschedule reschedCmd =
                Assert.IsInstanceOfType<SyncCommand.TaskReschedule>(remappedResched.Command);
            Assert.AreEqual("srv-t1", reschedCmd.Args.Tasks[0].Id);

            // Unsynced outbox blocks unconfirmed ResetForServer.
            _ = Assert.ThrowsExactly<FacetValidationException>(() =>
                cache.ResetForServer("https://other.example")
            );

            // Persist temp_id_mapping across restart.
            _ = cache.ApplySyncResponse(
                ProtocolTestFactory.EmptySyncResponse(
                    syncToken: "seq:5",
                    fullSync: true,
                    tempIdMapping: mapping,
                    syncStatus: created.Outbox.ToDictionary(
                        c => c.Uuid,
                        _ => "ok",
                        StringComparer.Ordinal
                    ),
                    projects: [ProtocolTestFactory.MakeProject("srv-p2", "Two")],
                    tasks: [ProtocolTestFactory.MakeTask("srv-t1", "srv-p2", "Movable")]
                ),
                created.Outbox.Select(c => c.Uuid).ToHashSet(StringComparer.Ordinal),
                Now,
                "https://facet.example"
            );
        }

        using FacetSqliteCache reopened = FacetSqliteCache.OpenDirectory(directory.Path);
        FacetCacheSnapshot persisted = reopened.ReadSnapshot();
        Assert.AreEqual("srv-t1", persisted.TempIdMapping["tmp-t1"]);
        Assert.AreEqual(
            "srv-t1",
            FacetSqliteCache.ResolveEntityId("tmp-t1", persisted.TempIdMapping)
        );

        _ = reopened.EnqueueAndApply(
            [
                new QueuedCommand(
                    "u-pending",
                    null,
                    new SyncCommand.TaskUpdate(new TaskUpdateArgs(Id: "srv-t1", Title: "Unsynced"))
                ),
            ],
            Now
        );
        FacetCacheSnapshot forcedReset = reopened.ResetForServer(
            "https://other.example",
            allowDiscardPendingOutbox: true
        );
        Assert.IsEmpty(forcedReset.Outbox);
        Assert.IsEmpty(forcedReset.TempIdMapping);
        Assert.AreEqual("https://other.example", forcedReset.ServerUrl);
    }

    private static T ReadScalar<T>(string dbPath, string sql)
    {
        SqliteConnectionStringBuilder builder = new()
        {
            DataSource = dbPath,
            Mode = SqliteOpenMode.ReadWrite,
            Pooling = false,
        };
        using SqliteConnection connection = new(builder.ToString());
        connection.Open();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = sql;
        return (T)
            Convert.ChangeType(
                command.ExecuteScalar()!,
                typeof(T),
                System.Globalization.CultureInfo.InvariantCulture
            );
    }
}

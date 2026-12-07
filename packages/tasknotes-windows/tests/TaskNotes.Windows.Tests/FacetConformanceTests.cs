using System.Globalization;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging.Abstractions;
using TaskNotes.Protocol;
using TaskNotes.Windows.Host;
using TaskNotes.Windows.Presentation;
using ProtocolTask = TaskNotes.Protocol.Task;
using Task = System.Threading.Tasks.Task;

namespace TaskNotes.Windows.Tests;

/// <summary>Executes 100% of the shared language-neutral Facet conformance vectors across capture, filters, recurrence, and views.</summary>
[TestClass]
public sealed class FacetConformanceTests
{
    private const string DefaultUserId = "00000000-0000-0000-0000-000000000000";
    private const string DefaultStamp = "2026-12-01T00:00:00.000Z";

    /// <summary>Gets or sets the MSTest execution context.</summary>
    public required TestContext TestContext { get; set; }

    /// <summary>Passes every natural-language quick-capture vector in <c>capture.vectors.json</c>.</summary>
    [TestMethod]
    public void CaptureConformanceVectorsAllPass()
    {
        using JsonDocument doc = LoadVectorDocument("capture.vectors.json");
        JsonElement root = doc.RootElement;
        JsonElement context = root.GetProperty("context");
        DateOnly today = ParseDate(context.GetProperty("today").GetString()!);
        string timeZone = context.GetProperty("timeZone").GetString()!;
        string defaultProjectId = context.GetProperty("defaultProjectId").GetString()!;

        JsonElement fixtures = root.GetProperty("fixtures");
        Project[] projects = ParseProjects(fixtures.GetProperty("projects"));
        Section[] sections = ParseSections(fixtures.GetProperty("sections"));
        Label[] labels = ParseLabels(fixtures.GetProperty("labels"));

        int executed = 0;
        foreach (JsonElement vector in root.GetProperty("vectors").EnumerateArray())
        {
            string id = vector.GetProperty("id").GetString()!;
            string input = vector.GetProperty("input").GetString()!;
            List<CaptureLiteralSpan>? literalSpans = null;
            if (
                vector.TryGetProperty("literal_spans", out JsonElement spansEl)
                && spansEl.ValueKind == JsonValueKind.Array
            )
            {
                literalSpans = [];
                foreach (JsonElement span in spansEl.EnumerateArray())
                {
                    literalSpans.Add(
                        new CaptureLiteralSpan(
                            span.GetProperty("start").GetInt32(),
                            span.GetProperty("end").GetInt32(),
                            span.GetProperty("text").GetString()
                        )
                    );
                }
            }

            ParsedQuickCapture actual = QuickCaptureParser.ParseWorkspace(
                input,
                today,
                timeZone,
                projects,
                sections,
                labels,
                defaultProjectId: defaultProjectId,
                literalSpans: literalSpans
            );
            JsonElement expected = vector.GetProperty("expected");

            Assert.AreEqual(
                expected.GetProperty("title").GetString(),
                actual.CommandArgs.Title,
                id
            );
            Assert.AreEqual(
                expected.GetProperty("project_id").GetString(),
                actual.CommandArgs.ProjectId,
                id
            );
            Assert.AreEqual(
                GetNullableString(expected, "section_id"),
                actual.CommandArgs.SectionId,
                id
            );
            Assert.AreEqual(
                expected.GetProperty("priority").GetString(),
                actual.CommandArgs.Priority?.ToString(),
                id
            );
            Assert.AreEqual(
                GetNullableString(expected, "due_date"),
                actual.CommandArgs.DueDate,
                id
            );
            Assert.AreEqual(
                GetNullableString(expected, "due_datetime"),
                actual.CommandArgs.DueDatetime,
                id
            );
            Assert.AreEqual(
                GetNullableString(expected, "due_timezone"),
                actual.CommandArgs.DueTimezone,
                id
            );
            Assert.AreEqual(
                GetNullableString(expected, "due_string"),
                actual.CommandArgs.DueString,
                id
            );
            Assert.AreEqual(
                GetNullableString(expected, "deadline"),
                actual.CommandArgs.Deadline,
                id
            );
            Assert.AreEqual(
                GetNullableString(expected, "recurrence_rule"),
                actual.CommandArgs.RecurrenceRule,
                id
            );
            Assert.AreEqual(
                GetNullableString(expected, "recurrence_basis"),
                actual.CommandArgs.RecurrenceBasis?.ToString(),
                id
            );
            Assert.AreSequenceEqual(
                ReadStringArray(expected.GetProperty("label_ids")),
                actual.CommandArgs.LabelIds?.ToArray() ?? [],
                id
            );
            Assert.AreSequenceEqual(
                ReadStringArray(expected.GetProperty("new_labels")),
                actual.NewLabels.ToArray(),
                id
            );
            Assert.AreEqual(
                GetNullableString(expected, "unresolved_project"),
                actual.UnresolvedProject,
                id
            );
            executed++;
        }

        Assert.AreEqual(23, executed);
    }

    /// <summary>Passes every Todoist filter DSL vector (matches and syntax rejections) in <c>filters.vectors.json</c>.</summary>
    [TestMethod]
    public void FilterConformanceVectorsAllPass()
    {
        using JsonDocument doc = LoadVectorDocument("filters.vectors.json");
        JsonElement root = doc.RootElement;
        (FacetFilterContext evalContext, _) = ParseWorkspaceFixture(root);

        int executed = 0;
        foreach (JsonElement vector in root.GetProperty("vectors").EnumerateArray())
        {
            string id = vector.GetProperty("id").GetString()!;
            string query = vector.GetProperty("query").GetString()!;
            JsonElement expected = vector.GetProperty("expected");
            string status = expected.GetProperty("status").GetString()!;

            if (status == "ok")
            {
                ParsedFacetFilter compiled = FacetFilterEvaluator.Parse(query);
                Assert.AreEqual(
                    expected.GetProperty("includes_completed").GetBoolean(),
                    compiled.IncludesCompleted,
                    id
                );
                string[] actualIds = compiled.Evaluate(evalContext).Select(t => t.Id).ToArray();
                Assert.AreSequenceEqual(
                    ReadStringArray(expected.GetProperty("task_ids")),
                    actualIds,
                    id
                );
            }
            else
            {
                FacetFilterParseException error = Assert.ThrowsExactly<FacetFilterParseException>(
                    () => FacetFilterEvaluator.Parse(query),
                    id
                );
                Assert.AreEqual(
                    expected.GetProperty("error_kind").GetString(),
                    ToSnakeErrorKind(error.Kind),
                    id
                );
            }
            executed++;
        }

        Assert.AreEqual(37, executed);
    }

    /// <summary>Passes every <c>effective_civil_day</c> and <c>next_occurrence</c> vector in <c>recurrence.vectors.json</c>.</summary>
    [TestMethod]
    public void RecurrenceConformanceVectorsAllPass()
    {
        using JsonDocument doc = LoadVectorDocument("recurrence.vectors.json");
        JsonElement root = doc.RootElement;

        int civilDayCount = 0;
        foreach (JsonElement vector in root.GetProperty("effective_civil_day").EnumerateArray())
        {
            string id = vector.GetProperty("id").GetString()!;
            JsonElement input = vector.GetProperty("input");
            string? actual = CivilDay.EffectiveCivilDay(
                GetNullableString(input, "due_date"),
                GetNullableString(input, "due_datetime"),
                GetNullableString(input, "viewerTimeZone")
            );
            string? expected =
                vector.GetProperty("expected").ValueKind == JsonValueKind.Null
                    ? null
                    : vector.GetProperty("expected").GetString();
            Assert.AreEqual(expected, actual, id);
            civilDayCount++;
        }

        int nextOccurrenceCount = 0;
        foreach (JsonElement vector in root.GetProperty("next_occurrence").EnumerateArray())
        {
            string id = vector.GetProperty("id").GetString()!;
            JsonElement input = vector.GetProperty("input");
            JsonElement expected = vector.GetProperty("expected");

            string rule = input.GetProperty("rule").GetString()!;
            string? dueDate = GetNullableString(input, "due_date");
            string? dueDatetime = GetNullableString(input, "due_datetime");
            string? dueTimezone = GetNullableString(input, "due_timezone");
            RecurrenceBasis? basis = GetNullableString(input, "basis") is string b
                ? Enum.Parse<RecurrenceBasis>(b, ignoreCase: false)
                : null;
            DateTimeOffset? completedAt = GetNullableString(input, "completed_at") is string c
                ? DateTimeOffset.Parse(
                    c,
                    CultureInfo.InvariantCulture,
                    DateTimeStyles.RoundtripKind
                )
                : null;

            NextOccurrenceResult actual = RecurrenceCodec.ComputeNextOccurrence(
                rule,
                dueDate,
                dueDatetime,
                dueTimezone,
                basis,
                completedAt
            );

            bool expectEnded = expected.GetProperty("ended").GetBoolean();
            Assert.AreEqual(expectEnded, actual.ShouldComplete, id);
            if (!expectEnded)
            {
                Assert.AreEqual(
                    expected.GetProperty("next_date").GetString(),
                    actual.NextDatetime,
                    id
                );
                Assert.AreEqual(
                    expected.GetProperty("updated_rule").GetString(),
                    actual.UpdatedRule,
                    id
                );
                Assert.AreEqual(
                    GetNullableString(expected, "expected_due_date"),
                    actual.NextDate,
                    id
                );
            }

            if (completedAt is DateTimeOffset comp)
            {
                VerifyCacheTaskCompleteMatches(
                    id,
                    rule,
                    dueDate,
                    dueDatetime,
                    dueTimezone,
                    basis,
                    comp,
                    expectEnded,
                    expectEnded ? null : expected.GetProperty("next_date").GetString(),
                    expectEnded ? null : GetNullableString(expected, "expected_due_date"),
                    expectEnded ? null : expected.GetProperty("updated_rule").GetString()
                );
            }

            nextOccurrenceCount++;
        }

        Assert.AreEqual(6, civilDayCount);
        Assert.AreEqual(26, nextOccurrenceCount);
    }

    /// <summary>Passes every workspace view vector in <c>views.vectors.json</c>.</summary>
    [TestMethod]
    public void ViewConformanceVectorsAllPass()
    {
        using JsonDocument doc = LoadVectorDocument("views.vectors.json");
        JsonElement root = doc.RootElement;
        (FacetFilterContext filterContext, Filter[] filters) = ParseWorkspaceFixture(root);
        DateOnly today = filterContext.Today;
        TimeZoneInfo timeZone = filterContext.TimeZone;
        IReadOnlyList<Project> projects = filterContext.Projects;
        IReadOnlyList<Section> sections = filterContext.Sections;
        IReadOnlyList<Label> labels = filterContext.Labels;
        IReadOnlyList<ProtocolTask> tasks = filterContext.Tasks;

        int executed = 0;
        foreach (JsonElement vector in root.GetProperty("views").EnumerateArray())
        {
            string id = vector.GetProperty("id").GetString()!;
            JsonElement request = vector.GetProperty("request");
            JsonElement expected = vector.GetProperty("expected");
            string view = request.GetProperty("view").GetString()!;

            IReadOnlyList<FacetViewGroup> groups = view switch
            {
                "today" => FacetWorkspaceViews.ProjectToday(tasks, projects, today, timeZone),
                "inbox" => FacetWorkspaceViews.ProjectInbox(tasks, projects),
                "upcoming" => FacetWorkspaceViews.ProjectUpcoming(
                    tasks,
                    projects,
                    today,
                    timeZone,
                    request.TryGetProperty("offset", out JsonElement off) ? off.GetInt32() : 0
                ),
                "project" => FacetWorkspaceViews.ProjectProject(
                    tasks,
                    projects,
                    sections,
                    request.GetProperty("project_id").GetString()!,
                    GetNullableString(request, "grouping") ?? "section",
                    GetNullableString(request, "sort") ?? "manual"
                ),
                "label" => FacetWorkspaceViews.ProjectLabel(
                    tasks,
                    projects,
                    labels,
                    request.GetProperty("label_id").GetString()!
                ),
                "filter" => FacetWorkspaceViews.ProjectFilter(
                    filterContext,
                    filters,
                    request.GetProperty("filter_id").GetString()!
                ),
                "completed" => FacetWorkspaceViews.ProjectCompleted(tasks),
                "board" when GetNullableString(request, "board_scope") == "project_section" =>
                    FacetWorkspaceViews.ProjectProject(
                        tasks,
                        projects,
                        sections,
                        request.GetProperty("project_id").GetString()!,
                        GetNullableString(request, "grouping") ?? "section",
                        GetNullableString(request, "sort") ?? "manual"
                    ),
                "board" => FacetWorkspaceViews.ProjectGlobalPriorityBoard(
                    tasks,
                    projects,
                    GetNullableString(request, "sort") ?? "manual"
                ),
                _ => throw new InvalidOperationException($"Unsupported view '{view}'."),
            };

            if (expected.TryGetProperty("total_groups", out JsonElement totalGroupsEl))
                Assert.AreEqual(totalGroupsEl.GetInt32(), groups.Count, id);

            bool nonEmptyOnly =
                expected.TryGetProperty("non_empty_only", out JsonElement nonEmptyEl)
                && nonEmptyEl.GetBoolean();
            FacetViewGroup[] checkedGroups = nonEmptyOnly
                ? groups.Where(g => g.Tasks.Count > 0).ToArray()
                : groups.ToArray();

            JsonElement[] expectedGroups = expected
                .GetProperty("groups")
                .EnumerateArray()
                .ToArray();
            Assert.HasCount(expectedGroups.Length, checkedGroups, id);

            for (int i = 0; i < expectedGroups.Length; i++)
            {
                JsonElement expGroup = expectedGroups[i];
                FacetViewGroup actGroup = checkedGroups[i];
                string label = $"{id}[{i}]";
                Assert.AreEqual(expGroup.GetProperty("id").GetString(), actGroup.Id, label);
                if (expGroup.TryGetProperty("title", out JsonElement titleEl))
                    Assert.AreEqual(titleEl.GetString(), actGroup.Title, label);
                Assert.AreEqual(
                    expGroup.GetProperty("overdue").GetBoolean(),
                    actGroup.Overdue,
                    label
                );
                if (expGroup.TryGetProperty("civil_date", out JsonElement civilEl))
                    Assert.AreEqual(civilEl.GetString(), actGroup.CivilDate, label);
                if (expGroup.TryGetProperty("section_id", out JsonElement secEl))
                {
                    string? expectedSection =
                        secEl.ValueKind == JsonValueKind.Null ? null : secEl.GetString();
                    Assert.AreEqual(expectedSection, actGroup.SectionId, label);
                }
                Assert.AreSequenceEqual(
                    ReadStringArray(expGroup.GetProperty("task_ids")),
                    actGroup.Tasks.Select(t => t.Id).ToArray(),
                    label
                );
            }

            executed++;
        }

        Assert.AreEqual(10, executed);
    }

    /// <summary>Opening a legacy SQLite cache safely drops the retired <c>reminders</c> table and purges legacy reminder outbox/parked rows.</summary>
    [TestMethod]
    public void LegacyRemindersTableAndOutboxCommandsArePurgedOnUpgrade()
    {
        using TemporaryDirectory dir = new();
        string dbPath = Path.Combine(dir.Path, "facet-sync.sqlite3");
        string connStr = new SqliteConnectionStringBuilder
        {
            DataSource = dbPath,
            Mode = SqliteOpenMode.ReadWriteCreate,
            Pooling = false,
        }.ToString();

        using (SqliteConnection conn = new(connStr))
        {
            conn.Open();
            using SqliteCommand seed = conn.CreateCommand();
            seed.CommandText = """
                CREATE TABLE reminders (id TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL);
                INSERT INTO reminders (id, json) VALUES ('rem-1', '{"id":"rem-1"}');
                CREATE TABLE outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT NOT NULL UNIQUE, temp_id TEXT, command_json TEXT NOT NULL);
                INSERT INTO outbox (uuid, temp_id, command_json) VALUES
                    ('u-rem-1', 'tmp-r1', '{"uuid":"u-rem-1","temp_id":"tmp-r1","command":{"type":"ReminderAdd","args":{"task_id":"t1"}}}'),
                    ('u-rem-2', NULL, '{"uuid":"u-rem-2","command":{"type":"reminder_delete","args":{"id":"r1"}}}'),
                    ('u-keep', 'tmp-l1', '{"uuid":"u-keep","temp_id":"tmp-l1","command":{"type":"LabelAdd","args":{"name":"keep"}}}');
                CREATE TABLE parked_mutations (id TEXT PRIMARY KEY NOT NULL, error_name TEXT NOT NULL, message TEXT NOT NULL, status INTEGER, failed_at TEXT NOT NULL, command_json TEXT NOT NULL);
                INSERT INTO parked_mutations (id, error_name, message, status, failed_at, command_json) VALUES
                    ('p-rem', 'SyncCommandError', 'retired', NULL, '2026-12-01T00:00:00Z', '{"uuid":"p-rem","command":{"type":"ReminderUpdate","args":{"id":"r1"}}}');
                """;
            seed.ExecuteNonQuery();
        }

        using (FacetSqliteCache upgraded = FacetSqliteCache.OpenDirectory(dir.Path))
        {
            FacetCacheSnapshot snapshot = upgraded.ReadSnapshot();
            Assert.HasCount(1, snapshot.Outbox);
            Assert.AreEqual("u-keep", snapshot.Outbox[0].Uuid);
            Assert.IsEmpty(snapshot.ParkedMutations);
        }

        using (SqliteConnection verify = new(connStr))
        {
            verify.Open();
            using SqliteCommand check = verify.CreateCommand();
            check.CommandText =
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'reminders';";
            long count = (long)(check.ExecuteScalar() ?? 0L);
            Assert.AreEqual(0L, count);
        }
    }

    /// <summary>Preserves raw DSL filter queries verbatim, supports legacy JSON fallback, blocks implicit project creation in capture, and never emits BYMONTH on yearly rules.</summary>
    [TestMethod]
    public async Task StorePreservesRawFilterDslSupportsLegacyFallbackAndAvoidsImplicitProjectCreation()
    {
        ManualClock clock = new();
        RecordingHttpHandler handler = new();
        using HttpClient http = new(handler);
        using FacetSqliteCache cache = FacetSqliteCache.OpenSharedMemory();
        using FacetApiClient api = new(http, ownsClient: false);

        Project inbox = ProtocolTestFactory.MakeProject("proj-inbox", "Inbox", isInbox: true);
        Project archived = ProtocolTestFactory.MakeProject("proj-arch", "Archived") with
        {
            IsArchived = true,
        };
        Project archivedChild = ProtocolTestFactory.MakeProject("proj-arch-child", "Child") with
        {
            ParentId = "proj-arch",
        };
        cache.ApplySyncResponse(
            ProtocolTestFactory.EmptySyncResponse(
                syncToken: "seq:1",
                fullSync: true,
                projects: [inbox, archived, archivedChild],
                tasks:
                [
                    ProtocolTestFactory.MakeTask("t-arch", "proj-arch", "Archived leak"),
                    ProtocolTestFactory.MakeTask("t-arch-child", "proj-arch-child", "Child leak"),
                    ProtocolTestFactory.MakeTask(
                        "t-inbox",
                        "proj-inbox",
                        "Real inbox",
                        priority: Priority.P1,
                        dueDate: "2026-10-08"
                    ),
                ],
                filters:
                [
                    new Filter(
                        "flt-dsl",
                        DefaultUserId,
                        "Raw DSL",
                        "(p1 | p2) & today",
                        "red",
                        0,
                        true,
                        false
                    ),
                    new Filter(
                        "flt-legacy",
                        DefaultUserId,
                        "Legacy Json",
                        """{"Query":{"Kind":3,"Priorities":["p1"]},"Symbol":"Filter","Tint":"blue"}""",
                        "blue",
                        1,
                        false,
                        false
                    ),
                    new Filter(
                        "flt-bad",
                        DefaultUserId,
                        "Broken DSL",
                        "assigned:alice",
                        "grey",
                        2,
                        false,
                        false
                    ),
                ]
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
        await store.SetQueryAsync(
            new TaskListQuery(TaskListKind.Inbox),
            TestContext.CancellationToken
        );
        Assert.AreSequenceEqual(["t-inbox"], store.State.VisibleTasks.Select(t => t.Id).ToArray());

        // Quick capture with an unknown #TypoProj must NOT create a project; it falls back to Inbox and exposes UnresolvedProject.
        QuickAddPreview typoPreview = await store.PreviewQuickAddAsync(
            "Plan trip #TypoProj 14:30",
            TestContext.CancellationToken
        );
        Assert.AreEqual("TypoProj", typoPreview.UnresolvedProject);
        Assert.IsNotNull(typoPreview.DueDatetime);

        await store.AddAsync(
            "Plan trip #TypoProj",
            new TaskListQuery(TaskListKind.Inbox),
            TestContext.CancellationToken
        );
        Assert.IsEmpty(store.State.Projects);
        Assert.AreEqual(
            "proj-inbox",
            store.State.AllTasks.Single(t => t.Title == "Plan trip").ProjectId
        );

        // Raw DSL filter is preserved verbatim on UpdateSavedViewAsync and evaluated via FacetFilterEvaluator.
        SavedViewDefinition rawView = store.State.SavedViews.Single(v => v.Id == "flt-dsl");
        Assert.AreEqual("(p1 | p2) & today", rawView.FilterJson);
        await store.UpdateSavedViewAsync(
            rawView with
            {
                Name = "Renamed DSL",
            },
            TestContext.CancellationToken
        );
        Assert.AreEqual(
            "(p1 | p2) & today",
            cache.ReadSnapshot().Filters.Single(f => f.Id == "flt-dsl").Query
        );

        await store.SetQueryAsync(
            new TaskListQuery(TaskListKind.SavedView, "flt-dsl"),
            TestContext.CancellationToken
        );
        Assert.AreSequenceEqual(["t-inbox"], store.State.VisibleTasks.Select(t => t.Id).ToArray());

        // Legacy JSON filter fallback works safely and can still be updated.
        await store.SetQueryAsync(
            new TaskListQuery(TaskListKind.SavedView, "flt-legacy"),
            TestContext.CancellationToken
        );
        Assert.AreSequenceEqual(["t-inbox"], store.State.VisibleTasks.Select(t => t.Id).ToArray());
        SavedViewDefinition legacyView = store.State.SavedViews.Single(v => v.Id == "flt-legacy");
        await store.UpdateSavedViewAsync(
            legacyView with
            {
                Name = "Legacy Renamed",
            },
            TestContext.CancellationToken
        );

        // Broken DSL filter safely yields empty results without crashing the view.
        await store.SetQueryAsync(
            new TaskListQuery(TaskListKind.SavedView, "flt-bad"),
            TestContext.CancellationToken
        );
        Assert.IsEmpty(store.State.VisibleTasks);

        // Yearly BuildAsync never emits unsupported BYMONTH= and FormatQueryAsDsl covers multi-value queries.
        string yearlyRule = await RecurrenceCodec.Shared.BuildAsync(
            new RecurrenceDraft(
                2,
                new RecurrencePattern.YearlyMonthDay(3, 15),
                new RecurrenceEnd.Never()
            ),
            "2026-10-05",
            TestContext.CancellationToken
        );
        Assert.DoesNotContain("BYMONTH=", yearlyRule, StringComparison.Ordinal);
        Assert.AreEqual("FREQ=YEARLY;INTERVAL=2;BYMONTHDAY=15", yearlyRule);

        _ = await store.CreateSavedViewAsync(
            "Complex",
            "Filter",
            "red",
            false,
            new TaskListQuery(TaskListKind.Today)
            {
                Priorities = ["p1", "p2"],
                Projects = ["My Work", "Home"],
                Tags = ["urgent", "deep work"],
                Statuses = ["done"],
                Search = "release",
            },
            TestContext.CancellationToken
        );
        string complexQuery = cache.ReadSnapshot().Filters.Single(f => f.Name == "Complex").Query;
        Assert.Contains("today", complexQuery, StringComparison.Ordinal);
        Assert.Contains("(p1 | p2)", complexQuery, StringComparison.Ordinal);
        Assert.Contains("(#\"My Work\" | #Home)", complexQuery, StringComparison.Ordinal);
        Assert.Contains("(@urgent | @\"deep work\")", complexQuery, StringComparison.Ordinal);

        // Nesting depth > 64 is rejected cleanly.
        string deep = new string('(', 66) + "today" + new string(')', 66);
        FacetFilterParseException depthErr = Assert.ThrowsExactly<FacetFilterParseException>(() =>
            FacetFilterEvaluator.Parse(deep)
        );
        Assert.AreEqual(FacetFilterErrorKind.InvalidSyntax, depthErr.Kind);
        Assert.AreEqual(depthErr.Message, TaskNotesExceptionPolicy.UserFacingMessage(depthErr));

        // Additional edge branches for CivilDay, Filter DSL, WorkspaceViews, Capture, and Recurrence.
        Assert.AreEqual(TimeZoneInfo.Utc, CivilDay.ResolveTimeZone(" "));
        Assert.AreEqual(TimeZoneInfo.Utc, CivilDay.ResolveTimeZone("Invalid/Zone"));
        Assert.AreEqual(TimeZoneInfo.Utc, CivilDay.ResolveTimeZone("UTC"));
        Assert.IsNull(CivilDay.EffectiveCivilDay("bad", null, "UTC"));
        _ = Assert.ThrowsExactly<FacetFilterParseException>(() =>
            FacetFilterEvaluator.Parse("today )")
        );
        _ = Assert.ThrowsExactly<FacetFilterParseException>(() =>
            FacetFilterEvaluator.Parse(") today")
        );
        FacetFilterContext miniCtx = new(
            [
                ProtocolTestFactory.MakeTask("t1", "p1", "Alpha note") with
                {
                    Description = "beta detail",
                    DueDate = "2026-12-05",
                },
                ProtocolTestFactory.MakeTask("t2", "p1", "Gamma") with
                {
                    DueDate = "2026-12-06",
                },
            ],
            [ProtocolTestFactory.MakeProject("p1", "Work Space")],
            [ProtocolTestFactory.MakeSection("s1", "p1", "Back Log")],
            [ProtocolTestFactory.MakeLabel("l1", "deep work")],
            new DateOnly(2026, 12, 5),
            TimeZoneInfo.Utc
        );
        Assert.HasCount(1, FacetFilterEvaluator.Parse("alpha beta").Evaluate(miniCtx));
        Assert.HasCount(2, FacetFilterEvaluator.Parse("#\"Work Space\"").Evaluate(miniCtx));
        Assert.IsEmpty(FacetFilterEvaluator.Parse("@\"deep work\"").Evaluate(miniCtx));
        Assert.IsEmpty(FacetFilterEvaluator.Parse("/\"Back Log\"").Evaluate(miniCtx));
        Assert.IsEmpty(FacetWorkspaceViews.ProjectFilter(miniCtx, [], "missing"));
        Assert.HasCount(
            1,
            FacetWorkspaceViews.ProjectProject(
                miniCtx.Tasks,
                miniCtx.Projects,
                [],
                "p1",
                grouping: "section",
                sort: "title"
            )
        );
        Assert.HasCount(
            28,
            FacetWorkspaceViews.ProjectUpcoming(
                miniCtx.Tasks,
                miniCtx.Projects,
                new DateOnly(2026, 12, 5),
                TimeZoneInfo.Utc,
                offset: 1
            )
        );
        Assert.IsNotNull(
            QuickCaptureParser
                .ParseWorkspace(
                    "Evening sync at 14:30 every weekend",
                    new DateOnly(2026, 12, 5),
                    "UTC",
                    miniCtx.Projects,
                    miniCtx.Sections,
                    miniCtx.Labels,
                    context: new TaskListQuery(TaskListKind.Project, "p1")
                )
                .CommandArgs.DueDatetime
        );
        Assert.AreEqual(
            "FREQ=WEEKLY;BYDAY=SA,SU",
            QuickCaptureParser
                .Parse("Chores every weekend", new DateOnly(2026, 12, 5))
                .Preview.Recurrence
        );
        Assert.IsNull(
            QuickCaptureParser
                .Parse("Bad time at 25:99", new DateOnly(2026, 12, 5))
                .CommandArgs.DueDatetime
        );
        Assert.IsTrue(
            RecurrenceCodec.OccursOn(
                "FREQ=DAILY;BYDAY=MO,WE,FR",
                "2026-12-04",
                new DateOnly(2026, 12, 7)
            )
        );
        Assert.IsFalse(
            RecurrenceCodec.OccursOn(
                "FREQ=DAILY;BYDAY=MO,WE,FR",
                "2026-12-04",
                new DateOnly(2026, 12, 5)
            )
        );
        Assert.IsTrue(
            RecurrenceCodec.OccursOn(
                "FREQ=MONTHLY;BYDAY=2MO,-1FR",
                "2026-12-01",
                new DateOnly(2026, 12, 25)
            )
        );
        Assert.IsTrue(
            RecurrenceCodec.OccursOn(
                "FREQ=YEARLY;BYMONTHDAY=5",
                "2026-12-05",
                new DateOnly(2027, 12, 5)
            )
        );
    }

    private static (FacetFilterContext Context, Filter[] Filters) ParseWorkspaceFixture(
        JsonElement root
    )
    {
        JsonElement context = root.GetProperty("context");
        DateOnly today = ParseDate(context.GetProperty("today").GetString()!);
        TimeZoneInfo timeZone = CivilDay.ResolveTimeZone(
            context.GetProperty("timeZone").GetString()!
        );
        JsonElement fixtures = root.GetProperty("fixtures");
        Project[] projects = ParseProjects(fixtures.GetProperty("projects"));
        Section[] sections = ParseSections(fixtures.GetProperty("sections"));
        Label[] labels = ParseLabels(fixtures.GetProperty("labels"));
        ProtocolTask[] tasks = ParseTasks(fixtures.GetProperty("tasks"));
        Filter[] filters = fixtures.TryGetProperty("filters", out JsonElement flt)
            ? ParseFilters(flt)
            : [];
        return (
            new FacetFilterContext(tasks, projects, sections, labels, today, timeZone),
            filters
        );
    }

    private static void VerifyCacheTaskCompleteMatches(
        string id,
        string rule,
        string? dueDate,
        string? dueDatetime,
        string? dueTimezone,
        RecurrenceBasis? basis,
        DateTimeOffset completedAt,
        bool expectEnded,
        string? expectedNextDatetime,
        string? expectedDueDate,
        string? expectedRule
    )
    {
        MutableEntitySet entities = new();
        entities.Tasks["t-1"] = new ProtocolTask(
            Id: "t-1",
            UserId: DefaultUserId,
            ProjectId: "proj-1",
            SectionId: null,
            ParentId: null,
            Title: "Recurring",
            Description: string.Empty,
            Priority: Priority.P4,
            ChildOrder: 1,
            DueDate: dueDate,
            DueDatetime: dueDatetime,
            DueTimezone: dueTimezone,
            DueString: null,
            IsRecurring: true,
            RecurrenceRule: rule,
            LabelIds: [],
            Completed: false,
            CompletedAt: null,
            IsDeleted: false,
            CreatedAt: DefaultStamp,
            UpdatedAt: DefaultStamp,
            Deadline: null,
            RecurrenceBasis: basis
        );
        FacetSqliteCache.ApplyCommandToEntities(
            entities,
            new QueuedCommand(
                "u-complete",
                null,
                new SyncCommand.TaskComplete(
                    new TaskCompleteArgs("t-1", CivilDay.FormatUtcIso(completedAt))
                )
            ),
            completedAt
        );
        ProtocolTask updated = entities.Tasks["t-1"];
        Assert.AreEqual(expectEnded, updated.Completed, $"cache:{id}");
        if (!expectEnded)
        {
            Assert.AreEqual(expectedDueDate, updated.DueDate, $"cache:{id}");
            Assert.AreEqual(expectedRule, updated.RecurrenceRule, $"cache:{id}");
            if (!string.IsNullOrEmpty(dueDatetime))
                Assert.AreEqual(expectedNextDatetime, updated.DueDatetime, $"cache:{id}");
        }
    }

    private static JsonDocument LoadVectorDocument(string fileName)
    {
        string path = Path.Combine(
            PackagePaths.SiblingPackage("facet-protocol"),
            "conformance",
            fileName
        );
        return JsonDocument.Parse(File.ReadAllText(path));
    }

    private static DateOnly ParseDate(string raw) =>
        DateOnly.ParseExact(raw, "yyyy-MM-dd", CultureInfo.InvariantCulture);

    private static string? GetNullableString(JsonElement element, string property) =>
        element.TryGetProperty(property, out JsonElement value)
        && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;

    private static string[] ReadStringArray(JsonElement array) =>
        array.EnumerateArray().Select(e => e.GetString()!).ToArray();

    private static Project[] ParseProjects(JsonElement array) =>
        array
            .EnumerateArray()
            .Select(el => new Project(
                Id: el.GetProperty("id").GetString()!,
                UserId: DefaultUserId,
                Name: el.GetProperty("name").GetString()!,
                Color: GetNullableString(el, "color") ?? "charcoal",
                ParentId: GetNullableString(el, "parent_id"),
                ChildOrder: el.TryGetProperty("child_order", out JsonElement co)
                    ? co.GetDouble()
                    : 0,
                IsInbox: el.TryGetProperty("is_inbox", out JsonElement inbox) && inbox.GetBoolean(),
                IsFavorite: el.TryGetProperty("is_favorite", out JsonElement fav)
                    && fav.GetBoolean(),
                IsArchived: el.TryGetProperty("is_archived", out JsonElement arch)
                    && arch.GetBoolean(),
                IsDeleted: el.TryGetProperty("is_deleted", out JsonElement del) && del.GetBoolean(),
                CreatedAt: DefaultStamp,
                UpdatedAt: DefaultStamp
            ))
            .ToArray();

    private static Section[] ParseSections(JsonElement array) =>
        array
            .EnumerateArray()
            .Select(el => new Section(
                Id: el.GetProperty("id").GetString()!,
                ProjectId: el.GetProperty("project_id").GetString()!,
                UserId: DefaultUserId,
                Name: el.GetProperty("name").GetString()!,
                SectionOrder: el.TryGetProperty("section_order", out JsonElement so)
                    ? so.GetDouble()
                    : 0,
                IsArchived: el.TryGetProperty("is_archived", out JsonElement arch)
                    && arch.GetBoolean(),
                IsDeleted: el.TryGetProperty("is_deleted", out JsonElement del) && del.GetBoolean(),
                CreatedAt: DefaultStamp,
                UpdatedAt: DefaultStamp
            ))
            .ToArray();

    private static Label[] ParseLabels(JsonElement array) =>
        array
            .EnumerateArray()
            .Select(el => new Label(
                Id: el.GetProperty("id").GetString()!,
                UserId: DefaultUserId,
                Name: el.GetProperty("name").GetString()!,
                Color: GetNullableString(el, "color") ?? "grey",
                ItemOrder: el.TryGetProperty("item_order", out JsonElement io) ? io.GetDouble() : 0,
                IsFavorite: el.TryGetProperty("is_favorite", out JsonElement fav)
                    && fav.GetBoolean(),
                IsDeleted: el.TryGetProperty("is_deleted", out JsonElement del) && del.GetBoolean()
            ))
            .ToArray();

    private static Filter[] ParseFilters(JsonElement array) =>
        array
            .EnumerateArray()
            .Select(el => new Filter(
                Id: el.GetProperty("id").GetString()!,
                UserId: DefaultUserId,
                Name: el.GetProperty("name").GetString()!,
                Query: el.GetProperty("query").GetString()!,
                Color: GetNullableString(el, "color") ?? "grey",
                ItemOrder: el.TryGetProperty("item_order", out JsonElement io) ? io.GetDouble() : 0,
                IsFavorite: el.TryGetProperty("is_favorite", out JsonElement fav)
                    && fav.GetBoolean(),
                IsDeleted: el.TryGetProperty("is_deleted", out JsonElement del) && del.GetBoolean()
            ))
            .ToArray();

    private static ProtocolTask[] ParseTasks(JsonElement array) =>
        array
            .EnumerateArray()
            .Select(el => new ProtocolTask(
                Id: el.GetProperty("id").GetString()!,
                UserId: DefaultUserId,
                ProjectId: el.GetProperty("project_id").GetString()!,
                SectionId: GetNullableString(el, "section_id"),
                ParentId: GetNullableString(el, "parent_id"),
                Title: el.GetProperty("title").GetString()!,
                Description: GetNullableString(el, "description") ?? string.Empty,
                Priority: Enum.Parse<Priority>(
                    GetNullableString(el, "priority") ?? "P4",
                    ignoreCase: true
                ),
                ChildOrder: el.TryGetProperty("child_order", out JsonElement co)
                    ? co.GetDouble()
                    : 0,
                DueDate: GetNullableString(el, "due_date"),
                DueDatetime: GetNullableString(el, "due_datetime"),
                DueTimezone: GetNullableString(el, "due_timezone"),
                DueString: GetNullableString(el, "due_string"),
                IsRecurring: el.TryGetProperty("is_recurring", out JsonElement rec)
                    && rec.GetBoolean(),
                RecurrenceRule: GetNullableString(el, "recurrence_rule"),
                LabelIds: el.TryGetProperty("label_ids", out JsonElement lbls)
                    ? ReadStringArray(lbls)
                    : [],
                Completed: el.TryGetProperty("completed", out JsonElement comp)
                    && comp.GetBoolean(),
                CompletedAt: GetNullableString(el, "completed_at"),
                IsDeleted: el.TryGetProperty("is_deleted", out JsonElement del) && del.GetBoolean(),
                CreatedAt: GetNullableString(el, "created_at") ?? DefaultStamp,
                UpdatedAt: GetNullableString(el, "updated_at") ?? DefaultStamp,
                Deadline: GetNullableString(el, "deadline"),
                RecurrenceBasis: GetNullableString(el, "recurrence_basis") is string rb
                    ? Enum.Parse<RecurrenceBasis>(rb, ignoreCase: true)
                    : null
            ))
            .ToArray();

    /// <summary>Excludes archived sections from section-sigil filter evaluation.</summary>
    [TestMethod]
    public void FilterEvaluatorExcludesArchivedSections()
    {
        Project work = ProtocolTestFactory.MakeProject("p-work", "Work");
        Section active = ProtocolTestFactory.MakeSection("s-active", "p-work", "Active Lane");
        Section archived = ProtocolTestFactory.MakeSection("s-arch", "p-work", "Old Archive") with
        {
            IsArchived = true,
        };
        FacetFilterContext ctx = new(
            [
                ProtocolTestFactory.MakeTask("t-active", "p-work", "Active task") with
                {
                    SectionId = "s-active",
                },
                ProtocolTestFactory.MakeTask("t-archived", "p-work", "Archived section task") with
                {
                    SectionId = "s-arch",
                },
            ],
            [work],
            [active, archived],
            [],
            new DateOnly(2026, 12, 5),
            TimeZoneInfo.Utc
        );

        Assert.AreSequenceEqual(
            ["t-active"],
            FacetFilterEvaluator.Parse("/\"Active Lane\"").Evaluate(ctx).Select(t => t.Id).ToArray()
        );
        Assert.IsEmpty(FacetFilterEvaluator.Parse("/\"Old Archive\"").Evaluate(ctx));
    }

    /// <summary>Preserves sort, descending order, and grouping on saved DSL views across reopen, update, duplicate, sync remap, and cache reload.</summary>
    [TestMethod]
    public async Task SavedDslViewsPreserveSortDescendingAndGroupAcrossReopenAndSync()
    {
        using TemporaryDirectory dir = new();
        ManualClock clock = new();
        RecordingHttpHandler handler = new();
        using HttpClient http = new(handler);
        using FacetApiClient api = new(http, ownsClient: false);

        Project inbox = ProtocolTestFactory.MakeProject("proj-inbox", "Inbox", isInbox: true);
        Project work = ProtocolTestFactory.MakeProject("proj-work", "Work");
        ProtocolTask zebra = ProtocolTestFactory.MakeTask(
            "t-zebra",
            "proj-work",
            "Zebra task",
            priority: Priority.P2
        );
        ProtocolTask alpha = ProtocolTestFactory.MakeTask(
            "t-alpha",
            "proj-work",
            "Alpha task",
            priority: Priority.P1
        );

        string viewId;
        string duplicateId;
        using (FacetSqliteCache cache = FacetSqliteCache.OpenDirectory(dir.Path))
        {
            cache.ApplySyncResponse(
                ProtocolTestFactory.EmptySyncResponse(
                    syncToken: "seq:1",
                    fullSync: true,
                    projects: [inbox, work],
                    tasks: [alpha, zebra]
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

            SavedViewDefinition created = await store.CreateSavedViewAsync(
                "Grouped Sorted",
                "SortLines",
                "blue",
                true,
                new TaskListQuery(TaskListKind.Browse)
                {
                    Projects = ["Work"],
                    Sort = TaskSortChoice.Title,
                    Descending = true,
                    Group = TaskGroupChoice.Priority,
                },
                TestContext.CancellationToken
            );
            viewId = created.Id;
            Assert.AreEqual("#Work", created.FilterJson);
            Assert.IsNotNull(created.SortJson);
            Assert.AreEqual(TaskGroupChoice.Priority, created.Group);
            Assert.AreEqual("SortLines", created.Symbol);

            // Reopen the saved view via default SavedView query and verify sort, descending, and group are restored.
            await store.SetQueryAsync(
                new TaskListQuery(TaskListKind.SavedView, viewId),
                TestContext.CancellationToken
            );
            Assert.AreEqual(TaskSortChoice.Title, store.State.Query.Sort);
            Assert.IsTrue(store.State.Query.Descending);
            Assert.AreEqual(TaskGroupChoice.Priority, store.State.Query.Group);
            Assert.AreSequenceEqual(
                ["t-zebra", "t-alpha"],
                store.State.VisibleTasks.Select(t => t.Id).ToArray()
            );
            Assert.AreSequenceEqual(
                ["p2", "p1"],
                store.State.VisibleTasks.Select(t => t.GroupLabel).ToArray()
            );

            // ShellViewModel navigation retains the saved view's resolved Sort and Group.
            using ShellViewModel shell = new(
                store,
                new ImmediateTestDispatcher(),
                NullLogger<ShellViewModel>.Instance
            );
            await shell.NavigateAsync($"saved:{viewId}", TestContext.CancellationToken);
            Assert.AreEqual(TaskSortChoice.Title, shell.CurrentQuery.Sort);
            Assert.IsTrue(shell.CurrentQuery.Descending);
            Assert.AreEqual(TaskGroupChoice.Priority, shell.CurrentQuery.Group);

            // Duplicate copies Sort, Descending, and Group; Update preserves DSL and updates presentation.
            SavedViewDefinition copy = await store.DuplicateSavedViewAsync(
                viewId,
                TestContext.CancellationToken
            );
            duplicateId = copy.Id;
            Assert.AreEqual(created.SortJson, copy.SortJson);
            Assert.AreEqual(TaskGroupChoice.Priority, copy.Group);

            await store.UpdateSavedViewAsync(
                copy with
                {
                    Name = "Grouped By Project",
                    Group = TaskGroupChoice.Project,
                },
                TestContext.CancellationToken
            );
            await store.SetQueryAsync(
                new TaskListQuery(TaskListKind.SavedView, duplicateId),
                TestContext.CancellationToken
            );
            Assert.AreEqual(TaskGroupChoice.Project, store.State.Query.Group);
            Assert.AreSequenceEqual(
                ["Work", "Work"],
                store.State.VisibleTasks.Select(t => t.GroupLabel).ToArray()
            );

            // Remapping temp filter IDs during sync preserves preferences under the server ID,
            // and server-side deletion / full sync prunes stale preferences.
            HashSet<string> ackedUuids = cache
                .ReadSnapshot()
                .Outbox.Select(c => c.Uuid)
                .ToHashSet(StringComparer.Ordinal);
            Dictionary<string, string> syncStatus = ackedUuids.ToDictionary(
                id => id,
                _ => "ok",
                StringComparer.Ordinal
            );
            FacetCacheSnapshot afterSync = cache.ApplySyncResponse(
                ProtocolTestFactory.EmptySyncResponse(
                    syncToken: "seq:2",
                    fullSync: false,
                    filters:
                    [
                        new Filter(
                            "flt-server-1",
                            DefaultUserId,
                            "Grouped Sorted",
                            "#Work",
                            "blue",
                            0,
                            true,
                            false
                        ),
                        new Filter(
                            duplicateId,
                            DefaultUserId,
                            "Grouped By Project",
                            "#Work",
                            "blue",
                            1,
                            true,
                            true
                        ),
                    ],
                    syncStatus: syncStatus,
                    tempIdMapping: new Dictionary<string, string>(StringComparer.Ordinal)
                    {
                        [viewId] = "flt-server-1",
                    }
                ),
                ackedUuids,
                clock.GetUtcNow(),
                "https://facet.example"
            );
            Assert.IsTrue(afterSync.SavedViewPreferences.ContainsKey("flt-server-1"));
            Assert.IsFalse(afterSync.SavedViewPreferences.ContainsKey(duplicateId));
        }

        // Reopening the SQLite cache from disk retains the saved view's sort & group.
        using (FacetSqliteCache reopened = FacetSqliteCache.OpenDirectory(dir.Path))
        {
            await using FacetSyncStore reopenedStore = new(
                reopened,
                api,
                clock,
                autoSyncOnMutate: false,
                ownsCache: false,
                ownsClient: false
            );
            SavedViewDefinition loaded = reopenedStore.State.SavedViews.Single(v =>
                v.Id == "flt-server-1"
            );
            Assert.IsNotNull(loaded.SortJson);
            Assert.AreEqual(TaskGroupChoice.Priority, loaded.Group);

            await reopenedStore.SetQueryAsync(
                new TaskListQuery(TaskListKind.SavedView, "flt-server-1"),
                TestContext.CancellationToken
            );
            Assert.AreSequenceEqual(
                ["t-zebra", "t-alpha"],
                reopenedStore.State.VisibleTasks.Select(t => t.Id).ToArray()
            );
            Assert.AreSequenceEqual(
                ["p2", "p1"],
                reopenedStore.State.VisibleTasks.Select(t => t.GroupLabel).ToArray()
            );

            // Full sync removing the filter prunes its stored presentation preferences.
            FacetCacheSnapshot pruned = reopened.ApplySyncResponse(
                ProtocolTestFactory.EmptySyncResponse(
                    syncToken: "seq:3",
                    fullSync: true,
                    projects: [inbox, work],
                    tasks: [alpha, zebra],
                    filters: []
                ),
                new HashSet<string>(StringComparer.Ordinal),
                clock.GetUtcNow(),
                "https://facet.example"
            );
            Assert.IsEmpty(pruned.SavedViewPreferences);
        }
    }

    /// <summary>Quotes literal search terms containing DSL operators or keywords so they round-trip as literal text search.</summary>
    [TestMethod]
    public async Task SavedViewSerializesAndEvaluatesLiteralSearchWithOperatorsAndKeywords()
    {
        ManualClock clock = new();
        RecordingHttpHandler handler = new();
        using HttpClient http = new(handler);
        using FacetSqliteCache cache = FacetSqliteCache.OpenSharedMemory();
        using FacetApiClient api = new(http, ownsClient: false);

        Project work = ProtocolTestFactory.MakeProject("proj-work", "R&D");
        cache.ApplySyncResponse(
            ProtocolTestFactory.EmptySyncResponse(
                syncToken: "seq:1",
                fullSync: true,
                projects: [work],
                tasks:
                [
                    ProtocolTestFactory.MakeTask(
                        "t-phrase",
                        "proj-work",
                        "Schedule shipping OR repair"
                    ),
                    ProtocolTestFactory.MakeTask("t-ship", "proj-work", "Check shipping queue"),
                    ProtocolTestFactory.MakeTask("t-repair", "proj-work", "Start repair ticket"),
                    ProtocolTestFactory.MakeTask("t-or-only", "proj-work", "Review OR gate"),
                    ProtocolTestFactory.MakeTask(
                        "t-quoted",
                        "proj-work",
                        "Check \"alpha\" AND beta:1"
                    ),
                ]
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

        SavedViewDefinition phraseView = await store.CreateSavedViewAsync(
            "Phrase Search",
            "Filter",
            "blue",
            false,
            new TaskListQuery(TaskListKind.Browse)
            {
                Projects = ["R&D"],
                Search = "shipping OR repair",
            },
            TestContext.CancellationToken
        );
        Assert.AreEqual("#\"R&D\" & \"shipping OR repair\"", phraseView.FilterJson);
        await store.SetQueryAsync(
            new TaskListQuery(TaskListKind.SavedView, phraseView.Id),
            TestContext.CancellationToken
        );
        Assert.AreSequenceEqual(["t-phrase"], store.State.VisibleTasks.Select(t => t.Id).ToArray());

        SavedViewDefinition orView = await store.CreateSavedViewAsync(
            "Literal OR",
            "Filter",
            "blue",
            false,
            new TaskListQuery(TaskListKind.Browse) { Search = "OR" },
            TestContext.CancellationToken
        );
        Assert.AreEqual("\"OR\"", orView.FilterJson);
        await store.SetQueryAsync(
            new TaskListQuery(TaskListKind.SavedView, orView.Id),
            TestContext.CancellationToken
        );
        Assert.AreSequenceEqual(
            ["t-phrase", "t-or-only"],
            store.State.VisibleTasks.Select(t => t.Id).ToArray()
        );

        SavedViewDefinition escapedView = await store.CreateSavedViewAsync(
            "Escaped Quotes And Colon",
            "Filter",
            "blue",
            false,
            new TaskListQuery(TaskListKind.Browse) { Search = "\"alpha\" AND beta:1" },
            TestContext.CancellationToken
        );
        await store.SetQueryAsync(
            new TaskListQuery(TaskListKind.SavedView, escapedView.Id),
            TestContext.CancellationToken
        );
        Assert.AreSequenceEqual(["t-quoted"], store.State.VisibleTasks.Select(t => t.Id).ToArray());

        // Edge cases for quoted syntax in FacetFilterEvaluator.
        FacetFilterParseException unclosed = Assert.ThrowsExactly<FacetFilterParseException>(() =>
            FacetFilterEvaluator.Parse("\"unclosed")
        );
        Assert.AreEqual(FacetFilterErrorKind.InvalidSyntax, unclosed.Kind);
        FacetFilterParseException emptyQuoted = Assert.ThrowsExactly<FacetFilterParseException>(
            () =>
                FacetFilterEvaluator.Parse("\"\"")
        );
        Assert.AreEqual(FacetFilterErrorKind.MissingOperand, emptyQuoted.Kind);
        Assert.AreSequenceEqual(
            ["t-phrase"],
            FacetFilterEvaluator
                .Parse("(\"shipping OR repair\") #\"R&D\"")
                .Evaluate(
                    new FacetFilterContext(
                        cache.ReadSnapshot().Tasks,
                        cache.ReadSnapshot().Projects,
                        [],
                        [],
                        new DateOnly(2026, 12, 5),
                        TimeZoneInfo.Utc
                    )
                )
                .Select(t => t.Id)
                .ToArray()
        );
    }

    private sealed class ImmediateTestDispatcher : IUiDispatcher
    {
        public bool HasThreadAccess => true;

        public void Enqueue(Action action) => action();
    }

    private static string ToSnakeErrorKind(FacetFilterErrorKind kind) =>
        kind switch
        {
            FacetFilterErrorKind.InvalidSyntax => "invalid_syntax",
            FacetFilterErrorKind.UnclosedGroup => "unclosed_group",
            FacetFilterErrorKind.MissingOperand => "missing_operand",
            FacetFilterErrorKind.InvalidDate => "invalid_date",
            FacetFilterErrorKind.UnsupportedCondition => "unsupported_condition",
            _ => throw new ArgumentOutOfRangeException(nameof(kind)),
        };
}

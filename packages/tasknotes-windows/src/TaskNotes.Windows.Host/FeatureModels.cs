namespace TaskNotes.Windows.Host
{
    /// <summary>The reusable task-list destinations exposed by the Windows shell.</summary>
    public enum TaskListKind
    {
        /// <summary>Untriaged active tasks.</summary>
        Inbox,

        /// <summary>Tasks due, scheduled, overdue, or recurring today.</summary>
        Today,

        /// <summary>Future dated tasks and occurrences.</summary>
        Upcoming,

        /// <summary>The non-archived corpus.</summary>
        Browse,

        /// <summary>Completed tasks.</summary>
        Completed,

        /// <summary>Tasks scoped to one project.</summary>
        Project,

        /// <summary>Tasks scoped to one context.</summary>
        Context,

        /// <summary>Tasks scoped to one tag.</summary>
        Tag,

        /// <summary>Tasks scoped by a saved view.</summary>
        SavedView,

        /// <summary>The status-column board.</summary>
        Board,
    }

    /// <summary>A task-list sort exposed by the shell and implemented by the core.</summary>
    public enum TaskSortChoice
    {
        /// <summary>Keep the engine snapshot order.</summary>
        AsSynchronized,

        /// <summary>Sort by effective date.</summary>
        EffectiveDate,

        /// <summary>Sort by due date.</summary>
        DueDate,

        /// <summary>Sort by priority.</summary>
        Priority,

        /// <summary>Sort by title.</summary>
        Title,
    }

    /// <summary>A presentation grouping applied after core filtering and sorting.</summary>
    public enum TaskGroupChoice
    {
        /// <summary>Show one flat list.</summary>
        None,

        /// <summary>Group by the core's civil-date buckets.</summary>
        Date,

        /// <summary>Group by status.</summary>
        Status,

        /// <summary>Group by priority.</summary>
        Priority,

        /// <summary>Group by the first project.</summary>
        Project,

        /// <summary>Group by project section.</summary>
        Section,
    }

    /// <summary>The complete query state for the reusable task-list workspace.</summary>
    public sealed record TaskListQuery
    {
        /// <summary>Initializes an unfiltered query for a destination.</summary>
        public TaskListQuery(TaskListKind kind, string? scope = null)
        {
            Kind = kind;
            Scope = scope;
        }

        /// <summary>Gets the destination membership rule.</summary>
        public TaskListKind Kind { get; init; }

        /// <summary>Gets the project, context, tag, or saved-view identifier.</summary>
        public string? Scope { get; init; }

        /// <summary>Gets the free-text search phrase.</summary>
        public string Search { get; init; } = string.Empty;

        /// <summary>Gets the selected status wire values.</summary>
        public IReadOnlyList<string> Statuses { get; init; } = [];

        /// <summary>Gets the selected priority wire values.</summary>
        public IReadOnlyList<string> Priorities { get; init; } = [];

        /// <summary>Gets the selected projects.</summary>
        public IReadOnlyList<string> Projects { get; init; } = [];

        /// <summary>Gets the selected contexts.</summary>
        public IReadOnlyList<string> Contexts { get; init; } = [];

        /// <summary>Gets the selected tags.</summary>
        public IReadOnlyList<string> Tags { get; init; } = [];

        /// <summary>Gets whether only tasks without a due date are shown.</summary>
        public bool HasNoDueDate { get; init; }

        /// <summary>Gets whether completed tasks are shown alongside active tasks.</summary>
        public bool ShowCompleted { get; init; }

        /// <summary>Gets the selected sort.</summary>
        public TaskSortChoice Sort { get; init; } = TaskSortChoice.AsSynchronized;

        /// <summary>Gets whether the selected sort is descending.</summary>
        public bool Descending { get; init; }

        /// <summary>Gets the presentation grouping.</summary>
        public TaskGroupChoice Group { get; init; }

        /// <summary>Gets the default Today query.</summary>
        public static TaskListQuery Today { get; } = new(TaskListKind.Today);
    }

    /// <summary>A UI-facing task containing domain values supplied by the core.</summary>
    public sealed record TaskItem
    {
        /// <summary>Exact normalized properties retained for untouched editor fields.</summary>
        public System.Text.Json.JsonElement? Properties { get; init; }

        /// <summary>Owning standalone vault, frozen with this projection.</summary>
        public string? ProfileId { get; init; }

        /// <summary>Exact vault path for profile-qualified notification navigation.</summary>
        public string? VaultPath { get; init; }

        /// <summary>Exact Markdown revision loaded by the editor.</summary>
        public string? ExpectedRevision { get; init; }

        /// <summary>The authoritative date chosen by the standalone core query.</summary>
        public string? EffectiveDate { get; init; }

        /// <summary>Distinguishes a core null effective date from a legacy projection.</summary>
        public bool HasCoreEffectiveDate { get; init; }

        /// <summary>Exact configured workflow color for native decoration.</summary>
        public string? StatusColor { get; init; }

        /// <summary>Exact configured priority color for native decoration.</summary>
        public string? PriorityColor { get; init; }

        /// <summary>Gets the owning protocol project ID, when backed by sync entities.</summary>
        public string? ProjectId { get; init; }

        /// <summary>Gets the owning protocol section ID, when assigned to a section.</summary>
        public string? SectionId { get; init; }

        /// <summary>Gets the parent task ID, when nested under another task.</summary>
        public string? ParentId { get; init; }

        /// <summary>Gets the ordering index within its parent or section.</summary>
        public double ChildOrder { get; init; }

        /// <summary>Gets the civil-date deadline (<c>YYYY-MM-DD</c>), when present.</summary>
        public string? Deadline { get; init; }

        /// <summary>Gets the recurrence basis (<c>Scheduled</c> or <c>Completion</c>), when recurring.</summary>
        public string? RecurrenceBasis { get; init; }

        /// <summary>Gets the completion timestamp (<c>ISO 8601</c>), when completed.</summary>
        public string? CompletedAt { get; init; }

        /// <summary>Gets the chronological comments attached to this task.</summary>
        public IReadOnlyList<FacetCommentItem> Comments { get; init; } = [];

        /// <summary>Gets the total number of direct subtasks under this task.</summary>
        public int SubtaskCount { get; init; }

        /// <summary>Gets the number of completed direct subtasks under this task.</summary>
        public int CompletedSubtaskCount { get; init; }

        /// <summary>Gets the resolved section display name, when assigned to an active section.</summary>
        public string? SectionName { get; init; }

        /// <summary>Gets the resolved owning project swatch or color.</summary>
        public string? ProjectColor { get; init; }

        /// <summary>Gets rich label chips with colors for this task.</summary>
        public IReadOnlyList<FacetLabelSummary> LabelChips { get; init; } = [];

        /// <summary>Initializes a projected task.</summary>
        public TaskItem(
            string id,
            string title,
            string? details,
            string status,
            string statusLabel,
            string priority,
            string priorityLabel,
            string? due,
            string? scheduled,
            string? recurrence,
            string? recurrenceAnchor,
            IReadOnlyList<string> projects,
            IReadOnlyList<string> contexts,
            IReadOnlyList<string> tags,
            bool isBlocked,
            bool isBlocking,
            bool isCompleted,
            bool isRecurring,
            bool isPending,
            string? occurrenceDate,
            string groupLabel
        )
        {
            Id = id;
            Title = title;
            Details = details;
            Status = status;
            StatusLabel = statusLabel;
            Priority = priority;
            PriorityLabel = priorityLabel;
            Due = due;
            Scheduled = scheduled;
            Recurrence = recurrence;
            RecurrenceAnchor = recurrenceAnchor;
            Projects = projects;
            Contexts = contexts;
            Tags = tags;
            IsBlocked = isBlocked;
            IsBlocking = isBlocking;
            IsCompleted = isCompleted;
            IsRecurring = isRecurring;
            IsPending = isPending;
            OccurrenceDate = occurrenceDate;
            GroupLabel = groupLabel;
        }

        /// <summary>Gets the stable task identifier.</summary>
        public string Id { get; init; }

        /// <summary>Gets the title.</summary>
        public string Title { get; }

        /// <summary>Gets the Markdown details.</summary>
        public string? Details { get; }

        /// <summary>Gets the status wire value.</summary>
        public string Status { get; }

        /// <summary>Gets the localized core status label.</summary>
        public string StatusLabel { get; }

        /// <summary>Gets the priority wire value.</summary>
        public string Priority { get; }

        /// <summary>Gets the localized core priority label.</summary>
        public string PriorityLabel { get; }

        /// <summary>Gets the stored due value.</summary>
        public string? Due { get; }

        /// <summary>Gets the stored scheduled value.</summary>
        public string? Scheduled { get; }

        /// <summary>Gets the recurrence rule.</summary>
        public string? Recurrence { get; }

        /// <summary>Gets the recurrence anchor wire value.</summary>
        public string? RecurrenceAnchor { get; }

        /// <summary>Gets the projects.</summary>
        public IReadOnlyList<string> Projects { get; }

        /// <summary>Gets the contexts.</summary>
        public IReadOnlyList<string> Contexts { get; }

        /// <summary>Gets the tags.</summary>
        public IReadOnlyList<string> Tags { get; }

        /// <summary>Gets whether another task blocks this task.</summary>
        public bool IsBlocked { get; }

        /// <summary>Gets whether this task blocks another task.</summary>
        public bool IsBlocking { get; }

        /// <summary>Gets whether the row's represented task or occurrence is complete.</summary>
        public bool IsCompleted { get; }

        /// <summary>Gets whether the task repeats.</summary>
        public bool IsRecurring { get; }

        /// <summary>Gets whether an unsynchronized command targets the task.</summary>
        public bool IsPending { get; }

        /// <summary>Gets the recurring occurrence represented by the row.</summary>
        public string? OccurrenceDate { get; init; }

        /// <summary>Gets the presentation group label.</summary>
        public string GroupLabel { get; init; }

        /// <summary>Gets the compact synchronization label.</summary>
        public string PendingLabel => IsPending ? "Pending" : string.Empty;

        /// <summary>Gets the stable Windows UI Automation identifier.</summary>
        public string AutomationId => AutomationIds.TaskRow(Id);

        /// <summary>Gets a compact date label.</summary>
        // The projected occurrence identifies the row the checkbox acts on, so it has to
        // win: a later recurrence shown with its persisted date would complete a
        // different day from the one the user is reading.
        public string DateLabel =>
            HasCoreEffectiveDate
                ? EffectiveDate ?? string.Empty
                : OccurrenceDate ?? Due ?? Scheduled ?? string.Empty;

        /// <summary>Gets a compact taxonomy label.</summary>
        public string TaxonomyLabel => string.Join("  ", Projects.Concat(Contexts).Concat(Tags));
    }

    /// <summary>Editable task fields passed to the core as one partial update.</summary>
    public sealed record TaskEditInput
    {
        /// <summary>Changed normalized fields; null preserves the legacy complete-edit caller contract.</summary>
        public IReadOnlyDictionary<
            string,
            System.Text.Json.JsonElement
        >? ChangedProperties { get; init; }

        /// <summary>Whether Markdown body changed in a partial editor save.</summary>
        public bool BodyChanged { get; init; } = true;

        /// <summary>Occurrence selected when the editor was opened.</summary>
        public string? OccurrenceDate { get; init; }

        /// <summary>Owning standalone profile required by partial saves.</summary>
        public string? ProfileId { get; init; }

        /// <summary>Revision the user reviewed before editing.</summary>
        public string? ExpectedRevision { get; init; }

        /// <summary>Gets the task identifier.</summary>
        public required string Id { get; init; }

        /// <summary>Gets the title.</summary>
        public required string Title { get; init; }

        /// <summary>Gets the Markdown details.</summary>
        public string? Details { get; init; }

        /// <summary>Gets the status wire value.</summary>
        public required string Status { get; init; }

        /// <summary>Gets the priority wire value.</summary>
        public required string Priority { get; init; }

        /// <summary>Gets the due value.</summary>
        public string? Due { get; init; }

        /// <summary>Optional explicit UTC due timestamp update (<c>""</c> clears time).</summary>
        public string? DueDatetime { get; init; }

        /// <summary>Optional explicit IANA due timezone update (<c>""</c> clears timezone).</summary>
        public string? DueTimezone { get; init; }

        /// <summary>Optional explicit natural-language due phrase update (<c>""</c> clears phrase).</summary>
        public string? DueString { get; init; }

        /// <summary>Gets the scheduled value.</summary>
        public string? Scheduled { get; init; }

        /// <summary>Gets the recurrence rule.</summary>
        public string? Recurrence { get; init; }

        /// <summary>Gets the recurrence anchor wire value.</summary>
        public string? RecurrenceAnchor { get; init; }

        /// <summary>Gets the projects.</summary>
        public IReadOnlyList<string> Projects { get; init; } = [];

        /// <summary>Gets the contexts.</summary>
        public IReadOnlyList<string> Contexts { get; init; } = [];

        /// <summary>Gets the tags.</summary>
        public IReadOnlyList<string> Tags { get; init; } = [];

        /// <summary>Optional section ID update (`""` clears section).</summary>
        public string? SectionId { get; init; }

        /// <summary>Optional parent task ID update (`""` clears parent).</summary>
        public string? ParentId { get; init; }

        /// <summary>Optional child order update.</summary>
        public double? ChildOrder { get; init; }

        /// <summary>Optional civil-date deadline update (<c>""</c> clears deadline).</summary>
        public string? Deadline { get; init; }

        /// <summary>Optional recurrence basis update (<c>Scheduled</c> or <c>Completion</c>).</summary>
        public string? RecurrenceBasis { get; init; }
    }

    /// <summary>The core's natural-language preview plus contextual defaults.</summary>
    public sealed record QuickAddPreview(
        string Title,
        string? Due,
        string Priority,
        IReadOnlyList<string> Projects,
        IReadOnlyList<string> Contexts,
        IReadOnlyList<string> Tags,
        string? Recurrence
    )
    {
        /// <summary>Scheduled value returned by the core's contextual capture preview.</summary>
        public string? Scheduled { get; init; }

        /// <summary>Resolved UTC timestamp when a wall-clock time was parsed.</summary>
        public string? DueDatetime { get; init; }

        /// <summary>IANA timezone identifier associated with a parsed schedule.</summary>
        public string? DueTimezone { get; init; }

        /// <summary>Original natural-language date phrase parsed from input.</summary>
        public string? DueString { get; init; }

        /// <summary>Explicit civil-date deadline parsed from <c>{...}</c>.</summary>
        public string? Deadline { get; init; }

        /// <summary>Recurrence basis (<c>Scheduled</c> or <c>Completion</c>) when recurring.</summary>
        public string? RecurrenceBasis { get; init; }

        /// <summary>Resolved target section ID when <c>#Project/Section</c> matched.</summary>
        public string? SectionId { get; init; }

        /// <summary>Unresolved <c>#Project</c> token name that fell back to the default project.</summary>
        public string? UnresolvedProject { get; init; }
    }

    /// <summary>A device-local saved view whose filter and sort documents are core-owned.</summary>
    public sealed record SavedViewDefinition
    {
        /// <summary>Gets the stable view identifier.</summary>
        public required string Id { get; init; }

        /// <summary>Gets the visible name.</summary>
        public required string Name { get; init; }

        /// <summary>Gets the Windows symbol name.</summary>
        public string Symbol { get; init; } = "Filter";

        /// <summary>Gets the canonical protocol color swatch name.</summary>
        public string Tint { get; init; } = "charcoal";

        /// <summary>Gets whether the view is favorited.</summary>
        public bool IsFavorite { get; init; }

        /// <summary>Gets its navigation order.</summary>
        public int Order { get; init; }

        /// <summary>Gets the opaque core filter-chain document.</summary>
        public required string FilterJson { get; init; }

        /// <summary>Gets the opaque core sort document, or no sort.</summary>
        public string? SortJson { get; init; }

        /// <summary>Gets the presentation grouping.</summary>
        public TaskGroupChoice Group { get; init; }
    }
}

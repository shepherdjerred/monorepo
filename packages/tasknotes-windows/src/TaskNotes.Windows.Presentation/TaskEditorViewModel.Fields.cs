using System.Collections.ObjectModel;
using System.Text.Json;
using TaskNotes.Windows.Host;

namespace TaskNotes.Windows.Presentation;

public sealed partial class TaskEditorViewModel
{
    private string _completedDate = string.Empty;
    private string _dateCreated = string.Empty;
    private string _completeInstances = string.Empty;
    private string _skippedInstances = string.Empty;
    private string _attachments = string.Empty;
    private IReadOnlyList<WorkflowChoice> _statusChoices = [];
    private IReadOnlyList<WorkflowChoice> _priorityChoices = [];
    private JsonElement? _unsupportedDependencyList;
    private bool _dependencyListReplaced;

    /// <summary>Structured dependency rows retaining exact untouched records and extensions.</summary>
    public ObservableCollection<DependencyEditorRow> Dependencies { get; } = [];

    /// <summary>An unsupported whole value remains visible until an explicit replacement draft.</summary>
    public bool CanReplaceDependencyList =>
        IsLoaded && _unsupportedDependencyList is not null && !_dependencyListReplaced;

    /// <summary>Explains why an unsupported whole value has no editable rows.</summary>
    public string DependencyListWarning =>
        CanReplaceDependencyList
            ? "The existing dependency list is unsupported and is preserved. Replace it explicitly to edit dependencies."
            : "";

    /// <summary>The original whole value is displayed read-only, without coercing it into a list.</summary>
    public string DependencyListValue =>
        CanReplaceDependencyList ? _unsupportedDependencyList!.Value.GetRawText() : "";

    /// <summary>Starts an explicit replacement draft; persistence still requires the ordinary field save.</summary>
    public void ReplaceDependencyList()
    {
        if (!CanReplaceDependencyList)
            throw new ArgumentException("There is no unsupported dependency list to replace.");
        _dependencyListReplaced = true;
        _draftGeneration++;
        IsDirty = true;
        NotifyDependencyListChanged();
    }

    private void NotifyDependencyListChanged()
    {
        OnPropertyChanged(nameof(CanReplaceDependencyList));
        OnPropertyChanged(nameof(DependencyListWarning));
        OnPropertyChanged(nameof(DependencyListValue));
        OnPropertyChanged(nameof(CanAddDependency));
    }

    /// <summary>Starts an owned draft with an explicit, initially unselected relationship.</summary>
    public void AddDependency()
    {
        if (!CanAddDependency)
            throw new ArgumentException(
                "Load this workspace's dependency relationships before adding a dependency."
            );
        AddDependencyRow(
            new DependencyEditorRow(null, DependencyChoices)
            {
                RelationType = _dependencyMetadata!.DefaultReltype ?? "",
            }
        );
        _draftGeneration++;
        IsDirty = true;
    }

    /// <summary>Explicitly removes one dependency, including an unsupported entry, preserving sibling order.</summary>
    public void RemoveDependency(DependencyEditorRow row)
    {
        ArgumentNullException.ThrowIfNull(row);
        if (Dependencies.Remove(row))
        {
            _draftGeneration++;
            IsDirty = true;
        }
    }

    private void AddDependencyRow(DependencyEditorRow row)
    {
        row.SetChoices(DependencyChoices);
        row.PropertyChanged += (_, args) =>
        {
            if (
                !_loading
                && args.PropertyName
                    is nameof(DependencyEditorRow.Uid)
                        or nameof(DependencyEditorRow.RelationType)
                        or nameof(DependencyEditorRow.Gap)
            )
            {
                _draftGeneration++;
                IsDirty = true;
            }
        };
        Dependencies.Add(row);
    }

    /// <summary>Completion civil date.</summary>
    public string CompletedDate
    {
        get => _completedDate;
        set => SetEditorProperty(ref _completedDate, value);
    }

    /// <summary>Explicit user-chosen creation timestamp for metadata repair.</summary>
    public string DateCreated
    {
        get => _dateCreated;
        set => SetEditorProperty(ref _dateCreated, value);
    }

    /// <summary>Comma-separated completed occurrence dates.</summary>
    public string CompleteInstances
    {
        get => _completeInstances;
        set => SetEditorProperty(ref _completeInstances, value);
    }

    /// <summary>Comma-separated skipped occurrence dates.</summary>
    public string SkippedInstances
    {
        get => _skippedInstances;
        set => SetEditorProperty(ref _skippedInstances, value);
    }

    /// <summary>Ordered attachment references, one per line.</summary>
    public string Attachments
    {
        get => _attachments;
        set => SetEditorProperty(ref _attachments, value);
    }

    private void LoadAdditionalFields(TaskItem task)
    {
        _statusChoices = _store.State.StatusChoices.ToArray();
        _priorityChoices = _store.State.PriorityChoices.ToArray();
        if (!_statusChoices.Any(choice => choice.Value == task.Status))
            _statusChoices = [.. _statusChoices, new(task.Status, task.Status)];
        if (!_priorityChoices.Any(choice => choice.Value == task.Priority))
            _priorityChoices = [.. _priorityChoices, new(task.Priority, task.Priority)];
        Dependencies.Clear();
        _unsupportedDependencyList = UnsupportedDependencyList(task);
        _dependencyListReplaced = false;
        foreach (var row in DependencyRows(task))
            AddDependencyRow(row);
        NotifyDependencyListChanged();
        CompletedDate = Scalar(task, "completedDate");
        DateCreated = Scalar(task, "dateCreated");
        CompleteInstances = List(task, "completeInstances");
        SkippedInstances = List(task, "skippedInstances");
        Attachments = List(task, "attachments", "\n");
        LoadFacetFields(task);
    }

    private void ClearAdditionalFields()
    {
        CompletedDate = CompleteInstances = SkippedInstances = Attachments = string.Empty;
        Dependencies.Clear();
        _unsupportedDependencyList = null;
        _dependencyListReplaced = false;
        NotifyDependencyListChanged();
        _statusChoices = _priorityChoices = [];
        DateCreated = string.Empty;
        ClearFacetFields();
    }

    private Dictionary<string, JsonElement> ChangedFields(
        TaskItem original,
        string title,
        bool includeDependencies = true
    )
    {
        var fields = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        void Put(string name, object? value) =>
            fields.Add(name, JsonSerializer.SerializeToElement(value));
        void Text(string name, string? value, string? before)
        {
            if (!string.Equals(value, before, StringComparison.Ordinal))
                Put(name, BlankAsNull(value));
        }
        void Values(string name, string value, string before)
        {
            if (value != before)
                Put(name, SplitValues(value));
        }
        if (title != original.Title)
            Put("title", title);
        if (Status != original.Status)
            Put("status", Status);
        Text("priority", Priority, original.Priority);
        Text("due", Due, original.Due);
        Text("scheduled", Scheduled, original.Scheduled);
        Text("recurrence", Recurrence, original.Recurrence);
        Text("recurrenceAnchor", RecurrenceAnchor, original.RecurrenceAnchor);
        Text("deadline", Deadline, original.Deadline);
        Text("recurrenceBasis", RecurrenceBasis, original.RecurrenceBasis);
        Text("sectionId", SectionId, original.SectionId);
        Values("projects", Projects, string.Join(", ", original.Projects));
        Values("contexts", Contexts, string.Join(", ", original.Contexts));
        Values("tags", Tags, string.Join(", ", original.Tags));
        Text("completedDate", CompletedDate, Scalar(original, "completedDate"));
        Text("dateCreated", DateCreated, Scalar(original, "dateCreated"));
        if (
            includeDependencies
            && DependencyFingerprint()
                != DependencyFingerprint(
                    DependencyRows(original),
                    UnsupportedDependencyList(original),
                    false
                )
        )
            Put("blockedBy", Dependencies.Select(row => row.Document()).ToArray());
        Values("completeInstances", CompleteInstances, List(original, "completeInstances"));
        Values("skippedInstances", SkippedInstances, List(original, "skippedInstances"));
        if (Attachments != List(original, "attachments", "\n"))
            Put(
                "attachments",
                Attachments.Split(
                    '\n',
                    StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries
                )
            );
        return fields;
    }

    private Dictionary<string, string?> Buffers() =>
        new(StringComparer.Ordinal)
        {
            ["title"] = Title,
            ["body"] = Details,
            ["status"] = Status,
            ["priority"] = Priority,
            ["due"] = Due,
            ["scheduled"] = Scheduled,
            ["recurrence"] = Recurrence,
            ["recurrenceAnchor"] = RecurrenceAnchor,
            ["deadline"] = Deadline,
            ["recurrenceBasis"] = RecurrenceBasis,
            ["sectionId"] = SectionId,
            ["projects"] = Projects,
            ["contexts"] = Contexts,
            ["tags"] = Tags,
            ["blockedBy"] = DependencyFingerprint(),
            ["completedDate"] = CompletedDate,
            ["dateCreated"] = DateCreated,
            ["completeInstances"] = CompleteInstances,
            ["skippedInstances"] = SkippedInstances,
            ["attachments"] = Attachments,
        };

    private static Dictionary<string, string?> Baseline(TaskItem task) =>
        new(StringComparer.Ordinal)
        {
            ["title"] = task.Title,
            ["body"] = task.Details,
            ["status"] = task.Status,
            ["priority"] = task.Priority,
            ["due"] = task.Due,
            ["scheduled"] = task.Scheduled,
            ["recurrence"] = task.Recurrence,
            ["recurrenceAnchor"] = task.RecurrenceAnchor,
            ["deadline"] = task.Deadline,
            ["recurrenceBasis"] = task.RecurrenceBasis,
            ["sectionId"] = task.SectionId,
            ["projects"] = string.Join(", ", task.Projects),
            ["contexts"] = string.Join(", ", task.Contexts),
            ["tags"] = string.Join(", ", task.Tags),
            ["blockedBy"] = DependencyFingerprint(
                DependencyRows(task),
                UnsupportedDependencyList(task),
                false
            ),
            ["completedDate"] = Scalar(task, "completedDate"),
            ["dateCreated"] = Scalar(task, "dateCreated"),
            ["completeInstances"] = List(task, "completeInstances"),
            ["skippedInstances"] = List(task, "skippedInstances"),
            ["attachments"] = List(task, "attachments", "\n"),
        };

    private void RestoreBuffer(string field, string? value)
    {
        switch (field)
        {
            case "title":
                Title = value!;
                break;
            case "body":
                Details = value;
                break;
            case "status":
                Status = value!;
                break;
            case "priority":
                Priority = value!;
                break;
            case "due":
                Due = value;
                break;
            case "scheduled":
                Scheduled = value;
                break;
            case "recurrence":
                Recurrence = value;
                break;
            case "recurrenceAnchor":
                RecurrenceAnchor = value;
                break;
            case "deadline":
                Deadline = value;
                break;
            case "recurrenceBasis":
                RecurrenceBasis = value;
                break;
            case "sectionId":
                SectionId = value;
                break;
            case "projects":
                Projects = value!;
                break;
            case "contexts":
                Contexts = value!;
                break;
            case "tags":
                Tags = value!;
                break;
            case "blockedBy":
                Dependencies.Clear();
                using (var snapshot = JsonDocument.Parse(value!))
                {
                    var unsupported = snapshot.RootElement.GetProperty("unsupported");
                    _unsupportedDependencyList =
                        unsupported.ValueKind == JsonValueKind.Null ? null : unsupported.Clone();
                    _dependencyListReplaced = snapshot
                        .RootElement.GetProperty("replaced")
                        .GetBoolean();
                    foreach (var row in snapshot.RootElement.GetProperty("rows").EnumerateArray())
                        AddDependencyRow(DependencyEditorRow.Restore(row, DependencyChoices));
                }
                NotifyDependencyListChanged();
                break;
            case "completedDate":
                CompletedDate = value!;
                break;
            case "dateCreated":
                DateCreated = value!;
                break;
            case "completeInstances":
                CompleteInstances = value!;
                break;
            case "skippedInstances":
                SkippedInstances = value!;
                break;
            case "attachments":
                Attachments = value!;
                break;
            default:
                throw new InvalidOperationException($"Unknown editor buffer {field}.");
        }
    }

    private static string Scalar(TaskItem task, string key, string missing = "") =>
        task.Properties is JsonElement properties
        && properties.TryGetProperty(key, out var value)
        && value.ValueKind != JsonValueKind.Null
            ? value.ValueKind == JsonValueKind.String
                ? value.GetString()!
                : value.GetRawText()
            : missing;

    private static IEnumerable<DependencyEditorRow> DependencyRows(TaskItem task) =>
        task.Properties is JsonElement properties
        && properties.TryGetProperty("blockedBy", out var value)
        && value.ValueKind == JsonValueKind.Array
            ? value.EnumerateArray().Select(item => new DependencyEditorRow(item, []))
            : [];

    private static JsonElement? UnsupportedDependencyList(TaskItem task) =>
        task.Properties is JsonElement properties
        && properties.TryGetProperty("blockedBy", out var value)
        && value.ValueKind is not (JsonValueKind.Array or JsonValueKind.Null)
            ? value.Clone()
            : null;

    private string DependencyFingerprint() =>
        DependencyFingerprint(Dependencies, _unsupportedDependencyList, _dependencyListReplaced);

    private static string DependencyFingerprint(
        IEnumerable<DependencyEditorRow> rows,
        JsonElement? unsupported,
        bool replaced
    ) =>
        JsonSerializer.Serialize(
            new
            {
                rows = rows.Select(row => row.Snapshot()),
                unsupported,
                replaced,
            }
        );

    private static string List(TaskItem task, string key, string separator = ", ") =>
        task.Properties is JsonElement properties
        && properties.TryGetProperty(key, out var value)
        && value.ValueKind != JsonValueKind.Null
            ? value.ValueKind == JsonValueKind.Array
                ? string.Join(
                    separator,
                    value
                        .EnumerateArray()
                        .Select(item =>
                            item.ValueKind == JsonValueKind.String
                                ? item.GetString()
                                : item.GetRawText()
                        )
                )
                : value.ValueKind == JsonValueKind.String
                    ? value.GetString()!
                    : value.GetRawText()
            : "";
}

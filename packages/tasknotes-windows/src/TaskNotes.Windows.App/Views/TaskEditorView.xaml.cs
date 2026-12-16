using System.Globalization;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using TaskNotes.Windows.Host;
using TaskNotes.Windows.Presentation;
using Windows.Storage;
using Windows.Storage.Pickers;
using RepeatFrequency = TaskNotes.Windows.Host.RecurrenceFrequency;

namespace TaskNotes.Windows.App.Views
{
    /// <summary>Compiled 2-pane Task Detail drawer over the portable editor model.</summary>
    public sealed partial class TaskEditorView : UserControl
    {
        /// <summary>Identifies the portable view-model dependency property.</summary>
        public static readonly DependencyProperty ViewModelProperty = DependencyProperty.Register(
            nameof(ViewModel),
            typeof(TaskEditorViewModel),
            typeof(TaskEditorView),
            new PropertyMetadata(null)
        );

        private UiOperationQueue? _operations;
        private Func<Func<Task>, Task<bool>>? _execute;
        private Func<string, string, Task<bool>>? _confirm;
        private Action<string>? _showValidation;
        private Func<nint>? _windowHandleProvider;
        private bool _synchronizingControls;
        private readonly RecurrenceCodec _recurrenceEditor = RecurrenceCodec.Shared;
        private RecurrenceControlDraft? _recurrenceDraft;
        private RecurrenceOwner? _recurrenceOwner;
        private long _recurrenceRequest;
        private string? _pendingAttachmentName;
        private byte[]? _pendingAttachmentBytes;

        internal event RoutedEventHandler? CloseRequested;

        /// <summary>Initializes the compiled Task Detail view.</summary>
        public TaskEditorView()
        {
            InitializeComponent();
            EditorFields.IsEnabled = false;
        }

        /// <summary>Gets or sets portable editor state.</summary>
        public TaskEditorViewModel? ViewModel
        {
            get => GetValue(ViewModelProperty) is TaskEditorViewModel viewModel ? viewModel : null;
            set => SetValue(ViewModelProperty, value);
        }

        internal void Initialize(
            UiOperationQueue operations,
            Func<Func<Task>, Task<bool>> execute,
            Func<string, string, Task<bool>> confirm,
            Action<string> showValidation,
            Func<nint>? windowHandleProvider = null
        )
        {
            _operations = operations ?? throw new ArgumentNullException(nameof(operations));
            _execute = execute ?? throw new ArgumentNullException(nameof(execute));
            _confirm = confirm ?? throw new ArgumentNullException(nameof(confirm));
            _showValidation = showValidation
                ?? throw new ArgumentNullException(nameof(showValidation));
            _windowHandleProvider = windowHandleProvider;
        }

        internal void Load(TaskItem task)
        {
            RequireViewModel().Load(task);
            Visibility = Visibility.Visible;
            EditorFields.IsEnabled = true;
            EmptyInspector.Visibility = Visibility.Collapsed;
            DetailBodyGrid.Visibility = Visibility.Visible;
            SynchronizeControls();
        }

        internal void Refresh(TaskNotesState state)
        {
            TaskEditorViewModel viewModel = RequireViewModel();
            if (viewModel.IsDirty || viewModel.IsCommitting)
                return;
            if (viewModel.TaskId is not string taskId)
                return;
            TaskItem? current = state.AllTasks.SingleOrDefault(task =>
                string.Equals(task.Id, taskId, StringComparison.Ordinal)
                && task.ProfileId == viewModel.ProfileId
            );
            if (current is null)
                Clear();
            else
                Load(current);
        }

        internal void Clear()
        {
            _recurrenceRequest++;
            _recurrenceDraft = null;
            _recurrenceOwner = null;
            _pendingAttachmentName = null;
            _pendingAttachmentBytes = null;
            PendingAttachmentLabel.Text = string.Empty;
            RequireViewModel().Clear();
            EditorFields.IsEnabled = false;
            EmptyInspector.Visibility = Visibility.Visible;
            DetailBodyGrid.Visibility = Visibility.Collapsed;
        }

        internal async Task<bool> ConfirmDiscardAsync()
        {
            TaskEditorViewModel viewModel = RequireViewModel();
            if (await FlushAsync())
                return true;
            bool discard = await RequireConfirm()(
                "Discard unsaved edits?",
                viewModel.NeedsObservation
                        ? "The change was applied, but its result could not be observed. Refresh or check Settings."
                    : viewModel.RecoveryActionId is not null
                        ? "This change has an uncertain result. Review parked changes in Settings."
                    : "Your edits could not be saved. Cancel to keep editing, or Continue to discard."
            );
            if (discard)
                viewModel.Discard();
            return discard;
        }

        internal async Task<bool> FlushAsync()
        {
            TaskEditorViewModel viewModel = RequireViewModel();
            if (!viewModel.IsLoaded)
                return true;
            bool saved = false;
            Func<Func<Task>, Task<bool>> execute = _execute
                ?? throw new InvalidOperationException("Initialize the editor executor.");
            bool executed = await execute(async () => saved = await viewModel.SaveAsync());
            return executed
                && saved
                && !viewModel.IsDirty
                && !viewModel.NeedsObservation
                && viewModel.RecoveryActionId is null;
        }

        private void PreviousTask_Click(object sender, RoutedEventArgs args)
        {
            _ = sender;
            _ = args;
            NavigateSibling(-1);
        }

        private void NextTask_Click(object sender, RoutedEventArgs args)
        {
            _ = sender;
            _ = args;
            NavigateSibling(1);
        }

        private void NavigateSibling(int delta)
        {
            TaskEditorViewModel viewModel = RequireViewModel();
            if (viewModel.AdjacentVisibleTask(delta) is not TaskItem target)
                return;
            Run("navigate-detail-sibling", async () =>
            {
                if (await ConfirmDiscardAsync())
                    Load(target);
            });
        }

        private void Close_Click(object sender, RoutedEventArgs args) =>
            CloseRequested?.Invoke(sender, args);

        private void Field_Blur(object sender, RoutedEventArgs args)
        {
            _ = args;
            if (sender is FrameworkElement { Tag: string field })
                CommitField(field);
        }

        private void Title_KeyDown(object sender, KeyRoutedEventArgs args)
        {
            _ = sender;
            if (args.Key == global::Windows.System.VirtualKey.Enter)
            {
                args.Handled = true;
                CommitField("title");
            }
        }

        private void Control_SelectionChanged(object sender, SelectionChangedEventArgs args)
        {
            _ = args;
            if (sender is FrameworkElement { Tag: string field } && !_synchronizingControls)
                _ = DispatcherQueue.TryEnqueue(() => CommitField(field));
        }

        private void Project_SelectionChanged(object sender, SelectionChangedEventArgs args)
        {
            _ = sender;
            _ = args;
            if (_synchronizingControls || !RequireViewModel().IsLoaded)
                return;
            string selected = ProjectPicker.SelectedValue as string ?? string.Empty;
            RequireViewModel().Projects = selected;
            CommitField("projects");
        }

        private void CommitField(string field)
        {
            TaskEditorViewModel viewModel = RequireViewModel();
            if (!viewModel.IsLoaded || _synchronizingControls)
                return;
            Run("commit-editor-field", async () =>
            {
                if (!await viewModel.CommitFieldAsync(field))
                {
                    RequireValidation()(
                        viewModel.CommitError
                            ?? viewModel.ValidationError
                            ?? "This task edit needs attention before saving."
                    );
                }
                if (
                    field is "recurrence" or "due"
                    && ReferenceEquals(ViewModel, viewModel)
                    && viewModel.IsLoaded
                )
                    SynchronizeRecurrence();
            });
        }

        private void SubtaskToggle_Click(object sender, RoutedEventArgs args)
        {
            _ = args;
            if (sender is FrameworkElement { Tag: TaskItem subtask })
                Run("toggle-subtask", () => RequireViewModel().ToggleSubtaskAsync(subtask));
        }

        private void NewSubtask_KeyDown(object sender, KeyRoutedEventArgs args)
        {
            _ = sender;
            if (args.Key == global::Windows.System.VirtualKey.Enter)
            {
                args.Handled = true;
                SubmitSubtask();
            }
        }

        private void AddSubtask_Click(object sender, RoutedEventArgs args)
        {
            _ = sender;
            _ = args;
            SubmitSubtask();
        }

        private void SubmitSubtask()
        {
            string title = NewSubtaskBox.Text.Trim();
            if (title.Length == 0)
                return;
            NewSubtaskBox.Text = string.Empty;
            Run("add-subtask", async () => _ = await RequireViewModel().AddSubtaskAsync(title));
        }

        private void AttachFile_Click(object sender, RoutedEventArgs args)
        {
            _ = sender;
            _ = args;
            if (_windowHandleProvider is null)
                return;
            Run("pick-attachment", async () =>
            {
                FileOpenPicker picker = new();
                picker.FileTypeFilter.Add("*");
                WinRT.Interop.InitializeWithWindow.Initialize(picker, _windowHandleProvider());
                StorageFile? file = await picker.PickSingleFileAsync();
                if (file is null)
                    return;
                byte[] bytes = await File.ReadAllBytesAsync(file.Path);
                _pendingAttachmentName = file.Name;
                _pendingAttachmentBytes = bytes;
                PendingAttachmentLabel.Text = file.Name;
            });
        }

        private void AddComment_Click(object sender, RoutedEventArgs args)
        {
            _ = sender;
            _ = args;
            string body = NewCommentBox.Text.Trim();
            string? fileName = _pendingAttachmentName;
            byte[]? bytes = _pendingAttachmentBytes;
            if (body.Length == 0 && fileName is null)
                return;
            NewCommentBox.Text = string.Empty;
            _pendingAttachmentName = null;
            _pendingAttachmentBytes = null;
            PendingAttachmentLabel.Text = string.Empty;
            Run("add-comment", async () =>
                _ = await RequireViewModel().AddCommentAsync(body, fileName, bytes)
            );
        }

        private void DeleteComment_Click(object sender, RoutedEventArgs args)
        {
            _ = args;
            if (sender is FrameworkElement { Tag: string commentId })
                Run("delete-comment", () => RequireViewModel().DeleteCommentAsync(commentId));
        }

        private void OpenAttachment_Click(object sender, RoutedEventArgs args)
        {
            _ = args;
            if (
                sender is not FrameworkElement { Tag: FacetCommentItem comment }
                || !comment.HasAttachment
            )
                return;
            Run("open-attachment", async () =>
            {
                byte[] bytes = await RequireViewModel().DownloadAttachmentAsync(comment.Id);
                string safeName = Path.GetFileName(comment.FileName ?? "attachment.bin");
                string tempDir = Path.Combine(Path.GetTempPath(), "facet-attachments");
                _ = Directory.CreateDirectory(tempDir);
                string filePath = Path.Combine(tempDir, $"{comment.Id}-{safeName}");
                await File.WriteAllBytesAsync(filePath, bytes);
                StorageFile file = await StorageFile.GetFileFromPathAsync(filePath);
                _ = await global::Windows.System.Launcher.LaunchFileAsync(file);
            });
        }

        private void RemoveTags_Click(object sender, RoutedEventArgs args)
        {
            _ = args;
            if (sender is FrameworkElement { Tag: string token })
            {
                TaskEditorViewModel model = RequireViewModel();
                model.Tags = string.Join(
                    ", ",
                    model.TagsTokens.Where(value =>
                        !string.Equals(value, token, StringComparison.Ordinal)
                    )
                );
                CommitField("tags");
            }
        }

        private void Token_TextChanged(
            AutoSuggestBox sender,
            AutoSuggestBoxTextChangedEventArgs args
        )
        {
            if (
                args.Reason != AutoSuggestionBoxTextChangeReason.UserInput
                || _synchronizingControls
                || !RequireViewModel().IsLoaded
            )
                return;
            RequireViewModel().Tags = sender.Text;
            sender.ItemsSource = RequireViewModel().TokenSuggestions("tags", sender.Text);
        }

        private void Token_QuerySubmitted(
            AutoSuggestBox sender,
            AutoSuggestBoxQuerySubmittedEventArgs args
        )
        {
            if (!RequireViewModel().IsLoaded)
                return;
            string text = args.QueryText;
            if (args.ChosenSuggestion is string chosen)
            {
                string[] tokens = text.Split(',');
                text = string.Join(
                    ", ",
                    tokens
                        .SkipLast(1)
                        .Select(value => value.Trim())
                        .Append(chosen)
                        .Where(value => value.Length > 0)
                        .Distinct(StringComparer.Ordinal)
                );
            }
            sender.Text = text;
            RequireViewModel().Tags = text;
            CommitField("tags");
        }

        private void Date_Changed(
            CalendarDatePicker sender,
            CalendarDatePickerDateChangedEventArgs args
        )
        {
            _ = args;
            if (_synchronizingControls || !RequireViewModel().IsLoaded)
                return;
            string? value = sender.Date?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            string field = (string)sender.Tag;
            if (field == "due")
                RequireViewModel().Due = value;
            else if (field == "deadline")
                RequireViewModel().Deadline = value;
            CommitField(field);
        }

        private void SynchronizeControls()
        {
            _synchronizingControls = true;
            try
            {
                TaskEditorViewModel model = RequireViewModel();
                ProjectPicker.SelectedValue =
                    model.ProjectsTokens.Count > 0 ? model.ProjectsTokens[0] : null;
                DuePicker.Date = CivilDate(model.Due);
                DeadlinePicker.Date = CivilDate(model.Deadline);
                SynchronizeRecurrence();
            }
            finally
            {
                _synchronizingControls = false;
            }
        }

        private static DateTimeOffset? CivilDate(string? value) =>
            DateOnly.TryParseExact(
                value,
                "yyyy-MM-dd",
                CultureInfo.InvariantCulture,
                DateTimeStyles.None,
                out DateOnly date
            )
                ? new DateTimeOffset(date.ToDateTime(TimeOnly.MinValue, DateTimeKind.Local))
                : null;

        private sealed record RecurrenceOwner(
            TaskEditorViewModel Model,
            string? TaskId,
            string? Rule,
            string? Due
        );

        private void SynchronizeRecurrence()
        {
            TaskEditorViewModel model = RequireViewModel();
            RecurrenceOwner owner = new(model, model.TaskId, model.Recurrence, model.Due);
            long request = ++_recurrenceRequest;
            _recurrenceDraft = null;
            _recurrenceOwner = null;
            RecurrenceControls.IsEnabled = false;
            Run("project-recurrence-controls", async () =>
            {
                RecurrenceProjection projection = await _recurrenceEditor.ProjectAsync(
                    owner.Rule ?? string.Empty,
                    owner.Due,
                    string.Empty,
                    DateOnly
                        .FromDateTime(DateTime.Now)
                        .ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
                );
                if (request != _recurrenceRequest || !MatchesOwner(owner))
                    return;
                RecurrenceControlDraft draft = RecurrenceControlDraft.FromProjection(
                    owner.Rule,
                    projection
                );
                _recurrenceDraft = draft;
                _recurrenceOwner = owner;
                _synchronizingControls = true;
                try
                {
                    RecurrenceFrequency.SelectedItem = draft.CanEdit
                        ? RecurrenceFrequency
                            .Items.OfType<ComboBoxItem>()
                            .Single(item =>
                                item.Tag is string tag
                                && string.Equals(
                                    tag,
                                    FrequencyTag(draft.Frequency),
                                    StringComparison.Ordinal
                                )
                            )
                        : null;
                    RecurrenceInterval.Value = draft.CanEdit ? draft.Interval : 1;
                    foreach (CheckBox day in RecurrenceDays.Children.OfType<CheckBox>())
                        day.IsChecked = draft.Days.Contains(WeekdayChoice((string)day.Tag));
                    RecurrenceControls.IsEnabled = draft.CanEdit;
                }
                finally
                {
                    _synchronizingControls = false;
                }
            });
        }

        private bool MatchesOwner(RecurrenceOwner owner) =>
            ReferenceEquals(ViewModel, owner.Model)
            && owner.Model.IsLoaded
            && owner.Model.TaskId == owner.TaskId
            && owner.Model.Recurrence == owner.Rule
            && owner.Model.Due == owner.Due;

        private static string FrequencyTag(RepeatFrequency? frequency) =>
            frequency switch
            {
                null => "NONE",
                RepeatFrequency.Daily => "DAILY",
                RepeatFrequency.Weekly => "WEEKLY",
                RepeatFrequency.Monthly => "MONTHLY",
                RepeatFrequency.Yearly => "YEARLY",
                _ => throw new ArgumentOutOfRangeException(nameof(frequency)),
            };

        private static RepeatFrequency? FrequencyChoice(string tag) =>
            tag switch
            {
                "NONE" => null,
                "DAILY" => RepeatFrequency.Daily,
                "WEEKLY" => RepeatFrequency.Weekly,
                "MONTHLY" => RepeatFrequency.Monthly,
                "YEARLY" => RepeatFrequency.Yearly,
                _ => throw new ArgumentOutOfRangeException(nameof(tag)),
            };

        private static DayOfWeek WeekdayChoice(string tag) =>
            tag switch
            {
                "MO" => DayOfWeek.Monday,
                "TU" => DayOfWeek.Tuesday,
                "WE" => DayOfWeek.Wednesday,
                "TH" => DayOfWeek.Thursday,
                "FR" => DayOfWeek.Friday,
                "SA" => DayOfWeek.Saturday,
                "SU" => DayOfWeek.Sunday,
                _ => throw new ArgumentOutOfRangeException(nameof(tag)),
            };

        private void RecurrenceApply_Click(object sender, RoutedEventArgs args)
        {
            _ = sender;
            _ = args;
            if (
                _recurrenceDraft is not { } draft
                || _recurrenceOwner is not { } owner
                || !MatchesOwner(owner)
                || !draft.CanEdit
                || RecurrenceFrequency.SelectedItem is not ComboBoxItem { Tag: string tag }
            )
                return;

            RepeatFrequency? frequency = FrequencyChoice(tag);
            double interval = RecurrenceInterval.Value;
            DayOfWeek[] days =
                frequency == RepeatFrequency.Weekly
                    ? RecurrenceDays
                        .Children.OfType<CheckBox>()
                        .Where(day => day.IsChecked == true)
                        .Select(day => WeekdayChoice((string)day.Tag))
                        .ToArray()
                    : [];
            long request = ++_recurrenceRequest;
            RecurrenceControls.IsEnabled = false;
            Run("apply-recurrence-controls", async () =>
            {
                try
                {
                    string? rule = await draft.ApplyAsync(
                        _recurrenceEditor,
                        frequency,
                        interval,
                        days
                    );
                    if (request != _recurrenceRequest || !MatchesOwner(owner))
                        return;
                    owner.Model.Recurrence = rule;
                    _ = await owner.Model.CommitFieldAsync("recurrence");
                }
                finally
                {
                    if (request == _recurrenceRequest && owner.Model.IsLoaded)
                        SynchronizeRecurrence();
                }
            });
        }

        private void Save_Click(object sender, RoutedEventArgs eventArgs)
        {
            _ = sender;
            _ = eventArgs;
            TaskEditorViewModel viewModel = RequireViewModel();
            if (!viewModel.IsLoaded)
                return;
            Run("save-editor", async () =>
            {
                if (!await viewModel.SaveAsync())
                {
                    RequireValidation()(
                        viewModel.ValidationError ?? "Task validation failed without a message."
                    );
                }
            });
        }

        private void Delete_Click(object sender, RoutedEventArgs eventArgs)
        {
            _ = sender;
            _ = eventArgs;
            TaskEditorViewModel viewModel = RequireViewModel();
            if (!viewModel.IsLoaded)
                return;
            Run("delete-editor-task", async () =>
            {
                string? task = viewModel.TaskId;
                if (!await FlushAsync())
                    return;
                if (await RequireConfirm()("Delete task?", $"Delete '{viewModel.Title}'?"))
                {
                    if (viewModel.TaskId != task)
                        return;
                    await viewModel.DeleteAsync();
                    Clear();
                }
            });
        }

        private void Run(string operationName, Func<Task> operation)
        {
            UiOperationQueue operations = _operations
                ?? throw new InvalidOperationException("Initialize the editor operation queue.");
            Func<Func<Task>, Task<bool>> execute = _execute
                ?? throw new InvalidOperationException("Initialize the editor executor.");
            operations.Run(operationName, async () =>
            {
                _ = await execute(operation);
            });
        }

        private Func<string, string, Task<bool>> RequireConfirm() =>
            _confirm
            ?? throw new InvalidOperationException("Initialize the editor dialog service.");

        private Action<string> RequireValidation() =>
            _showValidation
            ?? throw new InvalidOperationException("Initialize the editor validation surface.");

        private TaskEditorViewModel RequireViewModel() =>
            ViewModel ?? throw new InvalidOperationException("Attach the task editor view model.");
    }
}

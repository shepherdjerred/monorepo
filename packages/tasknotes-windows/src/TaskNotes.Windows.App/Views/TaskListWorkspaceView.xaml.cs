using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation.Peers;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Animation;
using TaskNotes.Windows.Host;
using TaskNotes.Windows.Presentation;
using Windows.UI.ViewManagement;

namespace TaskNotes.Windows.App.Views;

/// <summary>Native Todoist-meets-Fluent editorial task list, unified Display menu, contextual bulk bar, and 2-pane Task Detail.</summary>
public sealed partial class TaskListWorkspaceView : UserControl
{
    /// <summary>Shell presentation dependency.</summary>
    public static readonly DependencyProperty ViewModelProperty = DependencyProperty.Register(
        nameof(ViewModel),
        typeof(ShellViewModel),
        typeof(TaskListWorkspaceView),
        new PropertyMetadata(null)
    );

    /// <summary>Task detail presentation dependency.</summary>
    public static readonly DependencyProperty EditorViewModelProperty = DependencyProperty.Register(
        nameof(EditorViewModel),
        typeof(TaskEditorViewModel),
        typeof(TaskListWorkspaceView),
        new PropertyMetadata(null)
    );

    /// <summary>Inline compose owns its own draft, independent from the floating Quick Add window.</summary>
    public static readonly DependencyProperty QuickAddViewModelProperty =
        DependencyProperty.Register(
            nameof(QuickAddViewModel),
            typeof(QuickAddViewModel),
            typeof(TaskListWorkspaceView),
            new PropertyMetadata(null)
        );

    private readonly HashSet<string> _selection = new(StringComparer.Ordinal);
    private readonly PresentationTokens _tokens = PresentationTokens.Bundled();
    private TaskListQuery _query = TaskListQuery.Today;
    private bool _restoringSelection;
    private string[] _previousVisibleTaskIds = [];
    private string? _focusedTaskId;
    private string? _pendingRemovedTaskId;

    /// <summary>Initialize the compiled native surface.</summary>
    public TaskListWorkspaceView()
    {
        InitializeComponent();
        SyncListTransitions();
        Composer.SubmitRequested += InlineAdd_Click;
        Composer.CancelRequested += CollapseInlineComposer_Click;
        InspectorPane.CloseRequested += (_, _) => InspectorVisible = false;
    }

    /// <summary>Portable shell.</summary>
    public ShellViewModel? ViewModel
    {
        get => GetValue(ViewModelProperty) as ShellViewModel;
        set => SetValue(ViewModelProperty, value);
    }

    /// <summary>Portable editor.</summary>
    public TaskEditorViewModel? EditorViewModel
    {
        get => GetValue(EditorViewModelProperty) as TaskEditorViewModel;
        set => SetValue(EditorViewModelProperty, value);
    }

    /// <summary>Independent contextual capture draft.</summary>
    public QuickAddViewModel? QuickAddViewModel
    {
        get => GetValue(QuickAddViewModelProperty) as QuickAddViewModel;
        set => SetValue(QuickAddViewModelProperty, value);
    }

    internal event RoutedEventHandler? RefreshRequested;
    internal event Action<string>? SearchChanged;
    internal event Action<string>? SearchSubmitted;
    internal event Action<string>? SortChanged;
    internal event Action<string>? GroupChanged;
    internal event Action<TaskListQuery>? QueryChanged;
    internal event RoutedEventHandler? SaveViewRequested;
    internal event RoutedEventHandler? InlineAddRequested;
    internal event RoutedEventHandler? CompleteSelectedRequested;
    internal event RoutedEventHandler? ScheduleSelectedRequested;
    internal event RoutedEventHandler? MoveSelectedRequested;
    internal event RoutedEventHandler? PrioritizeSelectedRequested;
    internal event RoutedEventHandler? DeleteSelectedRequested;
    internal event RoutedEventHandler? UndoRequested;
    internal event RoutedEventHandler? CompletionRequested;
    internal event RoutedEventHandler? EditTaskRequested;
    internal event RoutedEventHandler? ScheduleTaskRequested;
    internal event RoutedEventHandler? MoveTaskRequested;
    internal event RoutedEventHandler? DeleteTaskRequested;
    internal event Action<string>? RescheduleOverdueRequested;
    internal event Action<string>? UpcomingDaySelected;
    internal event RoutedEventHandler? SwitchToBoardRequested;
    internal event RoutedEventHandler? AddSectionRequested;
    internal event Action<TaskItem>? TaskInvoked;

    internal TaskEditorView Editor => InspectorPane;
    internal QuickAddView Composer => InlineComposer;
    internal string? FocusedTaskId => _focusedTaskId;

    internal string SearchText
    {
        get => SearchBox.Text;
        set => SearchBox.Text = value;
    }

    internal bool InspectorVisible
    {
        get => InspectorPane.Visibility == Visibility.Visible;
        set
        {
            InspectorPane.Visibility = value ? Visibility.Visible : Visibility.Collapsed;
            UpdatePaneLayout();
        }
    }

    internal void SetDestination(string title, string subtitle)
    {
        DestinationTitle.Text = title;
        ToolTipService.SetToolTip(DestinationTitle, subtitle);
        _selection.Clear();
        _previousVisibleTaskIds = [];
        _focusedTaskId = null;
        _pendingRemovedTaskId = null;
        BulkActionBar.Visibility = Visibility.Collapsed;
        UpdateContextualBanners();
    }

    internal void TrackPendingRemoval(string taskId)
    {
        if (string.IsNullOrEmpty(taskId))
            return;
        _pendingRemovedTaskId = taskId;
        if (_previousVisibleTaskIds.Length == 0 && ViewModel is not null)
            _previousVisibleTaskIds = ViewModel.VisibleTasks.Select(task => task.Id).ToArray();
    }

    internal void SetQueryControls(TaskListQuery query)
    {
        _query = query;
        UpdateContextualBanners();
    }

    internal void SetStatus(string message, PresentationStatusSeverity severity, bool canUndo)
    {
        _ = canUndo;
        StatusText.Text = message;
        ToolTipService.SetToolTip(SyncDotButton, message);
        UpdateSyncDotBrush(severity);
        StatusBar.IsOpen =
            severity is PresentationStatusSeverity.Error or PresentationStatusSeverity.Warning
            || (
                severity == PresentationStatusSeverity.Information
                && ViewModel?.State.SyncState == TaskNotesSyncState.Unconfigured
            );
        StatusBar.Severity = severity switch
        {
            PresentationStatusSeverity.Error => InfoBarSeverity.Error,
            PresentationStatusSeverity.Warning => InfoBarSeverity.Warning,
            PresentationStatusSeverity.Success => InfoBarSeverity.Success,
            PresentationStatusSeverity.Information => InfoBarSeverity.Informational,
            _ => throw new InvalidOperationException($"Unknown presentation severity {severity}."),
        };
        EmptyState.Visibility =
            ViewModel?.VisibleTasks.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        UpdateContextualBanners();
        SyncListTransitions();
        PreserveFocusOnRowRemoval();
        _ = DispatcherQueue.TryEnqueue(RestoreSelection);
        RaiseLiveRegionChanged(StatusText);
    }

    private void UpdateSyncDotBrush(PresentationStatusSeverity severity)
    {
        string key = severity switch
        {
            PresentationStatusSeverity.Success => "FacetSemanticSuccessBrush",
            PresentationStatusSeverity.Warning => "FacetSemanticWarningBrush",
            PresentationStatusSeverity.Error => "FacetSemanticErrorBrush",
            _ => "FacetBrandBrush",
        };
        if (
            Application.Current?.Resources.TryGetValue(key, out object? resource) == true
            && resource is Brush brush
        )
        {
            SyncStatusDot.Fill = brush;
        }
    }

    private void UpdateContextualBanners()
    {
        if (ViewModel is null)
            return;
        OverdueBar.Visibility =
            ViewModel.IsTodayView && ViewModel.HasOverdueTasks
                ? Visibility.Visible
                : Visibility.Collapsed;
        UpcomingWeekStrip.Visibility = ViewModel.IsUpcomingView
            ? Visibility.Visible
            : Visibility.Collapsed;
    }

    private void PreserveFocusOnRowRemoval()
    {
        string[] currentIds = ViewModel?.VisibleTasks.Select(task => task.Id).ToArray() ?? [];
        string? candidate = _pendingRemovedTaskId ?? _focusedTaskId;
        if (
            candidate is not null
            && _previousVisibleTaskIds.Length > 0
            && _previousVisibleTaskIds.Contains(candidate, StringComparer.Ordinal)
            && !currentIds.Contains(candidate, StringComparison.Ordinal)
        )
        {
            string? focusTargetId = ShellViewModel.SelectFocusTargetAfterRemoval(
                _previousVisibleTaskIds,
                currentIds,
                candidate
            );
            _pendingRemovedTaskId = null;
            _focusedTaskId = focusTargetId;
            _ = DispatcherQueue.TryEnqueue(() => FocusTaskRow(focusTargetId));
        }
        else if (
            _pendingRemovedTaskId is not null
            && !currentIds.Contains(_pendingRemovedTaskId, StringComparison.Ordinal)
        )
        {
            _pendingRemovedTaskId = null;
        }
        _previousVisibleTaskIds = currentIds;
    }

    private void FocusTaskRow(string? taskId)
    {
        if (taskId is null)
        {
            _ = InlineGhostAddButton.Focus(FocusState.Programmatic);
            return;
        }
        TaskRowPresentation? target = TaskList
            .Items.OfType<TaskRowPresentation>()
            .FirstOrDefault(row => string.Equals(row.Task.Id, taskId, StringComparison.Ordinal));
        if (target is null)
            return;
        TaskList.ScrollIntoView(target);
        if (TaskList.ContainerFromItem(target) is Control container)
            _ = container.Focus(FocusState.Programmatic);
    }

    internal void ShowError(string message)
    {
        StatusText.Text = message;
        StatusBar.IsOpen = true;
        StatusBar.Severity = InfoBarSeverity.Error;
        RaiseLiveRegionChanged(StatusText);
    }

    internal void SetSavedNotice(FacetSavedNotice? notice, string? maintenance)
    {
        _savedWarnings = notice?.Messages ?? [];
        _savedMaintenance = maintenance;
        RenderOutcomeNotice();
    }

    internal void FocusSearch(FocusState state) => _ = SearchBox.Focus(state);

    internal TaskItem[] SelectedTaskRows() =>
        TaskList.SelectedItems.OfType<TaskRowPresentation>().Select(row => row.Task).ToArray();

    internal void OpenInlineComposer(string? prefill = null)
    {
        InlineGhostAddButton.Visibility = Visibility.Collapsed;
        InlineComposerContainer.Visibility = Visibility.Visible;
        if (
            !string.IsNullOrEmpty(prefill)
            && QuickAddViewModel is not null
            && !QuickAddViewModel.HasDraft
        )
            QuickAddViewModel.Input = prefill;
        InlineComposer.FocusInput();
    }

    private void ExpandInlineComposer_Click(object sender, RoutedEventArgs args)
    {
        _ = sender;
        _ = args;
        OpenInlineComposer();
    }

    private void CollapseInlineComposer_Click(object sender, RoutedEventArgs args)
    {
        _ = sender;
        _ = args;
        InlineComposerContainer.Visibility = Visibility.Collapsed;
        InlineGhostAddButton.Visibility = Visibility.Visible;
    }

    private void GroupAddTask_Click(object sender, RoutedEventArgs args)
    {
        _ = args;
        string? groupKey = (sender as FrameworkElement)?.Tag as string;
        string? prefill =
            groupKey is not null && groupKey.StartsWith("upcoming.", StringComparison.Ordinal)
                ? $" {groupKey[9..]}"
                : null;
        OpenInlineComposer(prefill);
    }

    private void TaskList_SelectionChanged(object sender, SelectionChangedEventArgs args)
    {
        _ = sender;
        if (!_restoringSelection)
        {
            foreach (TaskRowPresentation row in args.AddedItems.OfType<TaskRowPresentation>())
                _selection.Add(RowKey(row.Task));
            foreach (TaskRowPresentation row in args.RemovedItems.OfType<TaskRowPresentation>())
            {
                if (TaskList.Items.Contains(row))
                    _selection.Remove(RowKey(row.Task));
            }
        }
        int selectedCount = TaskList.SelectedItems.Count;
        BulkActionBar.Visibility = selectedCount > 0 ? Visibility.Visible : Visibility.Collapsed;
        BulkCountText.Text = $"{selectedCount} selected";
    }

    private void ClearSelection_Click(object sender, RoutedEventArgs args)
    {
        _ = sender;
        _ = args;
        _selection.Clear();
        TaskList.SelectedItems.Clear();
        BulkActionBar.Visibility = Visibility.Collapsed;
    }

    private void RestoreSelection()
    {
        _restoringSelection = true;
        try
        {
            TaskRowPresentation[] rows = TaskList.Items.OfType<TaskRowPresentation>().ToArray();
            _selection.IntersectWith(rows.Select(row => RowKey(row.Task)));
            foreach (
                TaskRowPresentation row in rows.Where(row => _selection.Contains(RowKey(row.Task)))
            )
            {
                if (!TaskList.SelectedItems.Contains(row))
                    TaskList.SelectedItems.Add(row);
            }
            int selectedCount = TaskList.SelectedItems.Count;
            BulkActionBar.Visibility =
                selectedCount > 0 ? Visibility.Visible : Visibility.Collapsed;
            BulkCountText.Text = $"{selectedCount} selected";
        }
        finally
        {
            _restoringSelection = false;
        }
    }

    private static string RowKey(TaskItem task) => TaskRowPresentation.ComputeRowKey(task);

    private void TaskList_ItemClick(object sender, ItemClickEventArgs args)
    {
        _ = sender;
        if (args.ClickedItem is TaskRowPresentation row)
            TaskInvoked?.Invoke(row.Task);
    }

    private void DisplayMenu_Opening(object sender, object args)
    {
        _ = sender;
        _ = args;
        DisplayMenu.Items.Clear();
        if (ViewModel is not { } model)
            return;

        if (model.IsProjectView)
        {
            MenuFlyoutItem boardItem = new() { Text = "Switch to Board layout" };
            boardItem.Click += (s, e) => SwitchToBoardRequested?.Invoke(s, e);
            DisplayMenu.Items.Add(boardItem);

            MenuFlyoutItem addSectionItem = new() { Text = "Add section…" };
            addSectionItem.Click += (s, e) => AddSectionRequested?.Invoke(s, e);
            DisplayMenu.Items.Add(addSectionItem);
            DisplayMenu.Items.Add(new MenuFlyoutSeparator());
        }

        MenuFlyoutSubItem groupSub = new() { Text = "Grouping" };
        foreach (
            (string Tag, string Label) option in new[]
            {
                ("None", "Default"),
                ("Section", "Section"),
                ("Date", "Due date"),
                ("Priority", "Priority"),
                ("Project", "Project"),
            }
        )
        {
            RadioMenuFlyoutItem item = new()
            {
                GroupName = "DisplayGroup",
                Text = option.Label,
                IsChecked = _query.Group.ToString() == option.Tag,
            };
            string tag = option.Tag;
            item.Click += (_, _) => GroupChanged?.Invoke(tag);
            groupSub.Items.Add(item);
        }
        DisplayMenu.Items.Add(groupSub);

        MenuFlyoutSubItem sortSub = new() { Text = "Sorting" };
        foreach (
            (string Tag, string Label) option in new[]
            {
                ("AsSynchronized", "Manual"),
                ("DueDate", "Due date"),
                ("Priority", "Priority"),
                ("Title", "Name"),
            }
        )
        {
            RadioMenuFlyoutItem item = new()
            {
                GroupName = "DisplaySort",
                Text = option.Label,
                IsChecked = _query.Sort.ToString() == option.Tag,
            };
            string tag = option.Tag;
            item.Click += (_, _) => SortChanged?.Invoke(tag);
            sortSub.Items.Add(item);
        }
        sortSub.Items.Add(new MenuFlyoutSeparator());
        ToggleMenuFlyoutItem descItem = new()
        {
            Text = "Descending",
            IsChecked = _query.Descending,
        };
        descItem.Click += (_, _) =>
            QueryChanged?.Invoke(_query with { Descending = descItem.IsChecked });
        sortSub.Items.Add(descItem);
        DisplayMenu.Items.Add(sortSub);

        ToggleMenuFlyoutItem showCompleted = new()
        {
            Text = "Show completed tasks",
            IsChecked = _query.ShowCompleted,
        };
        showCompleted.Click += (_, _) =>
            QueryChanged?.Invoke(_query with { ShowCompleted = showCompleted.IsChecked });
        DisplayMenu.Items.Add(showCompleted);

        DisplayMenu.Items.Add(new MenuFlyoutSeparator());
        AddFilterSubmenu("Priority", model.State.PriorityChoices, _query.Priorities, values =>
            _query with
            {
                Priorities = values,
            }
        );
        AddFilterSubmenu(
            "Labels",
            model.State.Tags.Select(value => new WorkflowChoice(value, value)),
            _query.Tags,
            values => _query with { Tags = values }
        );
        ToggleMenuFlyoutItem noDue = new()
        {
            Text = "Without a due date",
            IsChecked = _query.HasNoDueDate,
        };
        noDue.Click += (_, _) =>
            QueryChanged?.Invoke(_query with { HasNoDueDate = noDue.IsChecked });
        DisplayMenu.Items.Add(noDue);

        DisplayMenu.Items.Add(new MenuFlyoutSeparator());
        MenuFlyoutItem saveFilter = new() { Text = "Save current view as filter…" };
        saveFilter.Click += (s, e) => SaveViewRequested?.Invoke(s, e);
        DisplayMenu.Items.Add(saveFilter);

        MenuFlyoutItem clear = new() { Text = "Reset display & filters" };
        clear.Click += (_, _) =>
            QueryChanged?.Invoke(
                _query with
                {
                    Statuses = [],
                    Priorities = [],
                    Projects = [],
                    Contexts = [],
                    Tags = [],
                    HasNoDueDate = false,
                    ShowCompleted = false,
                    Sort = TaskSortChoice.AsSynchronized,
                    Descending = false,
                    Group = TaskGroupChoice.None,
                }
            );
        DisplayMenu.Items.Add(clear);
    }

    private void AddFilterSubmenu(
        string label,
        IEnumerable<WorkflowChoice> choices,
        IReadOnlyList<string> selected,
        Func<IReadOnlyList<string>, TaskListQuery> update
    )
    {
        MenuFlyoutSubItem submenu = new() { Text = label };
        foreach (WorkflowChoice choice in choices)
        {
            ToggleMenuFlyoutItem item = new()
            {
                Text = choice.Label,
                IsChecked = selected.Contains(choice.Value, StringComparer.Ordinal),
            };
            item.Click += (_, _) =>
                QueryChanged?.Invoke(
                    update(
                        item.IsChecked
                            ? [.. selected, choice.Value]
                            : selected.Where(value => value != choice.Value).ToArray()
                    )
                );
            submenu.Items.Add(item);
        }
        if (submenu.Items.Count > 0)
            DisplayMenu.Items.Add(submenu);
    }

    private void Workspace_SizeChanged(object sender, SizeChangedEventArgs args)
    {
        _ = sender;
        _ = args;
        UpdatePaneLayout();
    }

    private void UpdatePaneLayout()
    {
        double idealWidth = Math.Max(560, _tokens.Number("desktop", "inspector", "ideal") * 1.6);
        bool narrow = ActualWidth < idealWidth + 360;
        InspectorPane.Width = Math.Min(idealWidth, Math.Max(0, ActualWidth));
        Grid.SetColumn(InspectorPane, narrow ? 0 : 1);
        Grid.SetColumnSpan(InspectorPane, narrow ? 2 : 1);
        InspectorPane.HorizontalAlignment = HorizontalAlignment.Right;
        InspectorColumn.Width = narrow ? new GridLength(0) : GridLength.Auto;
    }

    private void Row_PointerEntered(object sender, PointerRoutedEventArgs args)
    {
        _ = args;
        SetRowActions((Grid)sender, true);
    }

    private void Row_PointerExited(object sender, PointerRoutedEventArgs args)
    {
        _ = args;
        Grid row = (Grid)sender;
        if (!ContainsFocus(row))
            SetRowActions(row, false);
    }

    private void Row_GotFocus(object sender, RoutedEventArgs args)
    {
        _ = args;
        Grid row = (Grid)sender;
        if (row.DataContext is TaskRowPresentation presentation)
            _focusedTaskId = presentation.Task.Id;
        SetRowActions(row, true);
    }

    private void Row_LostFocus(object sender, RoutedEventArgs args)
    {
        _ = args;
        Grid row = (Grid)sender;
        if (!ContainsFocus(row))
            SetRowActions(row, false);
    }

    private bool ContainsFocus(Grid row)
    {
        DependencyObject? focused = FocusManager.GetFocusedElement(XamlRoot) as DependencyObject;
        while (focused is not null)
        {
            if (ReferenceEquals(focused, row))
                return true;
            focused = VisualTreeHelper.GetParent(focused);
        }
        return false;
    }

    private void SetRowActions(Grid row, bool visible)
    {
        if (row.FindName("RowActions") is not FrameworkElement actions)
            return;
        if (!new UISettings().AnimationsEnabled)
        {
            actions.Opacity = visible ? 1 : 0;
            return;
        }
        DoubleAnimation animation = new()
        {
            To = visible ? 1 : 0,
            Duration = TimeSpan.FromMilliseconds(_tokens.Number("motion", "milliseconds", "hover")),
        };
        Storyboard.SetTarget(animation, actions);
        Storyboard.SetTargetProperty(animation, "Opacity");
        Storyboard storyboard = new();
        storyboard.Children.Add(animation);
        storyboard.Begin();
    }

    private void Refresh_Click(object sender, RoutedEventArgs args) =>
        RefreshRequested?.Invoke(sender, args);

    private void SearchBox_TextChanged(
        AutoSuggestBox sender,
        AutoSuggestBoxTextChangedEventArgs args
    )
    {
        if (args.Reason == AutoSuggestionBoxTextChangeReason.UserInput)
            SearchChanged?.Invoke(sender.Text);
    }

    private void SearchBox_QuerySubmitted(
        AutoSuggestBox sender,
        AutoSuggestBoxQuerySubmittedEventArgs args
    )
    {
        _ = args;
        SearchSubmitted?.Invoke(sender.Text);
    }

    private void InlineAdd_Click(object sender, RoutedEventArgs args) =>
        InlineAddRequested?.Invoke(sender, args);

    private void CompleteSelected_Click(object sender, RoutedEventArgs args) =>
        CompleteSelectedRequested?.Invoke(sender, args);

    private void ScheduleSelected_Click(object sender, RoutedEventArgs args) =>
        ScheduleSelectedRequested?.Invoke(sender, args);

    private void MoveSelected_Click(object sender, RoutedEventArgs args) =>
        MoveSelectedRequested?.Invoke(sender, args);

    private void PrioritizeSelected_Click(object sender, RoutedEventArgs args) =>
        PrioritizeSelectedRequested?.Invoke(sender, args);

    private void DeleteSelected_Click(object sender, RoutedEventArgs args) =>
        DeleteSelectedRequested?.Invoke(sender, args);

    private void Undo_Click(object sender, RoutedEventArgs args) =>
        UndoRequested?.Invoke(sender, args);

    private void Completion_Click(object sender, RoutedEventArgs args) =>
        CompletionRequested?.Invoke(sender, args);

    private void EditTask_Click(object sender, RoutedEventArgs args) =>
        EditTaskRequested?.Invoke(sender, args);

    private void ScheduleTask_Click(object sender, RoutedEventArgs args) =>
        ScheduleTaskRequested?.Invoke(sender, args);

    private void MoveTask_Click(object sender, RoutedEventArgs args) =>
        MoveTaskRequested?.Invoke(sender, args);

    private void DeleteTask_Click(object sender, RoutedEventArgs args) =>
        DeleteTaskRequested?.Invoke(sender, args);

    private void RescheduleOverduePreset_Click(object sender, RoutedEventArgs args)
    {
        _ = args;
        if (sender is FrameworkElement { Tag: string preset })
            RescheduleOverdueRequested?.Invoke(preset);
    }

    private void UpcomingDayChip_Click(object sender, RoutedEventArgs args)
    {
        _ = args;
        if (sender is FrameworkElement { Tag: string civilDate })
            UpcomingDaySelected?.Invoke(civilDate);
    }

    private static void RaiseLiveRegionChanged(FrameworkElement element)
    {
        FrameworkElementAutomationPeer peer =
            FrameworkElementAutomationPeer.FromElement(element) as FrameworkElementAutomationPeer
            ?? new FrameworkElementAutomationPeer(element);
        peer.RaiseAutomationEvent(AutomationEvents.LiveRegionChanged);
    }
}

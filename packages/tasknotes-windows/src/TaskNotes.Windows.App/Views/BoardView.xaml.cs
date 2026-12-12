using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using TaskNotes.Windows.Host;
using TaskNotes.Windows.Presentation;
using Windows.ApplicationModel.DataTransfer;

namespace TaskNotes.Windows.App.Views
{
    /// <summary>Native Kanban board (project sections or global priority) over the portable shell view model.</summary>
    public sealed partial class BoardView : UserControl
    {
        /// <summary>Identifies the portable view-model dependency property.</summary>
        public static readonly DependencyProperty ViewModelProperty = DependencyProperty.Register(
            nameof(ViewModel),
            typeof(ShellViewModel),
            typeof(BoardView),
            new PropertyMetadata(null)
        );

        private UiOperationQueue? _operations;
        private Func<Func<Task>, Task<bool>>? _execute;
        private TaskItem? _draggedTask;

        internal event Action<TaskItem>? TaskInvoked;
        internal event Action<TaskItem, bool>? CompletionToggled;
        internal event RoutedEventHandler? AddSectionRequested;
        internal event RoutedEventHandler? SwitchToListRequested;

        /// <summary>Initializes the compiled board view.</summary>
        public BoardView()
        {
            InitializeComponent();
        }

        /// <summary>Gets or sets the portable board state.</summary>
        public ShellViewModel? ViewModel
        {
            get => GetValue(ViewModelProperty) is ShellViewModel viewModel ? viewModel : null;
            set => SetValue(ViewModelProperty, value);
        }

        internal void Initialize(UiOperationQueue operations, Func<Func<Task>, Task<bool>> execute)
        {
            _operations = operations ?? throw new ArgumentNullException(nameof(operations));
            _execute = execute ?? throw new ArgumentNullException(nameof(execute));
        }

        private void Refresh_Click(object sender, RoutedEventArgs eventArgs)
        {
            _ = sender;
            _ = eventArgs;
            Run("refresh-board", () => RequireViewModel().RefreshCommand.ExecuteAsync(null));
        }

        private void AddSection_Click(object sender, RoutedEventArgs args) =>
            AddSectionRequested?.Invoke(sender, args);

        private void ListLayout_Click(object sender, RoutedEventArgs args) =>
            SwitchToListRequested?.Invoke(sender, args);

        private void BoardCard_Click(object sender, ItemClickEventArgs args)
        {
            _ = sender;
            if (args.ClickedItem is TaskItem task)
                TaskInvoked?.Invoke(task);
        }

        private void BoardCompletion_Click(object sender, RoutedEventArgs args)
        {
            _ = args;
            if (sender is CheckBox { Tag: TaskItem task } checkbox)
                CompletionToggled?.Invoke(task, checkbox.IsChecked == true);
        }

        private void Board_DragItemsStarting(object sender, DragItemsStartingEventArgs eventArgs)
        {
            _ = sender;
            _draggedTask = null;
            if (eventArgs.Items.FirstOrDefault() is TaskItem task)
            {
                _draggedTask = task;
                eventArgs.Data.SetText(task.Id);
                eventArgs.Data.RequestedOperation = DataPackageOperation.Move;
            }
        }

        private void Board_DragItemsCompleted(object sender, DragItemsCompletedEventArgs eventArgs)
        {
            _ = sender;
            _ = eventArgs;
            _draggedTask = null;
        }

        private void Board_DragOver(object sender, DragEventArgs eventArgs)
        {
            if (sender is not ListView listView)
                return;
            eventArgs.AcceptedOperation = DataPackageOperation.Move;
            if (eventArgs.DragUIOverride is not null)
            {
                string label = Microsoft.UI.Xaml.Automation.AutomationProperties.GetName(listView);
                eventArgs.DragUIOverride.Caption = string.IsNullOrWhiteSpace(label)
                    ? "Move here"
                    : $"Move to {label}";
                eventArgs.DragUIOverride.IsCaptionVisible = true;
            }
            SetColumnHighlight(listView, highlighted: true);
        }

        private void Board_DragLeave(object sender, DragEventArgs eventArgs)
        {
            _ = eventArgs;
            if (sender is ListView listView)
                SetColumnHighlight(listView, highlighted: false);
        }

        private void Board_Drop(object sender, DragEventArgs eventArgs)
        {
            if (sender is ListView listView)
                SetColumnHighlight(listView, highlighted: false);
            if (
                sender is not ListView { Tag: string targetColumn }
                || !eventArgs.DataView.Contains(StandardDataFormats.Text)
                || _draggedTask is not TaskItem task
            )
            {
                return;
            }

            _draggedTask = null;
            Run("board-drop", async () =>
            {
                string taskId = await eventArgs.DataView.GetTextAsync();
                if (taskId != task.Id)
                    return;
                await RequireViewModel().MoveBoardTaskAsync(task, targetColumn);
                eventArgs.AcceptedOperation = DataPackageOperation.Move;
            });
        }

        private void CardContextMenu_Opening(object sender, object args)
        {
            _ = args;
            if (
                sender is not MenuFlyout menu
                || menu.Target is not FrameworkElement { DataContext: TaskItem task }
            )
                return;

            menu.Items.Clear();
            MenuFlyoutItem openItem = new() { Text = "Open details" };
            openItem.Click += (_, _) => TaskInvoked?.Invoke(task);
            menu.Items.Add(openItem);

            MenuFlyoutSubItem moveSub = new() { Text = "Move to column" };
            foreach (BoardColumn column in RequireViewModel().BoardColumns)
            {
                MenuFlyoutItem target = new() { Text = column.Label };
                string colValue = column.Value;
                target.Click += (_, _) =>
                    Run("move-board-card", () =>
                        RequireViewModel().MoveBoardTaskAsync(task, colValue)
                    );
                moveSub.Items.Add(target);
            }
            menu.Items.Add(moveSub);
        }

        private static void SetColumnHighlight(ListView listView, bool highlighted)
        {
            if (VisualTreeHelper.GetParent(listView) is not Grid grid)
                return;
            if (VisualTreeHelper.GetParent(grid) is not Border columnBorder)
                return;
            string brushKey = highlighted ? "FacetBrandBrush" : "CardStrokeColorDefaultBrush";
            if (
                Application.Current?.Resources.TryGetValue(brushKey, out object? resource) == true
                && resource is Brush brush
            )
            {
                columnBorder.BorderBrush = brush;
                columnBorder.BorderThickness = highlighted ? new Thickness(2) : new Thickness(1);
            }
        }

        private void Run(string operationName, Func<Task> operation)
        {
            UiOperationQueue operations = _operations
                ?? throw new InvalidOperationException("Initialize the board operation queue.");
            Func<Func<Task>, Task<bool>> execute = _execute
                ?? throw new InvalidOperationException("Initialize the board executor.");
            operations.Run(operationName, async () =>
            {
                _ = await execute(operation);
            });
        }

        private ShellViewModel RequireViewModel() =>
            ViewModel ?? throw new InvalidOperationException("Attach the board view model.");
    }
}

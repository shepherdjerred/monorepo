using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Documents;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using TaskNotes.Windows.Host;
using TaskNotes.Windows.Presentation;

namespace TaskNotes.Windows.App.Views
{
    /// <summary>Compiled Quick Add input, inline NL highlighting, and project selector over the portable model.</summary>
    public sealed partial class QuickAddView : UserControl
    {
        /// <summary>Identifies the portable view-model dependency property.</summary>
        public static readonly DependencyProperty ViewModelProperty = DependencyProperty.Register(
            nameof(ViewModel),
            typeof(QuickAddViewModel),
            typeof(QuickAddView),
            new PropertyMetadata(null)
        );

        private UiOperationQueue? _operations;
        private Func<Func<Task>, Task<bool>>? _execute;
        internal event RoutedEventHandler? SubmitRequested;
        internal event RoutedEventHandler? CancelRequested;

        /// <summary>Initializes the compiled Quick Add view.</summary>
        public QuickAddView()
        {
            InitializeComponent();
            Loaded += (_, _) => FocusInput();
        }

        /// <summary>Gets or sets portable Quick Add state.</summary>
        public QuickAddViewModel? ViewModel
        {
            get => GetValue(ViewModelProperty) is QuickAddViewModel viewModel ? viewModel : null;
            set => SetValue(ViewModelProperty, value);
        }

        internal void Initialize(UiOperationQueue operations, Func<Func<Task>, Task<bool>> execute)
        {
            _operations = operations ?? throw new ArgumentNullException(nameof(operations));
            _execute = execute ?? throw new ArgumentNullException(nameof(execute));
        }

        internal void FocusInput()
        {
            _ = InputTextBox.Focus(FocusState.Programmatic);
        }

        private void Input_KeyDown(object sender, KeyRoutedEventArgs args)
        {
            _ = sender;
            if (args.Key == global::Windows.System.VirtualKey.Escape && CancelRequested is not null)
            {
                args.Handled = true;
                CancelRequested.Invoke(this, args);
                return;
            }
            if (
                args.Key == global::Windows.System.VirtualKey.Enter
                && RequireViewModel().CanSubmit
                && SubmitRequested is not null
            )
            {
                args.Handled = true;
                SubmitRequested.Invoke(this, args);
            }
        }

        private void Discard_Click(object sender, RoutedEventArgs args)
        {
            _ = sender;
            _ = args;
            _ = RequireViewModel().DiscardDraft();
            RenderHighlights();
            FocusInput();
        }

        private void Input_TextChanged(object sender, TextChangedEventArgs eventArgs)
        {
            _ = eventArgs;
            QuickAddViewModel viewModel = RequireViewModel();
            viewModel.Input = ((TextBox)sender).Text;
            RenderHighlights();
            QueuePreview();
        }

        internal void CommitTokens()
        {
            if (!string.IsNullOrWhiteSpace(LabelsInput.Text))
                RequireViewModel().AddToken("tags", LabelsInput.Text);
            LabelsInput.Text = string.Empty;
        }

        private void Token_QuerySubmitted(
            AutoSuggestBox sender,
            AutoSuggestBoxQuerySubmittedEventArgs args
        )
        {
            RequireViewModel()
                .AddToken((string)sender.Tag, args.ChosenSuggestion as string ?? args.QueryText);
            sender.Text = string.Empty;
            QueuePreview();
        }

        private void ProjectPickerMenu_Opening(object sender, object args)
        {
            _ = sender;
            _ = args;
            ProjectPickerMenu.Items.Clear();
            QuickAddViewModel viewModel = RequireViewModel();
            void AddChoice(string name)
            {
                RadioMenuFlyoutItem item = new()
                {
                    GroupName = "QuickAddProject",
                    Text = name,
                    IsChecked = string.Equals(
                        viewModel.SelectedProjectName,
                        name,
                        StringComparison.OrdinalIgnoreCase
                    ),
                };
                item.Click += (_, _) =>
                {
                    viewModel.SelectedProjectName = name;
                    QueuePreview();
                };
                ProjectPickerMenu.Items.Add(item);
            }

            AddChoice("Inbox");
            foreach (string project in viewModel.ProjectChoices)
                AddChoice(project);
        }

        private void RemoveChip_Click(object sender, RoutedEventArgs args)
        {
            _ = args;
            RequireViewModel().RemoveChip((CaptureChip)((Button)sender).Tag);
            QueuePreview();
        }

        private void DetailsDate_Changed(
            CalendarDatePicker sender,
            CalendarDatePickerDateChangedEventArgs args
        )
        {
            _ = sender;
            _ = args;
            if (IsLoaded)
                QueuePreview();
        }

        private void DetailsPriority_Changed(object sender, SelectionChangedEventArgs args)
        {
            _ = sender;
            _ = args;
            if (IsLoaded)
                QueuePreview();
        }

        private void RenderHighlights()
        {
            QuickAddViewModel viewModel = RequireViewModel();
            string text = viewModel.Input;
            IReadOnlyList<FacetQuickAddHighlightToken> tokens = viewModel.HighlightTokens;
            HighlightPreview.Blocks.Clear();
            if (string.IsNullOrWhiteSpace(text) || tokens.Count == 0)
            {
                HighlightPreview.Visibility = Visibility.Collapsed;
                return;
            }

            Paragraph paragraph = new();
            int cursor = 0;
            foreach (FacetQuickAddHighlightToken token in tokens)
            {
                if (token.Start > cursor)
                    paragraph.Inlines.Add(new Run { Text = text[cursor..token.Start] });
                Run highlighted = new()
                {
                    Text = text.Substring(token.Start, token.Length),
                    FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
                    Foreground = BrushForTokenKind(token.Kind),
                };
                paragraph.Inlines.Add(highlighted);
                cursor = token.Start + token.Length;
            }
            if (cursor < text.Length)
                paragraph.Inlines.Add(new Run { Text = text[cursor..] });

            HighlightPreview.Blocks.Add(paragraph);
            HighlightPreview.Visibility = Visibility.Visible;
        }

        private Brush BrushForTokenKind(string kind)
        {
            string key = kind switch
            {
                "deadline" => "FacetSemanticErrorBrush",
                "priority" => "FacetPriorityOneBrush",
                "date" or "recurrence" => "FacetDueTodayBrush",
                "project" => "FacetBrandBrush",
                "label" => "FacetDueThisWeekBrush",
                _ => "FacetBrandBrush",
            };
            return
                Application.Current?.Resources.TryGetValue(key, out object? value) == true
                && value is Brush brush
                ? brush
                : (Brush)Resources["TextFillColorPrimaryBrush"];
        }

        private void QueuePreview()
        {
            QuickAddViewModel viewModel = RequireViewModel();
            UiOperationQueue operations = _operations
                ?? throw new InvalidOperationException("Initialize the Quick Add operation queue.");
            Func<Func<Task>, Task<bool>> execute = _execute
                ?? throw new InvalidOperationException("Initialize the Quick Add executor.");
            operations.Run("preview-quick-add", async () =>
            {
                _ = await execute(async () =>
                {
                    _ = await viewModel.PreviewAsync();
                });
            });
        }

        private QuickAddViewModel RequireViewModel() =>
            ViewModel ?? throw new InvalidOperationException("Attach the Quick Add view model.");
    }
}

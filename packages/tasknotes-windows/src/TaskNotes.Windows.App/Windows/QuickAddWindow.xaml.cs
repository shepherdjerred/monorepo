using System.ComponentModel;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using TaskNotes.Windows.Presentation;
using Windows.Graphics;

namespace TaskNotes.Windows.App.Windows;

/// <summary>Floating non-activating Quick Add window over Mica triggered by global hotkey or Q / Ctrl+N.</summary>
public sealed partial class QuickAddWindow : Window
{
    private readonly QuickAddViewModel _viewModel;
    private readonly UiOperationQueue _operations;
    private readonly Func<Func<Task>, Task<bool>> _execute;

    /// <summary>Initializes the floating Quick Add window over the shared view model.</summary>
    internal QuickAddWindow(
        QuickAddViewModel viewModel,
        UiOperationQueue operations,
        Func<Func<Task>, Task<bool>> execute,
        ElementTheme theme
    )
    {
        _viewModel = viewModel ?? throw new ArgumentNullException(nameof(viewModel));
        _operations = operations ?? throw new ArgumentNullException(nameof(operations));
        _execute = execute ?? throw new ArgumentNullException(nameof(execute));

        InitializeComponent();
        QuickAddRoot.RequestedTheme = theme;
        Composer.ViewModel = _viewModel;
        Composer.Initialize(_operations, _execute);
        Composer.SubmitRequested += (_, _) => Submit(addAnother: false);
        Composer.CancelRequested += (_, _) => HideWindow();

        ConfigureFloatingChrome();
        _viewModel.PropertyChanged += OnViewModelPropertyChanged;
        Closed += (_, _) => _viewModel.PropertyChanged -= OnViewModelPropertyChanged;
        UpdateButtons();
    }

    internal void PrepareAndShow(ElementTheme theme)
    {
        QuickAddRoot.RequestedTheme = theme;
        UpdateButtons();
        CenterOnCurrentDisplay();
        Activate();
        Composer.FocusInput();
    }

    private void ConfigureFloatingChrome()
    {
        ExtendsContentIntoTitleBar = true;
        AppWindow.Resize(new SizeInt32(560, 340));
        if (AppWindow.Presenter is OverlappedPresenter presenter)
        {
            presenter.IsAlwaysOnTop = true;
            presenter.IsMinimizable = false;
            presenter.IsMaximizable = false;
            presenter.IsResizable = true;
            presenter.SetBorderAndTitleBar(hasBorder: true, hasTitleBar: false);
        }
    }

    private void CenterOnCurrentDisplay()
    {
        DisplayArea area = DisplayArea.GetFromWindowId(AppWindow.Id, DisplayAreaFallback.Primary);
        int x = area.WorkArea.X + (area.WorkArea.Width - AppWindow.Size.Width) / 2;
        int y = area.WorkArea.Y + Math.Max(48, (area.WorkArea.Height - AppWindow.Size.Height) / 3);
        AppWindow.Move(new PointInt32(x, y));
    }

    private void OnViewModelPropertyChanged(object? sender, PropertyChangedEventArgs args)
    {
        _ = sender;
        _ = args;
        _ = DispatcherQueue.TryEnqueue(UpdateButtons);
    }

    private void UpdateButtons()
    {
        AddButton.IsEnabled = _viewModel.CanSubmit;
        AddAnotherButton.IsEnabled = _viewModel.CanSubmit;
    }

    private void Add_Click(object sender, RoutedEventArgs args)
    {
        _ = sender;
        _ = args;
        Submit(addAnother: false);
    }

    private void AddAnother_Click(object sender, RoutedEventArgs args)
    {
        _ = sender;
        _ = args;
        Submit(addAnother: true);
    }

    private void Cancel_Click(object sender, RoutedEventArgs args)
    {
        _ = sender;
        _ = args;
        HideWindow();
    }

    private void HideWindow()
    {
        if (!_viewModel.IsSubmitting)
            AppWindow.Hide();
    }

    private void Submit(bool addAnother)
    {
        if (_viewModel.IsSubmitting)
            return;
        Composer.CommitTokens();
        AddButton.IsEnabled = false;
        AddAnotherButton.IsEnabled = false;
        _operations.Run("submit-floating-quick-add", async () =>
        {
            bool saved = false;
            try
            {
                _ = await _execute(async () => saved = await _viewModel.SaveAsync(addAnother));
            }
            finally
            {
                UpdateButtons();
            }
            if (saved && !addAnother && _viewModel.CanDismissAfterSave)
                AppWindow.Hide();
            else
                Composer.FocusInput();
        });
    }
}

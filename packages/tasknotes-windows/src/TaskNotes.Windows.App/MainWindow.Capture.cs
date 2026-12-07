using Microsoft.UI.Xaml;
using TaskNotes.Windows.App.Windows;

namespace TaskNotes.Windows.App;

public sealed partial class MainWindow
{
    private QuickAddWindow? _quickAddWindow;

    private Task ShowQuickAddAsync(string initialText)
    {
        if (_quickAdd.CanDismissAfterSave)
            _ = _quickAdd.DiscardDraft();
        if (!_quickAdd.HasDraft)
        {
            _quickAdd.SetContext(_query);
            _quickAdd.Input = initialText;
        }

        if (_quickAddWindow is null)
        {
            _quickAddWindow = new QuickAddWindow(
                _quickAdd,
                _uiOperations,
                RunUiOperationAsync,
                RootGrid.RequestedTheme
            );
            _quickAddWindow.Closed += (_, _) => _quickAddWindow = null;
        }

        _quickAddWindow.PrepareAndShow(RootGrid.RequestedTheme);
        return Task.CompletedTask;
    }

    private void CloseQuickAddWindow()
    {
        if (_quickAddWindow is not null)
        {
            QuickAddWindow window = _quickAddWindow;
            _quickAddWindow = null;
            window.Close();
        }
    }
}

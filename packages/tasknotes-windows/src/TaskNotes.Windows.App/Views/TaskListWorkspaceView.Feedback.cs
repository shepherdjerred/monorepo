using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Animation;
using TaskNotes.Windows.Host;
using TaskNotes.Windows.Presentation;
using Windows.UI.ViewManagement;

namespace TaskNotes.Windows.App.Views;

public sealed partial class TaskListWorkspaceView
{
    private readonly AppliedOutcomeNotice _outcomeNotice = new();
    private DispatcherTimer? _outcomeTimer;
    private Func<bool>? _outcomeOwns;
    private Func<bool>? _outcomeCanUndo;
    private IReadOnlyList<string> _savedWarnings = [];
    private string? _savedMaintenance;
    private bool _outcomeHovered;
    private bool _snackbarOpen;
    private Storyboard? _snackbarStoryboard;

    internal void ShowAppliedOutcome(
        FacetAppliedFeedback feedback,
        Func<bool> owns,
        Func<bool> canUndo
    )
    {
        _outcomeNotice.Show(feedback, NativeFeedbackAccessibility.ConfirmationDuration());
        _outcomeOwns = owns;
        _outcomeCanUndo = canUndo;
        _outcomeTimer ??= CreateOutcomeTimer();
        _outcomeTimer.Start();
        RenderOutcomeNotice();
        AnimateAppliedRows(feedback);
    }

    internal void AnimateCheckboxSpring(CheckBox checkbox)
    {
        ArgumentNullException.ThrowIfNull(checkbox);
        if (!new UISettings().AnimationsEnabled)
            return;

        if (checkbox.RenderTransform is not ScaleTransform)
        {
            checkbox.RenderTransformOrigin = new global::Windows.Foundation.Point(0.5, 0.5);
            checkbox.RenderTransform = new ScaleTransform { ScaleX = 1, ScaleY = 1 };
        }

        double peakScale = _tokens.Number("motion", "checkboxSpring", "peakScale");
        double fillMs = _tokens.Number("motion", "milliseconds", "checkboxFill");
        TimeSpan peakTime = TimeSpan.FromMilliseconds(fillMs);
        TimeSpan settleTime = TimeSpan.FromMilliseconds(fillMs * 2.5);

        var storyboard = new Storyboard();
        foreach (string axis in new[] { "ScaleX", "ScaleY" })
        {
            var animation = new DoubleAnimationUsingKeyFrames();
            animation.KeyFrames.Add(
                new LinearDoubleKeyFrame { KeyTime = TimeSpan.Zero, Value = 1.0 }
            );
            animation.KeyFrames.Add(
                new EasingDoubleKeyFrame
                {
                    KeyTime = peakTime,
                    Value = peakScale,
                    EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut },
                }
            );
            animation.KeyFrames.Add(
                new EasingDoubleKeyFrame
                {
                    KeyTime = settleTime,
                    Value = 1.0,
                    EasingFunction = new BackEase
                    {
                        EasingMode = EasingMode.EaseOut,
                        Amplitude = 0.35,
                    },
                }
            );
            Storyboard.SetTarget(animation, checkbox);
            Storyboard.SetTargetProperty(
                animation,
                $"(UIElement.RenderTransform).(ScaleTransform.{axis})"
            );
            storyboard.Children.Add(animation);
        }
        storyboard.Begin();
    }

    private void SyncListTransitions()
    {
        if (new UISettings().AnimationsEnabled)
        {
            if (TaskList.ItemContainerTransitions.Count == 0)
            {
                TaskList.ItemContainerTransitions =
                [
                    new AddDeleteThemeTransition(),
                    new RepositionThemeTransition(),
                ];
            }
        }
        else if (TaskList.ItemContainerTransitions.Count > 0)
        {
            TaskList.ItemContainerTransitions = [];
        }
    }

    private DispatcherTimer CreateOutcomeTimer()
    {
        SavedSnackbarContainer.PointerEntered += (_, _) => _outcomeHovered = true;
        SavedSnackbarContainer.PointerExited += (_, _) => _outcomeHovered = false;
        var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(100) };
        timer.Tick += (_, _) =>
        {
            if (
                !_outcomeNotice.Advance(
                    OutcomeHasFocus() || _outcomeHovered,
                    _outcomeOwns?.Invoke() == true
                )
            )
                timer.Stop();
            RenderOutcomeNotice();
        };
        Unloaded += (_, _) => timer.Stop();
        return timer;
    }

    private bool OutcomeHasFocus()
    {
        var focused =
            Microsoft.UI.Xaml.Input.FocusManager.GetFocusedElement(XamlRoot) as DependencyObject;
        while (focused is not null)
        {
            if (
                ReferenceEquals(focused, SavedSnackbarContainer)
                || ReferenceEquals(focused, SavedBar)
            )
                return true;
            focused = VisualTreeHelper.GetParent(focused);
        }
        return false;
    }

    private void RenderOutcomeNotice()
    {
        string previousTitle = SavedBar.Title;
        string previousText = SavedText.Text;
        bool wasOpen = _snackbarOpen;
        SavedBar.Title = _outcomeNotice.Outcome is null ? "Saved" : _outcomeNotice.Title;
        SavedText.Text = string.Join(
            Environment.NewLine,
            _savedWarnings.Concat((string[])(_savedMaintenance is null ? [] : [_savedMaintenance]))
        );
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(
            SavedText,
            string.Join(
                ". ",
                new[] { SavedBar.Title, SavedText.Text }.Where(value => value.Length > 0)
            )
        );
        bool shouldOpen =
            _outcomeNotice.Outcome is not null
            || _savedWarnings.Count > 0
            || _savedMaintenance is not null;
        SavedUndoButton.Tag = _outcomeNotice.Outcome?.Owner.MutationId;
        SavedUndoButton.Visibility =
            _outcomeNotice.Outcome is not null && _outcomeCanUndo?.Invoke() == true
                ? Visibility.Visible
                : Visibility.Collapsed;
        SetSnackbarOpen(shouldOpen);
        if (
            shouldOpen
            && (!wasOpen || previousText != SavedText.Text || previousTitle != SavedBar.Title)
        )
            RaiseLiveRegionChanged(SavedText);
    }

    private void SetSnackbarOpen(bool open)
    {
        if (open == _snackbarOpen)
            return;
        _snackbarOpen = open;
        _snackbarStoryboard?.Stop();
        _snackbarStoryboard = null;

        if (!new UISettings().AnimationsEnabled)
        {
            SavedBar.IsOpen = open;
            SavedSnackbarContainer.Visibility = open ? Visibility.Visible : Visibility.Collapsed;
            SavedSnackbarContainer.Opacity = open ? 1 : 0;
            SavedSnackbarTransform.Y = 0;
            return;
        }

        if (open)
        {
            SavedBar.IsOpen = true;
            SavedSnackbarContainer.Visibility = Visibility.Visible;
            TimeSpan duration = TimeSpan.FromMilliseconds(
                _tokens.Number("motion", "milliseconds", "toastEnter")
            );
            var opacity = new DoubleAnimation
            {
                To = 1,
                Duration = duration,
                EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut },
            };
            var slide = new DoubleAnimation
            {
                From = 12,
                To = 0,
                Duration = duration,
                EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut },
            };
            Storyboard.SetTarget(opacity, SavedSnackbarContainer);
            Storyboard.SetTargetProperty(opacity, "Opacity");
            Storyboard.SetTarget(slide, SavedSnackbarTransform);
            Storyboard.SetTargetProperty(slide, "Y");
            var storyboard = new Storyboard();
            storyboard.Children.Add(opacity);
            storyboard.Children.Add(slide);
            _snackbarStoryboard = storyboard;
            storyboard.Begin();
        }
        else
        {
            TimeSpan duration = TimeSpan.FromMilliseconds(
                _tokens.Number("motion", "milliseconds", "toastExit")
            );
            var opacity = new DoubleAnimation
            {
                To = 0,
                Duration = duration,
                EasingFunction = new CubicEase { EasingMode = EasingMode.EaseIn },
            };
            var slide = new DoubleAnimation
            {
                To = 8,
                Duration = duration,
                EasingFunction = new CubicEase { EasingMode = EasingMode.EaseIn },
            };
            Storyboard.SetTarget(opacity, SavedSnackbarContainer);
            Storyboard.SetTargetProperty(opacity, "Opacity");
            Storyboard.SetTarget(slide, SavedSnackbarTransform);
            Storyboard.SetTargetProperty(slide, "Y");
            var storyboard = new Storyboard();
            storyboard.Children.Add(opacity);
            storyboard.Children.Add(slide);
            storyboard.Completed += (_, _) =>
            {
                if (!_snackbarOpen)
                {
                    SavedBar.IsOpen = false;
                    SavedSnackbarContainer.Visibility = Visibility.Collapsed;
                }
            };
            _snackbarStoryboard = storyboard;
            storyboard.Begin();
        }
    }

    private void AnimateAppliedRows(FacetAppliedFeedback feedback)
    {
        if (
            !new UISettings().AnimationsEnabled
            || feedback.Event
                is not ("created" or "completed" or "reopened" or "deleted" or "undone")
        )
            return;
        SyncListTransitions();
        foreach (var item in TaskList.Items.OfType<TaskRowPresentation>())
        {
            if (
                feedback.Paths?.Contains(item.Task.VaultPath, StringComparer.Ordinal) != true
                || TaskList.ContainerFromItem(item) is not ListViewItem container
            )
                continue;
            var animation = new DoubleAnimation
            {
                From = 0.65,
                To = 1,
                Duration = TimeSpan.FromMilliseconds(
                    _tokens.Number("motion", "milliseconds", "rowChange")
                ),
            };
            Storyboard.SetTarget(animation, container);
            Storyboard.SetTargetProperty(animation, "Opacity");
            var storyboard = new Storyboard();
            storyboard.Children.Add(animation);
            storyboard.Begin();
        }
    }
}

using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Data;
using Microsoft.UI.Xaml.Media;
using TaskNotes.Windows.Host;
using TaskNotes.Windows.Presentation;
using Windows.UI;
using Windows.UI.ViewManagement;

namespace TaskNotes.Windows.App;

/// <summary>Open configured and priority colors remain decoration; high contrast always uses Windows' readable foreground.</summary>
public sealed class ConfiguredColorConverter : IValueConverter
{
    /// <inheritdoc />
    public object Convert(object value, Type targetType, object parameter, string language)
    {
        _ = targetType;
        _ = language;
        bool isTint = string.Equals(
            parameter as string,
            "tint",
            StringComparison.OrdinalIgnoreCase
        );
        if (new AccessibilitySettings().HighContrast)
        {
            return new SolidColorBrush(
                isTint
                    ? Color.FromArgb(0, 0, 0, 0)
                    : new UISettings().GetColorValue(UIColorType.Foreground)
            );
        }

        string? rawColor = value switch
        {
            TaskItem task => isTint
                ? TaskRowPresentation.PriorityTintHexFor(
                    task.Priority,
                    task.PriorityColor,
                    IsDarkTheme()
                )
                : TaskRowPresentation.PriorityColorHexFor(
                    task.Priority,
                    task.PriorityColor,
                    IsDarkTheme()
                ),
            string text => text,
            _ => null,
        };

        var color = ConfiguredColor.Parse(rawColor);
        if (color is null)
        {
            return new SolidColorBrush(
                isTint
                    ? Color.FromArgb(0, 0, 0, 0)
                    : new UISettings().GetColorValue(UIColorType.Foreground)
            );
        }

        byte alpha =
            isTint && color.Alpha == 255
                ? (byte)Math.Round(255.0 * FacetDesignTokens.PriorityTintOpacity)
                : color.Alpha;
        return new SolidColorBrush(Color.FromArgb(alpha, color.Red, color.Green, color.Blue));
    }

    /// <inheritdoc />
    public object ConvertBack(object value, Type targetType, object parameter, string language) =>
        throw new NotSupportedException("Configured color decoration is one-way.");

    internal static bool IsDarkTheme() =>
        Application.Current?.RequestedTheme == ApplicationTheme.Dark;
}

/// <summary>Maps five-tier <see cref="TaskDueTone"/> buckets to Studio Moss Light/Dark brushes with High Contrast fallback.</summary>
public sealed class DueToneBrushConverter : IValueConverter
{
    /// <inheritdoc />
    public object Convert(object value, Type targetType, object parameter, string language)
    {
        _ = targetType;
        _ = parameter;
        _ = language;
        if (new AccessibilitySettings().HighContrast)
            return new SolidColorBrush(new UISettings().GetColorValue(UIColorType.Foreground));

        if (value is TaskDueTone tone)
        {
            string? hex = TaskRowPresentation.DueColorHexFor(
                tone,
                ConfiguredColorConverter.IsDarkTheme()
            );
            if (ConfiguredColor.Parse(hex) is { } color)
                return new SolidColorBrush(
                    Color.FromArgb(color.Alpha, color.Red, color.Green, color.Blue)
                );
        }

        if (
            Application.Current?.Resources.TryGetValue(
                "TextFillColorSecondaryBrush",
                out object? secondary
            ) == true
            && secondary is Brush brush
        )
            return brush;

        return new SolidColorBrush(new UISettings().GetColorValue(UIColorType.Foreground));
    }

    /// <inheritdoc />
    public object ConvertBack(object value, Type targetType, object parameter, string language) =>
        throw new NotSupportedException("Due-date tone coloring is one-way.");
}

/// <summary>Maps booleans (or non-empty strings/counts) to WinUI <see cref="Visibility"/>.</summary>
public sealed class BoolToVisibilityConverter : IValueConverter
{
    /// <inheritdoc />
    public object Convert(object value, Type targetType, object parameter, string language)
    {
        _ = targetType;
        _ = language;
        bool flag = value switch
        {
            bool b => b,
            int count => count > 0,
            string text => !string.IsNullOrWhiteSpace(text),
            _ => value is not null,
        };
        if (string.Equals(parameter as string, "invert", StringComparison.OrdinalIgnoreCase))
            flag = !flag;
        return flag ? Visibility.Visible : Visibility.Collapsed;
    }

    /// <inheritdoc />
    public object ConvertBack(object value, Type targetType, object parameter, string language) =>
        throw new NotSupportedException("Visibility conversion is one-way.");
}

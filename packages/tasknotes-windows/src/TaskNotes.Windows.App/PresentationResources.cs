using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Media;
using TaskNotes.Windows.Host;
using TaskNotes.Windows.Presentation;
using Windows.UI;
using Windows.UI.ViewManagement;

namespace TaskNotes.Windows.App;

/// <summary>Shared dimensions and Studio Moss theme tokens become WinUI resources while preserving Mica and High Contrast.</summary>
internal static class PresentationResources
{
    private static readonly string[] SystemOverrideKeys =
    [
        "SystemAccentColor",
        "SystemAccentColorLight1",
        "SystemAccentColorDark1",
        "AccentTextFillColorPrimaryBrush",
        "AccentFillColorDefaultBrush",
        "AccentFillColorSecondaryBrush",
        "AccentButtonBackground",
        "AccentButtonBackgroundPointerOver",
        "AccentButtonBackgroundPressed",
        "NavigationViewSelectionIndicatorForeground",
        "NavigationViewItemBackgroundSelected",
        "NavigationViewItemBackgroundSelectedPointerOver",
    ];

    internal static void Install(ResourceDictionary resources)
    {
        var tokens = PresentationTokens.Bundled();
        resources["ConfiguredColorConverter"] = new ConfiguredColorConverter();
        resources["DueToneBrushConverter"] = new DueToneBrushConverter();
        resources["BoolToVisibilityConverter"] = new BoolToVisibilityConverter();
        resources["FacetRowPadding"] = new Thickness(
            tokens.Number("spacing", "sm"),
            tokens.Number("desktop", "rowVerticalPadding"),
            tokens.Number("spacing", "sm"),
            tokens.Number("desktop", "rowVerticalPadding")
        );
        resources["FacetInspectorPadding"] = new Thickness(tokens.Number("spacing", "lg"));
        resources["FacetHitTarget"] = tokens.Number("hitTargets", "desktop");
        resources["FacetRowHeight"] =
            tokens.Number("hitTargets", "desktop")
            + 2 * tokens.Number("desktop", "rowVerticalPadding");
        resources["FacetDateColumn"] = tokens.Number("desktop", "dateColumnMin");
        resources["FacetBodySize"] = tokens.Number("typography", "bodySmall", "size");
        resources["FacetCaptionSize"] = tokens.Number("typography", "caption", "size");
        resources["FacetChipRadius"] = new CornerRadius(tokens.Number("radii", "small"));
        resources["FacetMediumRadius"] = new CornerRadius(tokens.Number("radii", "medium"));

        bool highContrast = new AccessibilitySettings().HighContrast;
        var light = EnsureThemeDictionary(resources, "Light");
        var dark = EnsureThemeDictionary(resources, "Dark");
        var contrast = EnsureThemeDictionary(resources, "HighContrast");

        if (highContrast)
        {
            InstallHighContrastSafeBrushes(light);
            InstallHighContrastSafeBrushes(dark);
            InstallHighContrastSafeBrushes(contrast);
        }
        else
        {
            InstallStudioMossPalette(light, FacetDesignTokens.Light);
            InstallStudioMossPalette(dark, FacetDesignTokens.Dark);
            InstallHighContrastSafeBrushes(contrast);
        }

        foreach (string role in tokens.ColorRoles)
            _ = SemanticBrush(role); // Missing or unknown roles fail before a window is created.
    }

    internal static string SemanticBrush(string role) =>
        role switch
        {
            "brand" => "FacetBrandBrush",
            "background" => "ApplicationPageBackgroundThemeBrush",
            "surface" => "CardBackgroundFillColorDefaultBrush",
            "surfaceElevated" => "LayerFillColorDefaultBrush",
            "text" => "TextFillColorPrimaryBrush",
            "textSecondary" => "TextFillColorSecondaryBrush",
            "textTertiary" => "TextFillColorTertiaryBrush",
            "separator" => "DividerStrokeColorDefaultBrush",
            "success" => "FacetSemanticSuccessBrush",
            "warning" => "FacetSemanticWarningBrush",
            "error" => "FacetSemanticErrorBrush",
            _ => throw new InvalidDataException($"Unsupported presentation color role {role}."),
        };

    private static ResourceDictionary EnsureThemeDictionary(
        ResourceDictionary resources,
        string key
    )
    {
        if (
            resources.ThemeDictionaries.TryGetValue(key, out object? existing)
            && existing is ResourceDictionary dictionary
        )
            return dictionary;
        var created = new ResourceDictionary();
        resources.ThemeDictionaries[key] = created;
        return created;
    }

    private static void InstallStudioMossPalette(
        ResourceDictionary target,
        FacetThemePalette palette
    )
    {
        double tintOpacity = FacetDesignTokens.PriorityTintOpacity;
        target["SystemAccentColor"] = ToColor(palette.BrandAction);
        target["SystemAccentColorLight1"] = ToColor(palette.Brand);
        target["SystemAccentColorDark1"] = ToColor(palette.BrandActionHover);

        target["FacetBrandBrush"] = ToBrush(palette.Brand);
        target["FacetBrandActionBrush"] = ToBrush(palette.BrandAction);
        target["FacetBrandActionHoverBrush"] = ToBrush(palette.BrandActionHover);
        target["FacetBrandPillBrush"] = ToBrush(palette.BrandPill);
        target["FacetCheckInkBrush"] = ToBrush(palette.Surfaces.Check);

        target["FacetSemanticSuccessBrush"] = ToBrush(palette.Semantic.Success);
        target["FacetSemanticWarningBrush"] = ToBrush(palette.Semantic.Warning);
        target["FacetSemanticErrorBrush"] = ToBrush(palette.Semantic.Error);

        target["FacetPriorityOneBrush"] = ToBrush(palette.Priority.P1);
        target["FacetPriorityOneTintBrush"] = ToBrush(palette.Priority.P1, tintOpacity);
        target["FacetPriorityTwoBrush"] = ToBrush(palette.Priority.P2);
        target["FacetPriorityTwoTintBrush"] = ToBrush(palette.Priority.P2, tintOpacity);
        target["FacetPriorityThreeBrush"] = ToBrush(palette.Priority.P3);
        target["FacetPriorityThreeTintBrush"] = ToBrush(palette.Priority.P3, tintOpacity);
        target["FacetPriorityFourBrush"] = ToBrush(palette.Priority.P4);
        target["FacetPriorityFourTintBrush"] = ToBrush(palette.Priority.P4, tintOpacity);

        target["FacetDueOverdueBrush"] = ToBrush(palette.DueDate.Overdue);
        target["FacetDueTodayBrush"] = ToBrush(palette.DueDate.Today);
        target["FacetDueTomorrowBrush"] = ToBrush(palette.DueDate.Tomorrow);
        target["FacetDueThisWeekBrush"] = ToBrush(palette.DueDate.ThisWeek);
        target["FacetDueLaterBrush"] = ToBrush(palette.DueDate.Later);

        target["AccentTextFillColorPrimaryBrush"] = ToBrush(palette.Brand);
        target["AccentFillColorDefaultBrush"] = ToBrush(palette.BrandAction);
        target["AccentFillColorSecondaryBrush"] = ToBrush(palette.BrandActionHover);
        target["AccentButtonBackground"] = ToBrush(palette.BrandAction);
        target["AccentButtonBackgroundPointerOver"] = ToBrush(palette.BrandActionHover);
        target["AccentButtonBackgroundPressed"] = ToBrush(palette.BrandActionHover);
        target["NavigationViewSelectionIndicatorForeground"] = ToBrush(palette.Brand);
        target["NavigationViewItemBackgroundSelected"] = ToBrush(palette.BrandPill);
        target["NavigationViewItemBackgroundSelectedPointerOver"] = ToBrush(palette.BrandPill);
    }

    private static void InstallHighContrastSafeBrushes(ResourceDictionary target)
    {
        foreach (string key in SystemOverrideKeys)
            _ = target.Remove(key);

        var ui = new UISettings();
        Color foreground = ui.GetColorValue(UIColorType.Foreground);
        Color background = ui.GetColorValue(UIColorType.Background);
        Color accent = ui.GetColorValue(UIColorType.Accent);
        Color transparent = Color.FromArgb(0, 0, 0, 0);

        target["FacetBrandBrush"] = new SolidColorBrush(accent);
        target["FacetBrandActionBrush"] = new SolidColorBrush(accent);
        target["FacetBrandActionHoverBrush"] = new SolidColorBrush(accent);
        target["FacetBrandPillBrush"] = new SolidColorBrush(accent);
        target["FacetCheckInkBrush"] = new SolidColorBrush(background);

        target["FacetSemanticSuccessBrush"] = new SolidColorBrush(foreground);
        target["FacetSemanticWarningBrush"] = new SolidColorBrush(foreground);
        target["FacetSemanticErrorBrush"] = new SolidColorBrush(foreground);

        target["FacetPriorityOneBrush"] = new SolidColorBrush(foreground);
        target["FacetPriorityOneTintBrush"] = new SolidColorBrush(transparent);
        target["FacetPriorityTwoBrush"] = new SolidColorBrush(foreground);
        target["FacetPriorityTwoTintBrush"] = new SolidColorBrush(transparent);
        target["FacetPriorityThreeBrush"] = new SolidColorBrush(foreground);
        target["FacetPriorityThreeTintBrush"] = new SolidColorBrush(transparent);
        target["FacetPriorityFourBrush"] = new SolidColorBrush(foreground);
        target["FacetPriorityFourTintBrush"] = new SolidColorBrush(transparent);

        target["FacetDueOverdueBrush"] = new SolidColorBrush(foreground);
        target["FacetDueTodayBrush"] = new SolidColorBrush(foreground);
        target["FacetDueTomorrowBrush"] = new SolidColorBrush(foreground);
        target["FacetDueThisWeekBrush"] = new SolidColorBrush(foreground);
        target["FacetDueLaterBrush"] = new SolidColorBrush(foreground);
    }

    private static Color ToColor(FacetRgbColor rgb, double opacity = 1.0)
    {
        byte alpha = (byte)Math.Round(rgb.Alpha * Math.Clamp(opacity, 0.0, 1.0));
        return Color.FromArgb(alpha, rgb.Red, rgb.Green, rgb.Blue);
    }

    private static SolidColorBrush ToBrush(FacetRgbColor rgb, double opacity = 1.0) =>
        new(ToColor(rgb, opacity));
}

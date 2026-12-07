using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using TaskNotes.Windows.Host;

namespace TaskNotes.Windows.App.Dialogs;

/// <summary>Result payload for creating or editing a Facet project.</summary>
internal sealed record ProjectDialogResult(
    string Name,
    string Color,
    bool IsFavorite,
    string? ParentId
);

/// <summary>Result payload for creating or editing a Facet label.</summary>
internal sealed record LabelDialogResult(string Name, string Color, bool IsFavorite);

/// <summary>Result payload for moving tasks to a destination project and optional section.</summary>
internal sealed record MoveTasksDialogResult(string ProjectId, string? SectionId);

/// <summary>A single selectable command entry inside the <c>Ctrl+K</c> Command Palette.</summary>
internal sealed record PaletteCommandItem(string Title, string Subtitle, string ActionTag);

/// <summary>Reusable Fluent dialogs for Project/Section/Label CRUD, Move Tasks, and Command Palette.</summary>
internal static class EntityDialogs
{
    private static readonly string[] SwatchNames =
    [
        "moss",
        "charcoal",
        "berry_red",
        "red",
        "orange",
        "yellow",
        "olive_green",
        "lime_green",
        "green",
        "mint_green",
        "teal",
        "sky_blue",
        "light_blue",
        "blue",
        "grape",
        "violet",
        "lavender",
        "magenta",
        "salmon",
        "grey",
        "taupe",
    ];

    internal static async Task<ProjectDialogResult?> ShowProjectDialogAsync(
        XamlRoot xamlRoot,
        string title,
        string primaryButton,
        IReadOnlyList<FacetProjectSummary> existingProjects,
        FacetProjectSummary? editing = null
    )
    {
        TextBox nameBox = new()
        {
            Header = "Name",
            PlaceholderText = "Project name",
            Text = editing?.Name ?? string.Empty,
        };
        ComboBox colorBox = BuildColorCombo(editing?.Color ?? "moss");
        ComboBox parentBox = new()
        {
            Header = "Parent project (optional)",
            HorizontalAlignment = HorizontalAlignment.Stretch,
            DisplayMemberPath = "Label",
            SelectedValuePath = "Id",
        };
        List<ProjectParentChoice> parentChoices = [new(string.Empty, "None (top-level)")];
        foreach (FacetProjectSummary project in existingProjects)
        {
            if (editing is not null && project.Id == editing.Id)
                continue;
            string indent = new(' ', project.Depth * 2);
            parentChoices.Add(new(project.Id, $"{indent}# {project.Name}"));
        }
        parentBox.ItemsSource = parentChoices;
        parentBox.SelectedValue = editing?.ParentId ?? string.Empty;

        ToggleSwitch favoriteToggle = new()
        {
            Header = "Add to favorites",
            IsOn = editing?.IsFavorite ?? false,
        };

        StackPanel panel = new() { Spacing = 10, MinWidth = 340 };
        panel.Children.Add(nameBox);
        panel.Children.Add(colorBox);
        panel.Children.Add(parentBox);
        panel.Children.Add(favoriteToggle);

        ContentDialog dialog = CreateDialog(xamlRoot, title, panel, primaryButton);
        if (await dialog.ShowAsync() != ContentDialogResult.Primary)
            return null;
        if (string.IsNullOrWhiteSpace(nameBox.Text))
            return null;
        string? parentId = parentBox.SelectedValue as string;
        return new ProjectDialogResult(
            nameBox.Text.Trim(),
            colorBox.SelectedItem as string ?? "moss",
            favoriteToggle.IsOn,
            string.IsNullOrEmpty(parentId)
                ? (editing?.ParentId is not null ? string.Empty : null)
                : parentId
        );
    }

    internal static async Task<string?> ShowSectionDialogAsync(
        XamlRoot xamlRoot,
        string title,
        string primaryButton,
        string initialName = ""
    )
    {
        TextBox nameBox = new()
        {
            Header = "Section name",
            PlaceholderText = "e.g. In Progress",
            Text = initialName,
            MinWidth = 320,
        };
        ContentDialog dialog = CreateDialog(xamlRoot, title, nameBox, primaryButton);
        if (await dialog.ShowAsync() != ContentDialogResult.Primary)
            return null;
        return string.IsNullOrWhiteSpace(nameBox.Text) ? null : nameBox.Text.Trim();
    }

    internal static async Task<LabelDialogResult?> ShowLabelDialogAsync(
        XamlRoot xamlRoot,
        string title,
        string primaryButton,
        FacetLabelSummary? editing = null
    )
    {
        TextBox nameBox = new()
        {
            Header = "Name",
            PlaceholderText = "Label name",
            Text = editing?.Name ?? string.Empty,
        };
        ComboBox colorBox = BuildColorCombo(editing?.Color ?? "charcoal");
        ToggleSwitch favoriteToggle = new()
        {
            Header = "Add to favorites",
            IsOn = editing?.IsFavorite ?? false,
        };
        StackPanel panel = new() { Spacing = 10, MinWidth = 340 };
        panel.Children.Add(nameBox);
        panel.Children.Add(colorBox);
        panel.Children.Add(favoriteToggle);

        ContentDialog dialog = CreateDialog(xamlRoot, title, panel, primaryButton);
        if (await dialog.ShowAsync() != ContentDialogResult.Primary)
            return null;
        if (string.IsNullOrWhiteSpace(nameBox.Text))
            return null;
        return new LabelDialogResult(
            nameBox.Text.Trim(),
            colorBox.SelectedItem as string ?? "charcoal",
            favoriteToggle.IsOn
        );
    }

    internal static async Task<MoveTasksDialogResult?> ShowMoveTasksDialogAsync(
        XamlRoot xamlRoot,
        IReadOnlyList<FacetProjectSummary> projects,
        IReadOnlyList<FacetSectionSummary> sections
    )
    {
        ComboBox projectBox = new()
        {
            Header = "Project",
            HorizontalAlignment = HorizontalAlignment.Stretch,
            DisplayMemberPath = "Name",
            SelectedValuePath = "Id",
            ItemsSource = projects,
        };
        if (projects.Count > 0)
            projectBox.SelectedIndex = 0;

        ComboBox sectionBox = new()
        {
            Header = "Section (optional)",
            HorizontalAlignment = HorizontalAlignment.Stretch,
            DisplayMemberPath = "Label",
            SelectedValuePath = "Id",
        };

        void SyncSections()
        {
            string? selectedProject = projectBox.SelectedValue as string;
            List<ProjectParentChoice> items = [new(string.Empty, "No section")];
            if (!string.IsNullOrEmpty(selectedProject))
            {
                foreach (
                    FacetSectionSummary section in sections.Where(s =>
                        s.ProjectId == selectedProject
                    )
                )
                    items.Add(new(section.Id, section.Name));
            }
            sectionBox.ItemsSource = items;
            sectionBox.SelectedIndex = 0;
        }

        projectBox.SelectionChanged += (_, _) => SyncSections();
        SyncSections();

        StackPanel panel = new() { Spacing = 10, MinWidth = 340 };
        panel.Children.Add(projectBox);
        panel.Children.Add(sectionBox);

        ContentDialog dialog = CreateDialog(xamlRoot, "Move tasks", panel, "Move");
        if (await dialog.ShowAsync() != ContentDialogResult.Primary)
            return null;
        if (projectBox.SelectedValue is not string targetProject || targetProject.Length == 0)
            return null;
        string? targetSection = sectionBox.SelectedValue as string;
        return new MoveTasksDialogResult(
            targetProject,
            string.IsNullOrEmpty(targetSection) ? null : targetSection
        );
    }

    internal static async Task<string?> ShowCommandPaletteAsync(
        XamlRoot xamlRoot,
        IReadOnlyList<PaletteCommandItem> allItems
    )
    {
        TextBox filterBox = new() { PlaceholderText = "Jump to project, view, label, or action…" };
        ListView results = new()
        {
            MaxHeight = 320,
            SelectionMode = ListViewSelectionMode.Single,
            ItemsSource = allItems,
        };
        results.ItemTemplate = BuildPaletteItemTemplate();
        if (allItems.Count > 0)
            results.SelectedIndex = 0;

        filterBox.TextChanged += (_, _) =>
        {
            string needle = filterBox.Text.Trim();
            PaletteCommandItem[] filtered = string.IsNullOrEmpty(needle)
                ? [.. allItems]
                : allItems
                    .Where(item =>
                        item.Title.Contains(needle, StringComparison.OrdinalIgnoreCase)
                        || item.Subtitle.Contains(needle, StringComparison.OrdinalIgnoreCase)
                    )
                    .ToArray();
            results.ItemsSource = filtered;
            if (filtered.Length > 0)
                results.SelectedIndex = 0;
        };

        StackPanel panel = new() { Spacing = 8, MinWidth = 420 };
        panel.Children.Add(filterBox);
        panel.Children.Add(results);

        ContentDialog dialog = CreateDialog(xamlRoot, "Command Palette", panel, "Go");
        dialog.Opened += (_, _) => _ = filterBox.Focus(FocusState.Programmatic);
        if (await dialog.ShowAsync() != ContentDialogResult.Primary)
            return null;
        return (results.SelectedItem as PaletteCommandItem)?.ActionTag;
    }

    private static ComboBox BuildColorCombo(string selectedColor)
    {
        ComboBox colorBox = new()
        {
            Header = "Color",
            HorizontalAlignment = HorizontalAlignment.Stretch,
            ItemsSource = SwatchNames,
        };
        colorBox.SelectedItem = SwatchNames.FirstOrDefault(s =>
            string.Equals(s, selectedColor, StringComparison.OrdinalIgnoreCase)
        ) ?? SwatchNames[0];
        return colorBox;
    }

    private static ContentDialog CreateDialog(
        XamlRoot xamlRoot,
        string title,
        object content,
        string primaryButton
    ) =>
        new()
        {
            XamlRoot = xamlRoot,
            Title = title,
            Content = content,
            PrimaryButtonText = primaryButton,
            CloseButtonText = "Cancel",
            DefaultButton = ContentDialogButton.Primary,
        };

    private static DataTemplate BuildPaletteItemTemplate() =>
        (DataTemplate)
            Microsoft.UI.Xaml.Markup.XamlReader.Load(
                """
                <DataTemplate xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation">
                    <StackPanel Padding="0,4" Spacing="2">
                        <TextBlock FontWeight="SemiBold" Text="{Binding Title}" />
                        <TextBlock FontSize="12" Opacity="0.7" Text="{Binding Subtitle}" />
                    </StackPanel>
                </DataTemplate>
                """
            );

    private sealed record ProjectParentChoice(string Id, string Label);
}

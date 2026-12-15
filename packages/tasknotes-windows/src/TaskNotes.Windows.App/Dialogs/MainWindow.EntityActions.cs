using System.Globalization;
using Microsoft.UI.Input;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using TaskNotes.Windows.App.Dialogs;
using TaskNotes.Windows.Host;
using TaskNotes.Windows.Presentation;
using Windows.UI.Core;

namespace TaskNotes.Windows.App;

public sealed partial class MainWindow
{
    private FacetAppearancePreference _appearance = FacetAppearancePreference.System;

    private void ApplyAppearance(FacetAppearancePreference preference)
    {
        _appearance = preference;
        ElementTheme theme = preference switch
        {
            FacetAppearancePreference.Light => ElementTheme.Light,
            FacetAppearancePreference.Dark => ElementTheme.Dark,
            _ => ElementTheme.Default,
        };
        RootGrid.RequestedTheme = theme;
        SettingsDestination.SetAppearance(preference);
    }

    private void DisconnectSettings_Click(object sender, RoutedEventArgs args)
    {
        _ = sender;
        _ = args;
        _uiOperations.Run("disconnect-server", async () =>
        {
            _ = await RunUiOperationAsync(async () =>
            {
                bool ok = await _settingsViewModel.DisconnectAsync();
                if (!ok && _settingsViewModel.RequiresDisconnectConfirmation)
                {
                    bool confirmed = await ConfirmAsync(
                        "Sign out and discard unsynced changes?",
                        _settingsViewModel.ValidationError
                            ?? "Signing out will discard pending local changes on this device."
                    );
                    if (confirmed)
                        ok = await _settingsViewModel.DisconnectAsync(
                            allowDiscardPendingOutbox: true
                        );
                }
                SettingsDestination.SyncTokenFromViewModel();
                SettingsDestination.ConnectionStatus = _settingsViewModel.StatusMessage;
                if (!ok && _settingsViewModel.ValidationError is string validation)
                    TaskWorkspace.ShowError(validation);
            });
        });
    }

    private void UpdateSidebarBadgesAndEntities(TaskNotesState state)
    {
        SetBadge(InboxBadge, state.InboxCount);
        SetBadge(TodayBadge, state.TodayCount);
        SetBadge(UpcomingBadge, state.UpcomingCount);

        PopulateFavoritesGroup(state);
        PopulateNestedProjectsGroup(state);
        PopulateLabelsGroup(state);
        PopulateNavigationGroup(
            SavedViewsNavigationItem,
            state.SavedViews.Select(view => (view.Name, $"saved:{view.Id}"))
        );
    }

    private static void SetBadge(InfoBadge badge, int count)
    {
        badge.Value = count;
        badge.Visibility = count > 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void PopulateFavoritesGroup(TaskNotesState state)
    {
        List<(string Label, string Route)> favorites = [];
        foreach (FacetProjectSummary p in state.ProjectEntities.Where(p => p.IsFavorite))
            favorites.Add(($"# {p.Name}", $"project:{p.Id}"));
        foreach (FacetLabelSummary l in state.LabelEntities.Where(l => l.IsFavorite))
            favorites.Add(($"@ {l.Name}", $"tag:{l.Id}"));
        foreach (SavedViewDefinition f in state.SavedViews.Where(v => v.IsFavorite))
            favorites.Add((f.Name, $"saved:{f.Id}"));
        FavoritesNavigationItem.Visibility =
            favorites.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        PopulateNavigationGroup(FavoritesNavigationItem, favorites);
    }

    private void PopulateNestedProjectsGroup(TaskNotesState state)
    {
        ProjectsNavigationItem.MenuItems.Clear();
        ConfiguredColorConverter colorConverter = new();
        foreach (FacetProjectSummary project in state.ProjectEntities)
        {
            Brush? colorBrush =
                colorConverter.Convert(project.Color, typeof(Brush), string.Empty, "en-US")
                as Brush;
            string indent = new(' ', project.Depth * 3);
            StackPanel labelPanel = new() { Orientation = Orientation.Horizontal, Spacing = 6 };
            TextBlock hash = new()
            {
                Text = $"{indent}#",
                FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
                Foreground = colorBrush,
            };
            TextBlock name = new() { Text = project.Name };
            labelPanel.Children.Add(hash);
            labelPanel.Children.Add(name);

            string route = $"project:{project.Id}";
            NavigationViewItem item = new()
            {
                Content = labelPanel,
                Tag = route,
                ContextFlyout = BuildProjectContextMenu(project),
            };
            if (project.ActiveTaskCount > 0)
                item.InfoBadge = new InfoBadge { Value = project.ActiveTaskCount };
            AutomationProperties.SetAutomationId(item, AutomationIds.Route(route));
            ProjectsNavigationItem.MenuItems.Add(item);
        }

        NavigationViewItem addProject = new()
        {
            Content = "+ New project",
            Tag = "action:new-project",
            SelectsOnInvoked = false,
        };
        ProjectsNavigationItem.MenuItems.Add(addProject);
    }

    private MenuFlyout BuildProjectContextMenu(FacetProjectSummary project)
    {
        MenuFlyout menu = new();
        MenuFlyoutItem edit = new() { Text = "Edit project…" };
        edit.Click += (_, _) => _uiOperations.Run("edit-project", () => EditProjectAsync(project));
        menu.Items.Add(edit);

        MenuFlyoutItem addSection = new() { Text = "Add section…" };
        addSection.Click += (_, _) =>
            _uiOperations.Run("add-section", () => CreateSectionForProjectAsync(project.Id));
        menu.Items.Add(addSection);

        MenuFlyoutItem favorite = new()
        {
            Text = project.IsFavorite ? "Remove from favorites" : "Add to favorites",
        };
        favorite.Click += (_, _) =>
            _uiOperations.Run("toggle-project-favorite", () =>
                RunUiOperationAsync(() =>
                    ViewModel.UpdateProjectAsync(project.Id, isFavorite: !project.IsFavorite)
                )
            );
        menu.Items.Add(favorite);

        MenuFlyoutItem archive = new() { Text = "Archive project" };
        archive.Click += (_, _) => _uiOperations.Run("archive-project", async () =>
            {
                if (await ConfirmAsync("Archive project?", $"Archive '{project.Name}'?"))
                    _ = await RunUiOperationAsync(() =>
                        ViewModel.UpdateProjectAsync(project.Id, isArchived: true)
                    );
            });
        menu.Items.Add(archive);

        menu.Items.Add(new MenuFlyoutSeparator());
        MenuFlyoutItem delete = new() { Text = "Delete project" };
        delete.Click += (_, _) => _uiOperations.Run("delete-project", async () =>
            {
                if (
                    await ConfirmAsync(
                        "Delete project?",
                        $"Delete '{project.Name}' and its tasks permanently?"
                    )
                )
                {
                    _ = await RunUiOperationAsync(() => ViewModel.DeleteProjectAsync(project.Id));
                }
            });
        menu.Items.Add(delete);
        return menu;
    }

    private void PopulateLabelsGroup(TaskNotesState state)
    {
        LabelsNavigationItem.MenuItems.Clear();
        ConfiguredColorConverter colorConverter = new();
        foreach (FacetLabelSummary label in state.LabelEntities)
        {
            Brush? colorBrush =
                colorConverter.Convert(label.Color, typeof(Brush), string.Empty, "en-US") as Brush;
            StackPanel panel = new() { Orientation = Orientation.Horizontal, Spacing = 6 };
            panel.Children.Add(
                new TextBlock
                {
                    Text = "@",
                    FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
                    Foreground = colorBrush,
                }
            );
            panel.Children.Add(new TextBlock { Text = label.Name });

            string route = $"tag:{label.Id}";
            NavigationViewItem item = new()
            {
                Content = panel,
                Tag = route,
                ContextFlyout = BuildLabelContextMenu(label),
            };
            if (label.ActiveTaskCount > 0)
                item.InfoBadge = new InfoBadge { Value = label.ActiveTaskCount };
            AutomationProperties.SetAutomationId(item, AutomationIds.Route(route));
            LabelsNavigationItem.MenuItems.Add(item);
        }

        NavigationViewItem addLabel = new()
        {
            Content = "+ New label",
            Tag = "action:new-label",
            SelectsOnInvoked = false,
        };
        LabelsNavigationItem.MenuItems.Add(addLabel);
    }

    private MenuFlyout BuildLabelContextMenu(FacetLabelSummary label)
    {
        MenuFlyout menu = new();
        MenuFlyoutItem edit = new() { Text = "Edit label…" };
        edit.Click += (_, _) => _uiOperations.Run("edit-label", () => EditLabelAsync(label));
        menu.Items.Add(edit);

        MenuFlyoutItem delete = new() { Text = "Delete label" };
        delete.Click += (_, _) => _uiOperations.Run("delete-label", async () =>
            {
                if (await ConfirmAsync("Delete label?", $"Delete '@{label.Name}'?"))
                    _ = await RunUiOperationAsync(() => ViewModel.DeleteLabelAsync(label.Id));
            });
        menu.Items.Add(delete);
        return menu;
    }

    private async Task CreateProjectInteractiveAsync()
    {
        ProjectDialogResult? result = await EntityDialogs.ShowProjectDialogAsync(
            RootGrid.XamlRoot,
            "New project",
            "Create",
            Store.State.ProjectEntities
        );
        if (result is null)
            return;
        _ = await RunUiOperationAsync(async () =>
        {
            string id = await ViewModel.CreateProjectAsync(
                result.Name,
                result.Color,
                result.IsFavorite,
                result.ParentId
            );
            await NavigateAsync($"project:{id}");
        });
    }

    private async Task EditProjectAsync(FacetProjectSummary project)
    {
        ProjectDialogResult? result = await EntityDialogs.ShowProjectDialogAsync(
            RootGrid.XamlRoot,
            "Edit project",
            "Save",
            Store.State.ProjectEntities,
            project
        );
        if (result is null)
            return;
        _ = await RunUiOperationAsync(() =>
            ViewModel.UpdateProjectAsync(
                project.Id,
                name: result.Name,
                color: result.Color,
                isFavorite: result.IsFavorite,
                parentId: result.ParentId
            )
        );
    }

    private async Task CreateSectionForProjectAsync(string projectId)
    {
        string? name = await EntityDialogs.ShowSectionDialogAsync(
            RootGrid.XamlRoot,
            "Add section",
            "Add"
        );
        if (name is null)
            return;
        _ = await RunUiOperationAsync(() => ViewModel.CreateSectionAsync(projectId, name));
    }

    private async Task CreateLabelInteractiveAsync()
    {
        LabelDialogResult? result = await EntityDialogs.ShowLabelDialogAsync(
            RootGrid.XamlRoot,
            "New label",
            "Create"
        );
        if (result is null)
            return;
        _ = await RunUiOperationAsync(() =>
            ViewModel.CreateLabelAsync(result.Name, result.Color, result.IsFavorite)
        );
    }

    private async Task EditLabelAsync(FacetLabelSummary label)
    {
        LabelDialogResult? result = await EntityDialogs.ShowLabelDialogAsync(
            RootGrid.XamlRoot,
            "Edit label",
            "Save",
            label
        );
        if (result is null)
            return;
        _ = await RunUiOperationAsync(() =>
            ViewModel.UpdateLabelAsync(label.Id, result.Name, result.Color, result.IsFavorite)
        );
    }

    private async Task MoveTasksInteractiveAsync(IReadOnlyList<TaskItem> rows)
    {
        if (rows.Count == 0)
            return;
        MoveTasksDialogResult? result = await EntityDialogs.ShowMoveTasksDialogAsync(
            RootGrid.XamlRoot,
            Store.State.ProjectEntities,
            Store.State.SectionEntities
        );
        if (result is null)
            return;
        _ = await RunUiOperationAsync(() =>
            ViewModel.MoveTasksAsync(
                rows.Select(r => r.Id).ToArray(),
                result.ProjectId,
                result.SectionId
            )
        );
    }

    private void RescheduleOverdueRequested(string preset)
    {
        DateOnly today = DateOnly.FromDateTime(DateTime.Now);
        _uiOperations.Run("reschedule-overdue", async () =>
        {
            string? targetDate = preset switch
            {
                "today" => CivilDay.Format(today),
                "tomorrow" => CivilDay.Format(today.AddDays(1)),
                "next-week" => CivilDay.Format(today.AddDays(7)),
                _ => null,
            };
            if (targetDate is null)
            {
                CalendarDatePicker picker = new()
                {
                    Header = "Reschedule overdue tasks to",
                    PlaceholderText = "Choose a date",
                };
                if (!await ShowInputDialogAsync("Reschedule overdue", picker, "Apply"))
                    return;
                targetDate = picker.Date?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            }
            if (!string.IsNullOrEmpty(targetDate))
                _ = await RunUiOperationAsync(() => ViewModel.RescheduleOverdueAsync(targetDate));
        });
    }

    private void CommandPaletteAccelerator_Invoked(
        KeyboardAccelerator sender,
        KeyboardAcceleratorInvokedEventArgs args
    )
    {
        _ = sender;
        args.Handled = true;
        _uiOperations.Run("command-palette", ShowCommandPaletteAsync);
    }

    private async Task ShowCommandPaletteAsync()
    {
        List<PaletteCommandItem> commands =
        [
            new("Add task", "Quick Add (Q)", "action:quick-add"),
            new("New project", "Create a project", "action:new-project"),
            new("New label", "Create a label", "action:new-label"),
            new("Inbox", "Go to Inbox", "inbox"),
            new("Today", "Go to Today", "today"),
            new("Upcoming", "Go to Upcoming", "upcoming"),
            new("Filters & Labels", "Browse filters and labels", "browse"),
            new("Completed", "Completed history", "completed"),
            new("Priority Board", "Kanban board by priority", "board"),
            new("Settings", "Server, theme, and preferences", "settings"),
        ];
        foreach (FacetProjectSummary p in Store.State.ProjectEntities)
            commands.Add(new($"# {p.Name}", "Project", $"project:{p.Id}"));
        foreach (FacetLabelSummary l in Store.State.LabelEntities)
            commands.Add(new($"@ {l.Name}", "Label", $"tag:{l.Id}"));
        foreach (SavedViewDefinition f in Store.State.SavedViews)
            commands.Add(new(f.Name, "Saved Filter", $"saved:{f.Id}"));

        string? selected = await EntityDialogs.ShowCommandPaletteAsync(RootGrid.XamlRoot, commands);
        if (selected is not null)
            await HandleDestinationOrActionAsync(selected);
    }

    private async Task HandleDestinationOrActionAsync(string tag)
    {
        switch (tag)
        {
            case "action:quick-add":
                await ShowQuickAddAsync(string.Empty);
                break;
            case "action:search":
                await NavigateAsync("browse");
                TaskWorkspace.FocusSearch(FocusState.Keyboard);
                break;
            case "action:new-project":
                await CreateProjectInteractiveAsync();
                break;
            case "action:new-label":
                await CreateLabelInteractiveAsync();
                break;
            default:
                await NavigateAsync(tag);
                break;
        }
    }

    private void RootGrid_KeyDown(object sender, KeyRoutedEventArgs args)
    {
        _ = sender;
        bool ctrl = InputKeyboardSource
            .GetKeyStateForCurrentThread(global::Windows.System.VirtualKey.Control)
            .HasFlag(CoreVirtualKeyStates.Down);
        bool alt = InputKeyboardSource
            .GetKeyStateForCurrentThread(global::Windows.System.VirtualKey.Menu)
            .HasFlag(CoreVirtualKeyStates.Down);
        bool shift = InputKeyboardSource
            .GetKeyStateForCurrentThread(global::Windows.System.VirtualKey.Shift)
            .HasFlag(CoreVirtualKeyStates.Down);
        bool inText = IsTextInputFocused();
        string keyName = args.Key switch
        {
            (global::Windows.System.VirtualKey)191 => "/",
            _ => args.Key.ToString(),
        };

        WorkspaceShortcutAction action = WorkspaceShortcutRouter.Resolve(
            keyName,
            ctrl,
            alt,
            shift,
            inText
        );
        if (action == WorkspaceShortcutAction.None)
            return;

        args.Handled = true;
        switch (action)
        {
            case WorkspaceShortcutAction.QuickAdd:
                _uiOperations.Run("shortcut-quick-add", () => ShowQuickAddAsync(string.Empty));
                break;
            case WorkspaceShortcutAction.Search:
                TaskWorkspace.FocusSearch(FocusState.Keyboard);
                break;
            case WorkspaceShortcutAction.CommandPalette:
                _uiOperations.Run("shortcut-palette", ShowCommandPaletteAsync);
                break;
            case WorkspaceShortcutAction.Undo:
                _uiOperations.Run("shortcut-undo", () =>
                    RunUiOperationAsync(() => Store.UndoCurrentSavedAsync())
                );
                break;
            case WorkspaceShortcutAction.ToggleSidebar:
                Navigation.IsPaneOpen = !Navigation.IsPaneOpen;
                break;
            case WorkspaceShortcutAction.SetPriority1:
                ApplyShortcutPriority("p1");
                break;
            case WorkspaceShortcutAction.SetPriority2:
                ApplyShortcutPriority("p2");
                break;
            case WorkspaceShortcutAction.SetPriority3:
                ApplyShortcutPriority("p3");
                break;
            case WorkspaceShortcutAction.SetPriority4:
                ApplyShortcutPriority("p4");
                break;
        }
    }

    private void ApplyShortcutPriority(string priorityWire)
    {
        string[] targetIds = TaskWorkspace.SelectedTaskRows().Select(t => t.Id).ToArray();
        if (targetIds.Length == 0 && TaskWorkspace.FocusedTaskId is string focusedId)
            targetIds = [focusedId];
        if (targetIds.Length == 0)
            return;
        _uiOperations.Run("shortcut-priority", () =>
            RunUiOperationAsync(() => Store.PrioritizeTasksAsync(targetIds, priorityWire))
        );
    }

    private bool IsTextInputFocused()
    {
        DependencyObject? focused =
            FocusManager.GetFocusedElement(RootGrid.XamlRoot) as DependencyObject;
        while (focused is not null)
        {
            if (focused is TextBox or RichEditBox or PasswordBox or AutoSuggestBox or NumberBox)
                return true;
            focused = VisualTreeHelper.GetParent(focused);
        }
        return false;
    }

    private string? CurrentProjectId()
    {
        if (_query.Kind != TaskListKind.Project || string.IsNullOrWhiteSpace(_query.Scope))
            return null;
        return Store
            .State.ProjectEntities.FirstOrDefault(p =>
                string.Equals(p.Id, _query.Scope, StringComparison.Ordinal)
                || string.Equals(p.Name, _query.Scope, StringComparison.OrdinalIgnoreCase)
            )
            ?.Id;
    }
}

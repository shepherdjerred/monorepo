using System.Text.RegularExpressions;
using TaskNotes.Windows.Host;

namespace TaskNotes.Windows.Presentation;

/// <summary>A single day chip rendered in the 7-day Upcoming week strip.</summary>
public sealed record UpcomingDayChip(
    string CivilDate,
    string DayShort,
    string DayNumber,
    int TaskCount,
    bool IsToday
);

/// <summary>Supported single-key and chord workspace shortcuts for the Windows shell.</summary>
public enum WorkspaceShortcutAction
{
    /// <summary>No shortcut matched or shortcut was suppressed inside text input.</summary>
    None,

    /// <summary>Open floating Quick Add (<c>Q</c> or <c>Ctrl+N</c>).</summary>
    QuickAdd,

    /// <summary>Focus search (<c>/</c> or <c>Ctrl+F</c>).</summary>
    Search,

    /// <summary>Open Command Palette (<c>Ctrl+K</c>).</summary>
    CommandPalette,

    /// <summary>Undo last change (<c>Ctrl+Z</c>).</summary>
    Undo,

    /// <summary>Set priority P1 on focused/selected task (<c>1</c>).</summary>
    SetPriority1,

    /// <summary>Set priority P2 on focused/selected task (<c>2</c>).</summary>
    SetPriority2,

    /// <summary>Set priority P3 on focused/selected task (<c>3</c>).</summary>
    SetPriority3,

    /// <summary>Set priority P4 on focused/selected task (<c>4</c>).</summary>
    SetPriority4,

    /// <summary>Toggle sidebar navigation pane (<c>M</c>).</summary>
    ToggleSidebar,
}

/// <summary>Portable keyboard shortcut resolver honoring text-input suppression for single-key shortcuts.</summary>
public static class WorkspaceShortcutRouter
{
    /// <summary>Maps a key token and modifier flags to a workspace shortcut action.</summary>
    public static WorkspaceShortcutAction Resolve(
        string key,
        bool ctrl,
        bool alt,
        bool shift,
        bool isTextInputFocused
    )
    {
        if (string.IsNullOrWhiteSpace(key) || alt)
            return WorkspaceShortcutAction.None;

        string normalized = key.Trim().ToUpperInvariant();
        if (ctrl && !shift)
        {
            return normalized switch
            {
                "K" => WorkspaceShortcutAction.CommandPalette,
                "N" => WorkspaceShortcutAction.QuickAdd,
                "F" => WorkspaceShortcutAction.Search,
                "Z" when !isTextInputFocused => WorkspaceShortcutAction.Undo,
                _ => WorkspaceShortcutAction.None,
            };
        }

        if (ctrl || shift || isTextInputFocused)
            return WorkspaceShortcutAction.None;

        return normalized switch
        {
            "Q" => WorkspaceShortcutAction.QuickAdd,
            "/" or "OEM2" => WorkspaceShortcutAction.Search,
            "1" or "NUMBER1" => WorkspaceShortcutAction.SetPriority1,
            "2" or "NUMBER2" => WorkspaceShortcutAction.SetPriority2,
            "3" or "NUMBER3" => WorkspaceShortcutAction.SetPriority3,
            "4" or "NUMBER4" => WorkspaceShortcutAction.SetPriority4,
            "M" => WorkspaceShortcutAction.ToggleSidebar,
            _ => WorkspaceShortcutAction.None,
        };
    }
}

/// <summary>User-facing sync state formatting with zero internal enum-name leaks.</summary>
public static class SyncStatusDisplay
{
    /// <summary>Formats a <see cref="TaskNotesSyncState"/> into clean user-facing Facet copy.</summary>
    public static string Label(TaskNotesSyncState state) =>
        state switch
        {
            TaskNotesSyncState.Unconfigured => "Not connected",
            TaskNotesSyncState.Loading => "Loading…",
            TaskNotesSyncState.Synchronizing => "Syncing…",
            TaskNotesSyncState.Connected => "Synced",
            TaskNotesSyncState.CachedOffline => "Offline · saved locally",
            TaskNotesSyncState.AuthenticationFailure => "Authentication required",
            TaskNotesSyncState.SynchronizationError => "Sync error",
            _ => "Unknown status",
        };
}

/// <summary>Strips Markdown syntax into a clean single-line task description preview.</summary>
public static partial class MarkdownPreviewFormatter
{
    /// <summary>Returns a single-line plain-text preview clipped to <paramref name="maxLength"/> characters.</summary>
    public static string ToSingleLinePreview(string? markdown, int maxLength = 120)
    {
        if (string.IsNullOrWhiteSpace(markdown))
            return string.Empty;

        string cleaned = MarkdownLinkRegex().Replace(markdown, "$1");
        cleaned = MarkdownSyntaxRegex().Replace(cleaned, " ");
        cleaned = WhitespaceRegex().Replace(cleaned, " ").Trim();
        if (cleaned.Length <= maxLength)
            return cleaned;
        return cleaned[..(maxLength - 1)].TrimEnd() + "…";
    }

    [GeneratedRegex(@"\[([^\]]+)\]\([^)]+\)", RegexOptions.CultureInvariant, 1000)]
    private static partial Regex MarkdownLinkRegex();

    [GeneratedRegex(@"[#*_`~>\[\]]+", RegexOptions.CultureInvariant, 1000)]
    private static partial Regex MarkdownSyntaxRegex();

    [GeneratedRegex(@"\s+", RegexOptions.CultureInvariant, 1000)]
    private static partial Regex WhitespaceRegex();
}

namespace TaskNotes.Windows.Host;

/// <summary>Projected project entity ordered in DFS parent-child hierarchy for native navigation.</summary>
public sealed record FacetProjectSummary(
    string Id,
    string Name,
    string Color,
    string? ParentId,
    double ChildOrder,
    bool IsInbox,
    bool IsFavorite,
    bool IsArchived,
    int Depth,
    int ActiveTaskCount
);

/// <summary>Projected project section entity ordered by <c>section_order</c>.</summary>
public sealed record FacetSectionSummary(
    string Id,
    string ProjectId,
    string Name,
    double SectionOrder,
    bool IsArchived
);

/// <summary>Projected label entity ordered by <c>item_order</c>.</summary>
public sealed record FacetLabelSummary(
    string Id,
    string Name,
    string Color,
    double ItemOrder,
    bool IsFavorite,
    int ActiveTaskCount
);

/// <summary>Projected chronological comment and optional attachment metadata on a task.</summary>
public sealed record FacetCommentItem(
    string Id,
    string Body,
    string CreatedAt,
    string? FileName = null
)
{
    /// <summary>Gets whether this comment carries an uploaded file attachment.</summary>
    public bool HasAttachment => !string.IsNullOrWhiteSpace(FileName);
}

/// <summary>Supported desktop appearance themes persisted in shell preferences.</summary>
public enum FacetAppearancePreference
{
    /// <summary>Follow the Windows light/dark system theme.</summary>
    System,

    /// <summary>Always render in Light mode.</summary>
    Light,

    /// <summary>Always render in Dark mode.</summary>
    Dark,
}

/// <summary>A highlighted natural-language token span inside Quick Add input.</summary>
public sealed record FacetQuickAddHighlightToken(int Start, int Length, string Kind);

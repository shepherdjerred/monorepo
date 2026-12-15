using System.Globalization;
using System.Text.RegularExpressions;
using TaskNotes.Protocol;

namespace TaskNotes.Windows.Host;

/// <summary>Half-open character range <c>[Start, End)</c> in quick-capture input treated as literal title text.</summary>
public sealed record CaptureLiteralSpan(int Start, int End, string? Text = null);

/// <summary>Parsed quick-capture fields ready for preview or protocol <see cref="TaskAddArgs"/> emission.</summary>
public sealed record ParsedQuickCapture(
    QuickAddPreview Preview,
    string? Description,
    TaskAddArgs CommandArgs
)
{
    /// <summary>Label names referenced in capture that do not yet exist in the workspace.</summary>
    public IReadOnlyList<string> NewLabels { get; init; } = [];

    /// <summary>Project name that did not match any active project, causing fallback to the default project.</summary>
    public string? UnresolvedProject { get; init; }
}

/// <summary>Pure C# natural-language Quick Add token parser conforming to the Facet cross-platform capture contract.</summary>
public static partial class QuickCaptureParser
{
    private const string WeekdayPattern =
        "sunday|sun|monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat";

    private static readonly Dictionary<string, (DayOfWeek Day, string Code)> WeekdayLookup = new(
        StringComparer.OrdinalIgnoreCase
    )
    {
        ["sunday"] = (DayOfWeek.Sunday, "SU"),
        ["sun"] = (DayOfWeek.Sunday, "SU"),
        ["monday"] = (DayOfWeek.Monday, "MO"),
        ["mon"] = (DayOfWeek.Monday, "MO"),
        ["tuesday"] = (DayOfWeek.Tuesday, "TU"),
        ["tue"] = (DayOfWeek.Tuesday, "TU"),
        ["tues"] = (DayOfWeek.Tuesday, "TU"),
        ["wednesday"] = (DayOfWeek.Wednesday, "WE"),
        ["wed"] = (DayOfWeek.Wednesday, "WE"),
        ["thursday"] = (DayOfWeek.Thursday, "TH"),
        ["thu"] = (DayOfWeek.Thursday, "TH"),
        ["thur"] = (DayOfWeek.Thursday, "TH"),
        ["thurs"] = (DayOfWeek.Thursday, "TH"),
        ["friday"] = (DayOfWeek.Friday, "FR"),
        ["fri"] = (DayOfWeek.Friday, "FR"),
        ["saturday"] = (DayOfWeek.Saturday, "SA"),
        ["sat"] = (DayOfWeek.Saturday, "SA"),
    };

    private static readonly (Regex Pattern, string Rule)[] FixedRecurrencePatterns =
    [
        (WeekdayRecurrenceRegex(), "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"),
        (WeekendRecurrenceRegex(), "FREQ=WEEKLY;BYDAY=SA,SU"),
        (DailyRecurrenceRegex(), "FREQ=DAILY"),
        (WeeklyRecurrenceRegex(), "FREQ=WEEKLY"),
        (MonthlyRecurrenceRegex(), "FREQ=MONTHLY"),
        (YearlyRecurrenceRegex(), "FREQ=YEARLY"),
    ];

    private static readonly Regex[] DatePatterns =
    [
        IsoDateRegex(),
        TodayRegex(),
        TomorrowRegex(),
        NextWeekRegex(),
        ThisWeekendRegex(),
        WeekdayDateRegex(),
    ];

    /// <summary>Finds non-overlapping natural-language token spans for inline Quick Add highlighting.</summary>
    public static IReadOnlyList<FacetQuickAddHighlightToken> HighlightTokens(string? input)
    {
        if (string.IsNullOrWhiteSpace(input))
            return [];

        List<FacetQuickAddHighlightToken> tokens = [];
        bool[] claimed = new bool[input.Length];

        void Claim(Regex regex, string kind, bool trimLeadingWhitespace = true)
        {
            foreach (Match match in regex.Matches(input))
            {
                if (!match.Success || match.Length == 0)
                    continue;
                int start = match.Index;
                int length = match.Length;
                if (trimLeadingWhitespace)
                {
                    while (length > 0 && char.IsWhiteSpace(input[start]))
                    {
                        start++;
                        length--;
                    }
                }
                if (length <= 0)
                    continue;
                bool overlaps = false;
                for (int i = start; i < start + length; i++)
                {
                    if (claimed[i])
                    {
                        overlaps = true;
                        break;
                    }
                }
                if (overlaps)
                    continue;
                for (int i = start; i < start + length; i++)
                    claimed[i] = true;
                tokens.Add(new FacetQuickAddHighlightToken(start, length, kind));
            }
        }

        Claim(DeadlineTokenRegex(), "deadline", trimLeadingWhitespace: false);
        Claim(ProjectTokenRegex(), "project");
        Claim(LabelTokenRegex(), "label");
        Claim(PriorityTokenRegex(), "priority");
        foreach ((Regex pattern, _) in FixedRecurrencePatterns)
            Claim(pattern, "recurrence");
        Claim(IntervalRecurrenceRegex(), "recurrence");
        Claim(WeekdayListRecurrenceRegex(), "recurrence");
        foreach (Regex pattern in DatePatterns)
            Claim(pattern, "date");
        Claim(ClockTimeRegex(), "date");

        tokens.Sort((a, b) => a.Start.CompareTo(b.Start));
        return tokens;
    }

    /// <summary>Parses natural-language input with contextual query defaults and optional field overrides.</summary>
    public static ParsedQuickCapture Parse(
        string input,
        DateOnly today,
        TaskListQuery? context = null,
        FacetCaptureOptions? options = null,
        Func<string, string>? resolveProjectId = null,
        Func<string, string>? resolveLabelId = null
    ) =>
        ParseCore(
            input,
            today,
            timeZoneId: TimeZoneInfo.Utc.Id,
            projects: null,
            sections: null,
            labels: null,
            defaultProjectId: null,
            context: context,
            options: options,
            literalSpans: null,
            resolveProjectId: resolveProjectId,
            resolveLabelId: resolveLabelId
        );

    /// <summary>Parses natural-language input against a workspace snapshot with timezone, section, literal-span, and unresolved-project support.</summary>
    public static ParsedQuickCapture ParseWorkspace(
        string input,
        DateOnly today,
        string timeZoneId,
        IReadOnlyList<Project> projects,
        IReadOnlyList<Section> sections,
        IReadOnlyList<Label> labels,
        string? defaultProjectId = null,
        TaskListQuery? context = null,
        FacetCaptureOptions? options = null,
        IReadOnlyList<CaptureLiteralSpan>? literalSpans = null
    )
    {
        ArgumentNullException.ThrowIfNull(projects);
        ArgumentNullException.ThrowIfNull(sections);
        ArgumentNullException.ThrowIfNull(labels);
        return ParseCore(
            input,
            today,
            string.IsNullOrWhiteSpace(timeZoneId) ? TimeZoneInfo.Utc.Id : timeZoneId,
            projects,
            sections,
            labels,
            defaultProjectId,
            context,
            options,
            literalSpans,
            resolveProjectId: null,
            resolveLabelId: null
        );
    }

    private static ParsedQuickCapture ParseCore(
        string input,
        DateOnly today,
        string timeZoneId,
        IReadOnlyList<Project>? projects,
        IReadOnlyList<Section>? sections,
        IReadOnlyList<Label>? labels,
        string? defaultProjectId,
        TaskListQuery? context,
        FacetCaptureOptions? options,
        IReadOnlyList<CaptureLiteralSpan>? literalSpans,
        Func<string, string>? resolveProjectId,
        Func<string, string>? resolveLabelId
    )
    {
        ArgumentNullException.ThrowIfNull(input);
        ScanBuffer buffer = new(input, literalSpans);

        List<string> previewProjects = [];
        List<string> previewTags = [];
        List<string> previewContexts = [];
        List<string> labelIds = [];
        List<string> newLabels = [];
        HashSet<string> newLabelKeys = new(StringComparer.OrdinalIgnoreCase);

        HashSet<string>? inactiveProjects = projects is not null
            ? FacetWorkspaceViews.InactiveProjectIds(projects)
            : null;
        string fallbackProjectId = ResolveDefaultProjectId(
            projects,
            inactiveProjects,
            defaultProjectId,
            context
        );
        string resolvedProjectId = fallbackProjectId;
        string? resolvedSectionId = null;
        string? unresolvedProject = null;

        // 1. Project & optional /Section (extracted BEFORE date words so #"Project Today Plan" is preserved)
        Match projectMatch = ProjectTokenRegex().Match(buffer.Current());
        if (projectMatch.Success && buffer.Take(projectMatch))
        {
            string projectName = (
                projectMatch.Groups[1].Success
                    ? projectMatch.Groups[1].Value
                    : projectMatch.Groups[2].Value
            ).Trim();
            string? sectionName = projectMatch.Groups[3].Success
                ? projectMatch.Groups[3].Value.Trim()
                : (projectMatch.Groups[4].Success ? projectMatch.Groups[4].Value.Trim() : null);

            if (projects is not null)
            {
                Project? matchedProject = projects.FirstOrDefault(p =>
                    !inactiveProjects!.Contains(p.Id)
                    && string.Equals(p.Name, projectName, StringComparison.OrdinalIgnoreCase)
                );
                if (matchedProject is null)
                {
                    unresolvedProject = projectName;
                }
                else
                {
                    resolvedProjectId = matchedProject.Id;
                    if (!matchedProject.IsInbox)
                        previewProjects.Add(matchedProject.Name);
                    if (!string.IsNullOrEmpty(sectionName) && sections is not null)
                    {
                        Section? matchedSection = sections.FirstOrDefault(s =>
                            !s.IsDeleted
                            && !s.IsArchived
                            && s.ProjectId == matchedProject.Id
                            && string.Equals(
                                s.Name,
                                sectionName,
                                StringComparison.OrdinalIgnoreCase
                            )
                        );
                        if (matchedSection is not null)
                            resolvedSectionId = matchedSection.Id;
                    }
                }
            }
            else if (resolveProjectId is not null)
            {
                string id = resolveProjectId(projectName);
                if (string.IsNullOrEmpty(id))
                {
                    unresolvedProject = projectName;
                }
                else
                {
                    resolvedProjectId = id;
                    previewProjects.Add(projectName);
                }
            }
            else
            {
                previewProjects.Add(projectName);
            }
        }

        // 2. Labels (@ and % sigils, quoted or unquoted)
        while (true)
        {
            Match labelMatch = LabelTokenRegex().Match(buffer.Current());
            if (!labelMatch.Success || !buffer.Take(labelMatch))
                break;
            string labelName = (
                labelMatch.Groups[1].Success
                    ? labelMatch.Groups[1].Value
                    : labelMatch.Groups[2].Value
            ).Trim();
            if (labelName.Length == 0)
                continue;
            AddParsedLabel(
                labelName,
                labels,
                resolveLabelId,
                previewTags,
                labelIds,
                newLabels,
                newLabelKeys
            );
        }

        // 3. Priority (first token wins; subsequent priority tokens remain literal in title)
        string? parsedPriority = null;
        Match priorityMatch = PriorityTokenRegex().Match(buffer.Current());
        if (priorityMatch.Success && buffer.Take(priorityMatch))
            parsedPriority = $"p{priorityMatch.Groups[1].Value}";

        // 4. Deadline {date}
        string? parsedDeadline = null;
        Match deadlineMatch = DeadlineTokenRegex().Match(buffer.Current());
        if (
            deadlineMatch.Success
            && TryParseDatePhrase(deadlineMatch.Groups[1].Value.Trim(), today, out DateOnly dlDay)
            && buffer.Take(deadlineMatch)
        )
        {
            parsedDeadline = CivilDay.Format(dlDay);
        }

        // 5. Recurrence (Scheduled vs Completion via every!)
        string? parsedRecurrence = null;
        RecurrenceBasis? parsedRecurrenceBasis = null;
        if (TryExtractRecurrence(buffer, out string? rule, out RecurrenceBasis basis))
        {
            parsedRecurrence = rule;
            parsedRecurrenceBasis = basis;
        }

        // 6. Clock time (4pm, 4:30pm, at 4pm, 14:30, at 14:30)
        TimeOnly? parsedTime = TryExtractTime(buffer);

        // 7. Due date phrase
        DateOnly? parsedDueDate = null;
        string? dueString = null;
        foreach (Regex pattern in DatePatterns)
        {
            Match dateMatch = pattern.Match(buffer.Current());
            if (!dateMatch.Success)
                continue;
            string phrase = dateMatch.Groups[1].Value;
            if (TryParseDatePhrase(phrase, today, out DateOnly day) && buffer.Take(dateMatch))
            {
                parsedDueDate = day;
                dueString = phrase;
                break;
            }
        }

        // Context defaults
        if (context is not null)
        {
            if (context.Kind == TaskListKind.Today && parsedDueDate is null)
                parsedDueDate = today;
            if (
                context.Kind == TaskListKind.Project
                && !string.IsNullOrWhiteSpace(context.Scope)
                && previewProjects.Count == 0
                && unresolvedProject is null
            )
            {
                previewProjects.Add(context.Scope);
            }
            if (
                context.Kind == TaskListKind.Tag
                && !string.IsNullOrWhiteSpace(context.Scope)
                && !previewTags.Contains(context.Scope, StringComparer.OrdinalIgnoreCase)
            )
            {
                AddParsedLabel(
                    context.Scope,
                    labels,
                    resolveLabelId,
                    previewTags,
                    labelIds,
                    newLabels,
                    newLabelKeys
                );
            }
            if (
                context.Kind == TaskListKind.Context
                && !string.IsNullOrWhiteSpace(context.Scope)
                && !previewContexts.Contains(context.Scope, StringComparer.Ordinal)
            )
            {
                previewContexts.Add(context.Scope);
            }
        }

        string? parsedDueText = parsedDueDate is DateOnly d ? CivilDay.Format(d) : null;
        string? scheduled = null;
        string? body = null;
        bool explicitDueOverride = false;
        if (options is not null)
        {
            if (options.Due is not null)
            {
                explicitDueOverride = true;
                parsedDueText = BlankToNull(options.Due.Value);
                parsedDueDate = CivilDay.TryParse(parsedDueText, out DateOnly overrideDue)
                    ? overrideDue
                    : null;
                dueString = null;
                if (parsedDueText is null)
                    parsedTime = null;
            }
            if (options.Scheduled is not null)
                scheduled = BlankToNull(options.Scheduled.Value);
            if (options.Deadline is not null)
                parsedDeadline = BlankToNull(options.Deadline.Value);
            if (options.Priority is not null)
                parsedPriority = BlankToNull(options.Priority.Value);
            if (options.Recurrence is not null)
            {
                parsedRecurrence = BlankToNull(options.Recurrence.Value);
                if (parsedRecurrence is null)
                    parsedRecurrenceBasis = null;
            }
            if (options.Projects is not null)
            {
                previewProjects = [.. options.Projects.Value];
                unresolvedProject = null;
                resolvedSectionId = null;
                resolvedProjectId =
                    previewProjects.Count > 0
                        ? ResolveProjectIdByName(
                            previewProjects[0],
                            projects,
                            inactiveProjects,
                            resolveProjectId,
                            fallbackProjectId
                        )
                        : fallbackProjectId;
            }
            if (options.Contexts is not null)
                previewContexts = [.. options.Contexts.Value];
            if (options.Tags is not null)
            {
                previewTags = [];
                labelIds = [];
                newLabels = [];
                newLabelKeys.Clear();
                foreach (string tag in options.Tags.Value)
                {
                    AddParsedLabel(
                        tag,
                        labels,
                        resolveLabelId,
                        previewTags,
                        labelIds,
                        newLabels,
                        newLabelKeys
                    );
                }
            }
            if (options.Body is not null)
                body = options.Body.Value;
        }

        // Auto-anchor due_date to today when time or recurrence is present without explicit date (unless explicitly cleared)
        if (
            !explicitDueOverride
            && parsedDueText is null
            && (parsedTime is not null || parsedRecurrence is not null)
        )
        {
            parsedDueDate = today;
            parsedDueText = CivilDay.Format(today);
        }

        string? finalDue = parsedDueText ?? scheduled;
        string? dueTimezone = finalDue is not null ? timeZoneId : null;
        string? dueDatetime =
            parsedDueDate is DateOnly dueCivil && parsedTime is TimeOnly wallTime
                ? CivilDay.ResolveWallTimeToUtcIso(dueCivil, wallTime, timeZoneId)
                : null;

        if (resolveLabelId is not null)
        {
            foreach (string ctx in previewContexts)
            {
                string id = resolveLabelId(ctx);
                if (!string.IsNullOrEmpty(id) && !labelIds.Contains(id, StringComparer.Ordinal))
                    labelIds.Add(id);
            }
        }

        string finalPriority = NormalizePriorityWire(parsedPriority);
        string title = buffer.BuildTitle();

        QuickAddPreview preview = new(
            title,
            parsedDueText,
            finalPriority,
            previewProjects.ToArray(),
            previewContexts.ToArray(),
            previewTags.ToArray(),
            parsedRecurrence
        )
        {
            Scheduled = scheduled,
            DueDatetime = dueDatetime,
            DueTimezone = dueTimezone,
            DueString = dueString,
            Deadline = parsedDeadline,
            RecurrenceBasis = parsedRecurrenceBasis?.ToString(),
            SectionId = resolvedSectionId,
            UnresolvedProject = unresolvedProject,
        };

        TaskAddArgs args = new(
            Title: title,
            ProjectId: resolvedProjectId,
            SectionId: resolvedSectionId,
            Description: body,
            Priority: ParseProtocolPriority(finalPriority),
            DueDate: finalDue,
            DueDatetime: dueDatetime,
            DueTimezone: dueTimezone,
            DueString: dueString,
            RecurrenceRule: parsedRecurrence,
            LabelIds: labelIds.Count > 0 ? labelIds : null,
            Deadline: parsedDeadline,
            RecurrenceBasis: parsedRecurrenceBasis
        );

        return new ParsedQuickCapture(preview, body, args)
        {
            NewLabels = newLabels,
            UnresolvedProject = unresolvedProject,
        };
    }

    /// <summary>Converts a UI priority wire token into protocol <see cref="Priority"/>.</summary>
    public static Priority ParseProtocolPriority(string? wire) =>
        wire?.Trim().ToUpperInvariant() switch
        {
            null or "" or "P4" or "4" or "LOW" or "NORMAL" or "NONE" => Priority.P4,
            "P1" or "1" or "HIGHEST" or "URGENT" => Priority.P1,
            "P2" or "2" or "HIGH" => Priority.P2,
            "P3" or "3" or "MEDIUM" => Priority.P3,
            _ => throw new FacetValidationException($"Unsupported priority '{wire}'."),
        };

    /// <summary>Converts a protocol <see cref="Priority"/> into the canonical UI priority wire value.</summary>
    public static string ToPriorityWire(Priority priority) =>
        priority switch
        {
            Priority.P1 => "p1",
            Priority.P2 => "p2",
            Priority.P3 => "p3",
            _ => "p4",
        };

    /// <summary>Normalizes user priority strings into canonical <c>p1</c>..<c>p4</c> wire values.</summary>
    public static string NormalizePriorityWire(string? raw) =>
        string.IsNullOrWhiteSpace(raw) ? "p4" : ToPriorityWire(ParseProtocolPriority(raw));

    private static string ResolveDefaultProjectId(
        IReadOnlyList<Project>? projects,
        HashSet<string>? inactiveProjects,
        string? defaultProjectId,
        TaskListQuery? context
    )
    {
        if (
            context?.Kind == TaskListKind.Project
            && !string.IsNullOrWhiteSpace(context.Scope)
            && projects is not null
        )
        {
            Project? scoped = projects.FirstOrDefault(p =>
                !inactiveProjects!.Contains(p.Id)
                && (
                    string.Equals(p.Id, context.Scope, StringComparison.Ordinal)
                    || string.Equals(p.Name, context.Scope, StringComparison.OrdinalIgnoreCase)
                )
            );
            if (scoped is not null)
                return scoped.Id;
        }
        if (!string.IsNullOrEmpty(defaultProjectId))
            return defaultProjectId;
        if (projects is not null)
        {
            Project? inbox = projects.FirstOrDefault(p =>
                !inactiveProjects!.Contains(p.Id) && p.IsInbox
            );
            if (inbox is not null)
                return inbox.Id;
        }
        return string.Empty;
    }

    private static string ResolveProjectIdByName(
        string name,
        IReadOnlyList<Project>? projects,
        HashSet<string>? inactiveProjects,
        Func<string, string>? resolveProjectId,
        string fallbackProjectId
    )
    {
        if (projects is not null)
        {
            Project? match = projects.FirstOrDefault(p =>
                !inactiveProjects!.Contains(p.Id)
                && string.Equals(p.Name, name, StringComparison.OrdinalIgnoreCase)
            );
            return match?.Id ?? fallbackProjectId;
        }
        return resolveProjectId is not null ? resolveProjectId(name) : fallbackProjectId;
    }

    private static void AddParsedLabel(
        string labelName,
        IReadOnlyList<Label>? labels,
        Func<string, string>? resolveLabelId,
        List<string> previewTags,
        List<string> labelIds,
        List<string> newLabels,
        HashSet<string> newLabelKeys
    )
    {
        if (labels is not null)
        {
            Label? existing = labels.FirstOrDefault(l =>
                !l.IsDeleted && string.Equals(l.Name, labelName, StringComparison.OrdinalIgnoreCase)
            );
            if (existing is not null)
            {
                if (!labelIds.Contains(existing.Id, StringComparer.Ordinal))
                    labelIds.Add(existing.Id);
                if (!previewTags.Contains(existing.Name, StringComparer.OrdinalIgnoreCase))
                    previewTags.Add(existing.Name);
            }
            else
            {
                if (newLabelKeys.Add(labelName))
                    newLabels.Add(labelName);
                if (!previewTags.Contains(labelName, StringComparer.OrdinalIgnoreCase))
                    previewTags.Add(labelName);
            }
            return;
        }

        if (!previewTags.Contains(labelName, StringComparer.Ordinal))
            previewTags.Add(labelName);
        if (resolveLabelId is not null)
        {
            string id = resolveLabelId(labelName);
            if (!string.IsNullOrEmpty(id) && !labelIds.Contains(id, StringComparer.Ordinal))
                labelIds.Add(id);
        }
    }

    private static bool TryExtractRecurrence(
        ScanBuffer buffer,
        out string? rule,
        out RecurrenceBasis basis
    )
    {
        string text = buffer.Current();
        foreach ((Regex pattern, string fixedRule) in FixedRecurrencePatterns)
        {
            Match match = pattern.Match(text);
            if (match.Success && buffer.Take(match))
            {
                rule = fixedRule;
                basis = BasisFromMatch(match.Groups[1].Value);
                return true;
            }
        }

        Match intervalMatch = IntervalRecurrenceRegex().Match(text);
        if (
            intervalMatch.Success
            && int.TryParse(
                intervalMatch.Groups[2].Value,
                NumberStyles.None,
                CultureInfo.InvariantCulture,
                out int count
            )
            && count > 0
            && TryUnitToFreq(intervalMatch.Groups[3].Value, out string? freq)
            && buffer.Take(intervalMatch)
        )
        {
            rule =
                count == 1
                    ? $"FREQ={freq}"
                    : $"FREQ={freq};INTERVAL={count.ToString(CultureInfo.InvariantCulture)}";
            basis = BasisFromMatch(intervalMatch.Groups[1].Value);
            return true;
        }

        Match weekdayList = WeekdayListRecurrenceRegex().Match(text);
        if (weekdayList.Success && buffer.Take(weekdayList))
        {
            List<string> codes = [];
            foreach (
                string token in NonWordRegex()
                    .Split(weekdayList.Groups[2].Value)
                    .Where(t => t.Length > 0)
            )
            {
                if (
                    WeekdayLookup.TryGetValue(token, out (DayOfWeek Day, string Code) found)
                    && !codes.Contains(found.Code, StringComparer.Ordinal)
                )
                {
                    codes.Add(found.Code);
                }
            }
            if (codes.Count > 0)
            {
                rule = $"FREQ=WEEKLY;BYDAY={string.Join(',', codes)}";
                basis = BasisFromMatch(weekdayList.Groups[1].Value);
                return true;
            }
        }

        rule = null;
        basis = RecurrenceBasis.Scheduled;
        return false;
    }

    private static RecurrenceBasis BasisFromMatch(string phrase) =>
        phrase.TrimStart().StartsWith("every!", StringComparison.OrdinalIgnoreCase)
            ? RecurrenceBasis.Completion
            : RecurrenceBasis.Scheduled;

    private static TimeOnly? TryExtractTime(ScanBuffer buffer)
    {
        Match match = ClockTimeRegex().Match(buffer.Current());
        if (!match.Success)
            return null;

        bool hasMeridiem = match.Groups[3].Success;
        string hourText = hasMeridiem ? match.Groups[1].Value : match.Groups[4].Value;
        string minuteText = hasMeridiem
            ? (match.Groups[2].Success ? match.Groups[2].Value : "0")
            : match.Groups[5].Value;

        if (
            !int.TryParse(hourText, NumberStyles.None, CultureInfo.InvariantCulture, out int hour)
            || !int.TryParse(
                minuteText,
                NumberStyles.None,
                CultureInfo.InvariantCulture,
                out int minute
            )
            || minute > 59
            || hour > 23
        )
        {
            return null;
        }

        if (hasMeridiem)
        {
            if (hour is < 1 or > 12)
                return null;
            bool isPm = match.Groups[3].Value.Equals("pm", StringComparison.OrdinalIgnoreCase);
            hour = (hour % 12) + (isPm ? 12 : 0);
        }

        return buffer.Take(match) ? new TimeOnly(hour, minute) : null;
    }

    private static bool TryParseDatePhrase(string phrase, DateOnly today, out DateOnly date)
    {
        if (CivilDay.TryParse(phrase, out date))
            return true;

        string normalized = WhitespaceRegex().Replace(phrase.Trim(), " ").ToUpperInvariant();
        if (normalized is "TODAY" or "TONIGHT")
        {
            date = today;
            return true;
        }
        if (normalized is "TOMORROW" or "TMR")
        {
            date = today.AddDays(1);
            return true;
        }
        if (normalized == "NEXT WEEK")
        {
            date = FollowingWeekday(today, DayOfWeek.Monday, skipUpcoming: false);
            return true;
        }
        if (normalized == "THIS WEEKEND")
        {
            date = FollowingWeekday(today, DayOfWeek.Saturday, skipUpcoming: false);
            return true;
        }

        bool hasNext = normalized.StartsWith("NEXT ", StringComparison.Ordinal);
        string dayName = hasNext ? normalized[5..] : normalized;
        if (WeekdayLookup.TryGetValue(dayName, out (DayOfWeek Day, string Code) found))
        {
            date = FollowingWeekday(today, found.Day, skipUpcoming: hasNext);
            return true;
        }

        date = default;
        return false;
    }

    private static DateOnly FollowingWeekday(DateOnly today, DayOfWeek target, bool skipUpcoming)
    {
        int delta = ((int)target - (int)today.DayOfWeek + 7) % 7;
        int days = delta + (delta == 0 || skipUpcoming ? 7 : 0);
        return today.AddDays(days);
    }

    private static bool TryUnitToFreq(string word, out string? freq)
    {
        switch (word.ToUpperInvariant())
        {
            case "DAY" or "DAYS":
                freq = "DAILY";
                return true;
            case "WEEK" or "WEEKS":
                freq = "WEEKLY";
                return true;
            case "MONTH" or "MONTHS":
                freq = "MONTHLY";
                return true;
            case "YEAR" or "YEARS":
                freq = "YEARLY";
                return true;
            default:
                freq = null;
                return false;
        }
    }

    private static string? BlankToNull(string? value) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private sealed class ScanBuffer
    {
        private readonly string _raw;
        private readonly char[] _scan;
        private readonly List<(int Start, int End)> _removed = [];

        internal ScanBuffer(string raw, IReadOnlyList<CaptureLiteralSpan>? literalSpans)
        {
            _raw = raw;
            _scan = raw.ToCharArray();
            if (literalSpans is null)
                return;
            foreach (CaptureLiteralSpan span in literalSpans)
            {
                int start = Math.Clamp(span.Start, 0, _scan.Length);
                int end = Math.Clamp(span.End, start, _scan.Length);
                for (int i = start; i < end; i++)
                    _scan[i] = '\u00B7';
            }
        }

        internal string Current() => new(_scan);

        internal bool Take(Match match)
        {
            string phrase = match.Value.Trim();
            if (phrase.Length == 0)
                return false;
            int offset = match.Value.IndexOf(phrase, StringComparison.Ordinal);
            int start = match.Index + offset;
            int end = start + phrase.Length;
            for (int i = start; i < end; i++)
                _scan[i] = '\u00B7';
            _removed.Add((start, end));
            return true;
        }

        internal string BuildTitle()
        {
            string result = _raw;
            foreach ((int start, int end) in _removed.OrderByDescending(r => r.Start))
                result = string.Concat(result.AsSpan(0, start), " ", result.AsSpan(end));
            return WhitespaceRegex().Replace(result.Trim(), " ");
        }
    }

    [GeneratedRegex(
        @"(?:^|\s)#(?:""([^""]+)""|([\w-]+))(?:\/(?:""([^""]+)""|([\w-]+)))?(?=\s|$)",
        RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex ProjectTokenRegex();

    [GeneratedRegex(
        @"(?:^|\s)[@%](?:""([^""]+)""|([\w-]+))(?=\s|$)",
        RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex LabelTokenRegex();

    [GeneratedRegex(
        @"(?:^|\s)(?:p|!)([1-4])(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex PriorityTokenRegex();

    [GeneratedRegex(@"\{([^{}]+)\}", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 1000)]
    private static partial Regex DeadlineTokenRegex();

    [GeneratedRegex(
        @"(?:^|\s)(every!?\s+(?:weekday|workday)s?)(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex WeekdayRecurrenceRegex();

    [GeneratedRegex(
        @"(?:^|\s)(every!?\s+weekend)(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex WeekendRecurrenceRegex();

    [GeneratedRegex(
        @"(?:^|\s)(every!?\s+day|daily)(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex DailyRecurrenceRegex();

    [GeneratedRegex(
        @"(?:^|\s)(every!?\s+week|weekly)(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex WeeklyRecurrenceRegex();

    [GeneratedRegex(
        @"(?:^|\s)(every!?\s+month|monthly)(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex MonthlyRecurrenceRegex();

    [GeneratedRegex(
        @"(?:^|\s)(every!?\s+year|yearly|annually)(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex YearlyRecurrenceRegex();

    [GeneratedRegex(
        @"(?:^|\s)(every!?\s+(\d+)\s+(day|week|month|year)s?)(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex IntervalRecurrenceRegex();

    [GeneratedRegex(
        @"(?:^|\s)(every!?\s+((?:"
            + WeekdayPattern
            + @")(?:(?:\s*,\s*|\s+and\s+|\s+)(?:"
            + WeekdayPattern
            + @"))*))(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex WeekdayListRecurrenceRegex();

    [GeneratedRegex(
        @"(?:^|\s)(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?=\s|$)|(?:^|\s)(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex ClockTimeRegex();

    [GeneratedRegex(
        @"(?:^|\s)(\d{4}-\d{2}-\d{2})(?=\s|$)",
        RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex IsoDateRegex();

    [GeneratedRegex(
        @"(?:^|\s)(today|tonight)(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex TodayRegex();

    [GeneratedRegex(
        @"(?:^|\s)(tomorrow|tmr)(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex TomorrowRegex();

    [GeneratedRegex(
        @"(?:^|\s)(next\s+week)(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex NextWeekRegex();

    [GeneratedRegex(
        @"(?:^|\s)(this\s+weekend)(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex ThisWeekendRegex();

    [GeneratedRegex(
        @"(?:^|\s)((?:next\s+)?(?:" + WeekdayPattern + @"))(?=\s|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex WeekdayDateRegex();

    [GeneratedRegex(@"\W+", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 1000)]
    private static partial Regex NonWordRegex();

    [GeneratedRegex(@"\s+", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 1000)]
    private static partial Regex WhitespaceRegex();
}

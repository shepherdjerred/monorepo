using System.Diagnostics.CodeAnalysis;
using System.Text;
using System.Text.RegularExpressions;
using TaskNotes.Protocol;
using ProtocolTask = TaskNotes.Protocol.Task;

namespace TaskNotes.Windows.Host;

/// <summary>Structured syntax error categories for the Todoist-style saved filter DSL.</summary>
public enum FacetFilterErrorKind
{
    /// <summary>Malformed or retired syntax (for example legacy JSON payloads or stray tokens).</summary>
    InvalidSyntax,

    /// <summary>Missing closing parenthesis <c>)</c>.</summary>
    UnclosedGroup,

    /// <summary>Missing operand beside a boolean operator.</summary>
    MissingOperand,

    /// <summary>Invalid ISO civil date (<c>YYYY-MM-DD</c>) in a date/deadline condition.</summary>
    InvalidDate,

    /// <summary>Unsupported colon condition or bare sigil (<c>#</c>, <c>@</c>, <c>/</c>).</summary>
    UnsupportedCondition,
}

/// <summary>Thrown when a saved filter query violates the canonical Facet filter DSL grammar.</summary>
public sealed class FacetFilterParseException : Exception
{
    /// <summary>Initializes a filter parse error with its structured category and user-facing message.</summary>
    public FacetFilterParseException(FacetFilterErrorKind kind, string message)
        : base(message)
    {
        Kind = kind;
    }

    /// <summary>Gets the canonical error kind.</summary>
    public FacetFilterErrorKind Kind { get; }
}

/// <summary>Workspace snapshot and temporal context used to evaluate a compiled saved filter.</summary>
public sealed record FacetFilterContext(
    IReadOnlyList<ProtocolTask> Tasks,
    IReadOnlyList<Project> Projects,
    IReadOnlyList<Section> Sections,
    IReadOnlyList<Label> Labels,
    DateOnly Today,
    TimeZoneInfo TimeZone
);

/// <summary>Compiled Todoist-style boolean filter expression.</summary>
public sealed class ParsedFacetFilter
{
    private readonly Func<ProtocolTask, EvalIndex, bool> _predicate;

    internal ParsedFacetFilter(
        Func<ProtocolTask, EvalIndex, bool> predicate,
        bool includesCompleted
    )
    {
        _predicate = predicate;
        IncludesCompleted = includesCompleted;
    }

    internal bool InvokePredicate(ProtocolTask task, EvalIndex index) => _predicate(task, index);

    /// <summary>Gets whether the filter explicitly references the <c>completed</c> condition.</summary>
    public bool IncludesCompleted { get; }

    /// <summary>Evaluates the filter against the workspace, excluding subtasks, deleted tasks, and archived-project hierarchies.</summary>
    public IReadOnlyList<ProtocolTask> Evaluate(FacetFilterContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        EvalIndex index = new(context);
        List<ProtocolTask> matches = [];
        foreach (ProtocolTask task in context.Tasks)
        {
            if (task.IsDeleted || !string.IsNullOrEmpty(task.ParentId))
                continue;
            if (index.InactiveProjects.Contains(task.ProjectId))
                continue;
            if (!IncludesCompleted && task.Completed)
                continue;
            if (_predicate(task, index))
                matches.Add(task);
        }
        matches.Sort(FacetWorkspaceViews.CompareTasks);
        return matches;
    }

    internal sealed class EvalIndex
    {
        internal EvalIndex(FacetFilterContext context)
        {
            TodayText = CivilDay.Format(context.Today);
            TomorrowText = CivilDay.Format(context.Today.AddDays(1));
            SevenDaysEndText = CivilDay.Format(context.Today.AddDays(7));
            TimeZone = context.TimeZone;
            InactiveProjects = FacetWorkspaceViews.InactiveProjectIds(context.Projects);
            ActiveProjectsById = context
                .Projects.Where(p => !InactiveProjects.Contains(p.Id))
                .ToDictionary(p => p.Id, StringComparer.Ordinal);
            ActiveSectionsById = context
                .Sections.Where(s => !s.IsDeleted && !s.IsArchived)
                .ToDictionary(s => s.Id, StringComparer.Ordinal);
            ActiveLabelsById = context
                .Labels.Where(l => !l.IsDeleted)
                .ToDictionary(l => l.Id, StringComparer.Ordinal);
        }

        internal string TodayText { get; }
        internal string TomorrowText { get; }
        internal string SevenDaysEndText { get; }
        internal TimeZoneInfo TimeZone { get; }
        internal HashSet<string> InactiveProjects { get; }
        internal Dictionary<string, Project> ActiveProjectsById { get; }
        internal Dictionary<string, Section> ActiveSectionsById { get; }
        internal Dictionary<string, Label> ActiveLabelsById { get; }
    }
}

/// <summary>Parses and evaluates the canonical Todoist-style Facet filter DSL (<c>! &gt; &amp; &gt; |</c>).</summary>
public static partial class FacetFilterEvaluator
{
    private const int MaxDepth = 64;

    private static readonly HashSet<string> NamedConditions = new(StringComparer.OrdinalIgnoreCase)
    {
        "no date",
        "7 days",
        "next 7 days",
        "no deadline",
    };

    /// <summary>Compiles a filter query string into a reusable <see cref="ParsedFacetFilter"/>.</summary>
    public static ParsedFacetFilter Parse(string query)
    {
        ArgumentNullException.ThrowIfNull(query);
        string trimmed = query.Trim();
        if (trimmed.Length == 0)
            return new ParsedFacetFilter(static (_, _) => true, includesCompleted: false);
        if (trimmed.StartsWith('{', StringComparison.Ordinal))
        {
            throw new FacetFilterParseException(
                FacetFilterErrorKind.InvalidSyntax,
                "Legacy JSON filter syntax is not supported."
            );
        }

        string[] tokens = Tokenize(trimmed);

        int position = 0;
        ParsedFacetFilter result = ParseExpression(tokens, ref position, depth: 0);
        if (position < tokens.Length)
        {
            throw new FacetFilterParseException(
                FacetFilterErrorKind.InvalidSyntax,
                "Separate conditions with & or |."
            );
        }
        return result;
    }

    private static ParsedFacetFilter ParseExpression(string[] tokens, ref int position, int depth)
    {
        ParsedFacetFilter current = ParseConjunction(tokens, ref position, depth);
        while (Accept(tokens, ref position, "|"))
        {
            ParsedFacetFilter right = ParseConjunction(tokens, ref position, depth);
            current = Combine(current, right, union: true);
        }
        return current;
    }

    private static ParsedFacetFilter ParseConjunction(string[] tokens, ref int position, int depth)
    {
        ParsedFacetFilter current = ParsePrimary(tokens, ref position, depth);
        while (Accept(tokens, ref position, "&"))
        {
            ParsedFacetFilter right = ParsePrimary(tokens, ref position, depth);
            current = Combine(current, right, union: false);
        }
        return current;
    }

    private static ParsedFacetFilter ParsePrimary(string[] tokens, ref int position, int depth)
    {
        if (depth > MaxDepth)
        {
            throw new FacetFilterParseException(
                FacetFilterErrorKind.InvalidSyntax,
                "This filter has too many nested conditions."
            );
        }
        if (Accept(tokens, ref position, "!"))
        {
            ParsedFacetFilter child = ParsePrimary(tokens, ref position, depth + 1);
            return new ParsedFacetFilter(
                (task, index) => !child.InvokePredicate(task, index),
                child.IncludesCompleted
            );
        }
        if (Accept(tokens, ref position, "("))
        {
            ParsedFacetFilter child = ParseExpression(tokens, ref position, depth + 1);
            if (!Accept(tokens, ref position, ")"))
            {
                throw new FacetFilterParseException(
                    FacetFilterErrorKind.UnclosedGroup,
                    "Close the group with )."
                );
            }
            return child;
        }
        if (position >= tokens.Length)
        {
            throw new FacetFilterParseException(
                FacetFilterErrorKind.MissingOperand,
                "Enter a condition, such as today or #Work."
            );
        }
        string term = tokens[position++];
        if (term is ")" or "|" or "&")
        {
            throw new FacetFilterParseException(
                FacetFilterErrorKind.MissingOperand,
                "Enter a condition, such as today or #Work."
            );
        }
        return BuildTermFilter(term);
    }

    private static bool Accept(string[] tokens, ref int position, string expected)
    {
        if (position < tokens.Length && tokens[position] == expected)
        {
            position++;
            return true;
        }
        return false;
    }

    private static ParsedFacetFilter Combine(
        ParsedFacetFilter left,
        ParsedFacetFilter right,
        bool union
    ) =>
        new(
            union
                ? (task, index) =>
                    left.InvokePredicate(task, index) || right.InvokePredicate(task, index)
                : (task, index) =>
                    left.InvokePredicate(task, index) && right.InvokePredicate(task, index),
            left.IncludesCompleted || right.IncludesCompleted
        );

    private static ParsedFacetFilter BuildTermFilter(string raw)
    {
        string trimmed = raw.Trim();
        if (TryUnescapeQuotedLiteral(trimmed, out string? literalNeedle))
        {
            if (literalNeedle.Length == 0)
            {
                throw new FacetFilterParseException(
                    FacetFilterErrorKind.MissingOperand,
                    "Enter a condition, such as today or #Work."
                );
            }
            return new ParsedFacetFilter(
                (task, _) =>
                    task.Title.Contains(literalNeedle, StringComparison.OrdinalIgnoreCase)
                    || task.Description.Contains(literalNeedle, StringComparison.OrdinalIgnoreCase),
                includesCompleted: false
            );
        }

        Match dateMatch = DateConditionRegex().Match(trimmed);
        if (dateMatch.Success)
        {
            bool isDeadline = dateMatch
                .Groups[1]
                .Value.Equals("deadline", StringComparison.OrdinalIgnoreCase);
            bool isBefore = dateMatch
                .Groups[2]
                .Value.Equals("before", StringComparison.OrdinalIgnoreCase);
            string expectedRaw = dateMatch.Groups[3].Value.Trim();
            if (!CivilDay.TryParse(expectedRaw, out DateOnly expectedDate))
            {
                throw new FacetFilterParseException(
                    FacetFilterErrorKind.InvalidDate,
                    "Enter a date as YYYY-MM-DD."
                );
            }
            string expected = CivilDay.Format(expectedDate);
            return new ParsedFacetFilter(
                (task, index) =>
                {
                    string? actual = isDeadline
                        ? task.Deadline
                        : CivilDay.EffectiveCivilDay(task, index.TimeZone);
                    if (string.IsNullOrEmpty(actual))
                        return false;
                    int cmp = string.CompareOrdinal(actual, expected);
                    return isBefore ? cmp < 0 : cmp > 0;
                },
                includesCompleted: false
            );
        }

        if (trimmed.Contains(':', StringComparison.Ordinal) || trimmed is "@" or "#" or "/")
        {
            throw new FacetFilterParseException(
                FacetFilterErrorKind.UnsupportedCondition,
                $"Unsupported condition: {raw}"
            );
        }

        string[] words =
            NamedConditions.Contains(trimmed) || trimmed[0] is '@' or '#' or '/'
                ? [trimmed]
                : WhitespaceRegex().Split(trimmed);
        bool includesCompleted = words.Any(w =>
            w.Equals("completed", StringComparison.OrdinalIgnoreCase)
        );
        return new ParsedFacetFilter(
            (task, index) => words.All(word => MatchesSingleTerm(task, index, word)),
            includesCompleted
        );
    }

    private static bool MatchesSingleTerm(
        ProtocolTask task,
        ParsedFacetFilter.EvalIndex index,
        string term
    )
    {
        string upper = term.ToUpperInvariant();
        string? due = CivilDay.EffectiveCivilDay(task, index.TimeZone);
        switch (upper)
        {
            case "TODAY":
                return due == index.TodayText;
            case "TOMORROW":
                return due == index.TomorrowText;
            case "OVERDUE":
                return due is not null && string.CompareOrdinal(due, index.TodayText) < 0;
            case "UPCOMING":
                return due is not null && string.CompareOrdinal(due, index.TodayText) >= 0;
            case "NODATE" or "NO DATE":
                return due is null;
            case "7 DAYS" or "NEXT 7 DAYS":
                return due is not null
                    && string.CompareOrdinal(due, index.TodayText) >= 0
                    && string.CompareOrdinal(due, index.SevenDaysEndText) < 0;
            case "NO DEADLINE":
                return string.IsNullOrEmpty(task.Deadline);
            case "DEADLINE":
                return !string.IsNullOrEmpty(task.Deadline);
            case "RECURRING":
                return task.IsRecurring;
            case "COMPLETED":
                return task.Completed;
            case "P1":
                return task.Priority == Priority.P1;
            case "P2":
                return task.Priority == Priority.P2;
            case "P3":
                return task.Priority == Priority.P3;
            case "P4":
                return task.Priority == Priority.P4;
        }

        if (term.StartsWith('#', StringComparison.Ordinal))
        {
            string projectNeedle = Unquote(term[1..]);
            return index.ActiveProjectsById.TryGetValue(task.ProjectId, out Project? project)
                && project.Name.Contains(projectNeedle, StringComparison.OrdinalIgnoreCase);
        }

        if (term.StartsWith('@', StringComparison.Ordinal))
        {
            string labelNeedle = Unquote(term[1..]);
            foreach (string labelId in task.LabelIds)
            {
                if (
                    index.ActiveLabelsById.TryGetValue(labelId, out Label? label)
                    && label.Name.Equals(labelNeedle, StringComparison.OrdinalIgnoreCase)
                )
                {
                    return true;
                }
            }
            return false;
        }

        if (term.StartsWith('/', StringComparison.Ordinal))
        {
            string sectionNeedle = Unquote(term[1..]);
            return task.SectionId is not null
                && index.ActiveSectionsById.TryGetValue(task.SectionId, out Section? section)
                && section.Name.Contains(sectionNeedle, StringComparison.OrdinalIgnoreCase);
        }

        return task.Title.Contains(term, StringComparison.OrdinalIgnoreCase)
            || task.Description.Contains(term, StringComparison.OrdinalIgnoreCase);
    }

    private static string Unquote(string value) =>
        TryUnescapeQuotedLiteral(value, out string? unescaped) ? unescaped.Trim() : value.Trim();

    private static string[] Tokenize(string input)
    {
        List<string> tokens = [];
        StringBuilder current = new();
        bool inQuotes = false;

        void Flush()
        {
            string value = current.ToString().Trim();
            if (value.Length > 0)
                tokens.Add(value);
            current.Clear();
        }

        for (int i = 0; i < input.Length; i++)
        {
            char c = input[i];
            if (inQuotes)
            {
                current.Append(c);
                if (c == '\\' && i + 1 < input.Length)
                {
                    current.Append(input[++i]);
                }
                else if (c == '"')
                {
                    inQuotes = false;
                }
                continue;
            }

            if (c == '"')
            {
                inQuotes = true;
                current.Append(c);
                continue;
            }

            if (c is '(' or ')' or '!' or '|' or '&')
            {
                Flush();
                tokens.Add(c.ToString());
                continue;
            }

            if (TryMatchBooleanKeyword(input, i, out string? op, out int length))
            {
                Flush();
                tokens.Add(op);
                i += length - 1;
                continue;
            }

            if (char.IsWhiteSpace(c))
            {
                int next = i + 1;
                while (next < input.Length && char.IsWhiteSpace(input[next]))
                    next++;
                if (
                    next < input.Length
                    && input[next] is '#' or '@' or '/'
                    && (current.Length > 0 || (tokens.Count > 0 && tokens[^1] == ")"))
                )
                {
                    Flush();
                    tokens.Add("&");
                    i = next - 1;
                    continue;
                }
                if (current.Length == 0)
                    continue;
            }

            current.Append(c);
        }

        if (inQuotes)
        {
            throw new FacetFilterParseException(
                FacetFilterErrorKind.InvalidSyntax,
                "Close the quoted text with \"."
            );
        }

        Flush();
        return tokens.ToArray();
    }

    private static bool TryMatchBooleanKeyword(
        string input,
        int index,
        [NotNullWhen(true)] out string? op,
        out int length
    )
    {
        if (index > 0 && IsWordChar(input[index - 1]))
        {
            op = null;
            length = 0;
            return false;
        }
        if (MatchesKeywordAt(input, index, "AND"))
        {
            op = "&";
            length = 3;
            return true;
        }
        if (MatchesKeywordAt(input, index, "OR"))
        {
            op = "|";
            length = 2;
            return true;
        }
        if (MatchesKeywordAt(input, index, "NOT"))
        {
            op = "!";
            length = 3;
            return true;
        }
        op = null;
        length = 0;
        return false;
    }

    private static bool MatchesKeywordAt(string input, int index, string keyword) =>
        index + keyword.Length <= input.Length
        && input.AsSpan(index, keyword.Length).SequenceEqual(keyword)
        && (index + keyword.Length == input.Length || !IsWordChar(input[index + keyword.Length]));

    private static bool IsWordChar(char c) => char.IsLetterOrDigit(c) || c == '_';

    private static bool TryUnescapeQuotedLiteral(
        string value,
        [NotNullWhen(true)] out string? unescaped
    )
    {
        unescaped = null;
        if (value.Length < 2 || value[0] != '"' || value[^1] != '"')
            return false;
        StringBuilder sb = new(value.Length - 2);
        for (int i = 1; i < value.Length - 1; i++)
        {
            char c = value[i];
            if (c == '\\' && i + 1 < value.Length - 1)
            {
                sb.Append(value[++i]);
            }
            else if (c == '"')
            {
                return false;
            }
            else
            {
                sb.Append(c);
            }
        }
        unescaped = sb.ToString();
        return true;
    }

    [GeneratedRegex(
        @"^(due|deadline)\s+(before|after):(.*)$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 1000
    )]
    private static partial Regex DateConditionRegex();

    [GeneratedRegex(@"\s+", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 1000)]
    private static partial Regex WhitespaceRegex();
}

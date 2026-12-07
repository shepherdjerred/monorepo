using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using TaskNotes.Protocol;

namespace TaskNotes.Windows.Host;

/// <summary>Result of advancing a recurring task on completion.</summary>
/// <param name="NextDate">Next civil date (<c>yyyy-MM-dd</c>), or null when series terminates.</param>
/// <param name="UpdatedRule">Updated <c>RRULE</c> (for example decremented <c>COUNT</c>), or null.</param>
/// <param name="ShouldComplete">True when the series has reached <c>UNTIL</c> or <c>COUNT</c> exhaustion.</param>
/// <param name="NextDatetime">Canonical UTC ISO-8601 instant (<c>yyyy-MM-ddTHH:mm:ss.fffZ</c>) for the next occurrence, or null when series terminates.</param>
public sealed record NextOccurrenceResult(
    string? NextDate,
    string? UpdatedRule,
    bool ShouldComplete,
    string? NextDatetime = null
);

/// <summary>Pure C# RFC 5545 recurrence parser, builder, and occurrence calculator.</summary>
public sealed class RecurrenceCodec : IRecurrenceEditor
{
    private static readonly DayOfWeek[] IsoWeekdays =
    [
        DayOfWeek.Monday,
        DayOfWeek.Tuesday,
        DayOfWeek.Wednesday,
        DayOfWeek.Thursday,
        DayOfWeek.Friday,
        DayOfWeek.Saturday,
        DayOfWeek.Sunday,
    ];

    /// <summary>Shared stateless recurrence editor instance.</summary>
    public static RecurrenceCodec Shared { get; } = new();

    /// <inheritdoc />
    public Task<RecurrenceProjection> ProjectAsync(
        string rule,
        string? scheduled,
        string? dateCreated,
        string today,
        CancellationToken cancellationToken = default
    )
    {
        cancellationToken.ThrowIfCancellationRequested();
        ArgumentNullException.ThrowIfNull(rule);
        if (!TryParseCivilDate(today, out DateOnly todayDate))
            throw new FacetValidationException("Today must be an ISO civil date (YYYY-MM-DD).");

        DateOnly? anchor = null;
        if (!string.IsNullOrEmpty(scheduled))
        {
            if (!TryParseCivilDate(scheduled, out DateOnly scheduledDate))
                return System.Threading.Tasks.Task.FromResult(
                    new RecurrenceProjection(today, null)
                );
            anchor = scheduledDate;
        }
        else if (!string.IsNullOrEmpty(dateCreated))
        {
            if (!TryParseCreatedAnchor(dateCreated, out DateOnly createdDate))
                return System.Threading.Tasks.Task.FromResult(
                    new RecurrenceProjection(today, null)
                );
            anchor = createdDate;
        }

        (string cleanRule, DateOnly? ruleDtStart, bool hasDateTimeDtStart) = ExtractRuleSegments(
            rule
        );
        DateOnly? effectiveAnchor = anchor ?? ruleDtStart;
        string startText = (effectiveAnchor ?? todayDate).ToString(
            "yyyy-MM-dd",
            CultureInfo.InvariantCulture
        );

        if (string.IsNullOrWhiteSpace(rule))
        {
            return System.Threading.Tasks.Task.FromResult(
                new RecurrenceProjection(
                    startText,
                    new RecurrenceDraft(1, new RecurrencePattern.Daily(), new RecurrenceEnd.Never())
                )
            );
        }

        if (
            rule.Contains('\n', StringComparison.Ordinal)
            || rule.Contains('\r', StringComparison.Ordinal)
            || hasDateTimeDtStart
        )
        {
            return System.Threading.Tasks.Task.FromResult(
                new RecurrenceProjection(startText, null)
            );
        }

        RecurrenceDraft? draft = TryProjectDraft(cleanRule, effectiveAnchor);
        return System.Threading.Tasks.Task.FromResult(new RecurrenceProjection(startText, draft));
    }

    /// <inheritdoc />
    public Task<RecurrencePattern> PatternAsync(
        RecurrenceFrequency frequency,
        string start,
        CancellationToken cancellationToken = default
    )
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!TryParseCivilDate(start, out DateOnly anchor))
            throw new FacetValidationException("Recurrence start must be YYYY-MM-DD.");

        RecurrencePattern pattern = frequency switch
        {
            RecurrenceFrequency.Daily => new RecurrencePattern.Daily(),
            RecurrenceFrequency.Weekly => new RecurrencePattern.Weekly([anchor.DayOfWeek]),
            RecurrenceFrequency.Monthly => new RecurrencePattern.MonthlyDayOfMonth(
                checked((byte)anchor.Day)
            ),
            RecurrenceFrequency.Yearly => new RecurrencePattern.YearlyMonthDay(
                checked((byte)anchor.Month),
                checked((byte)anchor.Day)
            ),
            _ => throw new ArgumentOutOfRangeException(nameof(frequency)),
        };
        return System.Threading.Tasks.Task.FromResult(pattern);
    }

    /// <inheritdoc />
    public Task<string> BuildAsync(
        RecurrenceDraft draft,
        string start,
        CancellationToken cancellationToken = default
    )
    {
        cancellationToken.ThrowIfCancellationRequested();
        ArgumentNullException.ThrowIfNull(draft);
        if (!TryParseCivilDate(start, out DateOnly anchorDate))
            throw new FacetValidationException("Recurrence start must be YYYY-MM-DD.");
        if (draft.Interval == 0)
            throw new FacetValidationException("recurrence interval must be positive");

        StringBuilder builder = new();
        switch (draft.Pattern)
        {
            case RecurrencePattern.Daily:
                builder.Append("FREQ=DAILY");
                AppendInterval(builder, draft.Interval);
                break;

            case RecurrencePattern.Weekly weekly:
                if (weekly.Weekdays.Count == 0)
                    throw new FacetValidationException("select at least one weekday");
                foreach (DayOfWeek day in weekly.Weekdays)
                    _ = FormatWeekday(day);
                string[] orderedDays = IsoWeekdays
                    .Where(day => weekly.Weekdays.Contains(day))
                    .Select(FormatWeekday)
                    .ToArray();
                builder.Append("FREQ=WEEKLY");
                AppendInterval(builder, draft.Interval);
                builder.Append(";BYDAY=").Append(string.Join(',', orderedDays));
                break;

            case RecurrencePattern.MonthlyDayOfMonth monthlyDay:
                if (monthlyDay.Day is < 1 or > 31)
                    throw new FacetValidationException("day of month must be between 1 and 31");
                builder.Append("FREQ=MONTHLY");
                AppendInterval(builder, draft.Interval);
                builder
                    .Append(";BYMONTHDAY=")
                    .Append(monthlyDay.Day.ToString(CultureInfo.InvariantCulture));
                break;

            case RecurrencePattern.MonthlyOrdinalWeekday monthlyOrdinal:
                string prefix = FormatOrdinal(monthlyOrdinal.Ordinal);
                string weekday = FormatWeekday(monthlyOrdinal.Weekday);
                builder.Append("FREQ=MONTHLY");
                AppendInterval(builder, draft.Interval);
                builder.Append(";BYDAY=").Append(prefix).Append(weekday);
                break;

            case RecurrencePattern.YearlyMonthDay yearly:
                if (yearly.Month is < 1 or > 12)
                    throw new FacetValidationException("month must be between 1 and 12");
                int maxDays = DateTime.DaysInMonth(2024, yearly.Month);
                if (yearly.Day < 1 || yearly.Day > maxDays)
                    throw new FacetValidationException(
                        "day is out of range for the selected month"
                    );
                // Protocol recurrence steps yearly rules from the anchor's month; never emit unsupported BYMONTH=.
                builder.Append("FREQ=YEARLY");
                AppendInterval(builder, draft.Interval);
                if (yearly.Day != anchorDate.Day)
                {
                    builder
                        .Append(";BYMONTHDAY=")
                        .Append(yearly.Day.ToString(CultureInfo.InvariantCulture));
                }
                break;

            default:
                throw new InvalidOperationException(
                    $"Unsupported recurrence pattern '{draft.Pattern.GetType().Name}'."
                );
        }

        switch (draft.Ending)
        {
            case RecurrenceEnd.Never:
                break;
            case RecurrenceEnd.OnDate onDate:
                if (!TryParseCivilDate(onDate.Date, out DateOnly untilDate))
                    throw new FacetValidationException("UNTIL date must be YYYY-MM-DD.");
                builder
                    .Append(";UNTIL=")
                    .Append(untilDate.ToString("yyyyMMdd", CultureInfo.InvariantCulture));
                break;
            case RecurrenceEnd.AfterOccurrences after:
                if (after.Count == 0)
                    throw new FacetValidationException("occurrence count must be positive");
                builder
                    .Append(";COUNT=")
                    .Append(after.Count.ToString(CultureInfo.InvariantCulture));
                break;
            default:
                throw new InvalidOperationException(
                    $"Unsupported recurrence ending '{draft.Ending.GetType().Name}'."
                );
        }

        return System.Threading.Tasks.Task.FromResult(builder.ToString());
    }

    /// <summary>Computes the next occurrence date and updated rule when completing an untimed scheduled recurring task.</summary>
    public static NextOccurrenceResult ComputeNextOccurrence(
        string recurrenceRule,
        string? currentDueDate,
        DateOnly today
    ) =>
        ComputeNextOccurrence(
            recurrenceRule,
            currentDueDate,
            dueDatetime: null,
            dueTimezone: null,
            basis: RecurrenceBasis.Scheduled,
            completedAt: null,
            referenceDate: today
        );

    /// <summary>Computes the canonical next occurrence supporting Scheduled/Completion basis, overdue catch-up, DST wall-clock stepping, and timestamp UNTIL precision.</summary>
    public static NextOccurrenceResult ComputeNextOccurrence(
        string recurrenceRule,
        string? dueDate,
        string? dueDatetime,
        string? dueTimezone,
        RecurrenceBasis? basis = null,
        DateTimeOffset? completedAt = null,
        DateOnly? referenceDate = null
    )
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(recurrenceRule);
        if (!TryParseRRule(recurrenceRule, out ParsedRRule? parsed) || parsed is null)
            return new NextOccurrenceResult(null, recurrenceRule, ShouldComplete: true);
        if (parsed.Count is <= 1)
            return new NextOccurrenceResult(null, recurrenceRule, ShouldComplete: true);

        TimeZoneInfo zone = CivilDay.ResolveTimeZone(dueTimezone);
        bool timed = !string.IsNullOrWhiteSpace(dueDatetime);
        DateTime originalUtc = ResolveAnchorUtc(
            dueDate,
            dueDatetime,
            parsed,
            completedAt,
            referenceDate
        );

        DateTime anchor = timed ? CivilDay.ToLocalWallClock(originalUtc, zone) : originalUtc;
        DateTime? completed = completedAt is DateTimeOffset comp
            ? CivilDay.ToLocalWallClock(comp.UtcDateTime, zone)
            : null;
        if (completed is DateTime completedClock && basis == RecurrenceBasis.Completion)
        {
            anchor = MakeDateWithAnchorTime(
                anchor,
                completedClock.Year,
                completedClock.Month,
                completedClock.Day
            );
        }

        DateTime next = StepOccurrence(anchor, parsed);
        while (completed is DateTime completedLimit && next <= completedLimit)
        {
            DateTime later = StepOccurrence(next, parsed);
            if (later <= next)
                return new NextOccurrenceResult(null, recurrenceRule, ShouldComplete: true);
            next = later;
        }

        DateTimeOffset nextInstant = timed
            ? CivilDay.ResolveWallClockToUtc(next, zone)
            : new DateTimeOffset(DateTime.SpecifyKind(next, DateTimeKind.Utc), TimeSpan.Zero);

        if (parsed.Until is DateTimeOffset until && nextInstant > until)
            return new NextOccurrenceResult(null, recurrenceRule, ShouldComplete: true);

        string updatedRule = parsed.Count is int count
            ? DecrementCountInRule(recurrenceRule, count - 1)
            : recurrenceRule;
        DateTime dueLocal = timed
            ? CivilDay.ToLocalWallClock(nextInstant.UtcDateTime, zone)
            : nextInstant.UtcDateTime;
        string nextDueDate = CivilDay.Format(DateOnly.FromDateTime(dueLocal));
        return new NextOccurrenceResult(
            nextDueDate,
            updatedRule,
            ShouldComplete: false,
            NextDatetime: CivilDay.FormatUtcIso(nextInstant)
        );
    }

    /// <summary>Checks whether a recurring task falls on a target civil date.</summary>
    public static bool OccursOn(string recurrenceRule, string? anchorDate, DateOnly target)
    {
        if (string.IsNullOrWhiteSpace(recurrenceRule))
            return false;
        if (!TryParseRRule(recurrenceRule, out ParsedRRule? parsed) || parsed is null)
            return false;

        DateOnly anchor =
            anchorDate is not null && TryParseCivilDate(anchorDate, out DateOnly due) ? due
            : parsed.DtStart is DateTimeOffset dts ? DateOnly.FromDateTime(dts.UtcDateTime)
            : target;
        if (target < anchor)
            return false;
        if (
            parsed.Until is DateTimeOffset until
            && target > DateOnly.FromDateTime(until.UtcDateTime)
        )
        {
            return false;
        }

        return MatchesOccurrence(parsed, anchor, target);
    }

    internal static bool TryParseCivilDate(string? text, out DateOnly date) =>
        CivilDay.TryParse(text, out date);

    private static bool TryParseCreatedAnchor(string text, out DateOnly date)
    {
        if (TryParseCivilDate(text, out date))
            return true;
        if (
            DateTimeOffset.TryParse(
                text,
                CultureInfo.InvariantCulture,
                DateTimeStyles.RoundtripKind,
                out DateTimeOffset timestamp
            )
        )
        {
            date = DateOnly.FromDateTime(timestamp.UtcDateTime);
            return true;
        }
        date = default;
        return false;
    }

    private static void AppendInterval(StringBuilder builder, uint interval)
    {
        if (interval > 1)
            builder.Append(";INTERVAL=").Append(interval.ToString(CultureInfo.InvariantCulture));
    }

    private static RecurrenceDraft? TryProjectDraft(string rawRule, DateOnly? anchor)
    {
        if (
            rawRule.Contains('\n', StringComparison.Ordinal)
            || rawRule.Contains('\r', StringComparison.Ordinal)
        )
        {
            return null;
        }

        string trimmed = rawRule.Trim();
        if (trimmed.StartsWith("RRULE:", StringComparison.OrdinalIgnoreCase))
            trimmed = trimmed[6..];
        if (trimmed.Length == 0)
            return null;

        Dictionary<string, string> parts = new(StringComparer.OrdinalIgnoreCase);
        foreach (string segment in trimmed.Split(';'))
        {
            int eq = segment.IndexOf('=', StringComparison.Ordinal);
            if (eq <= 0 || eq == segment.Length - 1)
                return null;
            string key = segment[..eq].Trim();
            string value = segment[(eq + 1)..].Trim();
            if (!parts.TryAdd(key, value))
                return null;
        }

        foreach (string key in parts.Keys)
        {
            if (
                !key.Equals("FREQ", StringComparison.OrdinalIgnoreCase)
                && !key.Equals("INTERVAL", StringComparison.OrdinalIgnoreCase)
                && !key.Equals("BYDAY", StringComparison.OrdinalIgnoreCase)
                && !key.Equals("BYMONTHDAY", StringComparison.OrdinalIgnoreCase)
                && !key.Equals("UNTIL", StringComparison.OrdinalIgnoreCase)
                && !key.Equals("COUNT", StringComparison.OrdinalIgnoreCase)
            )
            {
                return null;
            }
        }

        if (!parts.TryGetValue("FREQ", out string? freqText))
            return null;

        uint interval = 1;
        if (
            parts.TryGetValue("INTERVAL", out string? intervalText)
            && (
                !uint.TryParse(
                    intervalText,
                    NumberStyles.None,
                    CultureInfo.InvariantCulture,
                    out interval
                )
                || interval == 0
            )
        )
        {
            return null;
        }

        bool hasUntil = parts.TryGetValue("UNTIL", out string? untilText);
        bool hasCount = parts.TryGetValue("COUNT", out string? countText);
        if (hasUntil && hasCount)
            return null;

        RecurrenceEnd ending = new RecurrenceEnd.Never();
        if (hasUntil)
        {
            if (!TryParseUntilDate(untilText!, out DateOnly untilDate))
                return null;
            ending = new RecurrenceEnd.OnDate(CivilDay.Format(untilDate));
        }
        else if (hasCount)
        {
            if (
                !uint.TryParse(
                    countText!,
                    NumberStyles.None,
                    CultureInfo.InvariantCulture,
                    out uint count
                )
                || count == 0
            )
            {
                return null;
            }
            ending = new RecurrenceEnd.AfterOccurrences(count);
        }

        switch (freqText.ToUpperInvariant())
        {
            case "DAILY":
                if (parts.ContainsKey("BYDAY") || parts.ContainsKey("BYMONTHDAY"))
                    return null;
                return new RecurrenceDraft(interval, new RecurrencePattern.Daily(), ending);

            case "WEEKLY":
                if (parts.ContainsKey("BYMONTHDAY"))
                    return null;
                if (parts.TryGetValue("BYDAY", out string? weeklyByDay))
                {
                    List<DayOfWeek> days = [];
                    foreach (string token in weeklyByDay.Split(','))
                    {
                        if (!TryParseWeekday(token, out DayOfWeek day))
                            return null;
                        if (!days.Contains(day))
                            days.Add(day);
                    }
                    if (days.Count == 0)
                        return null;
                    DayOfWeek[] sorted = IsoWeekdays.Where(days.Contains).ToArray();
                    return new RecurrenceDraft(
                        interval,
                        new RecurrencePattern.Weekly(sorted),
                        ending
                    );
                }
                if (anchor is not DateOnly weeklyAnchor)
                    return null;
                return new RecurrenceDraft(
                    interval,
                    new RecurrencePattern.Weekly([weeklyAnchor.DayOfWeek]),
                    ending
                );

            case "MONTHLY":
                bool hasByDay = parts.TryGetValue("BYDAY", out string? monthlyByDay);
                bool hasByMonthDay = parts.TryGetValue("BYMONTHDAY", out string? byMonthDayText);
                if (hasByDay && hasByMonthDay)
                    return null;
                if (hasByMonthDay)
                {
                    if (
                        !byte.TryParse(
                            byMonthDayText!,
                            NumberStyles.None,
                            CultureInfo.InvariantCulture,
                            out byte dom
                        ) || dom is < 1 or > 31
                    )
                    {
                        return null;
                    }
                    return new RecurrenceDraft(
                        interval,
                        new RecurrencePattern.MonthlyDayOfMonth(dom),
                        ending
                    );
                }
                if (hasByDay)
                {
                    if (
                        !TryParseOrdinalWeekday(
                            monthlyByDay!,
                            out RecurrenceOrdinal ordinal,
                            out DayOfWeek weekday
                        )
                    )
                    {
                        return null;
                    }
                    return new RecurrenceDraft(
                        interval,
                        new RecurrencePattern.MonthlyOrdinalWeekday(ordinal, weekday),
                        ending
                    );
                }
                if (anchor is not DateOnly monthlyAnchor)
                    return null;
                return new RecurrenceDraft(
                    interval,
                    new RecurrencePattern.MonthlyDayOfMonth(checked((byte)monthlyAnchor.Day)),
                    ending
                );

            case "YEARLY":
                if (parts.ContainsKey("BYDAY"))
                    return null;
                if (anchor is not DateOnly yearlyAnchor)
                    return null;
                if (parts.TryGetValue("BYMONTHDAY", out string? dayText))
                {
                    if (
                        !byte.TryParse(
                            dayText,
                            NumberStyles.None,
                            CultureInfo.InvariantCulture,
                            out byte day
                        )
                        || day < 1
                        || day > DateTime.DaysInMonth(2024, yearlyAnchor.Month)
                    )
                    {
                        return null;
                    }
                    return new RecurrenceDraft(
                        interval,
                        new RecurrencePattern.YearlyMonthDay(
                            checked((byte)yearlyAnchor.Month),
                            day
                        ),
                        ending
                    );
                }
                return new RecurrenceDraft(
                    interval,
                    new RecurrencePattern.YearlyMonthDay(
                        checked((byte)yearlyAnchor.Month),
                        checked((byte)yearlyAnchor.Day)
                    ),
                    ending
                );

            default:
                return null;
        }
    }

    private static (
        string CleanRule,
        DateOnly? DtStart,
        bool HasDateTimeDtStart
    ) ExtractRuleSegments(string raw)
    {
        DateOnly? dtStart = null;
        bool hasDateTimeDtStart = false;
        bool awaitingDtStartValue = false;
        List<string> ruleSegments = [];

        foreach (
            string rawSegment in raw.Trim()
                .Split(
                    [';', '\r', '\n'],
                    StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries
                )
        )
        {
            string segment = rawSegment.StartsWith("RRULE:", StringComparison.OrdinalIgnoreCase)
                ? rawSegment[6..].Trim()
                : rawSegment;
            if (segment.Length == 0)
                continue;

            if (segment.Equals("DTSTART", StringComparison.OrdinalIgnoreCase))
            {
                awaitingDtStartValue = true;
                continue;
            }

            if (segment.StartsWith("DTSTART:", StringComparison.OrdinalIgnoreCase))
            {
                string value = segment[8..].Trim();
                hasDateTimeDtStart |= value.Contains('T', StringComparison.OrdinalIgnoreCase);
                if (TryParseUntilDate(value, out DateOnly parsedStart))
                    dtStart = parsedStart;
                awaitingDtStartValue = false;
                continue;
            }

            int colon = segment.IndexOf(':', StringComparison.Ordinal);
            if (
                colon >= 0
                && (
                    awaitingDtStartValue
                    || segment.StartsWith("VALUE=DATE", StringComparison.OrdinalIgnoreCase)
                )
            )
            {
                string value = segment[(colon + 1)..].Trim();
                hasDateTimeDtStart |= value.Contains('T', StringComparison.OrdinalIgnoreCase);
                if (TryParseUntilDate(value, out DateOnly parsedStart))
                    dtStart = parsedStart;
                awaitingDtStartValue = false;
                continue;
            }

            if (
                awaitingDtStartValue
                && segment.Contains('=', StringComparison.Ordinal)
                && !segment.StartsWith("FREQ=", StringComparison.OrdinalIgnoreCase)
            )
            {
                continue;
            }

            awaitingDtStartValue = false;
            ruleSegments.Add(segment);
        }

        return (string.Join(';', ruleSegments), dtStart, hasDateTimeDtStart);
    }

    private readonly record struct ByDaySpec(DayOfWeek Weekday, int? Ordinal);

    private sealed record ParsedRRule(
        RecurrenceFrequency Frequency,
        int Interval,
        ByDaySpec[] ByDay,
        int[] ByMonthDay,
        DateTimeOffset? Until,
        int? Count,
        DateTimeOffset? DtStart
    );

    private static bool TryParseRRule(string rawRule, out ParsedRRule? parsed)
    {
        parsed = null;
        RecurrenceFrequency? freq = null;
        int interval = 1;
        ByDaySpec[] byDay = [];
        int[] byMonthDay = [];
        DateTimeOffset? until = null;
        int? count = null;
        DateTimeOffset? dtStart = null;

        foreach (
            string rawPart in rawRule.Split(
                [';', '\r', '\n'],
                StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries
            )
        )
        {
            string stripped = rawPart.StartsWith("RRULE:", StringComparison.OrdinalIgnoreCase)
                ? rawPart[6..].Trim()
                : rawPart;
            if (stripped.Length == 0)
                continue;
            if (stripped.StartsWith("DTSTART:", StringComparison.OrdinalIgnoreCase))
            {
                if (
                    TryParseCompactDate(
                        stripped[8..].Trim(),
                        endOfDay: false,
                        out DateTimeOffset ds
                    )
                )
                    dtStart = ds;
                continue;
            }
            int colonIdx = stripped.IndexOf(':', StringComparison.Ordinal);
            if (
                colonIdx >= 0
                && stripped.StartsWith("VALUE=DATE", StringComparison.OrdinalIgnoreCase)
            )
            {
                if (
                    TryParseCompactDate(
                        stripped[(colonIdx + 1)..].Trim(),
                        endOfDay: false,
                        out DateTimeOffset ds
                    )
                )
                {
                    dtStart = ds;
                }
                continue;
            }

            int eqIdx = stripped.IndexOf('=', StringComparison.Ordinal);
            if (eqIdx <= 0)
                continue;
            string key = stripped[..eqIdx].Trim().ToUpperInvariant();
            string val = stripped[(eqIdx + 1)..].Trim();
            switch (key)
            {
                case "FREQ":
                    freq = val.ToUpperInvariant() switch
                    {
                        "DAILY" => RecurrenceFrequency.Daily,
                        "WEEKLY" => RecurrenceFrequency.Weekly,
                        "MONTHLY" => RecurrenceFrequency.Monthly,
                        "YEARLY" => RecurrenceFrequency.Yearly,
                        _ => null,
                    };
                    break;
                case "INTERVAL":
                    if (
                        int.TryParse(
                            val,
                            NumberStyles.None,
                            CultureInfo.InvariantCulture,
                            out int parsedInt
                        )
                        && parsedInt > 0
                    )
                    {
                        interval = parsedInt;
                    }
                    break;
                case "BYDAY":
                    byDay = ParseByDayList(val);
                    break;
                case "BYMONTHDAY":
                    byMonthDay = ParseByMonthDayList(val);
                    break;
                case "UNTIL":
                    if (TryParseCompactDate(val, endOfDay: true, out DateTimeOffset parsedUntil))
                        until = parsedUntil;
                    break;
                case "COUNT":
                    if (
                        int.TryParse(
                            val,
                            NumberStyles.Integer,
                            CultureInfo.InvariantCulture,
                            out int parsedCount
                        )
                    )
                    {
                        count = parsedCount;
                    }
                    break;
            }
        }

        if (freq is null)
            return false;

        parsed = new ParsedRRule(freq.Value, interval, byDay, byMonthDay, until, count, dtStart);
        return true;
    }

    private static DateTime ResolveAnchorUtc(
        string? dueDate,
        string? dueDatetime,
        ParsedRRule parsed,
        DateTimeOffset? completedAt,
        DateOnly? referenceDate
    )
    {
        if (
            !string.IsNullOrWhiteSpace(dueDatetime)
            && DateTimeOffset.TryParse(
                dueDatetime,
                CultureInfo.InvariantCulture,
                DateTimeStyles.RoundtripKind,
                out DateTimeOffset dt
            )
        )
        {
            return dt.UtcDateTime;
        }
        if (
            !string.IsNullOrWhiteSpace(dueDate)
            && TryParseCompactDate(dueDate, endOfDay: false, out DateTimeOffset due)
        )
        {
            return due.UtcDateTime;
        }
        if (parsed.DtStart is DateTimeOffset dts)
            return dts.UtcDateTime;
        if (referenceDate is DateOnly refDate)
            return refDate.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc);
        DateTime fallback = completedAt?.UtcDateTime ?? DateTime.UtcNow;
        return new DateTime(fallback.Year, fallback.Month, fallback.Day, 0, 0, 0, DateTimeKind.Utc);
    }

    private static DateTime StepOccurrence(DateTime anchor, ParsedRRule rule) =>
        rule.Frequency switch
        {
            RecurrenceFrequency.Daily => StepDaily(anchor, rule),
            RecurrenceFrequency.Weekly => StepWeekly(anchor, rule),
            RecurrenceFrequency.Monthly => StepMonthly(anchor, rule),
            RecurrenceFrequency.Yearly => StepYearly(anchor, rule),
            _ => anchor,
        };

    private static DateTime StepDaily(DateTime anchor, ParsedRRule rule)
    {
        if (rule.ByDay.Length == 0)
            return anchor.AddDays(rule.Interval);

        HashSet<DayOfWeek> allowed = rule.ByDay.Select(b => b.Weekday).ToHashSet();
        for (int step = 1; step <= 400; step++)
        {
            DateTime candidate = anchor.AddDays(step * rule.Interval);
            if (allowed.Contains(candidate.DayOfWeek))
                return candidate;
        }
        return anchor.AddDays(rule.Interval);
    }

    private static DateTime StepWeekly(DateTime anchor, ParsedRRule rule)
    {
        if (rule.ByDay.Length == 0)
            return anchor.AddDays(7 * rule.Interval);

        int anchorMonOffset = ((int)anchor.DayOfWeek + 6) % 7;
        DateTime weekMonday = anchor.AddDays(-anchorMonOffset);
        int[] offsets = rule
            .ByDay.Select(b => ((int)b.Weekday + 6) % 7)
            .Distinct()
            .OrderBy(o => o)
            .ToArray();

        foreach (int offset in offsets)
        {
            if (offset > anchorMonOffset)
                return weekMonday.AddDays(offset);
        }

        DateTime nextWeekMonday = weekMonday.AddDays(7 * rule.Interval);
        return nextWeekMonday.AddDays(offsets.Length > 0 ? offsets[0] : anchorMonOffset);
    }

    private static DateTime StepMonthly(DateTime anchor, ParsedRRule rule)
    {
        int year = anchor.Year;
        int month = anchor.Month;
        int day = anchor.Day;

        if (rule.ByMonthDay.Length > 0 || rule.ByDay.Length > 0)
        {
            int[] ResolveDays(int y, int m) =>
                rule.ByMonthDay.Length > 0
                    ? ResolveMonthDaysInMonth(y, m, rule.ByMonthDay)
                    : ResolveByDaysInMonth(y, m, rule.ByDay);

            foreach (int candidateDay in ResolveDays(year, month))
            {
                if (candidateDay > day)
                    return MakeDateWithAnchorTime(anchor, year, month, candidateDay);
            }

            for (int step = 1; step <= 24; step++)
            {
                (int targetYear, int targetMonth) = AddMonths(year, month, step * rule.Interval);
                int[] nextDays = ResolveDays(targetYear, targetMonth);
                if (nextDays.Length > 0)
                    return MakeDateWithAnchorTime(anchor, targetYear, targetMonth, nextDays[0]);
            }
        }

        (int nextYear, int nextMonth) = AddMonths(year, month, rule.Interval);
        int clampedDay = Math.Min(day, DateTime.DaysInMonth(nextYear, nextMonth));
        return MakeDateWithAnchorTime(anchor, nextYear, nextMonth, clampedDay);
    }

    private static DateTime StepYearly(DateTime anchor, ParsedRRule rule)
    {
        int targetYear = anchor.Year + rule.Interval;
        int targetMonth = anchor.Month;
        int[] resolvedDays =
            rule.ByMonthDay.Length > 0
                ? ResolveMonthDaysInMonth(targetYear, targetMonth, rule.ByMonthDay)
                : [];
        int day =
            resolvedDays.Length > 0
                ? resolvedDays[0]
                : Math.Min(anchor.Day, DateTime.DaysInMonth(targetYear, targetMonth));
        return MakeDateWithAnchorTime(anchor, targetYear, targetMonth, day);
    }

    private static bool MatchesOccurrence(ParsedRRule rule, DateOnly anchor, DateOnly target)
    {
        switch (rule.Frequency)
        {
            case RecurrenceFrequency.Daily:
                if (rule.ByDay.Length > 0 && !rule.ByDay.Any(b => b.Weekday == target.DayOfWeek))
                {
                    return false;
                }
                return (target.DayNumber - anchor.DayNumber) % rule.Interval == 0;

            case RecurrenceFrequency.Weekly:
            {
                DayOfWeek[] days =
                    rule.ByDay.Length > 0
                        ? rule.ByDay.Select(b => b.Weekday).Distinct().ToArray()
                        : [anchor.DayOfWeek];
                if (!days.Contains(target.DayOfWeek))
                    return false;
                int weekDiff =
                    (StartOfIsoWeek(target).DayNumber - StartOfIsoWeek(anchor).DayNumber) / 7;
                return weekDiff >= 0 && weekDiff % rule.Interval == 0;
            }

            case RecurrenceFrequency.Monthly:
            {
                int monthDiff = (target.Year - anchor.Year) * 12 + (target.Month - anchor.Month);
                if (monthDiff < 0 || monthDiff % rule.Interval != 0)
                    return false;
                if (rule.ByMonthDay.Length > 0)
                {
                    return ResolveMonthDaysInMonth(target.Year, target.Month, rule.ByMonthDay)
                        .Contains(target.Day);
                }
                if (rule.ByDay.Length > 0)
                {
                    return ResolveByDaysInMonth(target.Year, target.Month, rule.ByDay)
                        .Contains(target.Day);
                }
                return Math.Min(anchor.Day, DateTime.DaysInMonth(target.Year, target.Month))
                    == target.Day;
            }

            case RecurrenceFrequency.Yearly:
            {
                int yearDiff = target.Year - anchor.Year;
                if (yearDiff < 0 || yearDiff % rule.Interval != 0)
                    return false;
                if (target.Month != anchor.Month)
                    return false;
                if (rule.ByMonthDay.Length > 0)
                {
                    return ResolveMonthDaysInMonth(target.Year, target.Month, rule.ByMonthDay)
                        .Contains(target.Day);
                }
                return Math.Min(anchor.Day, DateTime.DaysInMonth(target.Year, target.Month))
                    == target.Day;
            }

            default:
                return false;
        }
    }

    private static (int Year, int Month) AddMonths(int year, int month, int monthsToAdd)
    {
        int total = year * 12 + (month - 1) + monthsToAdd;
        int nextYear = total >= 0 ? total / 12 : (total - 11) / 12;
        int nextMonth = ((total % 12) + 12) % 12 + 1;
        return (nextYear, nextMonth);
    }

    private static DateTime MakeDateWithAnchorTime(DateTime anchor, int year, int month, int day) =>
        new(
            year,
            month,
            day,
            anchor.Hour,
            anchor.Minute,
            anchor.Second,
            anchor.Millisecond,
            DateTimeKind.Utc
        );

    private static int[] ResolveMonthDaysInMonth(int year, int month, int[] byMonthDay)
    {
        int maxDay = DateTime.DaysInMonth(year, month);
        SortedSet<int> resolved = [];
        foreach (int spec in byMonthDay)
        {
            int day = spec > 0 ? spec : maxDay + 1 + spec;
            if (day >= 1 && day <= maxDay)
                resolved.Add(day);
        }
        return [.. resolved];
    }

    private static int[] ResolveByDaysInMonth(int year, int month, ByDaySpec[] byDay)
    {
        int maxDay = DateTime.DaysInMonth(year, month);
        SortedSet<int> matching = [];
        foreach (ByDaySpec spec in byDay)
        {
            List<int> daysForWeekday = [];
            for (int day = 1; day <= maxDay; day++)
            {
                if (new DateOnly(year, month, day).DayOfWeek == spec.Weekday)
                    daysForWeekday.Add(day);
            }
            if (spec.Ordinal is null)
            {
                foreach (int d in daysForWeekday)
                    matching.Add(d);
                continue;
            }
            int idx =
                spec.Ordinal.Value > 0
                    ? spec.Ordinal.Value - 1
                    : daysForWeekday.Count + spec.Ordinal.Value;
            if (idx >= 0 && idx < daysForWeekday.Count)
                matching.Add(daysForWeekday[idx]);
        }
        return [.. matching];
    }

    private static ByDaySpec[] ParseByDayList(string raw)
    {
        List<ByDaySpec> specs = [];
        foreach (string item in raw.Split(',', StringSplitOptions.RemoveEmptyEntries))
        {
            string trimmed = item.Trim();
            if (trimmed.Length < 2)
                continue;
            string dayPart = trimmed[^2..];
            if (!TryParseWeekday(dayPart, out DayOfWeek weekday))
                continue;
            string ordPart = trimmed[..^2];
            if (ordPart.Length == 0)
            {
                specs.Add(new ByDaySpec(weekday, null));
            }
            else if (
                int.TryParse(
                    ordPart,
                    NumberStyles.AllowLeadingSign,
                    CultureInfo.InvariantCulture,
                    out int ordinal
                )
            )
            {
                specs.Add(new ByDaySpec(weekday, ordinal == 0 ? null : ordinal));
            }
        }
        return specs.ToArray();
    }

    private static int[] ParseByMonthDayList(string raw)
    {
        List<int> days = [];
        foreach (string item in raw.Split(',', StringSplitOptions.RemoveEmptyEntries))
        {
            if (
                int.TryParse(
                    item.Trim(),
                    NumberStyles.Integer,
                    CultureInfo.InvariantCulture,
                    out int value
                )
                && value != 0
                && value is >= -31 and <= 31
            )
            {
                days.Add(value);
            }
        }
        return days.ToArray();
    }

    private static bool TryParseCompactDate(string raw, bool endOfDay, out DateTimeOffset result)
    {
        string trimmed = raw.Trim();
        Match dtMatch = Regex.Match(
            trimmed,
            @"^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
            TimeSpan.FromSeconds(1)
        );
        if (dtMatch.Success)
        {
            result = new DateTimeOffset(
                int.Parse(dtMatch.Groups[1].Value, CultureInfo.InvariantCulture),
                int.Parse(dtMatch.Groups[2].Value, CultureInfo.InvariantCulture),
                int.Parse(dtMatch.Groups[3].Value, CultureInfo.InvariantCulture),
                int.Parse(dtMatch.Groups[4].Value, CultureInfo.InvariantCulture),
                int.Parse(dtMatch.Groups[5].Value, CultureInfo.InvariantCulture),
                int.Parse(dtMatch.Groups[6].Value, CultureInfo.InvariantCulture),
                TimeSpan.Zero
            );
            return true;
        }

        Match dateMatch = Regex.Match(
            trimmed,
            @"^(\d{4})-?(\d{2})-?(\d{2})$",
            RegexOptions.CultureInvariant,
            TimeSpan.FromSeconds(1)
        );
        if (dateMatch.Success)
        {
            int y = int.Parse(dateMatch.Groups[1].Value, CultureInfo.InvariantCulture);
            int m = int.Parse(dateMatch.Groups[2].Value, CultureInfo.InvariantCulture);
            int d = int.Parse(dateMatch.Groups[3].Value, CultureInfo.InvariantCulture);
            result = endOfDay
                ? new DateTimeOffset(y, m, d, 23, 59, 59, 999, TimeSpan.Zero)
                : new DateTimeOffset(y, m, d, 0, 0, 0, TimeSpan.Zero);
            return true;
        }

        return DateTimeOffset.TryParse(
            trimmed,
            CultureInfo.InvariantCulture,
            DateTimeStyles.RoundtripKind,
            out result
        );
    }

    private static DateOnly StartOfIsoWeek(DateOnly date)
    {
        int offset = date.DayOfWeek == DayOfWeek.Sunday ? 6 : (int)date.DayOfWeek - 1;
        return date.AddDays(-offset);
    }

    private static string DecrementCountInRule(string rawRule, int remaining) =>
        Regex.Replace(
            rawRule,
            @"\bCOUNT=\d+",
            $"COUNT={remaining.ToString(CultureInfo.InvariantCulture)}",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
            TimeSpan.FromSeconds(1)
        );

    private static bool TryParseUntilDate(string raw, out DateOnly date)
    {
        string trimmed = raw.Trim();
        if (trimmed.Length >= 8)
        {
            string digits = trimmed.Contains('-', StringComparison.Ordinal)
                ? trimmed[..Math.Min(10, trimmed.Length)]
                : trimmed[..8];
            string format = digits.Contains('-', StringComparison.Ordinal)
                ? "yyyy-MM-dd"
                : "yyyyMMdd";
            if (
                DateOnly.TryParseExact(
                    digits,
                    format,
                    CultureInfo.InvariantCulture,
                    DateTimeStyles.None,
                    out date
                )
            )
            {
                return true;
            }
        }
        date = default;
        return false;
    }

    private static bool TryParseWeekday(string raw, out DayOfWeek weekday)
    {
        switch (raw.Trim().ToUpperInvariant())
        {
            case "MO":
                weekday = DayOfWeek.Monday;
                return true;
            case "TU":
                weekday = DayOfWeek.Tuesday;
                return true;
            case "WE":
                weekday = DayOfWeek.Wednesday;
                return true;
            case "TH":
                weekday = DayOfWeek.Thursday;
                return true;
            case "FR":
                weekday = DayOfWeek.Friday;
                return true;
            case "SA":
                weekday = DayOfWeek.Saturday;
                return true;
            case "SU":
                weekday = DayOfWeek.Sunday;
                return true;
            default:
                weekday = default;
                return false;
        }
    }

    private static bool TryParseOrdinalWeekday(
        string raw,
        out RecurrenceOrdinal ordinal,
        out DayOfWeek weekday
    )
    {
        ordinal = default;
        weekday = default;
        if (!TryParseSignedOrdinalWeekday(raw, out int signed, out weekday))
            return false;
        switch (signed)
        {
            case 1:
                ordinal = RecurrenceOrdinal.First;
                return true;
            case 2:
                ordinal = RecurrenceOrdinal.Second;
                return true;
            case 3:
                ordinal = RecurrenceOrdinal.Third;
                return true;
            case 4:
                ordinal = RecurrenceOrdinal.Fourth;
                return true;
            case 5:
                ordinal = RecurrenceOrdinal.Fifth;
                return true;
            case -1:
                ordinal = RecurrenceOrdinal.Last;
                return true;
            default:
                return false;
        }
    }

    private static bool TryParseSignedOrdinalWeekday(
        string raw,
        out int ordinal,
        out DayOfWeek weekday
    )
    {
        ordinal = 0;
        weekday = default;
        string trimmed = raw.Trim();
        if (trimmed.Length < 3 || trimmed.Contains(',', StringComparison.Ordinal))
            return false;
        string dayPart = trimmed[^2..];
        string ordPart = trimmed[..^2];
        if (!TryParseWeekday(dayPart, out weekday))
            return false;
        return int.TryParse(
                ordPart,
                NumberStyles.AllowLeadingSign,
                CultureInfo.InvariantCulture,
                out ordinal
            ) && ordinal is -1 or (>= 1 and <= 5);
    }

    private static string FormatWeekday(DayOfWeek weekday) =>
        weekday switch
        {
            DayOfWeek.Monday => "MO",
            DayOfWeek.Tuesday => "TU",
            DayOfWeek.Wednesday => "WE",
            DayOfWeek.Thursday => "TH",
            DayOfWeek.Friday => "FR",
            DayOfWeek.Saturday => "SA",
            DayOfWeek.Sunday => "SU",
            _ => throw new InvalidOperationException($"Unknown weekday '{weekday}'."),
        };

    private static string FormatOrdinal(RecurrenceOrdinal ordinal) =>
        ordinal switch
        {
            RecurrenceOrdinal.First => "1",
            RecurrenceOrdinal.Second => "2",
            RecurrenceOrdinal.Third => "3",
            RecurrenceOrdinal.Fourth => "4",
            RecurrenceOrdinal.Fifth => "5",
            RecurrenceOrdinal.Last => "-1",
            _ => throw new InvalidOperationException($"Unknown ordinal '{ordinal}'."),
        };
}

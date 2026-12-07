using System.Globalization;
using ProtocolTask = TaskNotes.Protocol.Task;

namespace TaskNotes.Windows.Host;

/// <summary>Canonical civil-day and timezone wall-clock helpers shared across capture, filters, recurrence, and views.</summary>
public static class CivilDay
{
    /// <summary>Resolves an IANA or system timezone identifier, falling back to UTC when empty or unrecognized.</summary>
    public static TimeZoneInfo ResolveTimeZone(string? timeZoneId)
    {
        if (string.IsNullOrWhiteSpace(timeZoneId))
            return TimeZoneInfo.Utc;
        string trimmed = timeZoneId.Trim();
        if (string.Equals(trimmed, "UTC", StringComparison.OrdinalIgnoreCase))
            return TimeZoneInfo.Utc;
        return TimeZoneInfo.TryFindSystemTimeZoneById(trimmed, out TimeZoneInfo? resolved)
            ? resolved
            : TimeZoneInfo.Utc;
    }

    /// <summary>Parses a strict ISO civil day (<c>yyyy-MM-dd</c>).</summary>
    public static bool TryParse(string? text, out DateOnly date)
    {
        if (string.IsNullOrWhiteSpace(text))
        {
            date = default;
            return false;
        }
        return DateOnly.TryParseExact(
            text.Trim(),
            "yyyy-MM-dd",
            CultureInfo.InvariantCulture,
            DateTimeStyles.None,
            out date
        );
    }

    /// <summary>Formats a civil day as <c>yyyy-MM-dd</c>.</summary>
    public static string Format(DateOnly date) =>
        date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    /// <summary>Computes the canonical effective civil day for a task in the viewer's timezone.</summary>
    public static string? EffectiveCivilDay(ProtocolTask task, TimeZoneInfo viewerTimeZone)
    {
        ArgumentNullException.ThrowIfNull(task);
        return EffectiveCivilDay(task.DueDate, task.DueDatetime, viewerTimeZone);
    }

    /// <summary>Computes the canonical effective civil day from <c>due_date</c> and <c>due_datetime</c> in <paramref name="viewerTimeZoneId"/>.</summary>
    public static string? EffectiveCivilDay(
        string? dueDate,
        string? dueDatetime,
        string? viewerTimeZoneId
    ) => EffectiveCivilDay(dueDate, dueDatetime, ResolveTimeZone(viewerTimeZoneId));

    /// <summary>Computes the canonical effective civil day; <c>due_datetime</c> in <paramref name="viewerTimeZone"/> wins over <c>due_date</c>.</summary>
    public static string? EffectiveCivilDay(
        string? dueDate,
        string? dueDatetime,
        TimeZoneInfo viewerTimeZone
    )
    {
        ArgumentNullException.ThrowIfNull(viewerTimeZone);
        if (
            !string.IsNullOrWhiteSpace(dueDatetime)
            && DateTimeOffset.TryParse(
                dueDatetime,
                CultureInfo.InvariantCulture,
                DateTimeStyles.RoundtripKind,
                out DateTimeOffset instant
            )
        )
        {
            DateTimeOffset local = TimeZoneInfo.ConvertTime(instant, viewerTimeZone);
            return Format(DateOnly.FromDateTime(local.DateTime));
        }
        if (!string.IsNullOrWhiteSpace(dueDate) && dueDate.Length >= 10)
        {
            string prefix = dueDate[..10];
            if (TryParse(prefix, out DateOnly civil))
                return Format(civil);
        }
        return null;
    }

    /// <summary>Converts a UTC instant to its local wall clock represented as a UTC-kind surrogate <see cref="DateTime"/>.</summary>
    public static DateTime ToLocalWallClock(DateTime utcDateTime, TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(zone);
        DateTime utc = DateTime.SpecifyKind(utcDateTime, DateTimeKind.Utc);
        DateTime local = TimeZoneInfo.ConvertTimeFromUtc(utc, zone);
        return new DateTime(
            local.Year,
            local.Month,
            local.Day,
            local.Hour,
            local.Minute,
            local.Second,
            local.Millisecond,
            DateTimeKind.Utc
        );
    }

    /// <summary>Resolves a local wall-clock time in <paramref name="zone"/> to a UTC <see cref="DateTimeOffset"/>, handling DST gaps and overlaps canonically.</summary>
    public static DateTimeOffset ResolveWallClockToUtc(DateTime wallClock, TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(zone);
        DateTime unspecified = DateTime.SpecifyKind(wallClock, DateTimeKind.Unspecified);
        if (zone.IsAmbiguousTime(unspecified))
        {
            TimeSpan[] offsets = zone.GetAmbiguousTimeOffsets(unspecified);
            TimeSpan earlierInstantOffset = offsets[0];
            foreach (TimeSpan candidate in offsets)
            {
                if (candidate > earlierInstantOffset)
                    earlierInstantOffset = candidate;
            }
            return new DateTimeOffset(unspecified, earlierInstantOffset).ToUniversalTime();
        }
        if (zone.IsInvalidTime(unspecified))
        {
            TimeSpan beforeOffset = zone.GetUtcOffset(unspecified.AddDays(-1));
            TimeSpan afterOffset = zone.GetUtcOffset(unspecified.AddDays(1));
            DateTimeOffset fromBefore = new DateTimeOffset(
                unspecified,
                beforeOffset
            ).ToUniversalTime();
            DateTimeOffset fromAfter = new DateTimeOffset(
                unspecified,
                afterOffset
            ).ToUniversalTime();
            return fromBefore >= fromAfter ? fromBefore : fromAfter;
        }
        return new DateTimeOffset(unspecified, zone.GetUtcOffset(unspecified)).ToUniversalTime();
    }

    /// <summary>Resolves a civil date and wall-clock time in <paramref name="timeZoneId"/> to a canonical UTC ISO-8601 timestamp (<c>yyyy-MM-ddTHH:mm:ss.fffZ</c>).</summary>
    public static string ResolveWallTimeToUtcIso(DateOnly date, TimeOnly time, string? timeZoneId)
    {
        TimeZoneInfo zone = ResolveTimeZone(timeZoneId);
        DateTime wall = date.ToDateTime(time, DateTimeKind.Unspecified);
        return FormatUtcIso(ResolveWallClockToUtc(wall, zone));
    }

    /// <summary>Formats a UTC timestamp using the cross-platform canonical ISO-8601 millisecond format.</summary>
    public static string FormatUtcIso(DateTimeOffset instant) =>
        instant
            .ToUniversalTime()
            .ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
}

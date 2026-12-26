using System.Collections.ObjectModel;
using System.Diagnostics;

namespace TaskNotes.Windows.Host;

/// <summary>Turns an exception and its causes into Sentry exception values.</summary>
internal static class ReportedException
{
    private const int MaximumCauses = 16;
    private const int MaximumFrames = 64;

    /// <summary>Lists the deepest cause first, as the protocol expects.</summary>
    internal static IReadOnlyList<Dictionary<string, object?>> Describe(Exception exception)
    {
        var chain = new List<Exception> { exception };
        for (var next = 0; next < chain.Count && chain.Count < MaximumCauses; next++)
        {
            chain.AddRange(CausesOf(chain[next]));
        }
        return [.. chain.Take(MaximumCauses).Reverse().Select(DescribeOne)];
    }

    private static ReadOnlyCollection<Exception> CausesOf(Exception exception) =>
        exception switch
        {
            AggregateException aggregate => aggregate.InnerExceptions,
            { InnerException: { } inner } => new([inner]),
            _ => ReadOnlyCollection<Exception>.Empty,
        };

    private static Dictionary<string, object?> DescribeOne(Exception exception)
    {
        var described = new Dictionary<string, object?>
        {
            ["type"] = exception.GetType().FullName,
            ["value"] = ErrorScrubber.ScrubText(exception.Message),
        };
        var frames = new StackTrace(exception, fNeedFileInfo: true)
            .GetFrames()
            .Take(MaximumFrames)
            .Reverse()
            .Select(DescribeFrame)
            .ToArray();
        if (frames.Length > 0)
        {
            described["stacktrace"] = new Dictionary<string, object?> { ["frames"] = frames };
        }
        return described;
    }

    private static Dictionary<string, object?> DescribeFrame(StackFrame frame)
    {
        // Unlike StackFrame.GetMethod, this survives trimming.
        var method = DiagnosticMethodInfo.Create(frame);
        var module = method?.DeclaringTypeName;
        return new Dictionary<string, object?>
        {
            ["function"] = method?.Name,
            ["module"] = module,
            ["filename"] = frame.GetFileName(),
            ["lineno"] = frame.GetFileLineNumber() is var line and > 0 ? line : null,
            ["in_app"] = module?.StartsWith("TaskNotes.", StringComparison.Ordinal) ?? false,
        };
    }
}

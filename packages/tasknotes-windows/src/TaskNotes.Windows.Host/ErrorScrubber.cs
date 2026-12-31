using System.Text;
using System.Text.RegularExpressions;

namespace TaskNotes.Windows.Host;

/// <summary>
/// Removes credentials from error reports and keeps everything else. The policy is
/// that of <c>packages/errors-config/src/scrub.ts</c>, and
/// <c>packages/errors-config/contracts/scrub-cases.json</c> holds the cases that
/// every language's copy must pass.
/// </summary>
public static partial class ErrorScrubber
{
    internal const string Redacted = "[REDACTED]";
    private const int MaximumTextLength = 8192;
    private const RegexOptions IgnoreCase = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;

    // .NET's \w and \b follow Unicode, so the names spell out ASCII.
    private const string Word = "[0-9A-Za-z_-]";
    private const string Boundary = "(?<![0-9A-Za-z_])";

    [GeneratedRegex(
        @"(?:^|[_-])(?:authorization|cookies?|dsn)\z|(?:(?:api|access|private|secret)[_-]?key|secret|password|passwd|token|credentials?|signature)\z",
        IgnoreCase
    )]
    private static partial Regex SecretKey();

    [GeneratedRegex(
        $@"(?<!{Word})(?<name>{Word}+)(?<quote>(?:\\*[""'])?)(?<separator>[ \t]{{0,8}}[:=][ \t]{{0,8}})"
    )]
    private static partial Regex AssignedName();

    [GeneratedRegex(@"\G\\*[""']")]
    private static partial Regex OpeningQuote();

    [GeneratedRegex(@"\G[^\s""'&#]+")]
    private static partial Regex QueryValue();

    /// <summary>An object or list is looked inside instead, and these words say nothing.</summary>
    [GeneratedRegex(
        @"\G(?!(?:null|undefined|true|false)(?![0-9A-Za-z_]))[^\s""',}{[\]\\][^\s""',}]*"
    )]
    private static partial Regex PlainValue();

    [GeneratedRegex(
        @"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|\z)"
    )]
    private static partial Regex PrivateKey();

    [GeneratedRegex(
        $@"(?:https?://)?(?:canary\.|ptb\.)?discord(?:app)?\.com/api/webhooks/[0-9]+/{Word}+",
        IgnoreCase
    )]
    private static partial Regex DiscordWebhook();

    [GeneratedRegex(
        $@"{Boundary}(?:(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-){Word}{{10,}}|sk-{Word}{{16,}}|AKIA[0-9A-Z]{{16}}(?![0-9A-Za-z_])|eyJ{Word}{{8,}}\.{Word}{{8,}}\.{Word}+)"
    )]
    private static partial Regex ProviderToken();

    /// <summary>A known scheme has one credential; any other value runs to the end of the line.</summary>
    [GeneratedRegex(
        $@"{Boundary}((?:proxy-)?authorization(?:\\*[""'])?\s*[:=]\s*(?:\\*[""'])?)(?:((?:bearer|basic|token)\s+)[^\s""',}}\\]+|[^\n\r""',}}\\]+)",
        IgnoreCase
    )]
    private static partial Regex AuthorizationHeader();

    [GeneratedRegex($@"{Boundary}((?:set-)?cookie[""']?:)[^\n\r]+", IgnoreCase)]
    private static partial Regex CookieHeader();

    [GeneratedRegex($"{Boundary}Bearer [0-9A-Za-z_.+/=-]+")]
    private static partial Regex BearerToken();

    [GeneratedRegex(@"://[^\s/@""'?#]+@")]
    private static partial Regex UrlUser();

    private static readonly (Regex Secret, string Replacement)[] Rules =
    [
        (PrivateKey(), Redacted),
        (DiscordWebhook(), Redacted),
        (ProviderToken(), Redacted),
        (AuthorizationHeader(), $"$1$2{Redacted}"),
        (CookieHeader(), $"$1 {Redacted}"),
        (BearerToken(), $"Bearer {Redacted}"),
        (UrlUser(), $"://{Redacted}@"),
    ];

    /// <summary>Whether a field with this name holds a credential.</summary>
    public static bool IsSecretKey(string key) => SecretKey().IsMatch(key);

    /// <summary>Removes credentials from free text and cuts it to 8 KiB.</summary>
    public static string ScrubText(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        var scrubbed = Truncate(text);
        foreach (var (secret, replacement) in Rules)
        {
            scrubbed = secret.Replace(scrubbed, replacement);
        }
        return ScrubAssignments(scrubbed);
    }

    /// <summary>Copies tags with credentials removed by name and by content.</summary>
    public static IReadOnlyDictionary<string, string> ScrubTags(
        IReadOnlyDictionary<string, string> tags
    ) =>
        tags.ToDictionary(
            tag => tag.Key,
            tag => IsSecretKey(tag.Key) ? Redacted : ScrubText(tag.Value)
        );

    private static string Truncate(string text)
    {
        if (text.Length <= MaximumTextLength)
        {
            return text;
        }
        var end = char.IsLowSurrogate(text[MaximumTextLength])
            ? MaximumTextLength - 1
            : MaximumTextLength;
        return $"{text[..end]}… [truncated]";
    }

    /// <summary>
    /// <c>name=value</c>, <c>name: "value"</c>, <c>"name":"value"</c> and
    /// <c>?name=value</c>. A plain name is passed over without its value, because the
    /// value can hold another assignment: <c>error: PASSWORD=x</c>.
    /// </summary>
    internal static string ScrubAssignments(string text)
    {
        var scrubbed = new StringBuilder(text.Length);
        var copied = 0;
        var match = AssignedName().Match(text);
        while (match.Success)
        {
            var start = match.Index + match.Length;
            var next = start;
            var quote = OpeningQuote().Match(text, start).Value;
            var end = SecretEnd(text, match, quote);
            if (end > start)
            {
                scrubbed.Append(text, copied, start - copied);
                scrubbed.Append(quote).Append(Redacted).Append(quote);
                copied = end;
                next = end;
            }
            match = AssignedName().Match(text, next);
        }
        return scrubbed.Append(text, copied, text.Length - copied).ToString();
    }

    /// <summary>Where the secret after a name ends, or the start when there is none.</summary>
    private static int SecretEnd(string text, Match assignment, string quote)
    {
        var start = assignment.Index + assignment.Length;
        var name = assignment.Groups["name"].Value;
        var isParameter = assignment.Index > 0 && text[assignment.Index - 1] is ('?' or '&');
        if (!IsSecretName(name, isParameter))
        {
            return start;
        }
        if (quote.Length > 0)
        {
            return EndOfQuoted(text, start + quote.Length, quote);
        }
        // "Unexpected token: x" is a parser talking.
        var isLabel =
            assignment.Groups["quote"].Length == 0
            && assignment.Groups["separator"].Value.Contains(':', StringComparison.Ordinal);
        if (isLabel && name.Equals("token", StringComparison.OrdinalIgnoreCase))
        {
            return start;
        }
        return start + (isParameter ? QueryValue() : PlainValue()).Match(text, start).Length;
    }

    private static bool IsSecretName(string name, bool isParameter)
    {
        // The header rule has done authorization.
        if (name.EndsWith("authorization", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }
        return IsSecretKey(name)
            || (isParameter && name.ToUpperInvariant() is ("SIG" or "KEY" or "CODE" or "T"));
    }

    /// <summary>Where a quoted value ends, or the end of its line when it was cut off.</summary>
    private static int EndOfQuoted(string text, int start, string quote)
    {
        for (
            var end = text.IndexOf(quote, start, StringComparison.Ordinal);
            end >= 0;
            end = text.IndexOf(quote, end + 1, StringComparison.Ordinal)
        )
        {
            var slashes = 0;
            while (end - slashes > start && text[end - slashes - 1] == '\\')
            {
                slashes++;
            }
            if (slashes % 2 == 0)
            {
                return end + quote.Length;
            }
        }
        var line = text.IndexOf('\n', start, StringComparison.Ordinal);
        return line < 0 ? text.Length : line;
    }
}

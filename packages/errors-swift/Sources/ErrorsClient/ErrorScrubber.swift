import Foundation

/// Removes credentials from error reports and keeps everything else.
///
/// The policy is that of `packages/errors-config/src/scrub.ts`, and
/// `packages/errors-config/contracts/scrub-cases.json` holds the cases that
/// every language's copy must pass.
public enum ErrorScrubber {
    static let redacted = "[REDACTED]"
    private static let maximumBytes = 8192

    /// ICU's `\w` and `\b` follow Unicode, so the names spell out ASCII.
    private static let word = "[0-9A-Za-z_-]"
    private static let boundary = "(?<![0-9A-Za-z_])"

    private struct Rules {
        let secretKey: NSRegularExpression
        let assignedName: NSRegularExpression
        let openingQuote: NSRegularExpression
        let queryValue: NSRegularExpression
        let plainValue: NSRegularExpression
        let text: [(secret: NSRegularExpression, replacement: String)]

        init() throws {
            secretKey = try NSRegularExpression(
                pattern: "(?i)(?:^|[_-])(?:authorization|cookies?|dsn)\\z|"
                    + "(?:(?:api|access|private|secret)[_-]?key|secret|password|passwd|token|"
                    + "credentials?|signature)\\z"
            )
            assignedName = try NSRegularExpression(
                pattern: "(?<!\(word))(\(word)+)((?:\\\\*[\"'])?)([ \\t]{0,8}[:=][ \\t]{0,8})"
            )
            openingQuote = try NSRegularExpression(pattern: "\\\\*[\"']")
            queryValue = try NSRegularExpression(pattern: "[^\\s\"'&#]+")
            // An object or list is looked inside instead, and these words say nothing.
            plainValue = try NSRegularExpression(
                pattern:
                    "(?!(?:null|undefined|true|false)(?![0-9A-Za-z_]))[^\\s\"',}{\\[\\]\\\\][^\\s\"',}]*"
            )
            text = try [
                (
                    "-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|\\z)",
                    redacted
                ),
                (
                    "(?i)(?:https?://)?(?:canary\\.|ptb\\.)?discord(?:app)?\\.com/api/webhooks/[0-9]+/\(word)+",
                    redacted
                ),
                ("\(boundary)(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-)\(word){10,}", redacted),
                ("\(boundary)sk-\(word){16,}", redacted),
                ("\(boundary)AKIA[0-9A-Z]{16}(?![0-9A-Za-z_])", redacted),
                ("\(boundary)eyJ\(word){8,}\\.\(word){8,}\\.\(word)+", redacted),
                // A known scheme has one credential; any other value runs to the end of the line.
                (
                    "(?i)\(boundary)((?:proxy-)?authorization(?:\\\\*[\"'])?\\s*[:=]\\s*(?:\\\\*[\"'])?)"
                        + "(?:((?:bearer|basic|token)\\s+)[^\\s\"',}\\\\]+|[^\\n\\r\"',}\\\\]+)",
                    "$1$2\(redacted)"
                ),
                ("(?i)\(boundary)((?:set-)?cookie[\"']?:)[^\\n\\r]+", "$1 \(redacted)"),
                ("\(boundary)Bearer [0-9A-Za-z_.+/=-]+", "Bearer \(redacted)"),
                // user:password@host
                ("://[^\\s/@\"'?#]+@", "://\(redacted)@"),
            ].map { (try NSRegularExpression(pattern: $0.0), $0.1) }
        }
    }

    /// A pattern that does not compile makes every text `[REDACTED]`; the tests
    /// compile them all.
    private static let rules: Rules? = {
        do {
            return try Rules()
        } catch {
            return nil
        }
    }()

    /// Whether a field with this name holds a credential.
    public static func isSecretKey(_ key: String) -> Bool {
        guard let rules else { return true }
        return rules.secretKey.firstMatch(in: key, range: NSRange(key.startIndex..., in: key))
            != nil
    }

    /// Removes credentials from free text and cuts it to 8 KiB.
    public static func scrubText(_ text: String) -> String {
        guard let rules else { return redacted }
        var scrubbed = truncated(text)
        for rule in rules.text {
            scrubbed = rule.secret.stringByReplacingMatches(
                in: scrubbed,
                range: NSRange(scrubbed.startIndex..., in: scrubbed),
                withTemplate: rule.replacement
            )
        }
        return scrubAssignments(scrubbed, rules)
    }

    /// Copies tags with credentials removed by name and by content.
    public static func scrubTags(_ tags: [String: String]) -> [String: String] {
        Dictionary(
            uniqueKeysWithValues: tags.map { key, value in
                (key, isSecretKey(key) ? redacted : scrubText(value))
            }
        )
    }

    private static func truncated(_ text: String) -> String {
        guard text.utf8.count > maximumBytes else { return text }
        var end = text.utf8.index(text.startIndex, offsetBy: maximumBytes)
        while end.samePosition(in: text.unicodeScalars) == nil {
            end = text.utf8.index(before: end)
        }
        return "\(text[..<end])… [truncated]"
    }

    /// `name=value`, `name: "value"`, `"name":"value"` and `?name=value`. A plain
    /// name is passed over without its value, because the value can hold another
    /// assignment: `error: PASSWORD=x`.
    private static func scrubAssignments(_ input: String, _ rules: Rules) -> String {
        let text = input as NSString
        var scrubbed = ""
        var copied = 0
        var from = 0
        while let match = rules.assignedName.firstMatch(
            in: input, range: NSRange(location: from, length: text.length - from)
        ) {
            let start = NSMaxRange(match.range)
            from = start
            let assignment = Assignment(match, in: text)
            guard assignment.isSecret else { continue }
            let quote = value(rules.openingQuote, in: input, at: start, of: text)
            if quote.isEmpty, assignment.isParserMessage { continue }
            let end: Int
            if !quote.isEmpty {
                end = endOfQuoted(text, from: start + (quote as NSString).length, quote: quote)
            } else {
                let pattern = assignment.isParameter ? rules.queryValue : rules.plainValue
                end = start + (value(pattern, in: input, at: start, of: text) as NSString).length
            }
            guard end > start else { continue }
            scrubbed += text.substring(with: NSRange(location: copied, length: start - copied))
            scrubbed += quote + redacted + quote
            copied = end
            from = end
        }
        return scrubbed + text.substring(from: copied)
    }

    private struct Assignment {
        let name: String
        let isParameter: Bool
        let isUnquotedLabel: Bool

        init(_ match: NSTextCheckingResult, in text: NSString) {
            name = text.substring(with: match.range(at: 1)).lowercased()
            let location = match.range.location
            isParameter =
                location > 0
                && ["?", "&"].contains(
                    text.substring(with: NSRange(location: location - 1, length: 1)))
            isUnquotedLabel =
                match.range(at: 2).length == 0
                && text.substring(with: match.range(at: 3)).contains(":")
        }

        var isSecret: Bool {
            // The header rule has done authorization.
            if name.hasSuffix("authorization") { return false }
            return ErrorScrubber.isSecretKey(name)
                || (isParameter && ["sig", "key", "code", "t"].contains(name))
        }

        /// "Unexpected token: x" is a parser talking.
        var isParserMessage: Bool { name == "token" && isUnquotedLabel }
    }

    private static func value(
        _ pattern: NSRegularExpression, in input: String, at start: Int, of text: NSString
    ) -> String {
        let range = NSRange(location: start, length: text.length - start)
        let match = pattern.firstMatch(in: input, options: .anchored, range: range)
        return match.map { text.substring(with: $0.range) } ?? ""
    }

    /// Where a quoted value ends, or the end of its line when it was cut off.
    private static func endOfQuoted(_ text: NSString, from start: Int, quote: String) -> Int {
        let backslash = unichar(UInt8(ascii: "\\"))
        var from = start
        while true {
            let rest = NSRange(location: from, length: text.length - from)
            let found = text.range(of: quote, options: .literal, range: rest)
            if found.location == NSNotFound { break }
            var slashes = 0
            while found.location - slashes > start,
                text.character(at: found.location - slashes - 1) == backslash
            {
                slashes += 1
            }
            if slashes.isMultiple(of: 2) { return NSMaxRange(found) }
            from = found.location + 1
        }
        let line = text.range(
            of: "\n", options: .literal,
            range: NSRange(location: start, length: text.length - start)
        )
        return line.location == NSNotFound ? text.length : line.location
    }
}
